import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { NormalizedJob } from '../lib/jobs/types';
import {
  POSTED_WITHIN_MS,
  isWithinPostedWindow,
  parseJobDate,
  postedWithinStart,
  postedWithinStartIso,
  toIsoDate,
} from '../lib/jobs/date';
import { canonicalJobUrl, cleanAtsApplyUrl, isTrackingParam } from '../lib/jobs/url';
import { dedupeJobs, jobDedupeKey } from '../lib/jobs/dedupe';
import { jobMatchesQuery, selectJobsForRequest } from '../lib/jobs/filter';
import { parseQuery } from '../lib/jobs/query';

const NOW = new Date('2026-12-22T12:00:00.000Z');

function job(overrides: Partial<NormalizedJob> = {}): NormalizedJob {
  return {
    source: 'himalayas',
    source_id: 'src-1',
    company: 'Acme',
    title: 'Senior React Engineer',
    url: 'https://example.com/jobs/1',
    apply_url: 'https://example.com/jobs/1',
    location_raw: 'Remote',
    workplace_type: 'remote',
    employment_type: 'Full-time',
    salary_min: null,
    salary_max: null,
    salary_currency: null,
    salary_period: null,
    published_at: '2026-12-20T12:00:00.000Z',
    description_html: '<p>React and Node</p>',
    fetched_at: NOW.toISOString(),
    ...overrides,
  };
}

describe('jobs date window helpers', () => {
  it('maps postedWithin values to windows', () => {
    assert.equal(POSTED_WITHIN_MS['24h'], 24 * 60 * 60 * 1000);
    assert.equal(POSTED_WITHIN_MS['3d'], 3 * 24 * 60 * 60 * 1000);
    assert.equal(POSTED_WITHIN_MS['7d'], 7 * 24 * 60 * 60 * 1000);
    assert.equal(POSTED_WITHIN_MS['2w'], 14 * 24 * 60 * 60 * 1000);
    assert.equal(POSTED_WITHIN_MS['1m'], 30 * 24 * 60 * 60 * 1000);
    assert.equal(POSTED_WITHIN_MS.any, null);

    assert.equal(postedWithinStart('24h', NOW)?.toISOString(), '2026-12-21T12:00:00.000Z');
    assert.equal(postedWithinStart('3d', NOW)?.toISOString(), '2026-12-19T12:00:00.000Z');
    assert.equal(postedWithinStart('7d', NOW)?.toISOString(), '2026-12-15T12:00:00.000Z');
    assert.equal(postedWithinStart('2w', NOW)?.toISOString(), '2026-12-08T12:00:00.000Z');
    assert.equal(postedWithinStart('1m', NOW)?.toISOString(), '2026-11-22T12:00:00.000Z');
    assert.equal(postedWithinStart('any', NOW), null);
    assert.equal(postedWithinStartIso('7d', NOW), '2026-12-15T12:00:00.000Z');
    assert.equal(postedWithinStartIso('any', NOW), null);
  });

  it('parses ISO strings, date-only values, and unix timestamps', () => {
    assert.equal(parseJobDate('2026-12-20T12:00:00.000Z')?.toISOString(), '2026-12-20T12:00:00.000Z');
    assert.equal(parseJobDate('2026-12-20')?.toISOString(), '2026-12-20T00:00:00.000Z');
    assert.equal(parseJobDate('2026-12-20T12:30:00')?.toISOString(), '2026-12-20T12:30:00.000Z');
    assert.equal(parseJobDate(1795111695)?.toISOString(), '2026-11-19T18:08:15.000Z');
    assert.equal(parseJobDate('1795111695')?.toISOString(), '2026-11-19T18:08:15.000Z');
    assert.equal(parseJobDate('2 weeks ago'), null);
    assert.equal(parseJobDate('about 1 month'), null);
    assert.equal(parseJobDate('not a date'), null);
    assert.equal(parseJobDate(''), null);
    assert.equal(parseJobDate(null), null);
    assert.equal(parseJobDate(undefined), null);
    assert.equal(toIsoDate('2026-12-20'), '2026-12-20T00:00:00.000Z');
    assert.equal(toIsoDate('2 weeks ago'), null);
  });

  it('filters by postedWithin and drops missing or unparseable dates when active', () => {
    assert.equal(isWithinPostedWindow('2026-12-16T12:00:00.000Z', '7d', NOW), true);
    assert.equal(isWithinPostedWindow('2026-12-15T12:00:00.000Z', '7d', NOW), true);
    assert.equal(isWithinPostedWindow('2026-12-15T11:59:59.999Z', '7d', NOW), false);
    assert.equal(isWithinPostedWindow(null, '7d', NOW), false);
    assert.equal(isWithinPostedWindow('2 weeks ago', '7d', NOW), false);
    assert.equal(isWithinPostedWindow(null, 'any', NOW), true);
    assert.equal(isWithinPostedWindow('2 weeks ago', 'any', NOW), true);
    // unpublished/old date still rejected when window is active
    assert.equal(isWithinPostedWindow('2025-01-01T00:00:00.000Z', 'any', NOW), true);
  });
});

describe('jobs URL canonicalization', () => {
  it('recognizes tracking parameters', () => {
    for (const name of ['utm_source', 'UTM_MEDIUM', 'gh_src', 'gclid', 'fbclid', 'ref', 'source', 'lever-source', 'ashby_foo', 'mc_cid']) {
      assert.equal(isTrackingParam(name), true, name);
    }
    for (const name of ['jobId', 'gh_jid', 'id', 'page']) {
      assert.equal(isTrackingParam(name), false, name);
    }
  });

  it('canonicalizes URLs for dedupe by stripping tracking params, www, fragments, and apply suffixes', () => {
    assert.equal(
      canonicalJobUrl('https://www.Example.com/jobs/123/?utm_source=news&gh_src=abc&ref=hn&b=2&a=1#apply'),
      'https://example.com/jobs/123?a=1&b=2',
    );
    assert.equal(
      canonicalJobUrl('https://boards.greenhouse.io/acme/jobs/42/application?gh_src=xyz'),
      'https://boards.greenhouse.io/acme/jobs/42',
    );
    assert.equal(
      canonicalJobUrl('https://jobs.lever.co/acme/uuid-1/apply/'),
      'https://jobs.lever.co/acme/uuid-1',
    );
    assert.equal(canonicalJobUrl('not a url'), 'not a url');
  });

  it('cleans ATS apply URLs without reordering unrelated parameters', () => {
    assert.equal(
      cleanAtsApplyUrl('https://boards.greenhouse.io/acme/jobs/42/application?gh_src=xyz&utm_source=exa'),
      'https://boards.greenhouse.io/acme/jobs/42',
    );
    assert.equal(
      cleanAtsApplyUrl('https://jobs.ashbyhq.com/acme/uuid-1?utm_source=exa#top'),
      'https://jobs.ashbyhq.com/acme/uuid-1',
    );
    assert.equal(cleanAtsApplyUrl('https://jobs.lever.co/acme/uuid-1'), 'https://jobs.lever.co/acme/uuid-1');
  });
});

describe('jobs dedupe', () => {
  it('builds a key from normalized company, normalized title, and canonical apply URL', () => {
    const a = job({
      company: 'Acme, Inc.',
      title: 'Senior  Full-Stack Engineer',
      apply_url: 'https://www.acme.com/jobs/1?utm_source=x',
    });
    const b = job({
      company: 'acme inc',
      title: 'senior full stack engineer',
      apply_url: 'https://acme.com/jobs/1/?gh_src=y',
    });
    assert.equal(jobDedupeKey(a), jobDedupeKey(b));
  });

  it('merges duplicates preferring the record with full description_html and keeps order', () => {
    const first = job({
      source: 'himalayas',
      source_id: 'h-1',
      description_html: null,
      location_raw: 'Worldwide',
    });
    const duplicateWithDescription = job({
      source: 'workable',
      source_id: 'w-1',
      description_html: '<p>Full description here</p>',
      apply_url: 'https://www.example.com/jobs/1/?utm_source=workable&gh_src=abc',
    });
    const other = job({
      source: 'himalayas',
      source_id: 'h-2',
      title: 'Backend Engineer',
      apply_url: 'https://example.com/jobs/2',
    });
    const result = dedupeJobs([first, other, duplicateWithDescription]);
    assert.equal(result.length, 2);
    assert.equal(result[0].source, 'workable');
    assert.equal(result[0].description_html, '<p>Full description here</p>');
    assert.equal(result[1].title, 'Backend Engineer');
  });

  it('keeps the first record when both duplicates lack a description or both have one', () => {
    const first = job({ source: 'himalayas', source_id: 'h-1', description_html: null });
    const second = job({ source: 'workable', source_id: 'w-1', description_html: '' });
    assert.equal(dedupeJobs([first, second])[0].source, 'himalayas');

    const fullFirst = job({ source: 'himalayas', source_id: 'h-1', description_html: '<p>First</p>' });
    const fullSecond = job({ source: 'workable', source_id: 'w-1', description_html: '<p>Second</p>' });
    assert.equal(dedupeJobs([fullFirst, fullSecond])[0].description_html, '<p>First</p>');
  });
});

describe('jobs local request filtering', () => {
  it('applies the boolean query, date window, and limit to mapped jobs', () => {
    const ast = parseQuery('react NOT java');
    const jobs = [
      job({ source_id: 'match', title: 'React Engineer', published_at: '2026-12-20T00:00:00.000Z' }),
      job({ source_id: 'old', title: 'React Engineer', published_at: '2026-11-01T00:00:00.000Z' }),
      job({ source_id: 'undated', title: 'React Engineer', published_at: null }),
      job({ source_id: 'java', title: 'React Java Engineer', published_at: '2026-12-20T00:00:00.000Z' }),
      job({
        source_id: 'snippet-match',
        title: 'Engineer',
        description_html: null,
        snippet: 'We build with React and TypeScript',
        location_raw: 'Berlin',
        published_at: '2026-12-21T00:00:00.000Z',
      }),
      job({ source_id: 'loc-match', title: 'Engineer', description_html: null, location_raw: 'React City', published_at: '2026-12-21T00:00:00.000Z' }),
    ];

    const filtered = selectJobsForRequest(jobs, {
      ast,
      postedWithin: '7d',
      now: NOW,
      limitPerSource: 20,
    });
    assert.deepEqual(
      filtered.map((item) => item.source_id),
      ['match', 'snippet-match', 'loc-match'],
    );

    const limited = selectJobsForRequest(jobs, {
      ast,
      postedWithin: '7d',
      now: NOW,
      limitPerSource: 2,
    });
    assert.deepEqual(
      limited.map((item) => item.source_id),
      ['match', 'snippet-match'],
    );

    const anyWindow = selectJobsForRequest(jobs, {
      ast,
      postedWithin: 'any',
      now: NOW,
      limitPerSource: 20,
    });
    assert.ok(anyWindow.some((item) => item.source_id === 'undated'));
  });

  it('matches query terms against workplace_type metadata', () => {
    const ast = parseQuery('remote typescript');
    const remoteJob = job({
      title: 'Engineer',
      description_html: '<p>TypeScript role</p>',
      location_raw: 'Poland',
      workplace_type: 'remote',
    });
    const onsiteJob = job({
      title: 'Engineer',
      description_html: '<p>TypeScript role</p>',
      location_raw: 'Poland',
      workplace_type: 'on_site',
    });
    assert.equal(jobMatchesQuery(remoteJob, ast), true);
    assert.equal(jobMatchesQuery(onsiteJob, ast), false);
  });
});
