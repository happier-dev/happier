import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import 'fake-indexeddb/auto';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { useBotTemplateDraftCommands } from './useBotTemplateDraftCommands';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { BotTemplateReleaseV1Schema, projectBotTemplateArtifactHeaderV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { act, createMachineFixture } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { MachineSetupObservationV1Schema } from '@happier-dev/protocol/machines/setup/machineSetupObservationV1';
import { useBotTemplateDraft } from './useBotTemplateDraft';
import { writeNewSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);


vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

describe('template draft commands', () => {
    it('lets the mounted Bot draft commands update the same setup the person sees', async () => {
        const home = await createPlainArtifactHomeFixture('https://template-setup-commands.test', { currentAccount: true });
        const scope = { serverId: home.home.id, accountId: 'artifact-account' };
        const authority = captureActiveServerAccountScopeLifetime();
        if (!authority) throw new Error('Expected the mounted draft Account lifetime');
        const source = { kind: 'artifact' as const, serverId: scope.serverId, artifactId: 'command-template' };
        const recipe = { pluginId: 'com.example.tools', recipeId: 'git', revision: '1' };
        storage.getState().applyMachines([createMachineFixture({ id: 'garden-machine', activeAt: Date.now(), daemonState: {
            setup: MachineSetupObservationV1Schema.parse({ version: 1, desiredRevision: 0, status: 'satisfied',
                recipes: [{ ref: recipe, status: 'satisfied', steps: [{ stepId: 'git', status: 'satisfied',
                    packages: [{ manager: 'apt', name: 'git', present: true, version: '2.47.1' }] }] }] }),
        } })], false, { sourceServerId: scope.serverId });
        const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '', content: {
            v: 1, identity: { name: 'Search', description: 'Search the index' }, startsAs: {
                preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Search', createdAt: 1, updatedAt: 1 }),
                role: { name: 'Search', instructions: roleInstructionsFromTextV1('Search the index'), runsAs: { kind: 'session' },
                    workspaceWrites: 'deny', secondOpinion: 'off', enabled: true }, skills: [],
            }, memoryRules: [], needs: { software: [{ key: 'git', name: 'Git', recipe,
                requirement: 'required', purpose: 'Read history', skipConsequence: 'History is unavailable' }], connectedAccounts: [], mcpServers: [{
                key: 'search', name: 'Search', requirement: 'required', purpose: 'Search the index', skipConsequence: 'Cannot search',
                definition: { name: 'search', transport: 'stdio', stdio: { command: { kind: 'literal', value: 'search-mcp' }, args: [] }, env: {}, inputs: [] },
            }] },
        } });
        const artifact = { v: 1 as const, state: 'released' as const, release };
        home.boundary.replaceStoredRow({ id: source.artifactId, ownerAccountId: scope.accountId, access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(artifact)), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(artifact) }), bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl))!;
        let commands: ReturnType<typeof useCurrentUiContextComposedCommands> = [];
        let draft: ReturnType<typeof useBotTemplateDraft> | undefined;
        const address = { source, version: release.version };
        const draftId = 'setup-command-draft';
        await prepareSessionDraftPersistenceStorage();
        writeNewSessionDraft({ scope, draftId, patch: { botTemplate: StrictJsonValueSchema.parse(address) }, materializationIntent: 'seeded' });
        function Draft() {
            draft = useBotTemplateDraft({ address, draftId, scope,
                serverId: scope.serverId, computer: { state: 'ready' }, machineId: 'garden-machine' });
            return null;
        }
        function ObserveCommands() { commands = useCurrentUiContextComposedCommands(); return null; }
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextCommandsProvider authority={authority}>
                <Draft /><ObserveCommands />
            </CurrentUiContextCommandsProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        try {
            await vi.waitFor(() => expect(draft?.model?.needs).toMatchObject([{ key: 'software:git', state: 'ready' }, { key: 'mcp:search', state: 'missing' }]));
            const patch = commands.find(command => command.title === 'common.edit')?.command;
            const read = commands.find(command => command.title === 'common.details')?.command;
            expect(patch?.kind).toBe('hostLocal');
            if (patch?.kind !== 'hostLocal' || read?.kind !== 'hostLocal') throw new Error('Expected the active draft commands');
            await act(async () => {
                await expect(patch.invoke({ signal: new AbortController().signal, context: {}, input: { selections: {
                    software: [], accounts: [], mcpServers: [{ key: 'search', selection: { action: 'bind', inputs: {} } }],
                } } })).resolves.toMatchObject({ ok: true });
            });
            expect(draft?.model?.needs).toMatchObject([{ key: 'software:git', state: 'ready' }, { key: 'mcp:search', state: 'ready' }]);
            await expect(read.invoke({ signal: new AbortController().signal, context: {} })).resolves.toMatchObject({
                ok: true, result: { source, expectedVersion: release.version,
                    selections: { software: [{ key: 'git', selection: { action: 'install' } }],
                        mcpServers: [{ key: 'search', selection: { action: 'bind' } }] } },
            });
        } finally {
            await screen.unmount();
            await home.dispose();
        }
    });

    it('projects native optional draft members into strict JSON at the command read boundary', async () => {
        const home = await serveActionHomes({ homes: [{ key: 'draft', serverUrl: 'https://template-draft.test', accountId: 'reader' }],
            route: request => request.path === '/v1/kv/bulk' ? Response.json({ values: [] }) : undefined });
        const server = home.homes.draft!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const authority = captureActiveServerAccountScopeLifetime();
        if (!authority) throw new Error('Expected the mounted draft Account lifetime');
        const isCurrent = authority.isCurrent;
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        let commands: ReturnType<typeof useCurrentUiContextComposedCommands> = [];
        function Draft() {
            useBotTemplateDraftCommands({ kind: 'setup', isCurrent,
                read: () => ({ engine: { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: undefined }, firstTask: undefined,
                    selections: { software: [], accounts: [], mcpServers: [] } }), patch: () => false });
            return null;
        }
        function ObserveCommands() { commands = useCurrentUiContextComposedCommands(); return null; }
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextCommandsProvider authority={authority}>
                <Draft /><ObserveCommands />
            </CurrentUiContextCommandsProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        try {
            const read = commands.find(command => command.title === 'common.details')?.command;
            if (read?.kind !== 'hostLocal') throw new Error('Expected the mounted read command');
            const result = await read.invoke({ signal: new AbortController().signal, context: {} });
            expect(result.ok).toBe(true);
            if (!result.ok) throw new Error('Expected the draft read to succeed');
            expect(StrictJsonValueSchema.safeParse(result.result).success).toBe(true);
            expect(result.result).toEqual({ engine: { agentTargetKey: 'agent:happier.agent.codex/codex' },
                selections: { software: [], accounts: [], mcpServers: [] } });
        } finally {
            await screen.unmount();
            retireActiveServerAccountScopeLifetime();
            await home.dispose();
        }
    });
});
