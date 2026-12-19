import {
  runSearchSubAgent,
  type SearchSubAgentContext,
  type SearchSubAgentResult,
} from './search-sub-agent';
import type { ResearchSourceAssignment } from './sources';

export type SearchSubAgentRoundInput = Omit<
  SearchSubAgentContext,
  'assignment'
> & {
  sources: ResearchSourceAssignment[];
};

/** Runs one Search Sub-Agent per selected Research Source concurrently. */
export function runSearchSubAgentRound(
  options: SearchSubAgentRoundInput,
): Promise<SearchSubAgentResult[]> {
  const { sources, ...context } = options;
  return Promise.all(
    sources.map((assignment) =>
      runSearchSubAgent({ ...context, assignment }),
    ),
  );
}
