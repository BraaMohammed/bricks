import { readNonEmptyEnv } from './env';
import type { IcypeasClient } from './icypeas-client';
import { createIcypeasVerifyEmailProvider } from './icypeas-providers';
import type { TombaClient } from './tomba-client';
import { createTombaVerifyEmailProvider } from './tomba-providers';
import type { Env, RouteProvider, ValidateEmailResponse } from './types';

type FetchFn = typeof fetch;

// ── Service 1: QuickEmailVerification ────────────────────────────────────────
//
// GET https://api.quickemailverification.com/v1/verify?apikey=KEY&email=EMAIL
// Response: { result: "valid"|"invalid"|"unknown", reason, accept_all, safe_to_send, success }
// Stop on: result=invalid   Cascade on: result=unknown or HTTP error

async function checkWithQuickEmailVerification(
    email: string,
    apiKey: string,
    fetchFn: FetchFn,
): Promise<ValidateEmailResponse> {
    const url = `https://api.quickemailverification.com/v1/verify?apikey=${apiKey}&email=${encodeURIComponent(email)}`;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(15000) });

    if (!res.ok) {
        throw new Error(`QuickEmailVerification HTTP ${res.status} ${res.statusText}`);
    }

    const data = await res.json();

    if (!data.success) {
        throw new Error(`QuickEmailVerification API error: ${data.message ?? 'unknown error'}`);
    }

    if (data.result === 'invalid') {
        return {
            email, status: 'invalid', service: 'quickemailverification',
            reason: data.reason ?? 'rejected_email', error: null,
        };
    }
    if (data.result === 'valid' && data.accept_all) {
        return {
            email, status: 'catch_all', service: 'quickemailverification',
            reason: 'catch_all_domain', error: null,
        };
    }
    if (data.result === 'valid') {
        return {
            email, status: 'valid', service: 'quickemailverification',
            reason: data.reason ?? 'accepted_email', error: null,
        };
    }
    // result === 'unknown' — can't confirm, cascade to next service
    throw new Error(`QuickEmailVerification: unknown result (${data.reason ?? 'no reason'})`);
}

// ── Service 2: BillionVerify ────────────────────────────────────────────────
//
// POST https://api.billionverify.com/v1/verify/single
// Auth: BV-API-KEY header
// Body: { email }
// Response: { success, code, message, data: { status, ... } }
// Stop on: valid|catchall|role|invalid|disposable
// Cascade on: unknown or HTTP error

async function checkWithBillionVerify(
    email: string,
    apiKey: string,
    fetchFn: FetchFn,
): Promise<ValidateEmailResponse> {
    const res = await fetchFn('https://api.billionverify.com/v1/verify/single', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'BV-API-KEY': apiKey,
        },
        body: JSON.stringify({ email }),
        signal: AbortSignal.timeout(20000),
    });

    if (res.status === 429) {
        throw new Error('BillionVerify: rate limit exceeded (429)');
    }
    if (!res.ok) {
        throw new Error(`BillionVerify HTTP ${res.status} ${res.statusText}`);
    }

    const body = await res.json();

    if (!body.success) {
        throw new Error(`BillionVerify API error: ${body.error?.message ?? body.message ?? 'unknown error'}`);
    }

    const data = body.data ?? {};
    const status: string = data.status ?? '';

    // valid — confirmed deliverable
    if (status === 'valid') {
        return {
            email, status: 'valid', service: 'billionverify',
            reason: data.reason ?? 'accepted_email', error: null,
        };
    }
    // catchall — domain accepts all mail (also guarded by is_catchall flag)
    if (status === 'catchall' || data.is_catchall) {
        return {
            email, status: 'catch_all', service: 'billionverify',
            reason: 'catch_all_domain', error: null,
        };
    }
    // role — role-based address (info@, support@…), score ~0.6, usually deliverable
    if (status === 'role' || data.is_role) {
        return {
            email, status: 'valid', service: 'billionverify',
            reason: 'role_address', error: null,
        };
    }
    // disposable — throwaway/temporary email, score ~0.3
    if (status === 'disposable' || data.is_disposable) {
        return {
            email, status: 'invalid', service: 'billionverify',
            reason: 'disposable_email', error: null,
        };
    }
    // invalid — confirmed undeliverable
    if (status === 'invalid') {
        return {
            email, status: 'invalid', service: 'billionverify',
            reason: data.reason ?? 'rejected_email', error: null,
        };
    }
    // unknown → cascade to next service
    throw new Error(`BillionVerify: uncertain result — status=${status}`);
}

// ── Service 3: MillionVerifier ───────────────────────────────────────────────
//
// GET https://api.millionverifier.com/api/v3/?api=KEY&email=EMAIL&timeout=10
// Response: { result: "ok"|"catch_all"|"invalid"|"unknown"|"disposable", ... }
// result="ok" → valid   result="catch_all" → catch_all   result="invalid" → invalid
// Cascade on: unknown|disposable or error field set or HTTP error

async function checkWithMillionVerifier(
    email: string,
    apiKey: string,
    fetchFn: FetchFn,
): Promise<ValidateEmailResponse> {
    const url = `https://api.millionverifier.com/api/v3/?api=${apiKey}&email=${encodeURIComponent(email)}&timeout=10`;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(20000) });

    if (!res.ok) {
        throw new Error(`MillionVerifier HTTP ${res.status} ${res.statusText}`);
    }

    const data = await res.json();

    // API-level error (e.g. invalid_api_key, insufficient_credits)
    if (data.error && data.error !== '') {
        throw new Error(`MillionVerifier API error: ${data.error}`);
    }

    const result: string = data.result ?? '';

    if (result === 'ok') {
        return {
            email, status: 'valid', service: 'millionverifier',
            reason: data.subresult ?? 'accepted_email', error: null,
        };
    }
    if (result === 'catch_all') {
        return {
            email, status: 'catch_all', service: 'millionverifier',
            reason: 'catch_all_domain', error: null,
        };
    }
    if (result === 'invalid') {
        return {
            email, status: 'invalid', service: 'millionverifier',
            reason: data.subresult ?? 'rejected_email', error: null,
        };
    }
    // unknown, disposable → cascade
    throw new Error(`MillionVerifier: uncertain result — result=${result}, quality=${data.quality}`);
}

// ── Service 4: Verifalia ──────────────────────────────────────────────────────
//
// POST https://api.verifalia.com/v2.7/email-validations?waitTime=30000
// Auth: HTTP Basic (username:password)
// Submit job → if 202 poll until Completed → read entries[0].classification
// Stop on: Undeliverable   Cascade on: Unknown/Risky or HTTP error

async function checkWithVerifalia(
    email: string,
    username: string,
    password: string,
    fetchFn: FetchFn,
): Promise<ValidateEmailResponse> {
    const authHeader = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
    const baseUrl = 'https://api.verifalia.com/v2.7';

    // Submit job — waitTime=30000 tells Verifalia to hold the connection up to 30s
    const submitRes = await fetchFn(`${baseUrl}/email-validations?waitTime=30000`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': authHeader,
        },
        body: JSON.stringify({ entries: [{ inputData: email }] }),
        signal: AbortSignal.timeout(35000),
    });

    if (submitRes.status === 403) throw new Error('Verifalia: forbidden — check credentials');
    if (!submitRes.ok && submitRes.status !== 202) {
        throw new Error(`Verifalia submit HTTP ${submitRes.status}`);
    }

    let jobData = await submitRes.json();

    // 202 = still processing; poll with short waits
    if (submitRes.status === 202) {
        const jobId: string | undefined = jobData?.overview?.id;
        if (!jobId) throw new Error('Verifalia: no job ID in 202 response');

        for (let i = 0; i < 6; i++) {
            await new Promise(r => setTimeout(r, 3000));
            const pollRes = await fetchFn(
                `${baseUrl}/email-validations/${jobId}?waitTime=10000`,
                { headers: { Authorization: authHeader }, signal: AbortSignal.timeout(15000) },
            );
            if (pollRes.ok) {
                jobData = await pollRes.json();
                if (jobData?.overview?.status === 'Completed') break;
            }
        }
    }

    const entry = jobData?.entries?.data?.[0];
    if (!entry) throw new Error('Verifalia: no entry in response');

    const classification: string = entry.classification ?? '';
    const entryStatus: string = entry.status ?? '';

    if (classification === 'Undeliverable') {
        return {
            email, status: 'invalid', service: 'verifalia',
            reason: entryStatus || 'undeliverable', error: null,
        };
    }
    if (entryStatus === 'ServerIsCatchAll') {
        return {
            email, status: 'catch_all', service: 'verifalia',
            reason: 'catch_all_domain', error: null,
        };
    }
    if (classification === 'Deliverable') {
        return {
            email, status: 'valid', service: 'verifalia',
            reason: entryStatus || 'deliverable', error: null,
        };
    }
    // Risky or Unknown → cascade
    throw new Error(`Verifalia: uncertain result — classification=${classification}, status=${entryStatus}`);
}

// ── Service 5: ZeroBounce ─────────────────────────────────────────────────────
//
// GET https://api.zerobounce.net/v2/validate?api_key=KEY&email=EMAIL&ip_address=
// Response: { address, status: "valid"|"invalid"|"catch-all"|"unknown"|"spamtrap"|..., ... }
// Stop on: status=invalid   Cascade on: unknown/spamtrap/etc. or HTTP error

async function checkWithZeroBounce(
    email: string,
    apiKey: string,
    fetchFn: FetchFn,
): Promise<ValidateEmailResponse> {
    const url = `https://api.zerobounce.net/v2/validate?api_key=${apiKey}&email=${encodeURIComponent(email)}&ip_address=`;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(15000) });

    if (!res.ok) {
        throw new Error(`ZeroBounce HTTP ${res.status} ${res.statusText}`);
    }

    const data = await res.json();

    // ZeroBounce returns errors as { error: "..." }
    if (data.error) {
        throw new Error(`ZeroBounce API error: ${data.error}`);
    }

    const status: string = data.status ?? '';

    if (status === 'valid') {
        return {
            email, status: 'valid', service: 'zerobounce',
            reason: data.sub_status || 'valid', error: null,
        };
    }
    if (status === 'catch-all') {
        return {
            email, status: 'catch_all', service: 'zerobounce',
            reason: 'catch_all_domain', error: null,
        };
    }
    if (status === 'invalid') {
        return {
            email, status: 'invalid', service: 'zerobounce',
            reason: data.sub_status || 'invalid', error: null,
        };
    }
    // unknown, spamtrap, abuse, do_not_mail → cascade
    throw new Error(`ZeroBounce: uncertain result — status=${status}`);
}

// ── Service 6: Emailable ──────────────────────────────────────────────────────
//
// GET https://api.emailable.com/v1/verify?api_key=KEY&email=EMAIL
// Response: { state: "deliverable"|"undeliverable"|"risky"|"unknown", reason, accept_all, score }
// Special: HTTP 249 = still processing, retry
// Stop on: state=undeliverable   Cascade on: unknown or HTTP error
// Note: risky + accept_all=true → catch_all; risky + accept_all=false → valid (safe enough for outreach)

async function checkWithEmailable(
    email: string,
    apiKey: string,
    fetchFn: FetchFn,
): Promise<ValidateEmailResponse> {
    const url = `https://api.emailable.com/v1/verify?api_key=${apiKey}&email=${encodeURIComponent(email)}`;

    for (let attempt = 0; attempt < 4; attempt++) {
        const res = await fetchFn(url, { signal: AbortSignal.timeout(30000) });

        // 249 = verification taking longer than normal — retry up to 4 times
        if (res.status === 249) {
            await new Promise(r => setTimeout(r, 2500));
            continue;
        }

        if (!res.ok) {
            throw new Error(`Emailable HTTP ${res.status} ${res.statusText}`);
        }

        const data = await res.json();
        const state: string = data.state ?? '';

        if (state === 'deliverable') {
            return {
                email, status: 'valid', service: 'emailable',
                reason: data.reason ?? 'accepted_email', error: null,
            };
        }
        if (state === 'risky' && data.accept_all) {
            return {
                email, status: 'catch_all', service: 'emailable',
                reason: 'catch_all_domain', error: null,
            };
        }
        if (state === 'risky') {
            // Risky but not catch-all — usable for cold outreach
            return {
                email, status: 'valid', service: 'emailable',
                reason: 'risky_deliverable', error: null,
            };
        }
        if (state === 'undeliverable') {
            return {
                email, status: 'invalid', service: 'emailable',
                reason: data.reason ?? 'undeliverable', error: null,
            };
        }
        // unknown → cascade
        throw new Error(`Emailable: uncertain result — state=${state}`);
    }

    throw new Error('Emailable: max retries exceeded (persistent 249 status)');
}

// ── Service 7: Hunter ─────────────────────────────────────────────────────────
//
// GET https://api.hunter.io/v2/email-verifier?api_key=KEY&email=EMAIL
// Response: { data: { status: "valid"|"invalid"|"accept_all"|"webmail"|"disposable"|"unknown", ... } }
// Note: May return 202 if async — treat as service error
// Stop on: status=invalid   Cascade on: unknown/webmail/disposable or HTTP error

async function checkWithHunter(
    email: string,
    apiKey: string,
    fetchFn: FetchFn,
): Promise<ValidateEmailResponse> {
    const url = `https://api.hunter.io/v2/email-verifier?api_key=${apiKey}&email=${encodeURIComponent(email)}`;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(20000) });

    if (res.status === 202) {
        throw new Error('Hunter: verification still processing (async 202) — treating as service error');
    }
    if (!res.ok) {
        throw new Error(`Hunter HTTP ${res.status} ${res.statusText}`);
    }

    const data = await res.json();
    const status: string = data?.data?.status ?? '';

    if (!status) throw new Error('Hunter: no status field in response');

    if (status === 'valid') {
        return {
            email, status: 'valid', service: 'hunter',
            reason: 'smtp_verified', error: null,
        };
    }
    if (status === 'accept_all') {
        return {
            email, status: 'catch_all', service: 'hunter',
            reason: 'catch_all_domain', error: null,
        };
    }
    if (status === 'invalid') {
        return {
            email, status: 'invalid', service: 'hunter',
            reason: 'rejected_email', error: null,
        };
    }
    // webmail, disposable, unknown → cascade
    throw new Error(`Hunter: uncertain result — status=${status}`);
}

// ── Service 8: Reoon Email Verifier ──────────────────────────────────────────
//
// GET https://emailverifier.reoon.com/api/v1/verify?email=EMAIL&mode=power&key=KEY
// Mode: "power" performs a deep SMTP inbox check (preferred for last-resort slot)
// Response: { status: "safe"|"valid"|"invalid"|"catch_all"|"disposable"|"role"|"inbox_full", ... }
// Status mapping:
//   safe | valid         → valid (confirmed deliverable)
//   catch_all            → catch_all
//   role                 → valid (deliverable role address)
//   invalid | inbox_full → invalid
//   disposable           → invalid (reason: disposable_email)
// Cascade on: any other status or HTTP error

async function checkWithReoon(
    email: string,
    apiKey: string,
    fetchFn: FetchFn,
): Promise<ValidateEmailResponse> {
    const url = `https://emailverifier.reoon.com/api/v1/verify?email=${encodeURIComponent(email)}&mode=power&key=${apiKey}`;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(30000) });

    if (res.status === 429) {
        throw new Error('Reoon: rate limit exceeded (429)');
    }
    if (!res.ok) {
        throw new Error(`Reoon HTTP ${res.status} ${res.statusText}`);
    }

    const data = await res.json();

    // API-level error check (Reoon may return HTTP 200 with an error field)
    if (data.error) {
        throw new Error(`Reoon API error: ${data.error}`);
    }

    const status: string = data.status ?? '';

    if (status === 'safe' || status === 'valid') {
        return {
            email, status: 'valid', service: 'reoon',
            reason: data.smtp_check ?? 'accepted_email', error: null,
        };
    }
    if (status === 'catch_all') {
        return {
            email, status: 'catch_all', service: 'reoon',
            reason: 'catch_all_domain', error: null,
        };
    }
    if (status === 'role') {
        // Role-based address (e.g. support@, info@) — deliverable
        return {
            email, status: 'valid', service: 'reoon',
            reason: 'role_address', error: null,
        };
    }
    if (status === 'disposable') {
        return {
            email, status: 'invalid', service: 'reoon',
            reason: 'disposable_email', error: null,
        };
    }
    if (status === 'invalid' || status === 'inbox_full') {
        return {
            email, status: 'invalid', service: 'reoon',
            reason: status === 'inbox_full' ? 'inbox_full' : 'rejected_email', error: null,
        };
    }
    // Unknown or unexpected status → cascade
    throw new Error(`Reoon: uncertain result — status=${status}`);
}

export interface VerificationProviderDeps {
    fetch?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
    icypeasClient?: IcypeasClient;
    tombaClient?: TombaClient;
}

function requireEnvValue(env: Env, key: string): string {
    const value = readNonEmptyEnv(env, key);
    if (!value) throw new Error(`${key} is not configured`);
    return value;
}

export function createVerificationProviders(
    deps: VerificationProviderDeps = {},
): RouteProvider<string, ValidateEmailResponse>[] {
    const fetchFn: FetchFn = deps.fetch ?? ((input, init) => globalThis.fetch(input, init));
    const icypeasProvider = createIcypeasVerifyEmailProvider({
        client: deps.icypeasClient,
        clientDeps: {
            ...(deps.fetch ? { fetch: deps.fetch } : {}),
            ...(deps.sleep ? { sleep: deps.sleep } : {}),
        },
    });
    const tombaProvider = createTombaVerifyEmailProvider({
        client: deps.tombaClient,
        clientDeps: {
            ...(deps.fetch ? { fetch: deps.fetch } : {}),
        },
    });

    return [
        {
            name: 'quickemailverification',
            isConfigured: (env) => readNonEmptyEnv(env, 'QUICK_EMAIL_VERIFICATION_KEY') !== undefined,
            run: async (email, env) => checkWithQuickEmailVerification(
                email,
                requireEnvValue(env, 'QUICK_EMAIL_VERIFICATION_KEY'),
                fetchFn,
            ),
        },
        {
            name: 'verifalia',
            isConfigured: (env) => (
                readNonEmptyEnv(env, 'VERIFALIA_USERNAME') !== undefined
                && readNonEmptyEnv(env, 'VERIFALIA_PASSWORD') !== undefined
            ),
            run: async (email, env) => checkWithVerifalia(
                email,
                requireEnvValue(env, 'VERIFALIA_USERNAME'),
                requireEnvValue(env, 'VERIFALIA_PASSWORD'),
                fetchFn,
            ),
        },
        {
            name: 'millionverifier',
            isConfigured: (env) => readNonEmptyEnv(env, 'MILLION_VERIFIER_KEY') !== undefined,
            run: async (email, env) => checkWithMillionVerifier(
                email,
                requireEnvValue(env, 'MILLION_VERIFIER_KEY'),
                fetchFn,
            ),
        },
        {
            name: 'zerobounce',
            isConfigured: (env) => readNonEmptyEnv(env, 'ZEROBOUNCE_KEY') !== undefined,
            run: async (email, env) => checkWithZeroBounce(
                email,
                requireEnvValue(env, 'ZEROBOUNCE_KEY'),
                fetchFn,
            ),
        },
        {
            name: 'emailable',
            isConfigured: (env) => readNonEmptyEnv(env, 'EMAILABLE_KEY') !== undefined,
            run: async (email, env) => checkWithEmailable(
                email,
                requireEnvValue(env, 'EMAILABLE_KEY'),
                fetchFn,
            ),
        },
        {
            name: 'hunter',
            isConfigured: (env) => readNonEmptyEnv(env, 'HUNTER_KEY') !== undefined,
            run: async (email, env) => checkWithHunter(
                email,
                requireEnvValue(env, 'HUNTER_KEY'),
                fetchFn,
            ),
        },
        {
            name: 'billionverify',
            isConfigured: (env) => readNonEmptyEnv(env, 'BILLION_VERIFIER_KEY') !== undefined,
            run: async (email, env) => checkWithBillionVerify(
                email,
                requireEnvValue(env, 'BILLION_VERIFIER_KEY'),
                fetchFn,
            ),
        },
        {
            name: 'reoon',
            isConfigured: (env) => readNonEmptyEnv(env, 'REOON_API_KEY') !== undefined,
            run: async (email, env) => checkWithReoon(
                email,
                requireEnvValue(env, 'REOON_API_KEY'),
                fetchFn,
            ),
        },
        icypeasProvider,
        tombaProvider,
    ];
}
