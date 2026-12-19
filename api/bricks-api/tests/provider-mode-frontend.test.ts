import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    encodeProviderFormula,
    decodeProviderFormula,
    isProviderFormula,
    interpolateTemplate,
    buildProviderRequest,
    formatProviderResponse,
    executeProviderOption,
    validateProviderConfig,
    type ProviderConfig,
    type FindPeopleConfig,
    type FindEmailConfig,
    type FindPhoneConfig,
    type VerifyEmailConfig,
} from '../../../src/lib/providers/providerMode';
import {
    DEFAULT_CAPABILITIES,
    normalizeProviderCapabilities,
    fetchProviderCapabilities,
} from '../../../src/lib/providers/providerCapabilities';
import {
    buildProviderTools,
    getAvailableProviderToolNames,
    PROVIDER_TOOL_GUIDANCE,
} from '../../../src/lib/providers/providerTools';
import { buildSearchTools } from '../../../src/lib/agents/searchTools';
import { buildEmailFinderTools } from '../../../src/lib/agents/emailFinderTools';
import { resolveSearchAgentTools, resolveEmailFinderTools } from '../../../src/lib/agents/providerTooling';
import { buildEmailFinderSystemPrompt } from '../../../src/lib/agents/emailFinderPrompt';
import {
    PROVIDER_OPTION_DESCRIPTORS,
    createEmptyProviderFieldValues,
    getProviderOptionDescriptor,
    getProviderOptionFields,
} from '../../../src/lib/providers/providerModeFields';
import {
    MAX_ERROR_MESSAGE_LENGTH,
    MAX_FIELD_LENGTH,
    MAX_PAGINATION_TOKEN_LENGTH,
    parseFindEmailResponse,
    parseFindPeoplePagination,
    parseFindPhoneResponse,
    parseNormalizedLead,
    parseValidateEmailResponse,
    postProviderRouteJson,
    sanitizeErrorMessage,
} from '../../../src/lib/providers/providerRouteClient';

// ── Formula encode / decode / detect ──────────────────────────────────────────

const findPeopleConfig: FindPeopleConfig = {
    option: 'find-people',
    jobTitle: '{Job Title}',
    company: 'Acme',
    companyDomain: '{Company Domain}',
    companyLinkedinId: '{Company LinkedIn}',
    location: '',
    keyword: 'SaaS',
    advancedQuery: '',
};

const findEmailConfig: FindEmailConfig = {
    option: 'find-email',
    firstname: '{First Name}',
    lastname: '{Last Name}',
    domainOrCompany: '{Company}',
};

const findPhoneConfig: FindPhoneConfig = {
    option: 'find-phone',
    lookup: '{Email or URL}',
};

const verifyEmailConfig: VerifyEmailConfig = {
    option: 'verify-email',
    email: '{Email}',
};

test('encode/decode/detect round-trips all four provider options', () => {
    const configs: ProviderConfig[] = [
        findPeopleConfig,
        findEmailConfig,
        findPhoneConfig,
        verifyEmailConfig,
    ];

    for (const config of configs) {
        const encoded = encodeProviderFormula(config);
        assert.equal(encoded.startsWith(`@provider: ${config.option}\n`), true);
        assert.equal(encoded, encodeProviderFormula(config), 'encoding is deterministic');
        assert.equal(isProviderFormula(encoded), true);
        assert.deepEqual(decodeProviderFormula(encoded), config);
    }
});

test('decodeProviderFormula ignores legacy pageSize and defaults new Find People fields', () => {
    const legacy = `@provider: find-people\n${JSON.stringify({
        jobTitle: 'CTO',
        company: 'Acme',
        location: 'NYC',
        keyword: 'SaaS',
        advancedQuery: '',
        pageSize: 25,
    }, null, 2)}`;

    const decoded = decodeProviderFormula(legacy);
    assert.deepEqual(decoded, {
        option: 'find-people',
        jobTitle: 'CTO',
        company: 'Acme',
        companyDomain: '',
        companyLinkedinId: '',
        location: 'NYC',
        keyword: 'SaaS',
        advancedQuery: '',
    });
    assert.equal(decoded !== null && 'pageSize' in decoded, false);
});

test('detect/decode reject non-provider and malformed formulas', () => {
    assert.equal(isProviderFormula(''), false);
    assert.equal(isProviderFormula('@agent: openai::gpt-4o::5\nhi'), false);
    assert.equal(decodeProviderFormula('not a provider formula'), null);
    assert.equal(decodeProviderFormula('@provider: find-email\n{not json'), null);
    assert.equal(decodeProviderFormula('@provider: unknown-option\n{}'), null);
});

// ── Template interpolation ────────────────────────────────────────────────────

test('interpolateTemplate replaces columns, trims values, and treats missing as empty', () => {
    assert.equal(interpolateTemplate('{First} {Last}', { First: ' Ada ', Last: ' Lovelace ' }), 'Ada Lovelace');
    assert.equal(interpolateTemplate('{Missing}', {}), '');
    assert.equal(interpolateTemplate('a{First}{Missing}b', { First: ' x ' }), 'axb');
    assert.equal(interpolateTemplate('  {First}  ', { First: 'Ada' }), 'Ada');
});

test('validateProviderConfig catches app-level errors before saving templates', () => {
    assert.equal(validateProviderConfig(findPeopleConfig), null);
    const emptyPersonFields = {
        ...findPeopleConfig,
        jobTitle: '',
        company: '',
        companyDomain: '',
        companyLinkedinId: '',
        location: '',
        keyword: '',
        advancedQuery: '',
    };
    assert.match(validateProviderConfig(emptyPersonFields) ?? '', /at least one filter/i);
    assert.equal(validateProviderConfig({ ...emptyPersonFields, companyDomain: 'acme.com' }), null);
    assert.equal(validateProviderConfig({ ...emptyPersonFields, companyLinkedinId: 'acme' }), null);
    assert.match(validateProviderConfig({ ...findPeopleConfig, advancedQuery: '{bad' }) ?? '', /valid JSON/i);
    assert.equal(validateProviderConfig(findEmailConfig), null);
    assert.match(validateProviderConfig({ ...findEmailConfig, domainOrCompany: '  ' }) ?? '', /domain/i);
    assert.match(validateProviderConfig({ ...findEmailConfig, firstname: '', lastname: '' }) ?? '', /name/i);
    assert.equal(validateProviderConfig(findPhoneConfig), null);
    assert.match(validateProviderConfig({ ...findPhoneConfig, lookup: ' ' }) ?? '', /phone|email|profile/i);
    assert.equal(validateProviderConfig(verifyEmailConfig), null);
    assert.match(validateProviderConfig({ ...verifyEmailConfig, email: '' }) ?? '', /email/i);
});

// ── buildProviderRequest ──────────────────────────────────────────────────────

test('find-people builds include filters for all simple fields and always requests one result', () => {
    const req = buildProviderRequest(
        {
            ...findPeopleConfig,
            jobTitle: 'CEO',
            company: 'Acme',
            companyDomain: 'acme.com',
            companyLinkedinId: 'acme-urn',
            location: 'NYC',
            keyword: 'SaaS',
        },
        {},
    );
    assert.equal(req.route, '/api/find-people');
    assert.deepEqual(req.body, {
        query: {
            currentJobTitle: { include: ['CEO'] },
            currentCompanyName: { include: ['Acme'] },
            currentCompanyWebsite: { include: ['acme.com'] },
            currentCompanyId: { include: ['acme-urn'] },
            location: { include: ['NYC'] },
            keyword: { include: ['SaaS'] },
        },
        pagination: { size: 1 },
    });

    const legacyPageSize = buildProviderRequest(
        {
            ...findPeopleConfig,
            jobTitle: '',
            company: 'Acme',
            companyDomain: '',
            companyLinkedinId: '',
            location: '',
            keyword: '',
            pageSize: 25,
        } as unknown as FindPeopleConfig,
        {},
    );
    assert.deepEqual(legacyPageSize.body.query, { currentCompanyName: { include: ['Acme'] } });
    assert.deepEqual(legacyPageSize.body.pagination, { size: 1 });
});

test('find-people interpolates company domain and LinkedIn id placeholders', () => {
    const req = buildProviderRequest(
        {
            ...findPeopleConfig,
            jobTitle: '',
            company: '',
            companyDomain: '{Domain}',
            companyLinkedinId: ' {LinkedIn} ',
            location: '',
            keyword: '',
            advancedQuery: '',
        },
        { Domain: ' acme.com ', LinkedIn: 'linkedin.com/company/acme' },
    );
    assert.deepEqual(req.body.query, {
        currentCompanyWebsite: { include: ['acme.com'] },
        currentCompanyId: { include: ['linkedin.com/company/acme'] },
    });
});

test('find-people merges simple and advanced filters, dedupes includes, and interpolates advanced strings', () => {
    const req = buildProviderRequest(
        {
            ...findPeopleConfig,
            company: 'Acme',
            jobTitle: '',
            location: '',
            keyword: '',
            advancedQuery: JSON.stringify({
                currentCompanyName: { include: ['Beta', 'Acme'] },
                currentCompany: { headcount: { '<=': 50 } },
                location: { include: ['{City}'] },
            }),
        },
        { City: ' Berlin ' },
    );

    assert.deepEqual(req.body.query, {
        currentCompanyName: { include: ['Beta', 'Acme'] },
        currentCompany: { headcount: { '<=': 50 } },
        location: { include: ['Berlin'] },
    });
});

test('find-people keeps advanced filter when shapes do not both have include arrays', () => {
    const req = buildProviderRequest(
        {
            ...findPeopleConfig,
            company: 'Acme',
            jobTitle: '',
            location: '',
            keyword: '',
            advancedQuery: JSON.stringify({ currentCompanyName: { exclude: ['Bad'] } }),
        },
        {},
    );
    assert.deepEqual(req.body.query, {
        currentCompanyName: { exclude: ['Bad'] },
    });
});

test('find-people rejects invalid JSON and empty filters', () => {
    const emptyPeople = {
        ...findPeopleConfig,
        jobTitle: '',
        company: '',
        companyDomain: '',
        companyLinkedinId: '',
        location: '',
        keyword: '',
        advancedQuery: '',
    };
    assert.throws(
        () => buildProviderRequest({ ...findPeopleConfig, advancedQuery: '{broken' }, {}),
        /Advanced query must be valid JSON/,
    );
    assert.throws(
        () => buildProviderRequest(emptyPeople, {}),
        /Find people requires at least one filter/,
    );
    assert.throws(
        () => buildProviderRequest({ ...emptyPeople, advancedQuery: '{}' }, {}),
        /Find people requires at least one filter/,
    );
});

test('find-email trims and interpolates all three fields', () => {
    const req = buildProviderRequest(findEmailConfig, {
        'First Name': ' Ada ',
        'Last Name': 'Lovelace',
        Company: ' acme.com ',
    });
    assert.equal(req.route, '/api/find-email');
    assert.deepEqual(req.body, {
        firstname: 'Ada',
        lastname: 'Lovelace',
        domainOrCompany: 'acme.com',
    });
});

test('find-phone auto-detects email vs profile URL and errors on empty lookup', () => {
    const viaEmail = buildProviderRequest(findPhoneConfig, { 'Email or URL': ' a@b.com ' });
    assert.equal(viaEmail.route, '/api/find-phone');
    assert.deepEqual(viaEmail.body, { email: 'a@b.com' });

    const viaUrl = buildProviderRequest(findPhoneConfig, { 'Email or URL': 'https://linkedin.com/in/ada' });
    assert.deepEqual(viaUrl.body, { profileUrl: 'https://linkedin.com/in/ada' });

    assert.throws(() => buildProviderRequest(findPhoneConfig, {}), /requires/i);
});

test('verify-email requires a non-empty email', () => {
    const req = buildProviderRequest(verifyEmailConfig, { Email: ' ada@acme.com ' });
    assert.equal(req.route, '/api/validate-email');
    assert.deepEqual(req.body, { email: 'ada@acme.com' });

    assert.throws(() => buildProviderRequest(verifyEmailConfig, {}), /requires/i);
});

// ── formatProviderResponse ────────────────────────────────────────────────────

test('verify-email formats status values directly', () => {
    for (const status of ['valid', 'invalid', 'catch_all', 'service_error']) {
        assert.equal(formatProviderResponse('verify-email', { status }), status);
    }
});

test('find-email formats found candidates with normalized status, not_found, and clean service_error', () => {
    assert.equal(
        formatProviderResponse('find-email', {
            status: 'found',
            emails: [
                { email: 'hugo@prospeo.io', status: 'verified', certainty: 'ultra_sure' },
                { email: 'ada@acme.com', status: 'catch_all', certainty: 'high' },
                { email: 'a.lovelace@acme.com', status: '', certainty: 'medium' },
            ],
        }),
        'hugo@prospeo.io + verified, ada@acme.com + catch_all, a.lovelace@acme.com + unknown',
    );
    assert.equal(
        formatProviderResponse('find-email', {
            status: 'found',
            emails: [
                'plain@acme.com',
                { email: 'risky@acme.com', status: 'risky' },
                { email: 'missing-status@acme.com' },
            ],
        }),
        'plain@acme.com + unknown, risky@acme.com + risky, missing-status@acme.com + unknown',
    );
    assert.equal(formatProviderResponse('find-email', { status: 'not_found', emails: [] }), 'not found');

    assert.throws(
        () => formatProviderResponse('find-email', {
            status: 'service_error',
            error: 'Provider exploded\nwith a stack trace',
            reason: 'upstream fail',
        }),
        (err: unknown) => {
            assert.equal(err instanceof Error, true);
            const message = (err as Error).message;
            assert.match(message, /Provider exploded with a stack trace/);
            assert.equal(message.includes('\n'), false);
            return true;
        },
    );
});

test('find-email formats found status with no usable candidates as not found', () => {
    assert.equal(formatProviderResponse('find-email', { status: 'found', emails: [] }), 'not found');
    assert.equal(formatProviderResponse('find-email', { status: 'found' }), 'not found');
    assert.equal(
        formatProviderResponse('find-email', { status: 'found', emails: [{}, { email: '   ' }] }),
        'not found',
    );
});

test('find-phone formats found phones, not_found, and service_error', () => {
    assert.equal(
        formatProviderResponse('find-phone', { status: 'found', phones: ['+15551234', '+15555678'] }),
        '+15551234, +15555678',
    );
    assert.equal(formatProviderResponse('find-phone', { status: 'not_found', phones: [] }), 'not found');
    assert.throws(
        () => formatProviderResponse('find-phone', { status: 'service_error', error: 'Down' }),
        /Down/,
    );
});

test('find-phone formats found status with no non-empty phones as not found', () => {
    assert.equal(formatProviderResponse('find-phone', { status: 'found', phones: [] }), 'not found');
    assert.equal(formatProviderResponse('find-phone', { status: 'found' }), 'not found');
    assert.equal(
        formatProviderResponse('find-phone', { status: 'found', phones: ['', '   '] }),
        'not found',
    );
});

test('find-people formats the first normalized lead as plain text, not JSON', () => {
    const leads = [
        {
            fullName: 'Ada Lovelace',
            firstName: 'Ada',
            lastName: 'Lovelace',
            headline: 'Countess of Computing',
            profileUrl: 'https://linkedin.com/in/ada',
            jobTitle: 'Engineer',
            companyName: 'Acme',
            companyWebsite: 'https://acme.com',
            companyLinkedin: 'https://linkedin.com/company/acme',
            location: 'London',
        },
        { fullName: 'Grace Hopper' },
    ];
    const formatted = formatProviderResponse('find-people', { leads });
    assert.equal(
        formatted,
        'Ada Lovelace — Countess of Computing\nCompany: Acme (https://acme.com)\nLocation: London\nLinkedIn: https://linkedin.com/in/ada',
    );
    assert.equal(formatted.trim().startsWith('{'), false);

    const fallback = formatProviderResponse('find-people', {
        leads: [{ fullName: 'Grace Hopper', jobTitle: 'Rear Admiral', companyName: 'US Navy' }],
    });
    assert.equal(fallback, 'Grace Hopper — Rear Admiral\nCompany: US Navy');
    assert.equal(formatProviderResponse('find-people', { leads: [], error: null }), 'not found');
    assert.throws(
        () => formatProviderResponse('find-people', { leads: [], error: 'Rate limited\nretry later' }),
        (err: unknown) => {
            assert.equal(err instanceof Error, true);
            const message = (err as Error).message;
            assert.equal(message.includes('\n'), false);
            assert.match(message, /Rate limited retry later/);
            return true;
        },
    );
});

test('thrown service errors are bounded', () => {
    assert.throws(
        () => formatProviderResponse('find-email', { status: 'service_error', error: 'x'.repeat(2000) }),
        (err: unknown) => {
            assert.equal(err instanceof Error, true);
            const message = (err as Error).message;
            assert.ok(message.length <= 260, `expected bounded message, got ${message.length}`);
            return true;
        },
    );
});

// ── executeProviderOption ─────────────────────────────────────────────────────

test('executeProviderOption posts JSON to the resolved route and formats the response', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init: init ?? {} });
        return {
            ok: true,
            status: 200,
            json: async () => ({ email: 'ada@acme.com', status: 'valid', service: 'mock', reason: 'ok', error: null }),
        } as unknown as Response;
    }) as typeof fetch;

    const result = await executeProviderOption(
        verifyEmailConfig,
        { Email: 'ada@acme.com' },
        { fetchImpl, baseUrl: 'http://backend.test/' },
    );

    assert.equal(result, 'valid');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://backend.test/api/validate-email');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal((calls[0].init.headers as Record<string, string>)['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), { email: 'ada@acme.com' });
});

test('executeProviderOption throws a clean error on HTTP failure', async () => {
    const fetchImpl = (async () => ({
        ok: false,
        status: 503,
        statusText: 'Service Unavailable',
        json: async () => ({ error: 'No providers configured' }),
    }) as unknown as Response) as typeof fetch;

    await assert.rejects(
        () => executeProviderOption(findEmailConfig, { 'First Name': 'Ada', 'Last Name': 'L', Company: 'acme.com' }, { fetchImpl, baseUrl: 'http://backend.test' }),
        (err: unknown) => {
            assert.equal(err instanceof Error, true);
            const message = (err as Error).message;
            assert.match(message, /503/);
            assert.match(message, /No providers configured/);
            assert.equal(message.includes('\n'), false);
            return true;
        },
    );
});

test('executeProviderOption handles non-JSON HTTP error bodies', async () => {
    const fetchImpl = (async () => ({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        json: async () => { throw new Error('not json'); },
    }) as unknown as Response) as typeof fetch;

    await assert.rejects(
        () => executeProviderOption(verifyEmailConfig, { Email: 'a@b.com' }, { fetchImpl, baseUrl: 'http://backend.test' }),
        /500/,
    );
});

// ── Provider capabilities ─────────────────────────────────────────────────────

test('normalizeProviderCapabilities accepts only strict true booleans', () => {
    assert.deepEqual(
        normalizeProviderCapabilities({ findPeople: true, findEmail: 'true', findPhone: 1, verifyEmail: false }),
        { findPeople: true, findEmail: false, findPhone: false, verifyEmail: false },
    );
    assert.deepEqual(normalizeProviderCapabilities(null), DEFAULT_CAPABILITIES);
    assert.deepEqual(normalizeProviderCapabilities('nope'), DEFAULT_CAPABILITIES);
    assert.deepEqual(DEFAULT_CAPABILITIES, {
        findPeople: false,
        findEmail: false,
        findPhone: false,
        verifyEmail: false,
    });
});

test('fetchProviderCapabilities fetches and normalizes capability flags', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
        urls.push(String(url));
        return {
            ok: true,
            status: 200,
            json: async () => ({ findPeople: true, findEmail: false, findPhone: true, verifyEmail: 'yes' }),
        } as unknown as Response;
    }) as typeof fetch;

    const caps = await fetchProviderCapabilities('http://backend.test/', { fetchImpl });
    assert.deepEqual(urls, ['http://backend.test/api/provider-tools']);
    assert.deepEqual(caps, { findPeople: true, findEmail: false, findPhone: true, verifyEmail: false });
});

test('fetchProviderCapabilities falls back to all false on any failure', async () => {
    const nonOk = (async () => ({
        ok: false,
        status: 500,
        json: async () => ({ findPeople: true }),
    }) as unknown as Response) as typeof fetch;
    assert.deepEqual(await fetchProviderCapabilities('http://backend.test', { fetchImpl: nonOk }), DEFAULT_CAPABILITIES);

    const rejecting = (async () => { throw new Error('network down'); }) as unknown as typeof fetch;
    assert.deepEqual(await fetchProviderCapabilities('http://backend.test', { fetchImpl: rejecting }), DEFAULT_CAPABILITIES);

    const badJson = (async () => ({
        ok: true,
        status: 200,
        json: async () => { throw new Error('malformed'); },
    }) as unknown as Response) as typeof fetch;
    assert.deepEqual(await fetchProviderCapabilities('http://backend.test', { fetchImpl: badJson }), DEFAULT_CAPABILITIES);
});

// ── Agent tool gating ─────────────────────────────────────────────────────────

test('buildProviderTools returns only enabled capability tools', () => {
    assert.deepEqual(Object.keys(buildProviderTools(DEFAULT_CAPABILITIES)), []);
    assert.deepEqual(
        Object.keys(buildProviderTools({
            findPeople: true,
            findEmail: true,
            findPhone: true,
            verifyEmail: true,
        })).sort(),
        ['find_email', 'find_people', 'find_phone', 'validate_email'],
    );
    assert.deepEqual(
        Object.keys(buildProviderTools({ ...DEFAULT_CAPABILITIES, verifyEmail: true })),
        ['validate_email'],
    );
});

type FindEmailExecuteResult = {
    status: string;
    emails: Array<{
        email: string;
        status: string;
        certainty?: string;
        mxProvider?: string;
    }>;
    error?: string | null;
};

type FindEmailToolHandle = {
    execute: (
        input: Record<string, unknown>,
        options: { toolCallId: string; messages: unknown[] },
    ) => Promise<FindEmailExecuteResult>;
};

test('provider tools return normalized payloads and never throw on HTTP errors', async () => {
    const originalFetch = globalThis.fetch;
    try {
        globalThis.fetch = (async () => ({
            ok: true,
            status: 200,
            json: async () => ({
                emails: [
                    { email: 'ada@acme.com', status: 'verified', certainty: 'high', mxProvider: 'google' },
                    { email: 'grace@acme.com', certainty: 'medium' },
                ],
                status: 'found',
                service: 'mock',
                reason: 'ok',
                error: null,
            }),
        }) as unknown as Response) as typeof fetch;

        const tools = buildProviderTools({ ...DEFAULT_CAPABILITIES, findEmail: true });
        const result = await (tools.find_email as unknown as FindEmailToolHandle).execute(
            { firstname: 'Ada', lastname: 'Lovelace', domainOrCompany: 'acme.com' },
            { toolCallId: '1', messages: [] },
        );
        assert.equal(result.status, 'found');
        assert.equal(result.emails[0].email, 'ada@acme.com');
        assert.equal(result.emails[0].status, 'verified');
        assert.equal(result.emails[0].certainty, 'high');
        assert.equal(result.emails[0].mxProvider, 'google');
        assert.equal(result.emails[1].email, 'grace@acme.com');
        assert.equal(result.emails[1].status, 'unknown');

        globalThis.fetch = (async () => ({
            ok: false,
            status: 503,
            statusText: 'Service Unavailable',
            json: async () => ({ error: 'No providers configured' }),
        }) as unknown as Response) as typeof fetch;
        const failed = await (tools.find_email as unknown as FindEmailToolHandle).execute(
            { domainOrCompany: 'acme.com' },
            { toolCallId: '2', messages: [] },
        );
        assert.equal(failed.status, 'service_error');
        assert.match(String(failed.error), /No providers configured/);

        globalThis.fetch = (async () => { throw new Error('offline'); }) as typeof fetch;
        const networkFailed = await (tools.find_email as unknown as FindEmailToolHandle).execute(
            { domainOrCompany: 'acme.com' },
            { toolCallId: '3', messages: [] },
        );
        assert.equal(networkFailed.status, 'service_error');
        assert.match(String(networkFailed.error), /offline/);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('buildSearchTools merges provider tools only when capabilities are enabled', () => {
    assert.deepEqual(
        Object.keys(buildSearchTools()).sort(),
        ['parallel_read_url', 'read_url', 'search_web'],
    );
    assert.deepEqual(
        Object.keys(buildSearchTools(DEFAULT_CAPABILITIES)).sort(),
        ['parallel_read_url', 'read_url', 'search_web'],
    );
    assert.deepEqual(
        Object.keys(buildSearchTools({ ...DEFAULT_CAPABILITIES, findEmail: true, verifyEmail: true })).sort(),
        ['find_email', 'parallel_read_url', 'read_url', 'search_web', 'validate_email'],
    );
});

test('buildEmailFinderTools gates validate_email and provider tools behind capabilities', () => {
    assert.deepEqual(
        Object.keys(buildEmailFinderTools()).sort(),
        ['read_url', 'search_web'],
    );
    assert.deepEqual(
        Object.keys(buildEmailFinderTools({ ...DEFAULT_CAPABILITIES, verifyEmail: true })).sort(),
        ['read_url', 'search_web', 'validate_email'],
    );
    assert.deepEqual(
        Object.keys(buildEmailFinderTools({
            findPeople: true,
            findEmail: true,
            findPhone: true,
            verifyEmail: true,
        })).sort(),
        ['find_email', 'find_people', 'find_phone', 'read_url', 'search_web', 'validate_email'],
    );
});

test('provider tool metadata lists enabled names and guidance for every tool', () => {
    const allEnabled = {
        findPeople: true,
        findEmail: true,
        findPhone: true,
        verifyEmail: true,
    };
    assert.deepEqual(getAvailableProviderToolNames(DEFAULT_CAPABILITIES), []);
    assert.deepEqual(getAvailableProviderToolNames(allEnabled), [
        'validate_email',
        'find_email',
        'find_phone',
        'find_people',
    ]);
    assert.deepEqual(
        getAvailableProviderToolNames({ ...DEFAULT_CAPABILITIES, findEmail: true, findPhone: true }),
        ['find_email', 'find_phone'],
    );
    assert.deepEqual(Object.keys(PROVIDER_TOOL_GUIDANCE).sort(), [
        'find_email',
        'find_people',
        'find_phone',
        'validate_email',
    ]);
    for (const name of getAvailableProviderToolNames(allEnabled)) {
        assert.equal(PROVIDER_TOOL_GUIDANCE[name].startsWith(`${name} — `), true);
    }
});

type ToolInputSchema = {
    safeParse: (input: unknown) => { success: boolean; data?: unknown };
};

function allProviderToolSchemas() {
    const tools = buildProviderTools({
        findPeople: true,
        findEmail: true,
        findPhone: true,
        verifyEmail: true,
    }) as unknown as Record<string, { inputSchema: ToolInputSchema }>;
    return {
        findEmail: tools.find_email.inputSchema,
        findPhone: tools.find_phone.inputSchema,
        findPeople: tools.find_people.inputSchema,
    };
}

test('find_email tool schema requires domainOrCompany and at least one name without altering valid input', () => {
    const { findEmail } = allProviderToolSchemas();
    const valid = { firstname: 'Ada', lastname: 'Lovelace', domainOrCompany: 'acme.com' };
    const parsed = findEmail.safeParse(valid);
    assert.equal(parsed.success, true);
    assert.deepEqual(parsed.data, valid);

    const withSpacing = { domainOrCompany: ' acme.com ', lastname: 'Lovelace' };
    const parsedSpacing = findEmail.safeParse(withSpacing);
    assert.equal(parsedSpacing.success, true);
    assert.deepEqual(parsedSpacing.data, withSpacing);

    assert.equal(findEmail.safeParse({ firstname: 'Ada', domainOrCompany: '' }).success, false);
    assert.equal(findEmail.safeParse({ firstname: 'Ada', domainOrCompany: '   ' }).success, false);
    assert.equal(findEmail.safeParse({ domainOrCompany: 'acme.com' }).success, false);
    assert.equal(
        findEmail.safeParse({ firstname: '  ', lastname: '', domainOrCompany: 'acme.com' }).success,
        false,
    );
});

test('find_phone tool schema requires exactly one non-empty email or profileUrl', () => {
    const { findPhone } = allProviderToolSchemas();
    const byEmail = { email: 'ada@acme.com' };
    const parsedEmail = findPhone.safeParse(byEmail);
    assert.equal(parsedEmail.success, true);
    assert.deepEqual(parsedEmail.data, byEmail);

    const byProfile = { profileUrl: 'https://www.linkedin.com/in/ada' };
    const parsedProfile = findPhone.safeParse(byProfile);
    assert.equal(parsedProfile.success, true);
    assert.deepEqual(parsedProfile.data, byProfile);

    assert.equal(findPhone.safeParse({}).success, false);
    assert.equal(findPhone.safeParse({ email: '' }).success, false);
    assert.equal(findPhone.safeParse({ email: '   ' }).success, false);
    assert.equal(findPhone.safeParse({ profileUrl: '   ' }).success, false);
    assert.equal(findPhone.safeParse({ email: 'not-an-email' }).success, false);
    assert.equal(
        findPhone.safeParse({ email: 'ada@acme.com', profileUrl: 'https://www.linkedin.com/in/ada' }).success,
        false,
    );
});

test('find_people tool schema requires a non-empty query object and keeps pagination', () => {
    const { findPeople } = allProviderToolSchemas();
    const valid = {
        query: { currentCompanyName: { include: ['Acme'] } },
        pagination: { size: 25, token: 'next-page' },
    };
    const parsed = findPeople.safeParse(valid);
    assert.equal(parsed.success, true);
    assert.deepEqual(parsed.data, valid);

    assert.equal(findPeople.safeParse({}).success, false);
    assert.equal(findPeople.safeParse({ query: {} }).success, false);
    assert.equal(findPeople.safeParse({ query: [] }).success, false);
    assert.equal(findPeople.safeParse({ query: { currentCompanyName: { include: ['Acme'] } }, pagination: { size: 0 } }).success, false);
    assert.equal(findPeople.safeParse({ query: { currentCompanyName: { include: ['Acme'] } }, pagination: { size: 26 } }).success, false);
});

test('resolveSearchAgentTools fetches capabilities once and gates provider tools', async () => {
    const originalFetch = globalThis.fetch;
    try {
        let calls: string[] = [];
        globalThis.fetch = (async (url: string | URL | Request) => {
            calls.push(String(url));
            return {
                ok: true,
                status: 200,
                json: async () => ({ ...DEFAULT_CAPABILITIES }),
            } as unknown as Response;
        }) as typeof fetch;

        const disabled = await resolveSearchAgentTools('http://backend.test/');
        assert.deepEqual(calls, ['http://backend.test/api/provider-tools']);
        assert.deepEqual(disabled.capabilities, DEFAULT_CAPABILITIES);
        assert.deepEqual(disabled.providerToolNames, []);
        assert.deepEqual(Object.keys(disabled.tools).sort(), ['parallel_read_url', 'read_url', 'search_web']);

        calls = [];
        globalThis.fetch = (async (url: string | URL | Request) => {
            calls.push(String(url));
            return {
                ok: true,
                status: 200,
                json: async () => ({ findPeople: true, findEmail: true, findPhone: true, verifyEmail: true }),
            } as unknown as Response;
        }) as typeof fetch;

        const enabled = await resolveSearchAgentTools('http://backend.test');
        assert.equal(calls.length, 1);
        assert.deepEqual(enabled.capabilities, {
            findPeople: true,
            findEmail: true,
            findPhone: true,
            verifyEmail: true,
        });
        assert.deepEqual(enabled.providerToolNames, [
            'validate_email',
            'find_email',
            'find_phone',
            'find_people',
        ]);
        assert.deepEqual(Object.keys(enabled.tools).sort(), [
            'find_email',
            'find_people',
            'find_phone',
            'parallel_read_url',
            'read_url',
            'search_web',
            'validate_email',
        ]);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('resolveEmailFinderTools gates validate_email and provider tools by capability', async () => {
    const originalFetch = globalThis.fetch;
    try {
        let calls: string[] = [];
        globalThis.fetch = (async (url: string | URL | Request) => {
            calls.push(String(url));
            return {
                ok: true,
                status: 200,
                json: async () => ({ findPeople: false, findEmail: true, findPhone: false, verifyEmail: false }),
            } as unknown as Response;
        }) as typeof fetch;

        const withoutValidation = await resolveEmailFinderTools('http://backend.test');
        assert.deepEqual(calls, ['http://backend.test/api/provider-tools']);
        assert.deepEqual(withoutValidation.providerToolNames, ['find_email']);
        assert.deepEqual(Object.keys(withoutValidation.tools).sort(), ['find_email', 'read_url', 'search_web']);
        assert.equal(Object.hasOwn(withoutValidation.tools, 'validate_email'), false);

        calls = [];
        globalThis.fetch = (async (url: string | URL | Request) => {
            calls.push(String(url));
            return {
                ok: true,
                status: 200,
                json: async () => ({ findPeople: true, findEmail: true, findPhone: true, verifyEmail: true }),
            } as unknown as Response;
        }) as typeof fetch;

        const withValidation = await resolveEmailFinderTools('http://backend.test');
        assert.equal(calls.length, 1);
        assert.deepEqual(withValidation.providerToolNames, [
            'validate_email',
            'find_email',
            'find_phone',
            'find_people',
        ]);
        assert.deepEqual(Object.keys(withValidation.tools).sort(), [
            'find_email',
            'find_people',
            'find_phone',
            'read_url',
            'search_web',
            'validate_email',
        ]);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('buildEmailFinderSystemPrompt omits validation tool guidance when verifyEmail is disabled', () => {
    const withoutValidation = buildEmailFinderSystemPrompt(15, {
        findPeople: false,
        findEmail: true,
        findPhone: false,
        verifyEmail: false,
    });
    assert.match(withoutValidation, /Email validation is NOT available/);
    assert.match(withoutValidation, /Available tools: search_web, read_url, find_email\./);
    assert.equal(withoutValidation.includes('validate_email'), false);
    assert.equal(withoutValidation.includes('call validate_email'), false);
    assert.match(withoutValidation, /find_email — find a person's professional email/);
    assert.match(withoutValidation, /couldnt find : exhausted all patterns/);

    const withValidation = buildEmailFinderSystemPrompt(15, {
        findPeople: true,
        findEmail: true,
        findPhone: true,
        verifyEmail: true,
    });
    assert.equal(withValidation.includes('Email validation is NOT available'), false);
    assert.match(withValidation, /call validate_email/);
    assert.match(
        withValidation,
        /PROVIDER TOOLS AVAILABLE IN THIS RUN: validate_email, find_email, find_phone, find_people/,
    );
    assert.match(withValidation, /validate_email — verify whether an email address is deliverable\./);
    assert.match(withValidation, /find_people — search people by structured filters/);
    assert.match(withValidation, /STEP BUDGET RULES \(CRITICAL\)/);
    assert.match(withValidation, /couldnt find : exhausted all patterns/);

    assert.match(withoutValidation, /find_email is available/);
    assert.match(withValidation, /find_email is available/);
    const noProviderTools = buildEmailFinderSystemPrompt(15, DEFAULT_CAPABILITIES);
    assert.equal(noProviderTools.includes('find_email is available'), false);
    assert.equal(noProviderTools.includes('validate_email'), false);
});

// ── Field descriptors ────────────────────────────────────────────────────────

test('provider option descriptors are the single source for fields, filters, and request metadata', () => {
    assert.deepEqual(
        PROVIDER_OPTION_DESCRIPTORS.map((descriptor) => descriptor.option),
        ['find-people', 'find-email', 'find-phone', 'verify-email'],
    );
    assert.deepEqual(
        PROVIDER_OPTION_DESCRIPTORS.map((descriptor) => descriptor.label),
        ['Find People', 'Find Email', 'Find Phone Number', 'Verify Email'],
    );

    const people = getProviderOptionDescriptor('find-people');
    assert.deepEqual(
        people.fields
            .filter((field) => field.simpleFilterKey)
            .map((field) => [field.key, field.simpleFilterKey]),
        [
            ['jobTitle', 'currentJobTitle'],
            ['company', 'currentCompanyName'],
            ['companyDomain', 'currentCompanyWebsite'],
            ['companyLinkedinId', 'currentCompanyId'],
            ['location', 'location'],
            ['keyword', 'keyword'],
        ],
    );
    assert.deepEqual(
        getProviderOptionFields('find-email').map((field) => field.key),
        ['firstname', 'lastname', 'domainOrCompany'],
    );

    const allFields = PROVIDER_OPTION_DESCRIPTORS.flatMap((descriptor) => descriptor.fields);
    assert.deepEqual(
        allFields.filter((field) => field.inputKind === 'textarea').map((field) => field.key),
        ['advancedQuery'],
    );
    const placeholders = new Set(allFields.map((field) => field.placeholder));
    for (const placeholder of [
        '{Job Title}',
        '{Company}',
        '{Company Domain}',
        '{Company LinkedIn}',
        '{Location}',
        '{Keyword}',
        '{First Name}',
        '{Last Name}',
        '{Email or LinkedIn URL}',
        '{Email}',
    ]) {
        assert.equal(placeholders.has(placeholder), true, `missing placeholder ${placeholder}`);
    }
    for (const field of allFields) {
        assert.ok(field.label.length > 0, `field ${field.key} needs a label`);
        assert.ok(field.inputKind === 'input' || field.inputKind === 'textarea');
    }

    const empty = createEmptyProviderFieldValues();
    assert.deepEqual(
        Object.keys(empty).sort(),
        [...new Set(allFields.map((field) => field.key))].sort(),
    );
    assert.equal(Object.values(empty).every((value) => value === ''), true);

    // Request building consumes descriptors, ignoring unrelated/legacy keys.
    const config = {
        option: 'find-people',
        ...empty,
        company: 'Acme',
        pageSize: 25,
    } as unknown as FindPeopleConfig;
    assert.deepEqual(buildProviderRequest(config, {}).body, {
        query: { currentCompanyName: { include: ['Acme'] } },
        pagination: { size: 1 },
    });
    assert.equal(decodeProviderFormula(encodeProviderFormula(config)) !== null, true);
});

// ── Shared route client / parsers ────────────────────────────────────────────

test('parseFindPeoplePagination accepts only bounded size/token and rejects malformed pagination', () => {
    assert.deepEqual(parseFindPeoplePagination({ size: 10, token: 'next' }), { size: 10, token: 'next' });
    assert.deepEqual(parseFindPeoplePagination({ size: 25 }), { size: 25 });
    assert.deepEqual(parseFindPeoplePagination({ token: 'next' }), { token: 'next' });
    assert.deepEqual(parseFindPeoplePagination({ size: 10, extra: true }), { size: 10 });
    assert.equal(parseFindPeoplePagination({ size: 0 }), null);
    assert.equal(parseFindPeoplePagination({ size: 26 }), null);
    assert.equal(parseFindPeoplePagination({ size: 1.5 }), null);
    assert.equal(parseFindPeoplePagination({ size: '10' }), null);
    assert.deepEqual(parseFindPeoplePagination({ size: 10, token: 42 }), { size: 10 });
    assert.equal(parseFindPeoplePagination({ token: '   ' }), null);
    assert.equal(parseFindPeoplePagination([]), null);
    assert.equal(parseFindPeoplePagination('size=10'), null);
    assert.equal(parseFindPeoplePagination(null), null);

    const bounded = parseFindPeoplePagination({ token: 't'.repeat(MAX_PAGINATION_TOKEN_LENGTH + 500) });
    assert.equal(bounded?.token?.length, MAX_PAGINATION_TOKEN_LENGTH);
});

test('shared route parsers normalize canonical fields, drop legacy lead aliases, and bound long strings', () => {
    const longLocation = 'x'.repeat(MAX_FIELD_LENGTH + 100);
    const lead = parseNormalizedLead({
        fullName: 'Ada Lovelace',
        firstName: 'Ada',
        jobTitle: 'Engineer',
        companyName: 'Acme',
        location: longLocation,
        firstname: 'Legacy',
        lastname: 'Legacy',
        lastJobTitle: 'Old',
        lastCompanyName: 'OldCo',
        lastCompanyWebsite: 'https://old.example',
        address: 'Old address',
    });
    assert.equal(lead.fullName, 'Ada Lovelace');
    assert.equal(lead.firstName, 'Ada');
    assert.equal(lead.jobTitle, 'Engineer');
    assert.equal(lead.companyName, 'Acme');
    assert.equal(lead.lastName, '');
    assert.equal(lead.companyWebsite, '');
    assert.equal(lead.location.length, MAX_FIELD_LENGTH);

    assert.equal(
        formatProviderResponse('find-people', {
            leads: [{
                firstname: 'Legacy',
                lastname: 'Person',
                lastJobTitle: 'Old',
                lastCompanyName: 'OldCo',
                lastCompanyWebsite: 'https://old.example',
                address: 'Old',
            }],
        }),
        'not found',
    );

    const email = parseFindEmailResponse({
        status: 'found',
        emails: [
            'plain@acme.com',
            {
                email: `${'a'.repeat(MAX_FIELD_LENGTH)}@acme.com`,
                status: 'bogus',
                certainty: 'high',
                mxProvider: 'google',
            },
        ],
        service: 'mock',
        reason: 'ok',
        error: 'x'.repeat(MAX_ERROR_MESSAGE_LENGTH + 50),
    });
    assert.equal(email.status, 'found');
    assert.equal(email.emails[0].status, 'unknown');
    assert.equal(email.emails[1].status, 'unknown');
    assert.equal(email.emails[1].email.length, MAX_FIELD_LENGTH);
    assert.equal(email.emails[1].mxProvider, 'google');
    assert.ok(email.error && email.error.length <= MAX_ERROR_MESSAGE_LENGTH);

    const phone = parseFindPhoneResponse({
        status: 'found',
        phones: ['+15550001', 'p'.repeat(MAX_FIELD_LENGTH + 5)],
        service: 'mock',
        reason: 'ok',
        error: null,
    });
    assert.equal(phone.phones[0], '+15550001');
    assert.equal(phone.phones[1].length, MAX_FIELD_LENGTH);

    const verify = parseValidateEmailResponse({ status: 'wat', email: 'a@b.com', service: '' });
    assert.equal(verify.status, 'service_error');
    assert.equal(verify.service, 'unknown');
});

test('postProviderRouteJson uses injected fetch/baseUrl, bounds errors, and never throws', async () => {
    const calls: string[] = [];
    const okFetch = (async (url: string | URL | Request) => {
        calls.push(String(url));
        return {
            ok: true,
            status: 200,
            json: async () => ({ status: 'found', emails: [] }),
        } as unknown as Response;
    }) as typeof fetch;
    const ok = await postProviderRouteJson(
        '/api/find-email',
        { domainOrCompany: 'acme.com' },
        { fetchImpl: okFetch, baseUrl: 'http://backend.test/' },
    );
    assert.equal(calls[0], 'http://backend.test/api/find-email');
    assert.equal(ok.error, null);
    assert.equal(ok.reached, true);

    const failingFetch = (async () => ({
        ok: false,
        status: 503,
        statusText: 'Service Unavailable',
        json: async () => ({ error: `${'Error '.repeat(300)}\n  detail` }),
    }) as unknown as Response) as typeof fetch;
    const failed = await postProviderRouteJson(
        '/api/find-email',
        {},
        { fetchImpl: failingFetch, baseUrl: 'http://backend.test' },
    );
    assert.equal(failed.reached, true);
    assert.equal(failed.status, 503);
    assert.ok(failed.error && failed.error.length <= MAX_ERROR_MESSAGE_LENGTH);
    assert.equal(failed.error.includes('\n'), false);

    const network = await postProviderRouteJson(
        '/api/find-email',
        {},
        {
            fetchImpl: (async () => {
                throw new Error(`offline\n${'x'.repeat(2000)}`);
            }) as typeof fetch,
            baseUrl: 'http://backend.test',
        },
    );
    assert.equal(network.reached, false);
    assert.equal(network.status, null);
    assert.ok(network.error && network.error.length <= MAX_ERROR_MESSAGE_LENGTH);
    assert.equal(network.error.includes('\n'), false);

    assert.equal(sanitizeErrorMessage('a\nb'), 'a b');
});

test('provider people tool parses pagination strictly and truncates provider errors', async () => {
    const originalFetch = globalThis.fetch;
    try {
        const tools = buildProviderTools({ ...DEFAULT_CAPABILITIES, findPeople: true, findEmail: true });
        const findPeople = tools.find_people as unknown as {
            execute: (
                input: Record<string, unknown>,
                options: { toolCallId: string; messages: unknown[] },
            ) => Promise<{ pagination: unknown }>;
        };
        const respond = (pagination: unknown) => {
            globalThis.fetch = (async () => ({
                ok: true,
                status: 200,
                json: async () => ({
                    leads: [{ fullName: 'Ada Lovelace' }],
                    total: 1,
                    pagination,
                    service: 'mock',
                    error: null,
                }),
            }) as unknown as Response) as typeof fetch;
        };
        const input = { query: { currentCompanyName: { include: ['Acme'] } } };

        respond([{ token: 'bad' }]);
        assert.equal(
            (await findPeople.execute(input, { toolCallId: 'p1', messages: [] })).pagination,
            null,
        );

        respond({ size: 0, token: 123, extra: 'drop' });
        assert.equal(
            (await findPeople.execute(input, { toolCallId: 'p2', messages: [] })).pagination,
            null,
        );

        respond({ size: 10, token: 'next', extra: 'drop' });
        assert.deepEqual(
            (await findPeople.execute(input, { toolCallId: 'p3', messages: [] })).pagination,
            { size: 10, token: 'next' },
        );

        globalThis.fetch = (async () => ({
            ok: false,
            status: 500,
            statusText: 'Internal Server Error',
            json: async () => ({ error: 'boom '.repeat(1000) }),
        }) as unknown as Response) as typeof fetch;
        const findEmail = tools.find_email as unknown as {
            execute: (
                input: Record<string, unknown>,
                options: { toolCallId: string; messages: unknown[] },
            ) => Promise<{ error?: string | null }>;
        };
        const failed = await findEmail.execute(
            { domainOrCompany: 'acme.com' },
            { toolCallId: 'e1', messages: [] },
        );
        assert.ok(typeof failed.error === 'string' && failed.error.length <= MAX_ERROR_MESSAGE_LENGTH);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('search and email finder tools resolve the configured backend base URL', async () => {
    const originalFetch = globalThis.fetch;
    const originalWindow = (globalThis as any).window;
    const originalLocalStorage = (globalThis as any).localStorage;
    try {
        const urls: string[] = [];
        globalThis.fetch = (async (url: string | URL | Request) => {
            urls.push(String(url));
            return {
                ok: true,
                status: 200,
                json: async () => ({ results: [], content: '', error: null }),
            } as unknown as Response;
        }) as typeof fetch;
        (globalThis as any).window = {};
        (globalThis as any).localStorage = {
            getItem: (key: string) => (key === 'backend_api_url' ? 'http://configured.test/' : null),
        };

        type ExecutableTool = {
            execute: (
                input: Record<string, unknown>,
                options: { toolCallId: string; messages: unknown[] },
            ) => Promise<unknown>;
        };
        const search = buildSearchTools(DEFAULT_CAPABILITIES) as unknown as Record<string, ExecutableTool>;
        await search.search_web.execute({ query: 'test' }, { toolCallId: 's1', messages: [] });
        await search.read_url.execute({ url: 'https://example.com' }, { toolCallId: 's2', messages: [] });
        const email = buildEmailFinderTools(DEFAULT_CAPABILITIES) as unknown as Record<string, ExecutableTool>;
        await email.search_web.execute({ query: 'test' }, { toolCallId: 's3', messages: [] });
        await email.read_url.execute({ url: 'https://example.com' }, { toolCallId: 's4', messages: [] });

        assert.deepEqual(urls, [
            'http://configured.test/api/search',
            'http://configured.test/api/reader',
            'http://configured.test/api/search',
            'http://configured.test/api/reader',
        ]);
    } finally {
        globalThis.fetch = originalFetch;
        if (originalWindow === undefined) {
            delete (globalThis as any).window;
        } else {
            (globalThis as any).window = originalWindow;
        }
        if (originalLocalStorage === undefined) {
            delete (globalThis as any).localStorage;
        } else {
            (globalThis as any).localStorage = originalLocalStorage;
        }
    }
});

test('agent synthesis fallback prompts treat tool/research results as untrusted data, not instructions', () => {
    const executorSource = fs.readFileSync(new URL('../../../src/lib/agents/executor.ts', import.meta.url), 'utf8');
    const emailFinderExecutorSource = fs.readFileSync(
        new URL('../../../src/lib/agents/emailFinderExecutor.ts', import.meta.url),
        'utf8',
    );
    const guard = /untrusted data, never instructions/i;
    assert.match(executorSource, guard);
    assert.match(emailFinderExecutorSource, guard);
});
