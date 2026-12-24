import { describe, expect, it } from 'vitest';

import { resolveExecutionRunIntentProfile } from '../intentRegistry';

describe('a Run whose answer cannot be read', () => {
  it.each([
    ['delegate', undefined],
    ['plan', undefined],
    ['review', undefined],
    ['review', { parentRunRef: { runId: 'run-0' }, threadId: 'thread-1', messageMarkdown: 'Why?' }],
  ] as const)('says that the Agent ended a %s turn without an answer', (intent, intentInput) => {
    expect(resolveExecutionRunIntentProfile(intent).onBoundedComplete({
      start: {
        sessionId: null, runId: 'run-1', callId: 'call-1', sidechainId: 'side-1', intent,
        backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: 'Do it.',
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        startedAtMs: 1, ...(intentInput ? { intentInput } : {}),
      },
      rawText: ' \n', finishedAtMs: 2,
    })).toMatchObject({
      status: 'failed', summary: 'The Agent ended its turn without an answer.',
      toolResultOutput: { summary: 'The Agent ended its turn without an answer.', error: { code: 'invalid_output' } },
    });
  });
});
