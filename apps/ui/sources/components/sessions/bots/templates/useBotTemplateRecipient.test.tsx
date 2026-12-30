import { readRoleInlineInstructionsV1, roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { afterEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { act, renderHook } from '@/dev/testkit';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { BotTemplateReleaseV1Schema, projectBotTemplateArtifactHeaderV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { writeNewSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { useBotTemplateRecipient } from './useBotTemplateRecipient';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
const templateModal = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: templateModal }).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
afterEach(async () => { await home?.dispose(); home = undefined; });

describe('mounted template release reader', () => {
    it('recognizes the encrypted-account requirement from the copied Bot’s Template source', async () => {
        home = await createPlainArtifactHomeFixture('https://template-preview-encrypted.test', {
            currentAccount: true,
            handleRequest: async path => path === '/v1/artifacts/encrypted-template'
                ? Response.json({ error: 'recipient_key_unavailable', reason: 'plain_account' }, { status: 409 })
                : null,
        });
        const source = { kind: 'artifact' as const, serverId: home.home.id, artifactId: 'encrypted-template' };
        const hook = await renderHook(() => useBotTemplateRecipient(source, home!.home.id));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().failed).toBe(true));
            expect(hook.getCurrent().refusal).toBe('plain_account');
        } finally {
            await hook.unmount();
        }
    });

    it('opens one addressed release without creating anything and retains it when an explicit refresh fails', async () => {
        home = await createPlainArtifactHomeFixture('https://template-preview.test', { currentAccount: true });
        const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '',
            content: { v: 1, identity: { name: 'Garden', description: 'Garden advice' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
                memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } } });
        const artifact = { v: 1 as const, state: 'released' as const, release };
        home.boundary.replaceStoredRow({ id: 'released-template', ownerAccountId: 'artifact-account', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(artifact)), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(artifact) }), bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1 });
        const source = { kind: 'artifact' as const, serverId: home.home.id, artifactId: 'released-template' };
        const hook = await renderHook(() => useBotTemplateRecipient(source, home!.home.id));
        await vi.waitFor(() => expect(hook.getCurrent().execution.ready).toBe(true));
        await vi.waitFor(() => expect(readRoleInlineInstructionsV1(hook.getCurrent().preview?.release.content.startsAs.role.instructions ?? [])).toBe('Grow herbs'));
        expect(home.boundary.list()).toHaveLength(1);
        const loaded = hook.getCurrent().preview;
        home.boundary.clear();
        await act(async () => { await hook.getCurrent().reload(); });
        expect(hook.getCurrent().failed).toBe(true);
        expect(hook.getCurrent().preview).toBe(loaded);
        expect(home.boundary.list()).toHaveLength(0);
        await hook.unmount();
    });

    it('aaw-ao-refreshes a refused stale template start without changing the saved first message', async () => {
        const { useBotTemplateDraft } = await import('./useBotTemplateDraft');
        const { seedNewSessionDraftV1 } = await import('@/components/sessions/new/newSessionDraftSeed');
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        await prepareSessionDraftPersistenceStorage();
        home = await createPlainArtifactHomeFixture('https://template-draft-version.test', { currentAccount: true,
            serverFeatures: createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } } }),
        });
        const scope = { serverId: home.home.id, accountId: 'artifact-account' };
        const source = { kind: 'artifact' as const, serverId: scope.serverId, artifactId: 'current-template' };
        const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '1.1.0', releasedAtMs: 2, changelog: '', content: {
            v: 1, identity: { name: 'Garden', description: 'Garden advice' }, startsAs: {
                preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
                role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' },
                    workspaceWrites: 'deny', secondOpinion: 'off', enabled: true }, skills: [],
            }, memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] },
        } });
        const artifact = { v: 1 as const, state: 'released' as const, release };
        home.boundary.replaceStoredRow({ id: source.artifactId, ownerAccountId: scope.accountId, access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(artifact)), headerVersion: 2,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(artifact) }), bodyVersion: 2,
            seq: 2, createdAt: 1, updatedAt: 2 });
        const words = 'Plan a windowsill garden';
        const address = { source, version: '1.0.0' };
        const draftId = seedNewSessionDraftV1({ scope, seed: { botTemplate: address, prompt: { text: words, mode: 'replace' } } });
        if (!draftId) throw new Error('Expected the addressed Bot draft');
        const hook = await renderHook(() => useBotTemplateDraft({ address, draftId, scope, serverId: scope.serverId,
            computer: { state: 'ready' }, machineId: 'garden-machine' }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().model?.status).toBe('ready'));
            const execute = hook.getCurrent().execute?.();
            if (!execute) throw new Error('Expected the template start entry point');
            await act(async () => {
                await expect(execute({ creationKey: SessionCreationKeyV1Schema.parse('garden-awaits-person'), directory: { kind: 'managed' },
                    executionTarget: { serverId: scope.serverId, machineId: 'garden-machine' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                }, { surface: 'ui', authority: 'present_user', expectedAccountId: scope.accountId, actionRequestId: 'garden-start' }))
                    .resolves.toMatchObject({ ok: false, errorCode: 'version_mismatch' });
            });
            expect(hook.getCurrent().model?.changed).toBe(true);
            expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({ input: words, botTemplate: { source, version: '1.1.0' } });
            expect(home.boundary.list()).toHaveLength(1);
        } finally {
            await hook.unmount();
        }
    });

    it('uses the scoped Connect sheet to repair a required MCP key before releasing Send', async () => {
        const { useBotTemplateDraft } = await import('./useBotTemplateDraft');
        home = await createPlainArtifactHomeFixture('https://template-draft-mcp-key.test', { currentAccount: true });
        const scope = { serverId: home.home.id, accountId: 'artifact-account' };
        const source = { kind: 'artifact' as const, serverId: scope.serverId, artifactId: 'search-template' };
        const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '', content: {
            v: 1, identity: { name: 'Search', description: 'Search the index' }, startsAs: {
                preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Search', createdAt: 1, updatedAt: 1 }),
                role: { name: 'Search', instructions: roleInstructionsFromTextV1('Search the index'), runsAs: { kind: 'session' },
                    workspaceWrites: 'deny', secondOpinion: 'off', enabled: true }, skills: [],
            }, memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [{
                key: 'search', name: 'Search', requirement: 'required', purpose: 'Search the index', skipConsequence: 'Cannot search',
                definition: { name: 'search', transport: 'stdio', stdio: { command: { kind: 'literal', value: 'search-mcp' }, args: [] },
                    env: { TOKEN: { kind: 'input', key: 'token' } },
                    inputs: [{ key: 'token', label: 'Search token', purpose: 'Authenticate search', secret: true, required: true }] },
            }] },
        } });
        const artifact = { v: 1 as const, state: 'released' as const, release };
        home.boundary.replaceStoredRow({ id: source.artifactId, ownerAccountId: scope.accountId, access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(artifact)), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(artifact) }), bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1 });
        const address = { source, version: release.version };
        // The window reads its template from the stored draft; a chosen key is kept there.
        writeNewSessionDraft({ scope, draftId: 'required-search-draft', patch: { botTemplate: address }, materializationIntent: 'seeded' });
        const hook = await renderHook(() => useBotTemplateDraft({
            address, draftId: 'required-search-draft', scope, serverId: scope.serverId,
            computer: { state: 'ready' }, machineId: 'search-machine',
        }));
        const resume = vi.fn(async () => {});
        const reject = vi.fn();
        let reply: ((outcome: { kind: 'selected'; secretRef: string }) => void) | undefined;
        templateModal.show.mockImplementation((config: { props: import('@/components/settings/connectedServices/setup/ConnectedServiceSetupModal').ConnectSheetContentProps }) => {
            reply = config.props.onResult;
            return 'test-connect-sheet';
        });
        try {
            await vi.waitFor(() => expect(hook.getCurrent().model?.needs).toMatchObject([{ key: 'mcp:search', state: 'missing' }]));
            let pending!: Promise<void>;
            await act(async () => { pending = hook.getCurrent().requestSend(resume, reject); });
            expect(hook.getCurrent().model?.askedAtSend).toBe('mcp:search');
            await act(async () => { hook.getCurrent().model?.repairAndSend(); });
            expect(templateModal.show).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({
                request: { intent: 'link', scope, service: { kind: 'key', suggestedName: 'Search token' } },
            }) }));
            expect(resume).not.toHaveBeenCalled();
            await act(async () => { reply?.({ kind: 'selected', secretRef: 'search-credential' }); });
            await vi.waitFor(() => expect(resume).toHaveBeenCalledOnce());
            await pending;
            expect(hook.getCurrent().model?.needs).toMatchObject([{ key: 'mcp:search', state: 'ready' }]);
        } finally {
            await hook.unmount();
        }
    });

    it('names a refused open (deleted or no longer shared) instead of offering a retry that cannot succeed', async () => {
        home = await createPlainArtifactHomeFixture('https://template-preview-refused.test', { currentAccount: true });
        const source = { kind: 'artifact' as const, serverId: home.home.id, artifactId: 'deleted-template' };
        const hook = await renderHook(() => useBotTemplateRecipient(source, home!.home.id));
        await vi.waitFor(() => expect(hook.getCurrent().failed).toBe(true));
        expect(hook.getCurrent().refusal).toBe('not_found');
        expect(hook.getCurrent().preview).toBeNull();
        await hook.unmount();
    });
});
import '@/sync/syncEngine';
