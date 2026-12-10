import { describe, expect, it, vi } from 'vitest';

import { forkClaudeSdkSessionAtMessage } from './forkAtMessage.js';

const parent = '6b6053d6-8cea-4a81-ac6d-693e92cc544d';
const assistant = '2e3ecc9d-5455-473c-9858-03e173cf4b5b';

vi.mock('node:worker_threads', () => ({
    Worker: class {
        once(event: string, handler: (result: unknown) => void) {
            if (event === 'message') queueMicrotask(() => handler({ kind: 'forked', providerSessionId: parent }));
            return this;
        }
    },
}));

describe('forkClaudeSdkSessionAtMessage', () => {
    it('refuses the parent identity returned by the standalone SDK worker', async () => {
        await expect(forkClaudeSdkSessionAtMessage({
            directory: '/repo', providerSessionId: parent, checkpoint: assistant,
            launchEnv: {}, signal: new AbortController().signal,
        })).rejects.toMatchObject({ code: 'agent_startup_failed' });
    });
});
