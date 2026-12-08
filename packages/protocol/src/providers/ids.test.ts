import { describe, expect, it } from 'vitest';

import {
  ProviderAgentTargetKeySchema,
  ProviderConnectionIdSchema,
  ProviderContributionKeySchema,
  ProviderLocalIdSchema,
  ProviderMachineIdSchema,
  ProviderModelIdSchema,
} from './ids.js';

describe('provider identifier schemas', () => {
  it.each(['__proto__', 'prototype', 'constructor'])(
    'rejects prototype-poison keys for provider-owned record identities: %s',
    (id) => {
      for (const schema of [
        ProviderAgentTargetKeySchema, ProviderConnectionIdSchema, ProviderContributionKeySchema,
        ProviderLocalIdSchema, ProviderMachineIdSchema,
      ]) expect(schema.safeParse(id).success).toBe(false);
    },
  );

  it.each(['__proto__', 'prototype', 'constructor'])(
    'preserves reserved-looking strings as exact vendor model ids: %s',
    (id) => expect(ProviderModelIdSchema.parse(id)).toBe(id),
  );

  it.each([' model', 'model ', 'org\tmodel', 'org\nmodel'])(
    'rejects non-canonical persisted vendor model ids instead of silently rewriting them: %j',
    (id) => {
      expect(ProviderModelIdSchema.safeParse(id).success).toBe(false);
    },
  );

  it.each(['Org/Model.V2:Latest', 'Org/Model 🚀 Preview', 'Org/日本語:Preview'])(
    'preserves exact case, punctuation, spaces, and Unicode for canonical vendor model ids: %j',
    (id) => expect(ProviderModelIdSchema.parse(id)).toBe(id),
  );

  it.each(['bad\0id', 'bad\u0001id', 'bad\u001fid', 'bad\u007fid', 'bad\u0085id', 'bad\u009fid',
    'bad\u2028id', 'bad\u2029id', 'bad\ud800id', 'bad\udc00id'])(
    'rejects controls, line separators, and lone surrogates in persisted model ids: %j',
    (id) => expect(ProviderModelIdSchema.safeParse(id).success).toBe(false),
  );

  it.each(['Constructor', 'Prototype', '__Proto__'])('keeps harmless case variants legal: %s', (id) => {
    expect(ProviderConnectionIdSchema.parse(id)).toBe(id);
  });
});
