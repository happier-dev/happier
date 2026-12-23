import { describe, expect, it, vi } from 'vitest';

import type { Metadata } from '@/api/types';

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
    const metadata = { path: '/repo', host: 'runner' } as Metadata;
    const enqueueSessionUserMessage = vi.fn(async () => {});
    const committer = createPendingFirstInputCommitter(env);
    expect(committer.prepareNewSessionMetadata(metadata).summary?.text).toBe(title ?? undefined);
    await committer.commit({ enqueueSessionUserMessage });
    if (sends) {
      expect(enqueueSessionUserMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        text: title ? 'Do the work' : text,
      }));
    } else {
      expect(enqueueSessionUserMessage).not.toHaveBeenCalled();
    }
  });

  it('applies the explicit launch title before dispatching only the prompt body', async () => {
    const env = {
      HAPPIER_DAEMON_INITIAL_TITLE_V1_JSON: JSON.stringify('A  multiline\ntitle'),
      [HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]: serializePendingFirstInputForEnv({
        text: 'TITLE: Different title\nDo the work',
        localId: 'spawn-first:title',
      }),
    };
    const enqueueSessionUserMessage = vi.fn(async () => {});
    const committer = createPendingFirstInputCommitter(env);
    const metadata = { path: '/repo', host: 'runner' } as Metadata;

    expect(committer.prepareNewSessionMetadata(metadata).summary?.text).toBe('A  multiline\ntitle');
    expect(env.HAPPIER_DAEMON_INITIAL_TITLE_V1_JSON).toBeUndefined();
    await committer.commit({ enqueueSessionUserMessage });
    expect(enqueueSessionUserMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'Do the work' }));
  });

  it('preserves input text and metadata on an existing Session', async () => {
    const input = { text: 'TITLE: Leave this intact', localId: 'spawn-first:attach' };
    const env = { [HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]: serializePendingFirstInputForEnv(input) };
    const metadata = { path: '/repo', host: 'runner' } as Metadata;
    const committer = createPendingFirstInputCommitter(env, { existingSession: true });
    const enqueueSessionUserMessage = vi.fn(async () => {});

    expect(committer.prepareNewSessionMetadata(metadata)).toBe(metadata);
    await committer.commit({ enqueueSessionUserMessage });
    expect(enqueueSessionUserMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(input));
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
    const first = committer.commit({ enqueueSessionUserMessage }, signal);
    const duplicate = committer.commit({ enqueueSessionUserMessage });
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
