import { describe, expect, it, vi } from 'vitest';

import { resolveCodingPromptBehaviorV1 } from '@happier-dev/protocol/prompts/codingPromptBehaviorV1';
import { generateBackgroundSessionTitle, nameSessionAfterFirstMessage } from '@/agent/executionRuns/tasks/sessionTitle';
import { logger } from '@/ui/logger';
import { setSessionTitle } from './setSessionTitle';

const { updateSessionMetadataForTargetMock, runTitleModel } = vi.hoisted(() => ({
  updateSessionMetadataForTargetMock: vi.fn(),
  runTitleModel: vi.fn(),
}));

vi.mock('./updateSessionMetadataForTarget', () => ({
  updateSessionMetadataForTarget: (...args: unknown[]) => updateSessionMetadataForTargetMock(...args),
}));

// Remote execution and metadata transport boundaries. The title policy and write are real.
vi.mock('@/agent/runtime/bridges/executionRun/runtime/textPrompt', () => ({
  runEphemeralExecutionRunTextPrompt: runTitleModel,
}));

it('writes the background title from the first prompt with default settings', async () => {
  runTitleModel.mockResolvedValueOnce('Fix the build');
  let metadata: Record<string, unknown> = {};
  updateSessionMetadataForTargetMock.mockImplementationOnce(async ({ updater }: {
    updater: (metadata: Record<string, unknown>) => Record<string, unknown>;
  }) => ({ ok: true, sessionId: 's1', version: 3, metadata: metadata = updater(metadata) }));

  const input = {
    credentials: { token: 'token' } as never,
    behavior: resolveCodingPromptBehaviorV1({}),
    requester: {}, metadata: null, sessionId: 's1', sessionAgentTargetKey: 'agent:codex',
    userText: 'Fix the build on Linux', signal: new AbortController().signal, isCurrent: () => true,
    isTranscriptKeptOutsideHome: () => false,
  };
  await generateBackgroundSessionTitle(input);
  expect(runTitleModel).toHaveBeenCalledWith(expect.objectContaining({
    intentInput: { taskId: 'session_title', input: {
      userText: input.userText, currentTitle: null, sessionAgentTargetKey: input.sessionAgentTargetKey,
    } },
  }));
  expect(metadata.summary).toMatchObject({ text: 'Fix the build', source: 'background_task' });
});

it.each([
  {
    outcome: 'cannot run',
    run: async () => { throw Object.assign(new Error('Private provider error'), { code: 'usage_limit' }); },
    diagnostic: { reason: 'execution_failed', code: 'usage_limit' },
  },
  { outcome: 'returns nothing', run: async () => '', diagnostic: { reason: 'empty_output' } },
])('names the Session after its first message when the title model $outcome', async ({ run, diagnostic }) => {
  const infoFile = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
  runTitleModel.mockImplementationOnce(run);
  let metadata: Record<string, unknown> = {};
  updateSessionMetadataForTargetMock.mockImplementationOnce(async ({ updater }: {
    updater: (metadata: Record<string, unknown>) => Record<string, unknown>;
  }) => ({ ok: true, sessionId: 's1', version: 3, metadata: metadata = updater(metadata) }));

  try {
    await generateBackgroundSessionTitle({
      credentials: { token: 'token' } as never,
      behavior: resolveCodingPromptBehaviorV1({}),
      requester: {}, metadata: null, sessionId: 's1', sessionAgentTargetKey: 'agent:codex',
      userText: '<happier_input_context v="1">\nsource_kind="host"\n</happier_input_context>\n\nFix the build on Linux',
      displayText: '\n  Fix the   build on Linux\n\nHere is the log: …', signal: new AbortController().signal, isCurrent: () => true,
      isTranscriptKeptOutsideHome: () => false,
    });
    expect(metadata.summary).toMatchObject({ text: 'Fix the build on Linux', source: 'background_task' });
    expect(infoFile.mock.calls.filter(([message]) => message === 'Background Session title model produced no title')).toEqual([
      ['Background Session title model produced no title', diagnostic],
    ]);
  } finally {
    infoFile.mockRestore();
  }
});

it.each([
  { outcome: 'returns nothing', answer: '', title: undefined },
  { outcome: 'gives a title', answer: 'Fix Linux build', title: 'Fix Linux build' },
])('keeps the first message off the Home for a Session whose messages stay with the Agent when the title model $outcome', async ({ answer, title }) => {
  runTitleModel.mockImplementationOnce(async () => answer);
  let metadata: Record<string, unknown> = {};
  if (title) updateSessionMetadataForTargetMock.mockImplementationOnce(async ({ updater }: {
    updater: (metadata: Record<string, unknown>) => Record<string, unknown>;
  }) => ({ ok: true, sessionId: 's1', version: 3, metadata: metadata = updater(metadata) }));
  updateSessionMetadataForTargetMock.mockClear();

  await generateBackgroundSessionTitle({
    credentials: { token: 'token' } as never,
    behavior: resolveCodingPromptBehaviorV1({}),
    requester: {}, metadata: null, sessionId: 's1', sessionAgentTargetKey: 'agent:codex',
    userText: 'My private first message', signal: new AbortController().signal, isCurrent: () => true,
    isTranscriptKeptOutsideHome: () => true,
  });
  if (title) expect(metadata.summary).toMatchObject({ text: title });
  else expect(updateSessionMetadataForTargetMock).not.toHaveBeenCalled();
});

it('gives a guest Session no first-message title when its messages stay with the Agent', async () => {
  const updateMetadata = vi.fn(async () => {});
  await nameSessionAfterFirstMessage({
    session: { updateMetadata, isTranscriptKeptOutsideHome: () => true }, userText: 'My private first message', startedAt: 10,
  });
  expect(updateMetadata).not.toHaveBeenCalled();
});

describe('setSessionTitle', () => {
  it('preserves a manual rename made while the background request was running', async () => {
    const manualTitle = { summary: { text: 'My title', updatedAt: 20 } };
    updateSessionMetadataForTargetMock.mockImplementationOnce(async ({ updater }: {
      updater: (metadata: Record<string, unknown>) => Record<string, unknown>;
    }) => ({ ok: true, sessionId: 's1', version: 3, metadata: updater(manualTitle) }));

    await expect(setSessionTitle({ credentials: { token: 'token' } as never, idOrPrefix: 's1', title: 'Late automatic title',
      backgroundTask: { startedAt: 10, expectedTitle: 'Previous automatic title' },
    })).resolves.toEqual({ ok: false, code: 'conflict' });
    expect(manualTitle).toEqual({ summary: { text: 'My title', updatedAt: 20 } });
  });

  it('routes display.title writes through the session-state target updater', async () => {
    updateSessionMetadataForTargetMock.mockImplementationOnce(async ({ updater }: {
      updater: (metadata: Record<string, unknown>) => Record<string, unknown>;
    }) => ({
      ok: true,
      sessionId: 's1',
      version: 3,
      metadata: updater({
        summary: {
          text: 'Current',
          updatedAt: 10,
        },
      }),
    }));

    await expect(setSessionTitle({
      credentials: { token: 'token' } as never,
      idOrPrefix: 's1',
      title: 'Renamed',
    })).resolves.toEqual({
      ok: true,
      sessionId: 's1',
      version: 3,
      metadata: {
        summary: {
          text: 'Renamed',
          updatedAt: expect.any(Number),
        },
      },
    });

    expect(updateSessionMetadataForTargetMock).toHaveBeenCalledWith(expect.objectContaining({
      credentials: { token: 'token' },
      idOrPrefix: 's1',
    }));
  });

  it('maps target metadata authorization failures through the session-state port contract', async () => {
    updateSessionMetadataForTargetMock.mockRejectedValueOnce(Object.assign(new Error('access denied'), {
      status: 403,
    }));

    await expect(setSessionTitle({
      credentials: { token: 'token' } as never,
      idOrPrefix: 's1',
      title: 'Renamed',
    })).resolves.toEqual({ ok: false, code: 'forbidden' });
  });

  it('clears display.title through the same session-state target updater', async () => {
    updateSessionMetadataForTargetMock.mockImplementationOnce(async ({ updater }: {
      updater: (metadata: Record<string, unknown>) => Record<string, unknown>;
    }) => ({
      ok: true,
      sessionId: 's1',
      version: 4,
      metadata: updater({ summary: { text: 'Current', updatedAt: 10 } }),
    }));

    await expect(setSessionTitle({
      credentials: { token: 'token' } as never,
      idOrPrefix: 's1',
      title: null,
    })).resolves.toEqual({ ok: true, sessionId: 's1', version: 4, metadata: {} });
  });

  it('maps target metadata retry exhaustion through the session-state port contract', async () => {
    updateSessionMetadataForTargetMock.mockRejectedValueOnce(Object.assign(
      new Error('Failed to update session metadata after 6 attempts'),
      { code: 'conflict' },
    ));

    await expect(setSessionTitle({
      credentials: { token: 'token' } as never,
      idOrPrefix: 's1',
      title: 'Renamed',
    })).resolves.toEqual({ ok: false, code: 'conflict' });
  });

  it('preserves session lookup timeouts through the session-state port contract', async () => {
    updateSessionMetadataForTargetMock.mockResolvedValueOnce({
      ok: false,
      code: 'session_lookup_timeout',
    });

    await expect(setSessionTitle({
      credentials: { token: 'token' } as never,
      idOrPrefix: 'c123456789012345678901234',
      title: 'Renamed',
    })).resolves.toEqual({ ok: false, code: 'session_lookup_timeout' });
  });
});
