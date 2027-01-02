import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { createTestSessionTranscriptSource, renderWithSessionTranscriptSource } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { storage } from '@/sync/domains/state/storage';
import { applySavedSecretCatalogPage, resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { t } from '@/text';

import { SessionActionConfirmationPromptCard } from './SessionActionConfirmationPromptCard';

await loadSyncSingletonForTests();
const before = storage.getState();
afterEach(() => {
    standardCleanup();
    resetSavedSecretCatalogSnapshotsForTests();
    storage.setState(before, true);
});

const scope = { serverId: 'home', accountId: 'guest' };
const firstMessage = 'Check the release notes';

async function renderRequest(input: Record<string, unknown>) {
    storage.setState({ settingsScope: scope });
    storage.getState().applyMachines([
        createMachineFixture({ id: 'machine-session', metadata: { host: 'studio', displayName: 'Studio computer' } as never }),
        createMachineFixture({ id: 'machine-other', metadata: { host: 'build', displayName: 'Build computer' } as never }),
    ], true, { sourceServerId: 'home' });
    applySavedSecretCatalogPage({ scope, observedAt: 1, entries: [{ ref: 'secret-raw', source: 'shared_resource', relationship: 'owner',
        name: 'Production key', kind: 'apiKey', encryptionMode: null, owner: null, accessSources: [], audience: null, ownerAccountId: null,
        revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } }] });
    return await renderWithSessionTranscriptSource(
        <SessionActionConfirmationPromptCard sessionId="session-1" serverId="home" canApprovePermissions request={{
            id: 'action:request-1', tool: 'Happier Action confirmation', kind: 'user_action', source: 'happier_action', createdAt: 1, turnId: 'turn-1',
            arguments: { actionId: 'session.spawn_new', sessionId: 'session-1', turnId: 'turn-1', preview: { kind: 'member_start', workDepth: 1, input: {
                directory: { kind: 'path', path: '/work/release' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                initialInput: { text: firstMessage }, ...input } } },
        }} />,
        createTestSessionTranscriptSource({ sessionId: 'session-1', serverId: 'home', metadata: { path: '/work', host: 'studio', machineId: 'machine-session' },
            interaction: { canSendMessages: true, canApprovePermissions: true },
            authorship: { viewerScope: scope, ownerAccountId: scope.accountId, hasOtherNamedCollaborator: false },
            actions: { respondToPermission: async () => {}, respondToMemberStart: async () => 'answered', answerUserAction: async () => {},
                abort: async () => {}, submitMessage: async () => {} } }));
}

describe('an Agent asking to start a member', () => {
    it('shows the other computer and the saved key by name before Start', async () => {
        const screen = await renderRequest({ executionTarget: { serverId: 'home', machineId: 'machine-other' },
            secretReferenceOverlay: { v: 1, bindings: { OPENAI_API_KEY: { ref: 'secret-raw' } } } });
        const text = screen.getTextContent();
        for (const fact of [t('actionConfirmations.memberStartTitle'), 'Build computer', '/work/release', 'Codex', 'OPENAI_API_KEY', 'Production key', firstMessage]) {
            expect(text).toContain(fact);
        }
        expect(text).not.toMatch(/machine-other|secret-raw/);
        expect(screen.findByTestId('action-confirmation-approve')).toBeTruthy();
        await screen.unmount();
    });

    it('names this Session’s computer when the request leaves it open, and says what has no name here', async () => {
        const screen = await renderRequest({ roleId: 'role-raw', secretReferenceOverlay: { v: 1, bindings: { OPENAI_API_KEY: { ref: 'unknown-raw' } } } });
        const text = screen.getTextContent();
        expect(text).toContain('Studio computer');
        expect(text).toContain(t('common.unavailable'));
        expect(text).not.toMatch(/-raw|machine-session/);
        await screen.unmount();
    });
});
