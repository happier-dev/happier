import { describe, expect, it } from 'vitest';

import { doesExternalActionConsumeRequesterAccountContentV1 } from './actionSpecs.js';

describe('contributed Action requester Account content', () => {
  const input = {
    action: { pluginId: 'happier.database', localId: 'rows/read' },
    input: { operation: 'rows.read' },
  };

  it('carries the requester Account content to the admitted Machine that runs the contributed Action', () => {
    // The generic spec cannot know which contributed Action reads Account content
    // (Rows, plugin Account storage, a nested Artifact read). Its Machine hop
    // therefore runs with the requester's content custody, as CLI and internal MCP do.
    expect(
      doesExternalActionConsumeRequesterAccountContentV1({
        actionId: 'action.invoke',
        input,
        target: { kind: 'machine', machineId: 'admitted-machine' },
      }),
    ).toBe(true);
  });

  it('demands nothing for a Session target or an input the spec refuses', () => {
    expect(
      doesExternalActionConsumeRequesterAccountContentV1({
        actionId: 'action.invoke',
        input,
        target: { kind: 'session', sessionId: 'session' },
      }),
    ).toBe(false);
    expect(
      doesExternalActionConsumeRequesterAccountContentV1({
        actionId: 'action.invoke',
        input: { action: 'not-a-ref' },
        target: { kind: 'machine', machineId: 'admitted-machine' },
      }),
    ).toBe(false);
  });
});
