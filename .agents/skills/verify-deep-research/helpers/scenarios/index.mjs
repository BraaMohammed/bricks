import { scenarioClarifySchema } from './clarify-schema.mjs';
import { scenarioContinueChat } from './continue-chat.mjs';
import { scenarioProviderModel } from './provider-model.mjs';
import { scenarioPushToEnrichment } from './push-to-enrichment.mjs';
import { scenarioRunRecords } from './run-records.mjs';
import { scenarioStopRun } from './stop-run.mjs';

export const SCENARIOS = Object.freeze({
  'clarify-schema': scenarioClarifySchema,
  'run-records': scenarioRunRecords,
  'continue-chat': scenarioContinueChat,
  'push-to-enrichment': scenarioPushToEnrichment,
  'provider-model': scenarioProviderModel,
  'stop-run': scenarioStopRun,
});

export const SCENARIO_NAMES = Object.freeze(Object.keys(SCENARIOS));
