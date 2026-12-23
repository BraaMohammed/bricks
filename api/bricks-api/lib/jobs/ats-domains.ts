/**
 * ATS discovery domain groups for Exa Search.
 *
 * Override defaults with JOBS_ATS_DOMAINS as a JSON array of
 * `{ "name": string, "domains": string[] }` objects. Results per group come
 * from JOBS_ATS_RESULTS_PER_GROUP (default 5, clamped 1..10).
 */

export interface AtsDomainGroup {
  name: string;
  domains: string[];
}

export const DEFAULT_ATS_DOMAIN_GROUPS: readonly AtsDomainGroup[] = [
  { name: 'Greenhouse', domains: ['boards.greenhouse.io', 'job-boards.greenhouse.io'] },
  { name: 'Lever', domains: ['jobs.lever.co'] },
  { name: 'Ashby', domains: ['jobs.ashbyhq.com'] },
  { name: 'Workable', domains: ['jobs.workable.com', 'apply.workable.com'] },
  { name: 'SmartRecruiters', domains: ['jobs.smartrecruiters.com'] },
  { name: 'Recruitee', domains: ['*.recruitee.com'] },
  { name: 'Teamtailor', domains: ['*.teamtailor.com'] },
  { name: 'Personio', domains: ['*.jobs.personio.de', '*.jobs.personio.com'] },
  { name: 'Workday', domains: ['*.myworkdayjobs.com'] },
  { name: 'BambooHR', domains: ['*.bamboohr.com'] },
];

export const DEFAULT_ATS_RESULTS_PER_GROUP = 5;
export const MIN_ATS_RESULTS_PER_GROUP = 1;
export const MAX_ATS_RESULTS_PER_GROUP = 10;

type Env = Record<string, string | undefined>;

export function resolveAtsDomainGroups(env: Env): AtsDomainGroup[] {
  const raw = env.JOBS_ATS_DOMAINS?.trim();
  if (!raw) {
    return DEFAULT_ATS_DOMAIN_GROUPS.map((group) => ({
      name: group.name,
      domains: [...group.domains],
    }));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      'JOBS_ATS_DOMAINS must be valid JSON: an array of { name, domains } objects',
    );
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('JOBS_ATS_DOMAINS must be a non-empty array of { name, domains } objects');
  }
  const groups: AtsDomainGroup[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Each JOBS_ATS_DOMAINS entry must be a { name, domains } object');
    }
    const record = item as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    const domains = Array.isArray(record.domains)
      ? record.domains
          .filter((domain): domain is string => typeof domain === 'string')
          .map((domain) => domain.trim())
          .filter(Boolean)
      : [];
    if (!name || domains.length === 0 || domains.length !== (record.domains as unknown[]).length) {
      throw new Error('Each JOBS_ATS_DOMAINS entry needs a non-empty name and domains string array');
    }
    groups.push({ name, domains: [...new Set(domains)] });
  }
  return groups;
}

export function resolveAtsResultsPerGroup(env: Env): number {
  const raw = env.JOBS_ATS_RESULTS_PER_GROUP?.trim();
  if (!raw) return DEFAULT_ATS_RESULTS_PER_GROUP;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_ATS_RESULTS_PER_GROUP;
  return Math.min(
    MAX_ATS_RESULTS_PER_GROUP,
    Math.max(MIN_ATS_RESULTS_PER_GROUP, Math.floor(parsed)),
  );
}
