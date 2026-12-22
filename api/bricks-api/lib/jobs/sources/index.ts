import type { JobSourceId } from '../types';
import type { JobSourceAdapter } from '../source';
import { himalayasSource } from './himalayas';
import { workableSource } from './workable';
import { atsSource } from './ats';
import { linkedinSource } from './linkedin';
import { wellfoundSource } from './wellfound';
import { indeedSource } from './indeed';
import { ycSource } from './yc';
import { socialSource } from './social';

export const JOB_SOURCE_ADAPTERS: Record<JobSourceId, JobSourceAdapter> = {
  himalayas: himalayasSource,
  workable: workableSource,
  ats: atsSource,
  linkedin: linkedinSource,
  wellfound: wellfoundSource,
  indeed: indeedSource,
  yc: ycSource,
  social: socialSource,
};

export {
  himalayasSource,
  workableSource,
  atsSource,
  linkedinSource,
  wellfoundSource,
  indeedSource,
  ycSource,
  socialSource,
};
