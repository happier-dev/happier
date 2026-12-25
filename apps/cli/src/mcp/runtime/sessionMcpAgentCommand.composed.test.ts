import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { runSessionMcpAgentCommandScenario } from './sessionMcpAgentCommand.testkit';

// Daemon IPC is outside the Session process.
vi.mock('@/daemon/controlClient', async importOriginal => ({
    ...await importOriginal<typeof import('@/daemon/controlClient')>(),
    readDaemonPluginCatalog: async () => ({ kind: 'available', plugins: [], tools: [] }),
    requestDaemonPluginActionExecution: async () => ({ matched: false }),
}));

it("answers a command only while it runs in the Session's own Agent, by its process and without a key", async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-agent-command-'));
    const session = Object.assign(createMutableApiSessionClientFixture({ sessionId: 'c777777777777777777777794', metadata: createTestMetadata() }),
        { ownAccountId: 'account-owner', getWorkDepth: () => 0 });
    try {
        const { asked, context } = await runSessionMcpAgentCommandScenario({ session, directory });
        expect(asked).toEqual({
            outsideTheAgent: null,
            inTheAgent: expect.objectContaining({ guestTurn: false, account: expect.objectContaining({ accountId: 'account-owner' }) }),
            afterTheAgent: null,
            afterTheSession: null,
        });
        expect(context).not.toHaveProperty('bearerToken');
    } finally {
        await session.close();
        await rm(directory, { recursive: true, force: true });
    }
}, 60_000);
