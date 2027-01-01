import { describe, expect, it, vi } from 'vitest';

import { HAPPIER_DAEMON_INITIAL_TITLE_FILE_ENV_KEY } from '@/agent/runtime/sessionAttachPaths';
import type { Metadata } from '@/api/types';
import { createInitialSessionTitleFile } from '@/daemon/sessionAttachFile';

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
    const committer = await createPendingFirstInputCommitter(env);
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
    const title = 'A  multiline\ntitle';
    const startupFile = await createInitialSessionTitleFile(title);
    const env = {
      [HAPPIER_DAEMON_INITIAL_TITLE_FILE_ENV_KEY]: startupFile.filePath,
      [HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]: serializePendingFirstInputForEnv({
        text: 'TITLE: Different title\nDo the work',
        localId: 'spawn-first:title',
      }),
    };
    const enqueueSessionUserMessage = vi.fn(async () => {});
    try {
      const readResumedConversationTitle = vi.fn(async () => 'Prior conversation');
      const committer = await createPendingFirstInputCommitter(env, { readResumedConversationTitle });
      const metadata = { path: '/repo', host: 'runner' } as Metadata;

      expect(committer.prepareNewSessionMetadata(metadata).summary?.text).toBe(title);
      expect(env[HAPPIER_DAEMON_INITIAL_TITLE_FILE_ENV_KEY]).toBeUndefined();
      await committer.seedResumedConversationTitle({ updateMetadata: async () => { throw new Error('Unexpected title publication'); } });
      expect(readResumedConversationTitle).not.toHaveBeenCalled();
      await committer.commit({ enqueueSessionUserMessage });
      expect(enqueueSessionUserMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'Do the work' }));
    } finally {
      await startupFile.cleanup();
    }
  });

  it.each([null, 'A name chosen during startup'])(
    'delivers the first input while the resumed title is pending and preserves a concurrent title %s',
    async (chosenTitle) => {
      const initialMetadata = { path: '/repo', host: 'runner' } as Metadata;
      let metadata = initialMetadata;
      let finishRead!: (title: string | null) => void;
      const titleRead = new Promise<string | null>(resolve => { finishRead = resolve; });
      const readTitle = vi.fn(() => titleRead);
      const env: NodeJS.ProcessEnv = {
        [HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]: serializePendingFirstInputForEnv({
          text: 'Continue', localId: 'spawn-first:resume',
        }),
      };
      const creating = createPendingFirstInputCommitter(env, { readResumedConversationTitle: readTitle });
      const ready = await Promise.race([
        creating,
        new Promise<null>(resolve => setImmediate(() => resolve(null))),
      ]);
      try {
        expect(ready).not.toBeNull();
        if (!ready) return;
        expect(ready.prepareNewSessionMetadata(initialMetadata)).toBe(initialMetadata);
        const publication = ready.seedResumedConversationTitle({
          updateMetadata: async (update) => { metadata = update(metadata); },
        });
        const enqueueSessionUserMessage = vi.fn(async () => {});
        await ready.commit({ enqueueSessionUserMessage });
        expect(enqueueSessionUserMessage).toHaveBeenCalledWith(expect.objectContaining({ text: 'Continue' }));
        expect(metadata).toBe(initialMetadata);
        if (chosenTitle) metadata = { ...metadata, summary: { text: chosenTitle, updatedAt: 123 } };
        finishRead('Prior conversation');
        await publication;
        expect(metadata.summary?.text).toBe(chosenTitle ?? 'Prior conversation');
      } finally {
        finishRead(null);
        await creating;
      }
    },
  );

  it.each([
    { text: 'TITLE: Chosen name\nContinue', existingSession: false, title: 'Chosen name' },
    { text: 'Continue', existingSession: true, title: undefined },
  ])('skips resumed title lookup when startup already decides the title ($text, $existingSession)', async ({ text, existingSession, title }) => {
    const metadata = { path: '/repo', host: 'runner' } as Metadata;
    const env: NodeJS.ProcessEnv = {
      [HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]: serializePendingFirstInputForEnv({ text, localId: 'spawn-first:resume' }),
    };
    const readResumedConversationTitle = vi.fn(async () => 'Prior conversation');
    const committer = await createPendingFirstInputCommitter(env, { existingSession, readResumedConversationTitle });
    expect(committer.prepareNewSessionMetadata(metadata).summary?.text).toBe(title);
    await committer.seedResumedConversationTitle({ updateMetadata: async () => { throw new Error('Unexpected title publication'); } });
    expect(readResumedConversationTitle).not.toHaveBeenCalled();
  });

  it('still commits the first prompt if its optional title file disappears', async () => {
    const startupFile = await createInitialSessionTitleFile('A title');
    await startupFile.cleanup();
    const input = { text: 'Keep this prompt unchanged', localId: 'spawn-first:missing-title' };
    const env = {
      [HAPPIER_DAEMON_INITIAL_TITLE_FILE_ENV_KEY]: startupFile.filePath,
      [HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]: serializePendingFirstInputForEnv(input),
    };
    const enqueueSessionUserMessage = vi.fn(async () => {});

    const committer = await createPendingFirstInputCommitter(env);
    await committer.commit({ enqueueSessionUserMessage });

    expect(env[HAPPIER_DAEMON_INITIAL_TITLE_FILE_ENV_KEY]).toBeUndefined();
    expect(enqueueSessionUserMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(input));
  });

  it('preserves input text and metadata on an existing Session', async () => {
    const input = { text: 'TITLE: Leave this intact', localId: 'spawn-first:attach' };
    const env = { [HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY]: serializePendingFirstInputForEnv(input) };
    const metadata = { path: '/repo', host: 'runner' } as Metadata;
    const committer = await createPendingFirstInputCommitter(env, { existingSession: true });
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
    const committer = await createPendingFirstInputCommitter(env);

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
