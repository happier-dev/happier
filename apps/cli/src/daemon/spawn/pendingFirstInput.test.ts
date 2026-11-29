import { describe, expect, it, vi } from 'vitest';

import { logger } from '@/ui/logger';

import {
  buildPluginSessionInputAdmissionV1,
  buildWorkflowSessionInputAdmissionV2,
} from '@/session/services/sessionInputAdmissionIdentity';

import {
  HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY,
  clearPendingFirstInputFromEnv,
  createPendingFirstInput,
  createPendingFirstInputCommitter,
  readPendingFirstInputFromEnv,
  serializePendingFirstInputForEnv,
} from './pendingFirstInput';

describe('pendingFirstInput', () => {
  it('derives the canonical stable first-turn identity without changing prompt bytes', () => {
    expect(createPendingFirstInput({
      text: '  keep prompt whitespace  ',
      spawnNonce: ' launch-1 ',
    })).toEqual({
      text: '  keep prompt whitespace  ',
      localId: 'spawn-first-turn:launch-1',
    });
  });

  it('rejects blank text and spawn identities instead of manufacturing an empty handoff', () => {
    expect(() => createPendingFirstInput({ text: '   ', spawnNonce: 'launch-1' })).toThrow(
      'Pending first input text must not be blank',
    );
    expect(() => createPendingFirstInput({ text: 'hello', spawnNonce: '   ' })).toThrow(
      'Pending first input spawn nonce must not be blank',
    );
  });

  it('round-trips the one child environment handoff and preserves opaque localId bytes', () => {
    const env: NodeJS.ProcessEnv = {
      [HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]: serializePendingFirstInputForEnv({
        text: 'line one\nline two\u0000',
        localId: '  opaque local id  ',
      }),
    };

    expect(readPendingFirstInputFromEnv(env)).toEqual({
      text: 'line one\nline two\u0000',
      localId: '  opaque local id  ',
    });
    expect(env[HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]).toBeDefined();

    clearPendingFirstInputFromEnv(env);
    expect(env[HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]).toBeUndefined();
  });

  it('preserves the host-sealed structured payload until the child commits it', async () => {
    const inputAdmission = buildPluginSessionInputAdmissionV1({
      caller: {
        kind: 'plugin',
        pluginId: 'happier.triage',
        contributionLocalId: 'start-session',
      },
      surface: 'agent',
    });
    const meta = { happierStructuredInputV1: { v: 1, composerAttachments: [] } };
    const env: NodeJS.ProcessEnv = {
      [HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]: serializePendingFirstInputForEnv({
        text: '',
        localId: 'spawn-first-turn:structured',
        meta,
        inputAdmission,
      }),
    };
    const enqueueSessionUserMessage = vi.fn(async () => undefined);

    await createPendingFirstInputCommitter({ env }).commit({ enqueueSessionUserMessage });

    expect(enqueueSessionUserMessage).toHaveBeenCalledWith({
      text: '',
      localId: 'spawn-first-turn:structured',
      meta: { source: 'ui', sentFrom: 'cli', ...meta },
      inputAdmission,
      requestedAction: { v: 1, kind: 'send_now' },
    });
  });

  it('round-trips Workflow V2 first-input provenance through the child handoff', async () => {
    const inputAdmission = buildWorkflowSessionInputAdmissionV2({
      purpose: 'invocation',
      runId: 'run-1',
      invocationRecordId: 'invocation-1',
    });
    const env: NodeJS.ProcessEnv = {
      [HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]: serializePendingFirstInputForEnv({
        text: 'workflow first turn',
        localId: 'workflow-input-v2:stable',
        inputAdmission,
      }),
    };
    const enqueueSessionUserMessage = vi.fn(async () => undefined);

    await createPendingFirstInputCommitter({ env }).commit({ enqueueSessionUserMessage });

    expect(enqueueSessionUserMessage).toHaveBeenCalledWith(expect.objectContaining({
      text: 'workflow first turn',
      localId: 'workflow-input-v2:stable',
      inputAdmission,
    }));
  });

  it('records settlement only after the first input is admitted, using Session identity without input contents', async () => {
    const text = 'private first input';
    const env = {
      [HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]: serializePendingFirstInputForEnv({
        text,
        localId: 'spawn-first-turn:timed',
      }),
    };
    const log = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    let settle!: () => void;
    const enqueued = new Promise<void>(resolve => { settle = resolve; });
    try {
      const commit = createPendingFirstInputCommitter({ env }).commit({
        sessionId: 'test-session',
        enqueueSessionUserMessage: () => enqueued,
      });
      expect(log).not.toHaveBeenCalled();
      settle();
      await commit;
      expect(log).toHaveBeenCalledOnce();
      expect(log).toHaveBeenCalledWith('[Session launch] Phase timing', {
        phase: 'first_input_admission', status: 'completed', sessionId: 'test-session',
        startedAtMs: expect.any(Number), durationMs: expect.any(Number),
      });
    } finally {
      log.mockRestore();
    }
  });

  it('retains custody after a failed commit and clears the handoff only after a retry succeeds', async () => {
    const env: NodeJS.ProcessEnv = {
      [HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]: serializePendingFirstInputForEnv({
        text: 'retry this first turn',
        localId: 'spawn-first-turn:retry-safe',
      }),
    };
    const enqueueSessionUserMessage = vi.fn()
      .mockRejectedValueOnce(new Error('temporary enqueue failure'))
      .mockResolvedValueOnce(undefined);
    const committer = createPendingFirstInputCommitter({ env });

    await expect(committer.commit({ enqueueSessionUserMessage })).rejects.toThrow(
      'temporary enqueue failure',
    );
    expect(env[HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]).toBeDefined();

    await committer.commit({ enqueueSessionUserMessage });
    await committer.commit({ enqueueSessionUserMessage });

    expect(enqueueSessionUserMessage).toHaveBeenCalledTimes(2);
    expect(enqueueSessionUserMessage).toHaveBeenLastCalledWith({
      text: 'retry this first turn',
      localId: 'spawn-first-turn:retry-safe',
      meta: { source: 'ui', sentFrom: 'cli' },
      inputAdmission: {
        provenance: { v: 1, kind: 'host', producer: 'agentRuntimeFirstInput' },
        request: {
          v: 1,
          producer: 'agentRuntimeFirstInput',
          caller: { kind: 'host' },
          permission: {},
        },
      },
      requestedAction: { v: 1, kind: 'send_now' },
    });
    expect(env[HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]).toBeUndefined();
  });
});
