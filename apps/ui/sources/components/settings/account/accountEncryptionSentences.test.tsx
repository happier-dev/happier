import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { McpServerCatalogEntryV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import {
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
const { McpAddNextSteps } = await import('@/components/settings/mcpServers/add/McpAddDetail');
const { McpServerConfigurationSection } = await import('@/components/settings/mcpServers/McpServerConfigurationSection');
const { SkillAddDetailBody } = await import('@/components/settings/skills/add/SkillAddDetailBody');

const serverUrl = 'https://encryption-sentences.test';
const modePath = '/v1/account/encryption';
const localServer = McpServerCatalogEntryV1Schema.parse({
    id: 'example', name: 'example', transport: 'stdio', createdAt: 1, updatedAt: 1, env: {}, stdio: { command: 'serve', args: [] },
});

const surfaces = [
    { name: 'adding an MCP server', element: <McpAddNextSteps savedKey={false} signIn={false} /> },
    { name: 'adding an MCP server with a key', element: <McpAddNextSteps savedKey signIn={false} /> },
    { name: 'an MCP server’s environment', element: <McpServerConfigurationSection draftServer={localServer} secrets={[]} onChangeServer={() => {}} /> },
    { name: 'adding a skill', element: <SkillAddDetailBody title="Review" purpose={null} facts={{ presentation: 'row' }} installs={null}
        outsideReferences={[]} onWhereChange={() => {}} testID="sentences.skill" /> },
];

describe('what a person is told about the encryption of what they save', () => {
    beforeEach(async () => { await home.reset(); invalidateAccountEncryptionModeCache(); });
    afterEach(async () => { await standardCleanup(); invalidateAccountEncryptionModeCache(); await home.reset(); });

    it.each(surfaces.flatMap(surface => (['plain', 'e2ee'] as const).map(mode => ({ ...surface, mode }))))(
        '$name on a $mode Account', async ({ element, mode }) => {
            const serverId = await home.addHome({ serverUrl, name: 'Home', accountId: 'account-a' });
            home.answer(serverId, modePath, { body: { mode, updatedAt: 1 } });
            const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>{element}</InjectedAuthProvider>);
            const claim = /end-to-end encrypted/i;
            if (mode === 'plain') {
                // Not claimed before the Account answers, and not after.
                expect(screen.getTextContent()).not.toMatch(claim);
                await waitForHomeGovernance(() => expect(home.requestsFor(modePath).length).toBeGreaterThan(0));
                await flushHookEffects();
                expect(screen.getTextContent()).not.toMatch(claim);
            } else {
                await waitForHomeGovernance(() => expect(screen.getTextContent()).toMatch(claim));
            }
        });
});
