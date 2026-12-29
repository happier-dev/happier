import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import 'fake-indexeddb/auto';
import nacl from 'tweetnacl';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint} from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { McpServersSettingsV1Schema} from '@happier-dev/protocol/mcp/servers/settingsV1';
import { SavedSecretResourceMaterialV1Schema, SavedSecretResourceOwedEnvelopeCensusResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { renderScreen } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { SecretsSettingsPage, type SecretsSettingsPageProps } from '@/components/settings/secrets/SecretsSettingsPage';
import { SavedSecretAccessEditor } from '@/components/secrets/SavedSecretAccessEditor';
import { SavedSecretCreateEditor } from '@/components/secrets/SavedSecretCreateEditor';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { Modal } from '@/modal';
import { t } from '@/text';
import { storage } from '@/sync/domains/state/storage';
import { settingsParse } from '@/sync/domains/settings/settings';
import { recordItemShare } from '@/sync/ops/teams/shareRecordTransport';
import { resetSavedSecretCatalogEngineForTests } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { getSavedSecretCatalogSnapshot } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import Screen from './secrets';

installDisconnectedServerSocketBoundary();
const routeParams = vi.hoisted(() => ({ secret: undefined as string | undefined }));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});
vi.mock('expo-crypto', async (importOriginal) => ({
    ...await importOriginal<typeof import('expo-crypto')>(),
    // Node has no Expo native module; keep real randomness at that SDK boundary.
    randomUUID: () => crypto.randomUUID(),
}));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ params: () => routeParams, router: { push: vi.fn() } }).module;
});
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock();
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});
await loadSyncSingletonForTests();

const PageComponent = Reflect.get(SecretsSettingsPage, 'type') as React.ComponentType<SecretsSettingsPageProps>;
const AccessComponent = Reflect.get(SavedSecretAccessEditor, 'type') as React.ComponentType<React.ComponentProps<typeof SavedSecretAccessEditor>>;
const CreateComponent = Reflect.get(SavedSecretCreateEditor, 'type') as React.ComponentType<React.ComponentProps<typeof SavedSecretCreateEditor>>;
const ownerCorrupt = {
    materialStatus: 'resource_corrupt', relationship: 'owner',
    repair: { kind: 'delete_resource', resourceId: 'opaque-corrupt-row', expectedRevision: -3 },
} as const;
const ownerSecretRef = 'happier:shared-secret:v1:resource-a';
const resourcesPath = '/v1/account/saved-secrets/resources';
const owedEnvelopesPath = `${resourcesPath}/envelope-census/owed`;

describe('SecretsSettingsScreen shared feature decision', () => {
    let account: Awaited<ReturnType<typeof createSecretSettingsTestHarness>> | undefined;
    const screens: Array<Awaited<ReturnType<typeof renderScreen>>> = [];
    const initialStorage = storage.getState();
    beforeEach(() => {
        vi.clearAllMocks();
        routeParams.secret = undefined;
    });
    afterEach(async () => {
        for (const screen of screens.splice(0).reverse()) await screen.unmount();
        resetSavedSecretCatalogEngineForTests();
        resetSavedSecretCatalogSnapshotsForTests();
        await account?.dispose();
        account = undefined;
        storage.setState(initialStorage, true);
    });
    async function render(options: Parameters<typeof createSecretSettingsTestHarness>[0] = {}, resourceMode?: 'plain' | 'e2ee') {
        account = await createSecretSettingsTestHarness({ ...options, settings: options.settings ?? settingsParse({
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
                approvalWaivedSurfaces: { 'secrets.shared.create': ['ui'], 'secrets.shared.promote': ['ui'] } }),
        }) });
        if (resourceMode) await account.addOwnerResource(resourceMode);
        const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}><Screen /></InjectedAuthProvider>);
        screens.push(screen);
        const page = (): SecretsSettingsPageProps => screen.tree.findByType<typeof PageComponent>(PageComponent).props;
        if (options.sharedEnabled !== false && !options.rejectSettingsWrites) {
            await vi.waitFor(() => expect(page().onManageAccessShared).toBeTypeOf('function'));
        }
        if (resourceMode) await vi.waitFor(() => expect(page().sharedEntries).toHaveLength(1));
        return { screen, page, account };
    }
    async function nextAccount() {
        for (const screen of screens.splice(0).reverse()) await screen.unmount();
        resetSavedSecretCatalogEngineForTests();
        resetSavedSecretCatalogSnapshotsForTests();
        await account?.dispose();
        account = undefined;
    }

    it('opens the grant picker for a private resource and writes nothing until it is saved', async () => {
        routeParams.secret = ownerSecretRef;
        const { screen, page, account } = await render({}, 'plain');
        const secret = page().sharedEntries[0];
        const resourcesBeforeOpening = [...account.resources];
        const settingsWritesBeforeOpening = [...account.settingsWrites];
        await screen.pressByTestIdAsync(`saved-secret:${secret.ref}:manageAccess`);
        const editor = screen.tree.findByType(AccessComponent).props;
        expect(storage.getState().settingsScope).toEqual(account.scope);
        expect(storage.getState().settingsVersion).not.toBeNull();
        expect(editor.target).toEqual({ kind: 'shared', entry: secret });
        expect(editor.scope).toEqual(account.scope);
        expect(page().accessEditor?.key).toBe(secret.ref);
        expect(account.settingsWrites).toEqual(settingsWritesBeforeOpening);
        expect(account.resources).toEqual(resourcesBeforeOpening);
        await screen.pressByTestIdAsync('saved-secret-access-cancel');
        expect(page().accessEditor).toBeNull();
        expect(screen.tree.findAllByType(AccessComponent)).toHaveLength(0);
        expect(account.settingsWrites).toEqual(settingsWritesBeforeOpening);
        expect(account.request.mock.calls.some(([url]) => new URL(String(url)).pathname.endsWith('/promote'))).toBe(false);
    });

    it('keeps private resource editing available when Teams is disabled', async () => {
        const { screen, page } = await render({ sharedEnabled: false });
        expect(page().onRenamePersonal).toBeTypeOf('function');
        expect(page().onRotatePersonal).toBeTypeOf('function');
        expect(page().onDeletePersonal).toBeTypeOf('function');
        await act(async () => { page().onAdd(); });
        const editor = screen.tree.findByType(CreateComponent).props;
        expect(editor.onCreatePersonal).toBeTypeOf('function');
        expect(editor.sharedAvailable).toBe(true);
        expect(page().onRenameShared).toBeTypeOf('function');
        expect(page().onRotateShared).toBeTypeOf('function');
        expect(page().onManageAccessShared).toBeTypeOf('function');
        expect(page().onDeleteShared).toBeTypeOf('function');
        expect(page().onRetrySharedCatalog).toBeTypeOf('function');
        expect(page().approvalId).toBeNull();
    });

    it('exposes shared mutations when the exact Home decision is enabled', async () => {
        const { screen, page } = await render();
        await act(async () => { page().onAdd(); });
        expect(screen.tree.findByType(CreateComponent).props.sharedAvailable).toBe(true);
        expect(page().onRenameShared).toBeTypeOf('function');
        expect(page().onRotateShared).toBeTypeOf('function');
        expect(page().onManageAccessShared).toBeTypeOf('function');
        expect(page().onDeleteShared).toBeTypeOf('function');
    });

    it('keeps the catalog and retry available without opening material or changing a retained source', async () => {
        const rawSettings = { secrets: [{ id: 'future-material',
            name: 'Retained source', kind: 'token', encryptedValue: { _isSecretValue: true, encryptedValue: { t: 'future-secret-envelope', c: 'opaque' } },
            createdAt: 1, updatedAt: 1 }] };
        const { screen, page, account } = await render({ rawSettings, settings: settingsParse(rawSettings) }, 'plain');
        await vi.waitFor(() => expect(getSavedSecretCatalogSnapshot(account.scope)).toMatchObject({
            status: 'ready',
        }));
        const catalogReads = () => account.request.mock.calls.filter(([url]) => new URL(String(url)).pathname === resourcesPath).length;
        const readsBeforeRetry = catalogReads();
        expect(page().onRetrySharedCatalog).toBeTypeOf('function');
        await act(async () => { page().onRetrySharedCatalog?.(); });
        await vi.waitFor(() => expect(catalogReads()).toBeGreaterThan(readsBeforeRetry));
        expect(account.settingsWrites).toEqual([]);
        expect(account.promotions).toEqual([]);
        expect(page().sharedEntries).toEqual([expect.objectContaining({ ref: ownerSecretRef, materialStatus: 'ready' })]);
        expect(account.request.mock.calls.some(([url]) => new URL(String(url)).pathname === `${resourcesPath}/materials`)).toBe(false);
        expect(account.persistedRawSettings).toMatchObject(rawSettings);
        await act(async () => { page().onAdd(); });
        expect(screen.tree.findByType(CreateComponent).props.sharedAvailable).toBe(true);
    });

    it('preserves exact shared-secret rotation bytes, including an all-whitespace value', async () => {
        const { page, account } = await render({}, 'plain');
        vi.mocked(Modal.confirm).mockResolvedValue(true);
        await act(async () => { await page().onRotateShared?.(page().sharedEntries[0], '  token\n'); });
        await vi.waitFor(() => expect(account.updates).toHaveLength(1));
        expect(account.updates[0].storedContent).toEqual({ t: 'plain', v: { v: 1, name: 'Shared token', kind: 'token', value: '  token\n' }, storage: { kind: 'value' } });
        await vi.waitFor(() => expect(page().sharedEntries[0].revision).toBe(4));
        await act(async () => { await page().onRotateShared?.(page().sharedEntries[0], '   '); });
        await vi.waitFor(() => expect(account.updates).toHaveLength(2));
        expect(account.updates[1].storedContent).toEqual({ t: 'plain', v: { v: 1, name: 'Shared token', kind: 'token', value: '   ' }, storage: { kind: 'value' } });
        expect(account.resources[0]).toEqual(expect.objectContaining({ storedContent: account.updates[1].storedContent }));
    });

    it('confirms the trust change before an end-to-end encrypted secret becomes Home-managed', async () => {
        const { page, account } = await render({ mode: 'e2ee' }, 'e2ee');
        vi.mocked(Modal.confirm).mockResolvedValue(false);
        await act(async () => { page().onMakeSharedHomeManaged?.(page().sharedEntries[0]); });
        expect(Modal.confirm).toHaveBeenCalledTimes(1);
        expect(account.updates).toEqual([]);
        expect(account.resources[0]).toEqual(expect.objectContaining({ encryptionMode: 'e2ee' }));
        vi.mocked(Modal.confirm).mockResolvedValue(true);
        await act(async () => { page().onMakeSharedHomeManaged?.(page().sharedEntries[0]); });
        await vi.waitFor(() => expect(account.updates).toHaveLength(1));
        expect(account.updates[0]).toEqual(expect.objectContaining({ resourceId: 'resource-a', expectedRevision: 3, toMode: 'plain',
            storedContent: { t: 'plain', v: { v: 1, name: 'Shared token', kind: 'token', value: 'shared-value' }, ownerProof: expect.stringMatching(/^[A-Za-z0-9_-]+$/), storage: { kind: 'value' } } }));
        await vi.waitFor(() => expect(page().sharedEntries[0].encryptionMode).toBe('plain'));
        await act(async () => { page().onEncryptShared?.(page().sharedEntries[0]); });
        await vi.waitFor(() => expect(account.updates).toHaveLength(2));
        expect(account.updates[1]).toEqual(expect.objectContaining({ expectedRevision: 4, toMode: 'e2ee', storedContent: { t: 'encrypted', c: expect.any(String), storage: { kind: 'value' } } }));
        expect(JSON.stringify(account.updates[1])).not.toContain('shared-value');
        await vi.waitFor(() => expect(page().sharedEntries[0]).toMatchObject({
            ref: ownerSecretRef, encryptionMode: 'e2ee', materialStatus: 'ready', revision: 5,
        }));
        const resource = account.resources[0];
        if (!resource || !('resourceId' in resource) || !resource.recipientEnvelope || !account.encryption) {
            throw new Error('Expected the converted resource and its owner envelope');
        }
        const resourceDataKey = await account.encryption.decryptEncryptionKey(resource.recipientEnvelope.encryptedDataKey,
            { ...account.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive' });
        if (!resourceDataKey) throw new Error('Expected to open the owner envelope');
        const { openSavedSecretResourceStoredContentV1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceContentV1');
        expect(openSavedSecretResourceStoredContentV1({ resourceId: resource.resourceId, mode: 'e2ee',
            storedContent: resource.storedContent, resourceDataKey })).toMatchObject({ value: 'shared-value' });
        expect(vi.mocked(Modal.confirm).mock.calls.filter(([title]) => title === t('secrets.catalog.convertToPlainTitle'))).toHaveLength(2);
    });

    it('offers each conversion direction only where the Account and the Home policy allow it', async () => {
        const plain = await render();
        expect(plain.page().onEncryptShared).toBeUndefined();
        expect(plain.account.encryption).toBeNull();
        await nextAccount();
        const requiredE2ee = await render({ mode: 'e2ee', plaintextStorageEnabled: false });
        expect(requiredE2ee.page().onMakeSharedHomeManaged).toBeUndefined();
        expect(requiredE2ee.page().onEncryptShared).toBeTypeOf('function');
        await nextAccount();
        const both = await render({ mode: 'e2ee', plaintextStorageEnabled: true });
        expect(both.page().onMakeSharedHomeManaged).toBeTypeOf('function');
        expect(both.page().onEncryptShared).toBeTypeOf('function');
    });

    it('preserves Home-managed custody with confirmation when rotating or renaming a plain secret on an E2EE Account', async () => {
        const { page, account } = await render({ mode: 'e2ee', plaintextStorageEnabled: true }, 'plain');
        // The question names both storage forms and prefers neither.
        let choice = t('common.cancel');
        const ask = vi.spyOn(Modal, 'alertAsync').mockImplementation(async (_title, _message, buttons) => {
            const chosen = buttons?.find(button => button.text === choice);
            if (!chosen) throw new Error(`No choice named ${choice}`);
            await chosen.onPress?.();
        });
        await act(async () => { await page().onRotateShared?.(page().sharedEntries[0], 'rotated-value'); });
        expect(ask).toHaveBeenCalledTimes(1);
        expect(account.updates).toEqual([]);

        choice = t('secretsSettings.keepHomeManaged');
        await act(async () => { await page().onRotateShared?.(page().sharedEntries[0], 'rotated-value'); });
        await vi.waitFor(() => expect(account.updates).toHaveLength(1));
        expect(account.updates[0]).toEqual(expect.objectContaining({
            resourceId: 'resource-a',
            toMode: 'plain',
            storedContent: expect.objectContaining({ t: 'plain', v: { v: 1, name: 'Shared token', kind: 'token', value: 'rotated-value' } }),
        }));

        await act(async () => { await page().onRenameShared?.(page().sharedEntries[0], 'Renamed token'); });
        await vi.waitFor(() => expect(account.updates).toHaveLength(2));
        expect(account.updates[1]).toEqual(expect.objectContaining({
            resourceId: 'resource-a',
            displayName: 'Renamed token',
            toMode: 'plain',
        }));
    });

    async function renderCorrupt(options: Parameters<typeof createSecretSettingsTestHarness>[0] = {}) {
        account = await createSecretSettingsTestHarness({ settings: settingsParse({}), ...options });
        account.resources.push(SavedSecretResourceMaterialV1Schema.parse({ entry: ownerCorrupt }),
            SavedSecretResourceMaterialV1Schema.parse({ entry: { materialStatus: 'resource_corrupt', relationship: 'recipient', repair: null } }));
        const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}><Screen /></InjectedAuthProvider>);
        screens.push(screen);
        const page = (): SecretsSettingsPageProps => screen.tree.findByType<typeof PageComponent>(PageComponent).props;
        await vi.waitFor(() => expect(page().corruptEntries).toHaveLength(2));
        return { page, account };
    }
    it('confirms owner corrupt-row deletion and sends its exact opaque identity and revision', async () => {
        const { page, account } = await renderCorrupt();
        vi.mocked(Modal.confirm).mockResolvedValue(true);
        await act(async () => { page().onDeleteCorruptShared?.(ownerCorrupt); });
        await vi.waitFor(() => expect(account.deletes).toEqual([{ resourceId: 'opaque-corrupt-row', expectedRevision: -3,
            expectedSettingsVersion: storage.getState().settingsVersion,
            referenceCensus: { accountMode: 'plain', profileTransferRevision: 'absent',
                profiles: { referenceGuardRevision: 3, rows: [] },
                opaquePresetReferences: { presets: [], snapshots: [] },
                catalogs: { mcp: 'absent', acp: 'absent', providerConnections: 'absent', connectedConfigurations: 'absent', connectedPurposes: 'absent', registrySources: 'absent' },
                remoteHosts: { revision: 'absent', resourceRefs: [] }, notificationChannels: { revision: 'absent', resourceRefs: [] } },
        }]));
        // The confirmation is the shared-secret delete Action's approval, not a caller-owned destructive dialog.
        expect(Modal.confirm).toHaveBeenCalledTimes(1);
        expect(Modal.confirm).toHaveBeenCalledWith(expect.any(String), expect.any(String), expect.objectContaining({ confirmText: expect.any(String) }));
        expect(account.resources).toHaveLength(1);
        expect(account.resources[0].entry.relationship).toBe('recipient');
    });

    it('identifies the MCP binding when the Home refuses a corrupt-row deletion', async () => {
        const { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceActionsV1');
        const deleteSecretPath = SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.delete'];
        const mcp = McpServersSettingsV1Schema.parse({ v: 1, strictMode: false,
            servers: [{ id: 'srv', name: 'server', transport: 'stdio', stdio: { command: 'node', args: [] },
                env: { TOKEN: { t: 'savedSecret', secretId: 'happier:shared-secret:v1:opaque-corrupt-row' } }, createdAt: 1, updatedAt: 1 }], bindings: [] });
        const { page, account } = await renderCorrupt({
            handleRequest: async (path) => path === deleteSecretPath
                ? Response.json({ error: 'resource_in_use' }, { status: 400 }) : null,
        });
        account.catalogRows.set(MCP_SERVER_CATALOG_ROWS_ROUTE_V1, { status: 'present', revision: 1,
            content: { t: 'plain', v: McpServerCatalogV1Schema.parse({ v: 1, servers: mcp.servers, bindings: mcp.bindings }) } });
        vi.mocked(Modal.confirm).mockResolvedValue(true);
        await act(async () => { page().onDeleteCorruptShared?.(ownerCorrupt); });
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith(
            t('secrets.catalog.inUseTitle'), expect.stringContaining(t('secretsSettings.usedByKindMcp')),
        ));
        expect(account.request.mock.calls.filter(([url]) => new URL(String(url)).pathname === deleteSecretPath)).toHaveLength(1);
        expect(account.deletes).toEqual([]);
        expect(account.resources).toHaveLength(2);
    });

    it('prepares the envelopes this custodian owes when the surface is opened', async () => {
        const serverIdentityId = 'srv_secret_owed';
        const recipient = await makeSignedAccountResourceRecipient({ homeId: serverIdentityId, accountId: 'account-b',
            recoverySecret: new Uint8Array(32).fill(9) });
        const contentPublicKey = nacl.box.keyPair().publicKey;
        const owedCensus = SavedSecretResourceOwedEnvelopeCensusResponseV1Schema.parse({ resources: [{
            resourceId: 'resource-a', revision: 3, recipients: [{
                account: { kind: 'account', accountId: 'account-b', name: 'Bob', firstName: 'Bob', lastName: null, username: null, avatarUrl: null },
                readiness: { status: 'available', contentPublicKey: encodeBase64(contentPublicKey, 'base64'),
                    contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(contentPublicKey) },
                ...recipient.projection, envelopeStatus: 'missing',
            }],
        }] });
        const kv = createAccountKvHttpFixture();
        account = await createSecretSettingsTestHarness({ mode: 'e2ee', serverIdentityId,
            handleRequest: async (path, init) => {
                if (path.startsWith('/v1/kv')) return await kv.handleFetch(`https://home.test${path}`, init) ?? null;
                if (path !== owedEnvelopesPath) return null;
                // The Home stops reporting this recipient after accepting the repair.
                return Response.json(account?.repairs.length ? { resources: [] } : owedCensus);
            },
        });
        const { resourceDataKey } = await account.addOwnerResource('e2ee');
        // A key only goes to somebody this person chose for the secret.
        await recordItemShare(account.scope, 'saved_secret', { id: 'resource-a',
            audience: { accountIds: ['account-b'], teamIds: [], groupIds: [] } });
        const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}><Screen /></InjectedAuthProvider>);
        screens.push(screen);
        await vi.waitFor(() => expect(account?.repairs).toHaveLength(1));
        const repair = account.repairs[0];
        expect(repair).toEqual({ resourceId: 'resource-a', expectedRevision: 3,
            keyEnvelopes: [{ recipientAccountId: 'account-b', encryptedDataKey: expect.any(String),
                recipientContentPublicKeyFingerprint: recipient.verified.bindingFingerprint }] });
        expect(openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(repair.keyEnvelopes[0].encryptedDataKey, 'base64'),
            purpose: 'saved-secret', recipient: await createXWingDraft11Recipient(recipient.xWingSeed), kem: await loadXWingDraft11() })).toEqual(resourceDataKey);
        expect(JSON.stringify(repair)).not.toContain(encodeBase64(resourceDataKey, 'base64'));
        expect(account.updates).toEqual([]);
    });

    it('asks a plaintext Account for nothing, since it custodies no envelopes at all', async () => {
        const { account } = await render({}, 'plain');
        expect(account.encryption).toBeNull();
        expect('secret' in account.credentials).toBe(false);
        expect(account.repairs).toEqual([]);
        expect(account.request.mock.calls.some(([url]) => new URL(String(url)).pathname === owedEnvelopesPath)).toBe(false);
    });
});
