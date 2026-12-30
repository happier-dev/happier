import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, ApprovalProfileArtifactV1Schema, buildApprovalProfileArtifactHeaderV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { AccountApiTokenSummaryV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1, holdApiTokenGrantForProfileUpdateV1, materializeApiTokenApprovalProfileGrantV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { projectPrivateLabelForRecipientV1 } from '@happier-dev/protocol/crypto/privateLabelV1';

import { createDeferred, findTestInstanceByTypeContainingText, pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { projectArtifactStoredKind } from '@/dev/testkit/harness/artifactStoreBoundary';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import {
    apiTokenReadWireFixture,
    createApiTokenSettingsControllerHarness,
    disposeApiTokenSettingsControllerHarnesses,
} from '../apiTokenSettingsControllerTestHarness';

const tokenId = vi.hoisted(() => '11111111-1111-4111-8111-111111111111');
const router = vi.hoisted(() => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn(), setParams: vi.fn() }));
const host = vi.hoisted(() => ({ emitter: null as ReturnType<typeof import('@/dev/testkit/mocks/reactNative').createReactNativeAppStateEmitter> | null }));
vi.mock('react-native', async () => {
    const kit = await import('@/dev/testkit/mocks/reactNative');
    host.emitter = kit.createReactNativeAppStateEmitter();
    return kit.createReactNativeWebMock({ AppState: host.emitter.appState });
});
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
const route = vi.hoisted(() => ({ Detail: null as React.ComponentType | null }));
vi.mock('expo-router', async () => {
    const { module } = (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        router, params: () => ({ tokenId }), pathname: () => `/settings/account/api-tokens/${tokenId}`,
    });
    const Stack = Object.assign(function RouteStack(props: React.ComponentProps<typeof module.Stack>) {
        const { Detail } = route;
        return <><module.Stack {...props} />{Detail && <Detail />}</>;
    }, { Screen: module.Stack.Screen });
    return { ...module, Stack };
});

afterEach(async () => {
    await standardCleanup();
    route.Detail = null;
    await disposeApiTokenSettingsControllerHarnesses();
    vi.clearAllMocks();
});

async function openRecord(grant: ApiTokenGrantV1, expiresAt: string | null = null,
    { mode = 'plain', labelSource, editProfile, contentKey, beforeMount, onListRequest }: Readonly<{
        mode?: 'plain' | 'e2ee'; labelSource?: 'app' | 'person'; editProfile?: boolean;
        /** The Account's key, or the key of its own that a limited token gets. */
        contentKey?: 'account' | 'own';
        onListRequest?: () => void | Promise<void>;
        beforeMount?: (harness: Awaited<ReturnType<typeof createApiTokenSettingsControllerHarness>>) => void;
    }> = {}, surface: 'detail' | 'rail' | 'page' | 'rail-and-detail' | 'collection' = 'detail') {
    const token = AccountApiTokenSummaryV1Schema.parse(apiTokenReadWireFixture({ tokenId, label: 'Claude',
        displayPrefix: 'hap_v1_11111111', createdAt: '2026-09-06T00:00:00.000Z', lastUsedAt: null, expiresAt,
        hasEncryptionAccess: contentKey !== undefined, hasUnattendedTeamAccess: false, grant, parentTokenId: null, activeChildCount: 0, embedConfig: null,
        ...(contentKey === 'own' ? { embedSessionRecipient: { publicKey: encodeBase64(new Uint8Array(1216).fill(1), 'base64url') } } : {}),
        ...(labelSource ? { labelSource } : {}) }));
    const harness = await createApiTokenSettingsControllerHarness({ mode, rows: [token], onListRequest });
    const { getCurrentAuth, InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const credentials = getCurrentAuth()?.credentials;
    if (!credentials) throw new Error('The record fixture requires an authenticated Account');
    if (mode === 'e2ee') {
        // The Home returns an encrypted label for an encrypted Account.
        const { createPrivateLabelClient } = await import('@/sync/ops/privateLabels/privateLabelClient');
        const accountId = harness.scope.accountId;
        const stored = await createPrivateLabelClient(harness.scope).seal({
            owner: { kind: 'account', accountId },
            binding: { entity: 'account_api_token', field: 'label', id: tokenId },
            value: 'Claude',
        });
        if (!stored) throw new Error('Could not seal the record fixture label');
        Object.assign(token, { label: projectPrivateLabelForRecipientV1({ stored, recipientAccountId: accountId }) });
    }
    if (editProfile) {
        if (!harness.encryption) throw new Error('The saved profile fixture requires an encrypted Account');
        const id = '33333333-3333-4333-8333-333333333333';
        const content = ApprovalProfileArtifactV1Schema.parse({ kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
            profile: { name: 'Updated elsewhere', unlistedDefault: 'off', actions: { 'session.list': {} } },
        });
        const header = buildApprovalProfileArtifactHeaderV1(content);
        const dataKey = ArtifactEncryption.generateDataEncryptionKey();
        const codec = new ArtifactEncryption(dataKey);
        harness.artifacts.replaceStoredRow({
            ...projectArtifactStoredKind(deriveArtifactStoredKindV1(header)), id, ownerAccountId: harness.scope.accountId,
            access: 'owner', publicAudience: 'none', encryptionMode: 'e2ee',
            dataEncryptionKey: encodeBase64(await harness.encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' })),
            header: await codec.encryptHeader(header), body: await codec.encryptBody({ body: JSON.stringify(content) }),
            headerVersion: 2, bodyVersion: 2, seq: 2, createdAt: 1, updatedAt: 2,
        });
        // Load the Home's newer profile through the real catalog before judging which version Manage uses.
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { readApprovalProfileCatalog } = await import('@/sync/engine/settings/approvalProfileCatalog');
        const context = await captureLazyActionAccountContext(harness.scope.serverId);
        try {
            const rows = await readApprovalProfileCatalog(context);
            if (!rows.some(row => row.id === id && row.revision.bodyVersion === 2)) {
                throw new Error('The Home fixture did not open the updated profile');
            }
        } finally {
            context.dispose();
        }
        // This older key kept the materialization it was issued with.
        const installed = materializeApiTokenApprovalProfileGrantV1(grant, {
            id, revision: { headerVersion: 1, bodyVersion: 1 },
            profile: { id, name: 'Installed rules', unlistedDefault: 'off', actions: { 'daemon.filesystem.readFile': {} } },
        });
        Object.assign(token, { grant: grant.approvalProfileUpdating ? holdApiTokenGrantForProfileUpdateV1(installed, null) : installed });
    }
    const { ApiTokenSettingsScope } = await import('../collection/ApiTokenSettingsScope');
    const { ApiTokenDetailScreen } = await import('../ApiTokenDetailScreen');
    const { ApiTokensCollectionRail } = await import('../collection/ApiTokensCollectionRail');
    const { ApiTokensSettingsScreen } = await import('../ApiTokensSettingsScreen');
    await harness.controller.refresh();
    const { tokens, listError } = harness.controller.getState();
    if (!tokens.some(row => row.tokenId === tokenId)) throw new Error(`The Home fixture did not open the record (${listError})`);
    beforeMount?.(harness);
    if (surface === 'collection') {
        const { ApiTokensSettingsLayout } = await import('../collection/ApiTokensSettingsLayout');
        route.Detail = ApiTokenDetailScreen;
        return renderScreen(<InjectedAuthProvider credentials={credentials}><ApiTokensSettingsLayout /></InjectedAuthProvider>);
    }
    return renderScreen(
        <InjectedAuthProvider credentials={credentials}>
            <ApiTokenSettingsScope controller={harness.controller} readOnMount={false}>
                {(surface === 'rail' || surface === 'rail-and-detail') && <ApiTokensCollectionRail />}
                {(surface === 'detail' || surface === 'rail-and-detail') && <ApiTokenDetailScreen />}
                {surface === 'page' && <ApiTokensSettingsScreen />}
            </ApiTokenSettingsScope>
        </InjectedAuthProvider>,
    );
}
const oauth = { resource: 'https://home.example.test/mcp', scope: 'mcp' };

it('shows a refused revocation in the uncertain-create recovery', async () => {
    const { controller, requests } = await createApiTokenSettingsControllerHarness({
        mode: 'plain', failure: 'network', revokeFailure: 'not-revoked',
    });
    try {
        controller.setCreateDraft({ label: 'Release deploy', expiryPreset: '90d' });
        await controller.createToken();
        const { ApiTokenCreateModal } = await import('../ApiTokenCreateModal');
        // The modal card gives its body this scope.
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const screen = await renderScreen(<CorePluginUiPresentationScope>
            <ApiTokenCreateModal controller={controller} onClose={vi.fn()} setChrome={vi.fn()} />
        </CorePluginUiPresentationScope>);
        const recovery = screen.findByTestId('settings-api-tokens-create-recovery');
        expect(recovery).not.toBeNull();
        const requestedId = controller.getState().recoveryTokenId;
        expect(requestedId).not.toBeNull();

        await pressTestInstanceAsync(
            findTestInstanceByTypeContainingText(recovery!, 'Pressable', 'settingsApiTokens.revoke.confirm'),
            'recovery revoke button',
        );

        await vi.waitFor(() => {
            expect(requests.filter(({ path }) => path.endsWith('/revoke')).map(({ body }) => body)).toEqual([{ tokenId: requestedId }]);
            expect(controller.getState().operationError).toBe('not_revoked');
        });
        expect(screen.getTextContent()).toContain('settingsApiTokens.errors.unavailable');
    } finally {
        controller.retire();
    }
});

describe('a key’s record', () => {
    it.each([
        ['detail', 'settings-api-token-revoke', 'not-revoked', 'settingsApiTokens.errors.unavailable', '/revoke'],
        ['rail', 'settings-api-tokens-rail-revoke-all', 'present-user-required', 'settingsApiTokens.errors.presentUserRequired', '/revoke-all'],
    ] as const)('shows a %s revoke refusal once, leaves the record open and lets the person retry', async (_surface, action, failure, message, endpoint) => {
        let home!: Awaited<ReturnType<typeof createApiTokenSettingsControllerHarness>>;
        const screen = await openRecord(API_TOKEN_FULL_GRANT_V1, null, { beforeMount: (harness) => {
            home = harness;
            home.setRevokeFailure(failure);
        } }, 'collection');
        await React.act(async () => {
            screen.findHostByTestId('settings-api-tokens-layout')!.props.onLayout({
                nativeEvent: { layout: { width: 1200, height: 800, x: 0, y: 0 } },
            });
        });
        await vi.waitFor(() => expect(screen.findByTestId(action)).toBeTruthy());
        const requests = () => home.requests.filter(({ path }) => path.endsWith(endpoint));
        const pressRevoke = async (count: number) => {
            await React.act(async () => {
                await screen.pressByTestIdAsync(action);
                await vi.waitFor(() => expect(requests()).toHaveLength(count));
            });
        };
        await pressRevoke(1);
        await vi.waitFor(() => {
            const alerts = screen.tree.root.findAll(node => typeof node.type === 'string'
                && (node.props.accessibilityRole === 'alert' || node.props.role === 'alert'));
            expect(alerts).toHaveLength(1);
            expect(screen.getTextContent()).toContain(message);
        });
        expect(screen.findByTestId('settings-api-token-edit-access')).toBeTruthy();

        home.setRevokeFailure(undefined);
        await pressRevoke(2);
        await vi.waitFor(() => expect(screen.findByTestId('settings-api-token-edit-access')).toBeNull());
        expect(screen.getTextContent()).not.toContain(message);
    });

    it('retries a failed cold detail load on the same route before deciding the token is missing', async () => {
        const token = apiTokenReadWireFixture({
            tokenId, label: 'Claude', displayPrefix: 'hap_v1_11111111', createdAt: '2026-09-06T00:00:00.000Z',
            lastUsedAt: null, expiresAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
            grant: API_TOKEN_FULL_GRANT_V1, parentTokenId: null, activeChildCount: 0, embedConfig: null,
        });
        const home = await createApiTokenSettingsControllerHarness({ mode: 'plain', rows: [token] });
        const { ApiTokenSettingsScope } = await import('../collection/ApiTokenSettingsScope');
        const { ApiTokenDetailScreen } = await import('../ApiTokenDetailScreen');
        home.setListAvailable(false);

        const screen = await renderScreen(
            <ApiTokenSettingsScope controller={home.controller}>
                <ApiTokenDetailScreen />
            </ApiTokenSettingsScope>,
        );
        await vi.waitFor(() => expect(home.controller.getState().listError).toBeTruthy());
        expect(screen.findByTestId('settings-api-token-detail-missing')).toBeNull();

        home.setListAvailable(true);
        await screen.pressByTestIdAsync('settings-api-token-detail-retry');
        await vi.waitFor(() => expect(screen.findByTestId('settings-api-token-edit-access')).toBeTruthy());
        expect(screen.getTextContent()).toContain('Claude');

        home.removeRow(tokenId);
        await React.act(async () => { await home.controller.refresh(); });
        expect(screen.findByTestId('settings-api-token-detail-missing')).toBeTruthy();
    });

    it.each([
        ['ordinary', {}, 'e2ee', false, 0],
        ['OAuth on an encrypted Account', { oauth }, 'e2ee', true, 1],
        ['OAuth on a plain Account', { oauth }, 'plain', false, 1],
    ] as const)('reads encryption mode only when the %s record needs it', async (_kind, grant, mode, visible, expectedReads) => {
        const encryption = await import('@/sync/api/account/apiAccountEncryptionMode');
        const read = vi.spyOn(encryption, 'fetchAccountEncryptionMode');
        try {
            const screen = await openRecord({ ...API_TOKEN_FULL_GRANT_V1, ...grant }, null, {
                mode, beforeMount: () => { read.mockClear(); },
            });
            const row = () => screen.findByTestId('settings-api-token-detail-encrypted-content');
            if (visible) await vi.waitFor(() => expect(row()).not.toBeNull());
            else expect(row()).toBeNull();
            expect(read).toHaveBeenCalledTimes(expectedReads);
        } finally {
            read.mockRestore();
        }
    });

    it('says what a read-only connection can do, and that it can still answer permission requests', async () => {
        const screen = await openRecord({ ...API_TOKEN_FULL_GRANT_V1, oauth, approve: true, approvalProfile: { profileId: 'builtin:read_only' } },
            null, { labelSource: 'app' });
        const text = screen.getTextContent();
        expect(text).toContain('settingsApiTokens.detail.readOnlyActions');
        // Both powers in one line: reading alone would understate a connection that can let a Session act.
        expect(text).toContain('apiTokenRecord.canAnswer');
        expect(text).toContain('apiTokenRecord.readOnlyCanAnswer');
        expect(text).toContain('home.example.test/mcp');
        // The name is the app's own claim, and the page says so.
        expect(text).toContain('apiTokenRecord.appDetail');
        await screen.pressByTestIdAsync('settings-api-token-detail-profile');
        expect(router.push).toHaveBeenCalledWith('/settings/actions/profiles/builtin%3Aread_only');
    });

    it.each([
        ['without limits', {}, 'apiTokenRecord.itAnswersDetailWithBackgroundRuns'],
        ['with limits', { targets: { sessions: [], machines: ['devbox'] } }, 'apiTokenRecord.itAnswersDetail'],
        ['connected app with Full access and Approve', { oauth }, 'apiTokenRecord.itAnswersDetailWithBackgroundRuns'],
        ['connected app with Limited access and Approve', { oauth, permissionModes: ['default'] }, 'apiTokenRecord.itAnswersDetail'],
        ['connected app with Approve off', { oauth, approve: false }, 'apiTokenRecord.youAnswerDetail'],
    ] as const)('explains who can answer for a credential %s', async (_kind, grant, detail) => {
        const screen = await openRecord({ ...API_TOKEN_FULL_GRANT_V1, approve: true, ...grant } as ApiTokenGrantV1);
        expect(screen.getTextContent().match(/apiTokenRecord\.(?:itAnswersDetail|youAnswerDetail)\w*/g)).toEqual([detail]);
    });

    it('calls a computer gone only once the Home has listed the Account’s computers', async () => {
        let scope: Parameters<typeof import('@/dev/testkit/harness/machinePresence').publishMachineInventoryForTest>[0] | undefined;
        const screen = await openRecord({ ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: ['devbox'] } }, null,
            { beforeMount: harness => { scope = harness.scope; } });
        const { storage } = await import('@/sync/domains/state/storage');
        await act(async () => { storage.setState({ machineListStatusByServerId: { [scope!.serverId]: 'loading' } }); });
        expect(screen.getTextContent()).toContain('settingsApiTokens.summary.computers');
        expect(screen.getTextContent()).not.toContain('settingsApiTokens.detail.unknownComputer');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        await act(async () => { await publishMachineInventoryForTest(scope!, []); });
        expect(screen.getTextContent()).toContain('settingsApiTokens.detail.unknownComputer');
    });

    it('says Encryption access only for a key that carries the Account’s own key', async () => {
        const limited = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.list'] } };
        const own = (await openRecord(limited, null, { contentKey: 'own' })).getTextContent();
        expect(own).toContain('settingsApiTokens.detail.contentOwnSessions');
        expect(own).not.toContain('settingsApiTokens.encryption.enabled');
        await standardCleanup();
        expect((await openRecord(API_TOKEN_FULL_GRANT_V1, null, { contentKey: 'account' })).getTextContent())
            .toContain('settingsApiTokens.encryption.enabled');
    });

    it('names a limited key’s Actions and shows a key’s own facts instead of a connection’s', async () => {
        const screen = await openRecord({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.list'] } });
        expect(screen.getTextContent()).toContain('actionPresentation.titles.session_list');
        expect(screen.getTextContent()).toContain('apiTokenRecord.tokenDetail');
        expect(screen.getTextContent()).toContain('apiTokenRecord.createdBy');
        expect(screen.getTextContent()).not.toContain('apiTokenRecord.howValue');
        expect(screen.getTextContent()).not.toContain('apiTokenRecord.signedInAs');
    });

    it('says whose Account a connection is signed in to, and that the app gave its name', async () => {
        const screen = await openRecord({ ...API_TOKEN_FULL_GRANT_V1, oauth }, null, { labelSource: 'app' });
        expect(screen.getTextContent()).toContain('apiTokenRecord.signedInAs');
        expect(screen.getTextContent()).toContain('mcpOAuthConsent.nameFromApp');
        // The Home's address, not a link: https is how every connection runs.
        expect(screen.getTextContent()).toContain('home.example.test/mcp');
        expect(screen.getTextContent()).not.toContain('https://home.example.test/mcp');
    });

    it.each([
        ['detail', 'viewed'], ['rail', 'viewed'], ['page', 'viewed'], ['rail-and-detail', 'viewed'],
        ['detail', 'backgrounded'], ['rail', 'backgrounded'], ['page', 'backgrounded'], ['rail-and-detail', 'backgrounded'],
    ] as const)('reconciles an expiry on the %s when %s and Home already renewed it', async (surface, viewing) => {
        const expires = Date.now() + 60_000;
        const renewedExpiry = new Date(expires + 36 * 3_600_000).toISOString();
        let listReads = 0;
        const refreshReply = createDeferred<void>();
        let home!: Awaited<ReturnType<typeof createApiTokenSettingsControllerHarness>>;
        const screen = await openRecord({ ...API_TOKEN_FULL_GRANT_V1, oauth }, new Date(expires).toISOString(), {
            onListRequest: () => { if (++listReads === 2) return refreshReply.promise; },
            beforeMount: harness => {
                home = harness;
                vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
            },
        }, surface);
        try {
            const status = () => screen.findHostByTestId(`settings-api-tokens-status:${tokenId}`)?.props.accessibilityLabel;
            if (surface !== 'detail') expect(status()).toBe('settingsApiTokens.status.expiresInMinutes(count=1)');
            const row = home.readRow(tokenId);
            if (!row) throw new Error('The Home fixture did not store the connection');
            if (viewing === 'backgrounded') {
                await React.act(async () => { host.emitter!.emit('background'); });
            }
            home.putRow({ ...row, expiresAt: renewedExpiry });
            await React.act(async () => { await vi.advanceTimersByTimeAsync(60_005); });
            const reads = () => home.requests.filter(request => request.path === '/v1/auth/api-tokens/list');
            if (viewing === 'backgrounded') {
                expect(reads()).toHaveLength(1);
                await React.act(async () => { host.emitter!.emit('active'); });
            }
            expect(screen.findByTestId('settings-api-token-detail-expired')).toBeNull();
            expect(screen.findByTestId('settings-api-token-detail-reconnect')).toBeNull();
            await vi.waitFor(() => expect(reads()).toHaveLength(2));
            if (surface !== 'detail') expect(status()).not.toBe('settingsApiTokens.status.expired');
            refreshReply.resolve();
            vi.useRealTimers();
            await vi.waitFor(() => expect(home.controller.getState().tokens[0]?.expiresAt)
                .toBe(renewedExpiry));
            if (surface !== 'detail') expect(status()).toBe('settingsApiTokens.status.expiresInDays(count=1)');
            expect(screen.findByTestId('settings-api-token-detail-expired')).toBeNull();
            expect(screen.findByTestId('settings-api-token-detail-reconnect')).toBeNull();
            if (surface === 'detail' || surface === 'rail-and-detail') {
                expect(screen.getTextContent()).toContain(new Date(renewedExpiry).toLocaleDateString(undefined, {
                    day: 'numeric', month: 'short', year: 'numeric',
                }));
            }
            expect(reads()).toHaveLength(2);
        } finally {
            refreshReply.resolve();
            vi.useRealTimers();
            await screen.unmount();
            host.emitter!.emit('active');
        }
    });

    it('sends an expired connection back to Connect, and offers an expired key no reconnection', async () => {
        const expired = '2026-10-01T00:00:00.000Z';
        let home!: Awaited<ReturnType<typeof createApiTokenSettingsControllerHarness>>;
        const connection = await openRecord({ ...API_TOKEN_FULL_GRANT_V1, oauth }, expired, {
            beforeMount: harness => { home = harness; },
        }, 'rail-and-detail');
        expect(connection.findHostByTestId(`settings-api-tokens-status:${tokenId}`)?.props.accessibilityLabel)
            .toBe('settingsApiTokens.status.expired');
        expect(home.requests.filter(request => request.path === '/v1/auth/api-tokens/list')).toHaveLength(1);
        // The notice holds the one step that helps; changing an expired key's access would not.
        expect(connection.findByTestId('settings-api-token-edit-access')).toBeNull();
        await connection.pressByTestIdAsync('settings-api-token-detail-reconnect');
        expect(router.push).toHaveBeenCalledWith('/settings/account/api-tokens/connect');
        await connection.unmount();
        const key = await openRecord(API_TOKEN_FULL_GRANT_V1, expired);
        expect(key.findByTestId('settings-api-token-detail-expired')).not.toBeNull();
        expect(key.findByTestId('settings-api-token-detail-reconnect')).toBeNull();
    });

    it('says who a connection’s name comes from: the app, the person after a rename, or neither when the Home has no record', async () => {
        const detail = async (labelSource?: 'app' | 'person') => {
            const screen = await openRecord({ ...API_TOKEN_FULL_GRANT_V1, oauth }, null, { labelSource });
            const shown = screen.getTextContent().match(/apiTokenRecord\.appDetail(?:Person|Unknown)?/g); await screen.unmount(); return shown;
        };
        expect(await detail('app')).toEqual(['apiTokenRecord.appDetail']);
        expect(await detail('person')).toEqual(['apiTokenRecord.appDetailPerson']);
        expect(await detail()).toEqual(['apiTokenRecord.appDetailUnknown']);
    });

    it('describes the applied grant after an unapplied profile edit and keeps the older encryption switch off', async () => {
        const screen = await openRecord({ ...API_TOKEN_FULL_GRANT_V1, oauth,
            actions: { families: [], ids: ['daemon.filesystem.readFile'] },
        }, null, { mode: 'e2ee', editProfile: true });
        expect(screen.getTextContent()).toContain('Updated elsewhere');
        expect(screen.findByTestId('settings-api-token-detail-encrypted-content:switch')?.props.value).toBe(false);
        expect(screen.getTextContent()).toContain('settingsApiTokens.encryptedContentConsent.reachesComputer');
    });

    it.each([['e2ee', 'edit-access', 'retry'], ['plain', 'retry', 'edit-access']] as const)(
        'offers what brings an outdated connection without a proof back (%s)', async (mode, offered, absent) => {
            const screen = await openRecord({ ...API_TOKEN_FULL_GRANT_V1, oauth, actions: { families: [], ids: ['session.status.get'] },
                approvalProfile: { profileId: '33333333-3333-4333-8333-333333333333', profileRevision: { headerVersion: 1, bodyVersion: 1 } },
                approvalProfileUpdating: true }, null, { mode });
            await vi.waitFor(() => expect(screen.findByTestId(`settings-api-token-profile.${offered}`)).not.toBeNull());
            expect(screen.findByTestId(`settings-api-token-profile.${absent}`)).toBeNull();
        });

    it.each(['deleted', 'shared'] as const)(
        'opens Edit access for an encrypted connection without a proof when its profile is %s', async (reason) => {
            const screen = await openRecord({ ...API_TOKEN_FULL_GRANT_V1, oauth,
                actions: { families: [], ids: [] },
                approvalProfile: { profileId: '33333333-3333-4333-8333-333333333333', profileRevision: { headerVersion: 1, bodyVersion: 1 } },
                approvalProfileUnavailable: reason,
            }, null, { mode: 'e2ee' });
            await vi.waitFor(() => expect(screen.findByTestId('settings-api-token-profile.edit-access')).not.toBeNull());
            expect(screen.findByTestId('settings-api-token-profile.choose')).toBeNull();
            expect(screen.findByTestId('settings-api-token-edit-access')).toBeNull();

            await screen.pressByTestIdAsync('settings-api-token-profile.edit-access');
            const { Modal } = await import('@/modal');
            expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({
                props: expect.objectContaining({ mode: 'editAccess' }),
            }));
        });

    it.each([
        { updateFailure: 'scope-denied', listAvailable: true, action: 'edit-access', message: 'apiTokenRecord.saveAccessForComputerCalls' },
        { updateFailure: 'scope-denied', listAvailable: false, action: 'retry', message: 'approvalProfileConnections.failure.failed' },
        { updateFailure: 'lost-response', listAvailable: true, action: 'retry', message: 'approvalProfileConnections.failure.offline' },
        { updateFailure: 'encryption-unavailable', listAvailable: true, action: 'retry', message: 'approvalProfileConnections.failure.failed' },
    ] as const)('offers $action after $updateFailure from Retry (Home read available: $listAvailable)', async ({
        updateFailure, listAvailable, action, message,
    }) => {
        let home!: Awaited<ReturnType<typeof createApiTokenSettingsControllerHarness>>;
        const screen = await openRecord({ ...API_TOKEN_FULL_GRANT_V1,
            oauth: { ...oauth, encryptedContentProof: 'unverifiable-fixture-proof' },
            actions: { families: [], ids: ['session.status.get'] },
            approvalProfile: { profileId: '33333333-3333-4333-8333-333333333333', profileRevision: { headerVersion: 1, bodyVersion: 1 } },
            approvalProfileUpdating: true,
        }, null, { mode: 'e2ee', editProfile: true, beforeMount: harness => { home = harness; } });
        home.setUpdateFailure(updateFailure);
        home.setListAvailable(listAvailable);
        const updates = () => home.requests.filter(request => request.path === '/v1/auth/api-tokens/update');
        expect(updates()).toHaveLength(0);
        expect(screen.findByTestId('settings-api-token-profile.edit-access')).toBeNull();
        await screen.pressByTestIdAsync('settings-api-token-profile.retry');
        await vi.waitFor(() => expect(updates()).toHaveLength(1));
        expect(updates()[0]?.body.profileUpdate).toMatchObject({ kind: 'retry' });
        expect(updates()[0]?.body).not.toHaveProperty('oauthEncryptedContentProof');
        await vi.waitFor(() => {
            const text = screen.getTextContent();
            expect(text.match(/(?:approvalProfileConnections\.failure\.\w+|apiTokenRecord\.saveAccessForComputerCalls)/)?.[0]).toBe(message);
        });
        expect(screen.findByTestId(`settings-api-token-profile.${action}`)).not.toBeNull();
        const other = action === 'retry' ? 'edit-access' : 'retry';
        expect(screen.findByTestId(`settings-api-token-profile.${other}`)).toBeNull();
    });

    it('on an encrypted Account, an older connection with the switch off says what its access reaches on the computer', async () => {
        const row = async (grant: Partial<ApiTokenGrantV1>) => {
            const screen = await openRecord({ ...API_TOKEN_FULL_GRANT_V1, oauth, ...grant }, null, { mode: 'e2ee' });
            await vi.waitFor(() => expect(screen.findByTestId('settings-api-token-detail-encrypted-content')).not.toBeNull());
            expect(screen.findByTestId('settings-api-token-detail-encrypted-content:switch')?.props.value).toBe(false);
            const text = screen.getTextContent();
            await screen.unmount();
            return /\.(reachesComputer|mayReachComputer)/.exec(text)?.[1] ?? 'silent';
        };
        expect(await row({})).toBe('reachesComputer');
        expect(await row({ approvalProfile: { profileId: 'builtin:read_only' } })).toBe('silent');
        expect(await row({ actions: { families: [], ids: ['session.list', 'daemon.filesystem.readFile'] } })).toBe('reachesComputer');
        expect(await row({ actions: { families: [], ids: ['session.list', 'session.tags.set', 'session.stop'] } })).toBe('silent');
        // The profile's rules decide, and this Home hasn't answered with them.
        expect(await row({ approvalProfile: { profileId: 'profile-unread', profileRevision: { headerVersion: 1, bodyVersion: 1 } } })).toBe('mayReachComputer');
    });
});
