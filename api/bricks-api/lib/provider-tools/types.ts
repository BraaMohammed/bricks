export type Env = Record<string, string | undefined>;

export type ProviderRouteId = 'find-people' | 'find-email' | 'find-phone' | 'verify-email';

export interface RouteProviderTypes {
    'find-people': { input: FindPeopleInput; outcome: FindPeopleOutcome };
    'find-email': { input: FindEmailInput; outcome: FindEmailOutcome };
    'find-phone': { input: FindPhoneInput; outcome: FindPhoneOutcome };
    'verify-email': { input: string; outcome: ValidateEmailResponse };
}

export type RouteInput<R extends ProviderRouteId> = RouteProviderTypes[R]['input'];
export type RouteOutcome<R extends ProviderRouteId> = RouteProviderTypes[R]['outcome'];

export type UnavailableReason = 'route_disabled' | 'no_providers_configured';

export interface RouteProvider<TInput, TResult> {
    readonly name: string;
    isConfigured(env: Env): boolean;
    run(input: TInput, env: Env): Promise<TResult>;
}

export type NormalizedEmailStatus = 'verified' | 'catch_all' | 'risky' | 'invalid' | 'unknown';

export interface EmailCandidate {
    email: string;
    status: NormalizedEmailStatus;
    certainty: string;
    mxProvider?: string;
}

export interface FindEmailInput {
    firstname?: string;
    lastname?: string;
    domainOrCompany: string;
}

export interface FindEmailOutcome {
    emails: EmailCandidate[];
    status: 'found' | 'not_found';
    reason: string;
}

export interface FindEmailResponse {
    emails: EmailCandidate[];
    status: 'found' | 'not_found' | 'service_error';
    service: string;
    reason: string;
    error: string | null;
}

export interface FindPhoneInput {
    email?: string;
    profileUrl?: string;
}

export interface FindPhoneOutcome {
    phones: string[];
    status: 'found' | 'not_found';
    reason: string;
}

export interface FindPhoneResponse {
    phones: string[];
    status: 'found' | 'not_found' | 'service_error';
    service: string;
    reason: string;
    error: string | null;
}

export interface FindPeoplePagination {
    size?: number;
    token?: string;
}

export interface FindPeopleInput {
    query: Record<string, unknown>;
    pagination: {
        size: number;
        token?: string;
    };
}

export interface NormalizedLead {
    fullName: string;
    firstName: string;
    lastName: string;
    headline: string;
    profileUrl: string;
    jobTitle: string;
    companyName: string;
    companyWebsite: string;
    companyLinkedin: string;
    location: string;
}

export interface FindPeopleOutcome {
    leads: NormalizedLead[];
    total: number;
    pagination: FindPeoplePagination | null;
}

export interface FindPeopleResponse {
    leads: NormalizedLead[];
    total: number;
    pagination: FindPeoplePagination | null;
    service: string;
    error: string | null;
}

export interface ValidateEmailResponse {
    email: string;
    status: 'valid' | 'invalid' | 'catch_all' | 'service_error';
    service: string;
    reason: string;
    error: string | null;
}

export interface ProviderToolAvailability {
    findPeople: boolean;
    findEmail: boolean;
    findPhone: boolean;
    verifyEmail: boolean;
}
