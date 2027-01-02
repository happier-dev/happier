import type { ActionInputFieldHint } from '../actionInputHintsRuntime.js';

// The Broker input already contains the sealed key. The Action schema validates that input.
export const COMPUTE_PROVIDER_KEY_FIELD = {
  path: 'key',
  title: 'Key',
  widget: 'secret',
  requiredWhen: { op: 'not', predicate: { op: 'truthy', path: 'brokerJob' } },
} satisfies ActionInputFieldHint;
