import { describe, expect, it } from 'vitest';

import { getActionSpec } from './actionSpecs.js';

describe('External Sessions Import Action', () => {
  it('carries the target choice and the linked result through the existing Import Action', () => {
    const action = getActionSpec('sessions.external.materialize.start');
    const input = {
      request: {
        v: 1,
        idempotencyKey: 'fixture-import',
        sessionId: 'source-session',
        plan: 'materialize',
        targetStorageMode: 'external-linked',
        targetRuntimeMode: null,
        targetAgent: { pluginId: 'happier.codex', localId: 'codex' },
      },
    };
    const result = {
      ok: true,
      conversion: { sessionId: 'converted-session', alreadyImported: false },
    };
    expect(action.inputSchema.parse(input)).toEqual(input);
    expect(action.surfaceBindings?.rpc?.inputSchema.parse(input)).toEqual(input);
    expect(action.surfaceBindings?.rpc?.outputSchema.parse(result)).toEqual(result);
    expect(action.surfaceBindings?.plugin?.projectOutput?.(result, {
      actionId: action.id,
      surface: 'plugin',
      caller: { kind: 'plugin', pluginId: 'fixture' },
      input,
    })).toEqual(result);
    expect(action.outputSchema?.parse(result)).toEqual(result);
  });
});
