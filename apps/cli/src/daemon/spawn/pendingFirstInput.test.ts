import { describe, expect, it, vi } from 'vitest';

import {
  HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY,
  createPendingFirstInput,
  createPendingFirstInputCommitter,
  readPendingFirstInputFromEnv,
  serializePendingFirstInputForEnv,
} from './pendingFirstInput';

describe('pending first input handoff', () => {
  it('derives one stable local id from the spawn nonce while preserving exact text bytes', () => {
    const first = createPendingFirstInput({ text: '  exact input  ', spawnNonce: 'nonce-1' });
    const retry = createPendingFirstInput({ text: '  exact input  ', spawnNonce: ' nonce-1 ' });
    const other = createPendingFirstInput({ text: '  exact input  ', spawnNonce: 'nonce-2' });

    expect(first.text).toBe('  exact input  ');
    expect(retry.localId).toBe(first.localId);
    expect(other.localId).not.toBe(first.localId);
  });

  it('round-trips exact localId bytes while rejecting blank identities', () => {
    const input = {
      text: 'send me',
      localId: ' spawn-first:opaque ',
      meta: { model: 'opus' },
    };
    const env = {
      [HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]: serializePendingFirstInputForEnv(input),
    };

    expect(readPendingFirstInputFromEnv(env)).toEqual(input);
    expect(() => serializePendingFirstInputForEnv({ text: 'send me', localId: '   ' })).toThrow(
      'Pending first input local id must not be blank',
    );
  });
  it.each([
    { text: 'TITLE: Mixed Case & punctuation!\r\nDo the work', title: 'Mixed Case & punctuation!', sends: true },
    { text: 'TITLE: Just a name', title: 'Just a name', sends: false },
    { text: '\nTITLE: Ignore me', title: null, sends: true },
    { text: 'Discuss this example\nTITLE: Ignore me', title: null, sends: true },
    { text: 'TITLE:   \nDo the work', title: null, sends: true },
  ])('applies a first-line title before dispatching $text', async ({ text, title, sends }) => {
    const env = {
      [HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]: serializePendingFirstInputForEnv({
        text,
        localId: 'spawn-first:title',
      }),
    };
    const operations: string[] = [];
    const session = {
      updateMetadata: vi.fn<Parameters<ReturnType<typeof createPendingFirstInputCommitter>['commit']>[0]['updateMetadata']>(
        async (update) => {
          operations.push('title');
          const current = {
            summary: { text: 'Provider hint', updatedAt: 1 },
            providerSessionInfoV1: { v: 1, provider: 'codex', sessionId: 'native', title: 'Provider hint', observedAt: 1 },
          };
          expect(update(current as Parameters<typeof update>[0]).summary?.text).toBe(title);
        },
      ),
      enqueueSessionUserMessage: vi.fn(async () => { operations.push('send'); }),
    };
    await createPendingFirstInputCommitter(env).commit(session);
    expect(operations).toEqual([...(title ? ['title'] : []), ...(sends ? ['send'] : [])]);
    if (sends) expect(session.enqueueSessionUserMessage).toHaveBeenCalledWith(expect.objectContaining({
      text: title ? 'Do the work' : text,
    }));
  });

  it('commits the fresh runtime bootstrap as one urgent durable input', async () => {
    const env: NodeJS.ProcessEnv = {
      [HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]: serializePendingFirstInputForEnv({
        text: 'only once',
        localId: 'spawn-first:concurrent',
      }),
    };
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const enqueueSessionUserMessage = vi.fn(async () => blocked);
    const committer = createPendingFirstInputCommitter(env);

    const signal = new AbortController().signal;
    const first = committer.commit({ enqueueSessionUserMessage, updateMetadata: async () => {} }, signal);
    const duplicate = committer.commit({ enqueueSessionUserMessage, updateMetadata: async () => {} });
    expect(enqueueSessionUserMessage).toHaveBeenCalledOnce();
    expect(enqueueSessionUserMessage).toHaveBeenCalledWith({
      text: 'only once',
      localId: 'spawn-first:concurrent',
      meta: { source: 'ui', sentFrom: 'cli' },
      requestedAction: { v: 1, kind: 'send_now' },
      firstInput: { signal },
    });
    expect(committer.hasPendingInput).toBe(true);

    release();
    await Promise.all([first, duplicate]);
    expect(enqueueSessionUserMessage).toHaveBeenCalledOnce();
    expect(committer.hasPendingInput).toBe(false);
    expect(env[HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]).toBeUndefined();
  });
});
