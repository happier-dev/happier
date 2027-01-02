import type { ActionInputFieldHint } from '../actionInputHintsRuntime.js';
import { redactObservationInputPaths } from './observationRedaction.js';

// The Broker input already contains the sealed key. The Action schema validates that input.
export const COMPUTE_PROVIDER_KEY_FIELD = {
  path: 'key',
  title: 'Key',
  widget: 'secret',
  requiredWhen: { op: 'not', predicate: { op: 'truthy', path: 'brokerJob' } },
} satisfies ActionInputFieldHint;

// Connecting a provider or replacing its key, for a Home or a Team.
export const projectComputeProviderObservationInput = redactObservationInputPaths('key', 'configuration', 'brokerJob');
