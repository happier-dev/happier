import { holdNativeConfirmation } from '@/dev/testkit/harness/nativeConfirmation';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeferred, flushHookEffects, renderHook, renderScreen } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { ConnectedServiceAuthGroupPolicyV2Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildQualifiedConnectedAccountGroupMutationRequestV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountGroupRequestsV4';
import { encodeQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { QualifiedConnectedAccountGroupRefSchema, QualifiedConnectedAccountServiceRefSchema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import type { UseQualifiedConnectedAccountGroupsResult } from './useQualifiedConnectedAccountGroups';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { AccountSettingsV2HistoryListResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
// Load the real cross-program executor during collection, not inside a timed interaction.
import '@/sync/ops/actions/defaultActionExecutor';

vi.mock('socket.io-client', async importOriginal => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

const navigationBoundary = vi.hoisted(() => ({ events: [] as string[], onPending: null as (() => Promise<void>) | null }));
// Declared here, because the Account harness above loads the modal and the router before a shared installer could.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
        confirmResult: true,
        spies: {
            alert: () => { navigationBoundary.events.push('pending'); },
            alertAsync: async () => { navigationBoundary.events.push('pending'); await navigationBoundary.onPending?.(); },
        },
    }).module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        router: { canGoBack: () => false, replace: () => { navigationBoundary.events.push('navigate'); } },
    }).module);
const auth = vi.hoisted(() => ({ credentials: null as AuthCredentials | null }));
// The UI's authenticated bearer is the same genuine device credential admitted by the Home harness.
vi.mock('@/auth/context/AuthContext', () => ({ useAuth: () => auth }));
let restoreExecutorLoader: (() => void) | undefined;
afterEach(() => { restoreExecutorLoader?.(); restoreExecutorLoader = undefined; resetRuntimeFetch(); vi.restoreAllMocks(); });

async function prepareMountedHomeBoundary(home: ReturnType<typeof createHomeGovernanceHarness>) {
    installHomeGovernanceBoundaries(home);
    setRuntimeFetch(home.request);
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    restoreExecutorLoader = await installRealActionExecutorModuleLoader();
}

async function advertiseQualifiedPools(home: ReturnType<typeof createHomeGovernanceHarness>, serverId: string) {
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const features = createRootLayoutFeaturesResponse({ features: { connectedServices: { enabled: true, accountGroups: { enabled: true } } },
        capabilities: { connectedServices: { qualifiedAccounts: { protocolVersion: 4 }, credentialDelete: { revisionGuard: false } } } });
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
}

async function publishPoolProfile(scope: { serverId: string; accountId: string }, groups: readonly unknown[]) {
    const { storage } = await import('@/sync/domains/state/storage');
    storage.getState().activateProfileScope(scope);
    storage.getState().applyProfileForScope(scope, AccountProfileSchema.parse({ ...profileDefaults,
        id: scope.accountId, connectedAccountGroupsV4: groups }));
}

async function publishMountedHomeFixture(home: ReturnType<typeof createHomeGovernanceHarness>) {
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { configureConnectedServerSocketBoundary, restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const snapshot = getActiveServerSnapshot();
    const credentials = await TokenStorage.getCredentialsForServerUrl(snapshot.serverUrl, { serverId: snapshot.serverId });
    if (!credentials) throw new Error('The mounted Home fixture has no device credentials');
    const previousCredentials = auth.credentials;
    auth.credentials = credentials;
    const connection = await restoreServerAccountForTest({ serverUrl: snapshot.serverUrl, credentials, request: home.request,
        configureSocket: configureConnectedServerSocketBoundary });
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    expect(getActiveServerAccountScope()).not.toBeNull();
    return async () => {
        try { await connection.dispose(); }
        finally { auth.credentials = previousCredentials; }
    };
}

describe('pool deletion through its shared Action owner', () => {
    it('holds a mounted Agent pool-adoption acknowledgement at Action approval without writing metadata', async () => {
        const home = createHomeGovernanceHarness();
        await prepareMountedHomeBoundary(home);
        const serverId = await home.addHome({ name: 'Pool adoption', serverUrl: 'https://pool-adoption-admission.test',
            accountId: 'adoption-owner', currentAccount: true });
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const group = { v: 1, ref: { service, groupId: 'work' }, displayName: 'Work', incarnation: 'work:1', generation: 2,
            runtimeStateRevision: 3, policy: ConnectedServiceAuthGroupPolicyV2Schema.parse({ v: 2, strategy: 'least_limited',
                autoSwitch: true, switchOn: { usageLimit: true, authExpired: true, accountChanged: false, refreshFailure: false } }),
            activeConnectedAccountId: null, state: {}, members: [], createdAt: 0, updatedAt: 0 };
        home.answer(serverId, 'GET /v1/account/profile', { body: { ...profileDefaults, id: 'adoption-owner', connectedAccountGroupsV4: [group] } });
        const emptyMetadata = { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } } };
        home.answer(serverId, 'GET /v1/account/entity-rows/connected-metadata/presentation', { body: emptyMetadata });
        home.answer(serverId, `GET ${CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1}`, { body: emptyMetadata });
        home.answer(serverId, `POST ${CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1}`, { body: { status: 'updated', revision: 2, cursor: 2 } });
        home.answer(serverId, 'GET /v1/account/entity-rows/connected-accounts/purposes', { body: { status: 'present', revision: 1,
            content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } });
        await home.requireUiApproval(serverId, 'connectedServices.acknowledgements.set');
        const restoreMountedHome = await publishMountedHomeFixture(home);
        const { ConnectedServicesAgentSignInView } = await import('@/components/settings/connectedServices/collection/ConnectedServicesAgentSignInView');
        const { ConnectedServicesDefaultAuthRow } = await import('@/components/settings/connectedServices/ConnectedServicesDefaultAuthRow');
        const screen = await renderScreen(<ConnectedServicesAgentSignInView />);
        try {
            const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
            expect(getActiveServerAccountScope()).toMatchObject({ accountId: 'adoption-owner' });
            await waitForHomeGovernance(() => expect(screen.findAllByType(ConnectedServicesDefaultAuthRow).length).toBeGreaterThan(0));
            // Nothing dismissed yet: no Show guidance again.
            expect(screen.findByTestId('connected-services-agent-sign-in:show-guidance-again')).toBeNull();
            const row = screen.findAllByType(ConnectedServicesDefaultAuthRow)[0];
            // Exercise the real collection's dismissal callback, exposed to its mounted presentation row.
            const dismiss = row!.props.onDismissPoolAdoptionSuggestion as NonNullable<React.ComponentProps<typeof ConnectedServicesDefaultAuthRow>['onDismissPoolAdoptionSuggestion']>;
            let settled = false;
            let dismissal: Promise<boolean> | undefined;
            const confirmation = holdNativeConfirmation();
            await act(async () => {
                dismissal = dismiss({ kind: 'adoption', agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent',
                    identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }),
                    service, groupId: 'work' }).then(result => { settled = true; return result; });
            });
            await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
            expect(settled).toBe(false);
            expect(home.requestsFor(CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1).filter(request => request.input !== null)).toEqual([]);
            // The person's own control asks in place; it leaves no Inbox item behind.
            expect(home.requestsFor('/v1/artifacts').filter(request => request.input !== null)).toEqual([]);
            await act(async () => { confirmation.settle(false); });
            expect(await dismissal).toBe(false);
            expect(home.requestsFor(CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1).filter(request => request.input !== null)).toEqual([]);
        } finally { await screen.unmount(); await restoreMountedHome(); await home.reset(); }
    });
    it('offers Show guidance again only for dismissed guidance and resets it through the acknowledgement Action', async () => {
        const home = createHomeGovernanceHarness();
        await prepareMountedHomeBoundary(home);
        const serverId = await home.addHome({ name: 'Guidance reset', serverUrl: 'https://guidance-reset.test',
            accountId: 'guidance-owner', currentAccount: true });
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const subject = { kind: 'adoption' as const, agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent',
            identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }), service, groupId: 'work' };
        home.answer(serverId, 'GET /v1/account/profile', { body: { ...profileDefaults, id: 'guidance-owner' } });
        home.answer(serverId, 'GET /v1/account/entity-rows/connected-metadata/presentation', { body: { status: 'present', revision: 1,
            content: { t: 'plain', v: { v: 1, entries: [] } } } });
        home.answer(serverId, `GET ${CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1}`, { body: { status: 'present', revision: 1,
            content: { t: 'plain', v: { v: 1, entries: [{ v: 1, subject, acknowledged: true }] } } } });
        home.answer(serverId, `POST ${CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1}`, { body: { status: 'updated', revision: 2, cursor: 2 } });
        home.answer(serverId, 'GET /v1/account/entity-rows/connected-accounts/purposes', { body: { status: 'present', revision: 1,
            content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } });
        await home.requireUiApproval(serverId, 'connectedServices.acknowledgements.reset');
        const restoreMountedHome = await publishMountedHomeFixture(home);
        const { ConnectedServicesAgentSignInView } = await import('@/components/settings/connectedServices/collection/ConnectedServicesAgentSignInView');
        const screen = await renderScreen(<ConnectedServicesAgentSignInView />);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('connected-services-agent-sign-in:show-guidance-again')).not.toBeNull());
            const confirmation = holdNativeConfirmation();
            await act(async () => { screen.pressByTestId('connected-services-agent-sign-in:show-guidance-again'); });
            // The reset is the canonical acknowledgement Action: held at its confirmation, nothing written yet.
            await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
            expect(home.requestsFor(CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1).filter(request => request.input !== null)).toEqual([]);
            await act(async () => { confirmation.settle(true); });
            await waitForHomeGovernance(() => expect(home.requestsFor(CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1).filter(request => request.input !== null)).toHaveLength(1));
        } finally { await screen.unmount(); await restoreMountedHome(); await home.reset(); }
    });
    it('admits a mounted Agent own-login default with a cold presentation catalog and holds the write at Action approval', async () => {
        const home = createHomeGovernanceHarness();
        await prepareMountedHomeBoundary(home);
        const serverId = await home.addHome({ name: 'Purpose default', serverUrl: 'https://purpose-default-admission.test',
            accountId: 'purpose-owner', currentAccount: true });
        const path = '/v1/account/entity-rows/connected-accounts/purposes';
        home.answer(serverId, 'GET /v1/account/encryption/currentness', { body: { mode: 'plain', version: 1,
            settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } });
        home.answer(serverId, `GET ${path}`, { body: { status: 'present', revision: 1,
            content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } });
        home.answer(serverId, `POST ${path}`, { select: async input => {
            const { ConnectedAccountCatalogRowMutationV1Schema } = await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
            expect(ConnectedAccountCatalogRowMutationV1Schema.parse(input).expectedRevision).toBe(1);
            return { body: { status: 'updated', revision: 2, cursor: 2 } };
        } });
        await home.requireUiApproval(serverId, 'connectedServices.accounts.purposeDefault.set');
        const restoreMountedHome = await publishMountedHomeFixture(home);
        const { storage } = await import('@/sync/domains/state/storage');
        const catalogScope = storage.getState().profileScope;
        expect(catalogScope).toMatchObject({ accountId: 'purpose-owner' });
        const { useConnectedAccountPurposeDefaults } = await import('./useConnectedAccountPurposeDefaults');
        const hook = await renderHook(() => useConnectedAccountPurposeDefaults(undefined, { enabled: false }));
        try {
            expect(hook.getCurrent().catalog.value).toBeNull();
            await waitForHomeGovernance(() => expect(hook.getCurrent().execution.ready).toBe(true));
            const { normalizeActionsSettingsV1 } = await import('@happier-dev/protocol/actions/actionSettings');
            const { isApprovalRequiredByActionsSettings } = await import('@happier-dev/protocol/actions/actionApprovalPolicy');
            expect(isApprovalRequiredByActionsSettings('connectedServices.accounts.purposeDefault.set',
                normalizeActionsSettingsV1(storage.getState().settings.actionsSettingsV1),
                { surface: 'ui', authority: 'present_user' })).toBe(true);
            let settled = false;
            let mutationFailure: unknown;
            let mutation: Promise<boolean> | undefined;
            const confirmation = holdNativeConfirmation();
            await act(async () => {
                mutation = hook.getCurrent().mutateDefaults({ kind: 'service', input: { agentId: 'codex',
                    service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, selection: { source: 'native' } } })
                    .then(result => { settled = true; return result; }, error => { settled = true; mutationFailure = error; return false; });
            });
            expect(mutationFailure).toBeUndefined();
            await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
            expect(settled).toBe(false);
            expect(home.requestsFor(path).filter(request => request.input !== null)).toEqual([]);
            expect(hook.getCurrent().catalog.value).toBeNull();
            // The person's own control asks in place; it leaves no Inbox item behind.
            expect(home.requestsFor('/v1/artifacts').filter(request => request.input !== null)).toEqual([]);
            await act(async () => { confirmation.settle(true); });
            await waitForHomeGovernance(() => expect(settled).toBe(true));
            expect(mutationFailure).toBeUndefined();
            expect(await mutation).toBe(true);
            expect(home.requestsFor(path).filter(request => request.input !== null)).toHaveLength(1);
        } finally { await hook.unmount(); await restoreMountedHome(); await home.reset(); }
    });
    it('writes a mounted Agent purpose choice while settings-history maintenance is pending', async () => {
        const home = createHomeGovernanceHarness();
        await prepareMountedHomeBoundary(home);
        const serverId = await home.addHome({ name: 'Purpose maintenance', serverUrl: 'https://mounted-purpose-maintenance.test',
            accountId: 'mounted-purpose-owner', currentAccount: true });
        const path = '/v1/account/entity-rows/connected-accounts/purposes';
        home.answer(serverId, 'GET /v1/account/encryption/currentness', {
            body: createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 0 }),
        });
        home.answer(serverId, `GET ${PROFILE_TRANSFER_ROUTE_V1}`, { body: { status: 'absent' } });
        let stored = { v: 1 as const, bindings: [] as import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1').ConnectedPurposeCatalogV1['bindings'] };
        let revision = 1;
        home.answer(serverId, `GET ${path}`, { select: () => ({ body: { status: 'present', revision,
            content: { t: 'plain', v: { key: 'purposes', value: stored } } } }) });
        home.answer(serverId, `POST ${path}`, { select: async input => {
            const { ConnectedAccountCatalogRowMutationV1Schema } = await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
            const mutation = ConnectedAccountCatalogRowMutationV1Schema.parse(input);
            expect(mutation.expectedRevision).toBe(revision);
            if (mutation.content?.t !== 'plain' || mutation.content.v.key !== 'purposes') throw new Error('Expected plain purpose envelope');
            stored = mutation.content.v.value;
            return { body: { status: 'updated', revision: ++revision, cursor: revision } };
        } });
        const restoreMountedHome = await publishMountedHomeFixture(home);
        const maintenance = createDeferred<void>();
        home.answer(serverId, 'GET /v2/account/settings/history', {
            respondAfter: maintenance.promise, body: { snapshots: [] },
        });
        const { useConnectedAccountPurposeDefaults } = await import('./useConnectedAccountPurposeDefaults');
        const hook = await renderHook(() => useConnectedAccountPurposeDefaults());
        let mutation: Promise<boolean> | undefined;
        try {
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().execution.ready).toBe(true);
                expect(hook.getCurrent().catalog).toMatchObject({ status: 'ready', stale: false });
            });
            await act(async () => {
                mutation = hook.getCurrent().mutateDefaults({ kind: 'service', input: { agentId: 'codex',
                    service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, purpose: 'primary',
                    selection: { source: 'connected', selection: 'profile', profileId: 'work' } } });
                void mutation.catch(() => {});
            });
            await waitForHomeGovernance(() => expect(stored.bindings).toEqual([{
                purpose: { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary' },
                target: { kind: 'account', account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' } },
            }]));
            expect(await mutation).toBe(true);
            expect(home.requestsFor(path).filter(request => request.input !== null)).toHaveLength(1);
        } finally {
            maintenance.resolve();
            await mutation?.catch(() => {});
            await hook.unmount(); await restoreMountedHome(); await home.reset();
        }
    });
    it('admits the device identity-privacy effect before changing the local identity presenter', async () => {
        const home = createHomeGovernanceHarness();
        await prepareMountedHomeBoundary(home);
        const serverId = await home.addHome({ name: 'Identity privacy', serverUrl: 'https://identity-privacy-admission.test',
            accountId: 'privacy-owner', currentAccount: true });
        await home.requireUiApproval(serverId, 'connectedServices.identityPrivacy.set');
        const restoreMountedHome = await publishMountedHomeFixture(home);
        const { storage } = await import('@/sync/domains/state/storage');
        expect(storage.getState().profileScope).toMatchObject({ accountId: 'privacy-owner' });
        const previous = storage.getState().localSettings.hideConnectedAccountIdentities;
        storage.getState().applyLocalSettings({ hideConnectedAccountIdentities: false }, { source: 'ui' });
        const { useConnectedAccountIdentityPrivacy } = await import('@/hooks/ui/useConnectedAccountIdentityPrivacy');
        const hook = await renderHook(() => useConnectedAccountIdentityPrivacy({ mutation: true }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().execution.ready).toBe(true));
            const confirmation = holdNativeConfirmation();
            await act(async () => { void hook.getCurrent().setHidden(true); });
            await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
            expect(hook.getCurrent().hidden).toBe(false);
            // The person's own control asks in place; it leaves no Inbox item behind.
            expect(home.requestsFor('/v1/artifacts').filter(request => request.input !== null)).toEqual([]);
            await act(async () => { confirmation.settle(true); });
            await waitForHomeGovernance(() => expect(hook.getCurrent().hidden).toBe(true));
        } finally {
            await hook.unmount();
            storage.getState().applyLocalSettings({ hideConnectedAccountIdentities: previous }, { source: 'ui' });
            await restoreMountedHome();
            await home.reset();
        }
    });
    it('does not dismiss a successor Home when a mounted settle receives the retired Home purpose receipt', async () => {
        const home = createHomeGovernanceHarness();
        await prepareMountedHomeBoundary(home);
        const serverId = await home.addHome({ name: 'Settle custody', serverUrl: 'https://settle-purpose-custody.test',
            accountId: 'settle-owner', currentAccount: true });
        // Establish the real viewer's Account scopes, without requiring approval for this purpose Action.
        await home.requireUiApproval(serverId, 'connectedServices.accounts.rename');
        home.answer(serverId, 'GET /v1/account/encryption/currentness', { body: { mode: 'plain', version: 1,
            settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } });
        const path = '/v1/account/entity-rows/connected-accounts/purposes';
        home.answer(serverId, `GET ${path}`, { body: { status: 'present', revision: 1,
            content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } });
        home.answer(serverId, `POST ${path}`, { select: async () => {
            await home.switchAccount(serverId, 'successor-owner');
            return { body: { status: 'updated', revision: 2, cursor: 2 } };
        } });
        const emptyMetadata = { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } } };
        home.answer(serverId, 'GET /v1/account/entity-rows/connected-metadata/presentation', { body: emptyMetadata });
        home.answer(serverId, `GET ${CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1}`, { body: emptyMetadata });
        const restoreMountedHome = await publishMountedHomeFixture(home);
        const { storage } = await import('@/sync/domains/state/storage');
        const { applyConnectedAccountCatalogSnapshot } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
        applyConnectedAccountCatalogSnapshot(storage.getState().profileScope!, 'purposes', { status: 'ready', revision: 1,
            record: { key: 'purposes', value: { v: 1, bindings: [] } } }, true);
        const { getResolvedAgentCatalogEntries } = await import('@/agents/backendCatalog/agentCatalogProjection');
        const { ConnectedAccountSettled } = await import('@/components/settings/connectedServices/setup/ConnectedAccountSettled');
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const onDismiss = vi.fn();
        const account = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' };
        const agents = getResolvedAgentCatalogEntries({ enabledAgentIds: ['codex'], mergedProviderProjectionById: null, mergedBackendProjectionById: null });
        const screen = await renderScreen(<ConnectedAccountSettled account={account} model={{ sheets: [], connectable: [] }} agents={agents} onDismiss={onDismiss} />);
        try {
            await flushHookEffects();
            const button = screen.findAllByType(RoundButton).find(candidate => candidate.props.testID === 'connected-services-settle:use');
            expect(button).toBeDefined();
            await act(async () => { await button!.props.onPress(); });
            expect(home.requestsFor(path).filter(request => request.input !== null)).toHaveLength(1);
            expect(onDismiss).not.toHaveBeenCalled();
        } finally { await screen.unmount(); await restoreMountedHome(); await home.reset(); }
    });
    it.each(['create', 'patch', 'switchNow'] as const)('holds a mounted pool %s at the configured Action approval instead of writing the pool directly', async operation => {
        const home = createHomeGovernanceHarness();
        await prepareMountedHomeBoundary(home);
        const serverUrl = 'https://pool-edit-admission.test';
        const serverId = await home.addHome({ name: 'Pool edit', serverUrl, accountId: 'pool-editor', currentAccount: true });
        await advertiseQualifiedPools(home, serverId);
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        auth.credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
        const admittedCredentials = auth.credentials;
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const group = { v: 1, ref: { service, groupId: 'work' }, displayName: 'Work', incarnation: 'work:1', generation: 2,
            runtimeStateRevision: 3, policy: ConnectedServiceAuthGroupPolicyV2Schema.parse({}), activeConnectedAccountId: null,
            state: {}, createdAt: 0, updatedAt: 0, members: [] };
        const encodedService = encodeURIComponent(encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountServiceRefSchema, service));
        let currentGroup = group;
        await publishPoolProfile({ serverId, accountId: 'pool-editor' }, [group]);
        home.answer(serverId, `/v4/connect/qualified/groups?service=${encodedService}`, { select: () => ({ body: { groups: [currentGroup] } }) });
        home.answer(serverId, 'PATCH /v4/connect/qualified/group', { select: async () => {
            currentGroup = { ...group, displayName: 'Renamed', generation: 3 };
            await publishPoolProfile({ serverId, accountId: 'pool-editor' }, [currentGroup]);
            return { body: { group: currentGroup } };
        } });
        home.answer(serverId, 'POST /v4/connect/qualified/groups', { body: { group: { ...group, ref: { service, groupId: 'new-pool' } } } });
        home.answer(serverId, 'POST /v4/connect/qualified/group/active-account', { body: { group: { ...group, activeConnectedAccountId: 'work', generation: 3 } } });
        await home.requireUiApproval(serverId, `connectedServices.pools.${operation}`);
        const { useQualifiedConnectedAccountGroups } = await import('./useQualifiedConnectedAccountGroups');
        const hook = await renderHook(() => useQualifiedConnectedAccountGroups({ serverId, service }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().groups).toHaveLength(1));
            await waitForHomeGovernance(() => expect(hook.getCurrent().execution?.ready).toBe(true));
            let settled = false;
            let mutationFailure: unknown;
            let result: Promise<unknown> | undefined;
            const confirmation = holdNativeConfirmation();
            await act(async () => {
                const current = hook.getCurrent();
                result = (operation === 'create' ? current.create({ groupId: 'new-pool', displayName: 'New pool' })
                    : operation === 'patch' ? current.patch({ group: current.groups[0]!, displayName: 'Renamed' })
                    : current.setActiveAccount({ group: current.groups[0]!, account: { service, accountId: 'work' } }))
                    .then(receipt => { settled = true; return receipt; }, error => { settled = true; mutationFailure = error; return null; });
            });
            await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
            expect(settled).toBe(false);
            expect(home.requests.filter(request => request.path.startsWith('/v4/connect/qualified/group') && request.input !== null)).toEqual([]);
            expect(hook.getCurrent().groups[0]?.displayName).toBe('Work');
            // The person's own control asks in place; it leaves no Inbox item behind.
            expect(home.requestsFor('/v1/artifacts').filter(request => request.input !== null)).toEqual([]);
            if (operation === 'patch') {
                await act(async () => { confirmation.settle(true); });
                await waitForHomeGovernance(() => expect(settled).toBe(true));
                expect(mutationFailure).toBeUndefined();
                expect(currentGroup).toMatchObject({ displayName: 'Renamed', generation: 3 });
                expect(auth.credentials).toBe(admittedCredentials);
                expect(hook.getCurrent().error).toBeNull();
                expect(hook.getCurrent().groups[0]).toMatchObject({
                    displayName: 'Renamed', revision: { incarnation: group.incarnation, generation: 3, runtimeStateRevision: 3 },
                });
                expect(await result).toMatchObject({ displayName: 'Renamed' });
                expect(hook.getCurrent().groups[0]?.displayName).toBe('Renamed');
            } else {
                await act(async () => { confirmation.settle(false); });
                expect(await result).toBeNull();
                // Declining your own change is quiet: nothing failed and nothing was written.
                expect(mutationFailure).toBeUndefined();
                expect(home.requests.filter(request => request.path.startsWith('/v4/connect/qualified/group') && request.input !== null)).toEqual([]);
            }
        } finally {
            await hook.unmount();
            await home.reset();
        }
    });
    async function runPoolDeletion(partialAcknowledgements: boolean, consumedScreen = false, retireDuringAlert = false, retireAfterDelete = false) {
        navigationBoundary.events.length = 0;
        navigationBoundary.onPending = null;
        const pendingAlert = createDeferred<void>();
        const alertEntered = createDeferred<void>();
        if (retireDuringAlert) navigationBoundary.onPending = async () => { alertEntered.resolve(); await pendingAlert.promise; };
        const home = createHomeGovernanceHarness();
        await prepareMountedHomeBoundary(home);
        const accountId = 'pool-metadata-owner';
        const serverUrl = `https://pool-metadata-${partialAcknowledgements}.test`;
        const serverId = await home.addHome({ name: 'Metadata', serverUrl, accountId, currentAccount: true });
        await advertiseQualifiedPools(home, serverId);
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        auth.credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
        if (!auth.credentials) throw new Error('The Home fixture did not publish its device credential');
        const controller = consumedScreen ? await (await import('@/sync/ops/actions/actionAccountContext')).captureLazyActionAccountContext(serverId) : null;
        if (consumedScreen) {
            const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
            const features = createRootLayoutFeaturesResponse({ features: {
                connectedServices: { enabled: true, accountGroups: { enabled: true } },
            }, capabilities: { connectedServices: { qualifiedAccounts: { protocolVersion: 4 }, credentialDelete: { revisionGuard: false } } } });
            home.answer(serverId, '/v1/features', { body: features });
            home.answer(serverId, '/v1/features/authenticated', { body: features });
            primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        }
        home.answer(serverId, 'GET /v1/account/encryption/currentness', { body: { mode: 'plain', version: 1,
            settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } });
        home.answer(serverId, 'GET /v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            connectedServicesDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: {} },
            connectedServicesAdditionalDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: {} },
        } } } });
        home.answer(serverId, `GET ${PROFILE_TRANSFER_ROUTE_V1}`, { body: { status: 'absent' } });
        home.answer(serverId, 'GET /v2/account/settings/history', { body: AccountSettingsV2HistoryListResponseSchema.parse({ snapshots: [] }) });
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const ref = { service, groupId: 'primary' };
        const group = { v: 1, ref, displayName: 'Primary', incarnation: 'primary:1', generation: 2, runtimeStateRevision: 3,
            policy: ConnectedServiceAuthGroupPolicyV2Schema.parse({ v: 2, strategy: 'least_limited', autoSwitch: true,
                switchOn: { usageLimit: true, authExpired: true, accountChanged: false, refreshFailure: false } }),
            activeConnectedAccountId: null, state: { status: 'ready' }, createdAt: 0, updatedAt: 0,
            members: [{ v: 1, connectedAccountId: 'work', priority: 100, enabled: true, state: {}, createdAt: 0, updatedAt: 0 }] };
        let groupDeleted = false;
        const encodedService = encodeURIComponent(encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountServiceRefSchema, service));
        home.answer(serverId, `/v4/connect/qualified/groups?service=${encodedService}`, {
            select: () => ({ body: { groups: groupDeleted ? [] : [group] } }),
        });
        const deletion = createDeferred<void>();
        let deletionRequests = 0;
        const request = buildQualifiedConnectedAccountGroupMutationRequestV4('delete', { group: ref,
            expectedIncarnation: group.incarnation, expectedGeneration: group.generation, expectedRuntimeStateRevision: group.runtimeStateRevision });
        home.answer(serverId, `DELETE ${request.path}`, { select: async () => {
            deletionRequests += 1;
            await deletion.promise;
            groupDeleted = true;
            if (!retireAfterDelete) await publishPoolProfile({ serverId, accountId }, []);
            if (retireAfterDelete) {
                await home.switchAccount(serverId, 'another-pool-owner');
                auth.credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
            }
            return { body: { success: true } };
        } });
        const encodedGroup = encodeURIComponent(encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountGroupRefSchema, ref));
        home.answer(serverId, `GET /v4/connect/qualified/group?group=${encodedGroup}`, { select: () => groupDeleted
            ? { status: 404, body: { error: 'connect_group_not_found' } } : { body: { group } } });
        home.answer(serverId, 'GET /v1/account/profile', { select: () => ({ body: { ...profileDefaults, id: accountId,
            connectedAccountsV4: [{ ref: { service, accountId: 'work' }, displayName: 'Work', status: 'connected',
                authenticationModeId: 'oauth', revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz',
                configurationReady: false, configurationRevision: null, scopes: [] }],
            connectedAccountGroupsV4: groupDeleted ? [] : [group] } }) });
        home.answer(serverId, 'GET /v1/account/entity-rows/connected-accounts/purposes', { body: { status: 'present', revision: 1,
            content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } });
        const presentationPath = '/v1/account/entity-rows/connected-metadata/presentation';
        const acknowledgementsPath = '/v1/account/entity-rows/connected-metadata/acknowledgements';
        const retainedAccountLabel = { v: 1, subject: { kind: 'account', account: { service, accountId: 'work' } }, label: 'Retained account label' };
        home.answer(serverId, `GET ${presentationPath}`, { body: { status: 'present', revision: 4,
            content: { t: 'plain', v: { v: 1, entries: [{ v: 1, subject: { kind: 'group', ...ref }, label: 'Custom pool' }, retainedAccountLabel] } } } });
        home.answer(serverId, `GET ${acknowledgementsPath}`, { body: { status: 'present', revision: 5,
            content: { t: 'plain', v: { v: 1, entries: [
                { v: 1, subject: { kind: 'adoption', agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }), ...ref },
                    acknowledged: partialAcknowledgements ? 'invalid-known-entry' : true },
                { v: 1, subject: { kind: 'warning', warningId: 'unrelated', scope: { kind: 'account' } }, acknowledged: true },
                ...(partialAcknowledgements ? [{ v: 2, subject: { kind: 'future' }, privateNeighbor: 'retain-opaque' }] : []),
            ] } } } });
        home.answer(serverId, `POST ${presentationPath}`, { body: { status: 'updated', revision: 5, cursor: 5 } });
        home.answer(serverId, `POST ${acknowledgementsPath}`, { body: { status: 'updated', revision: 6, cursor: 6 } });
        const { storage } = await import('@/sync/domains/state/storage');
        await publishPoolProfile({ serverId, accountId }, [group]);
        const { useQualifiedConnectedAccountGroups } = await import('./useQualifiedConnectedAccountGroups');
        let unmount: (() => Promise<void>) | undefined;
        let pending: ReturnType<UseQualifiedConnectedAccountGroupsResult['delete']> | undefined;
        try {
            let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
            let currentGroups: UseQualifiedConnectedAccountGroupsResult | undefined;
            const rendered = consumedScreen ? await (async () => {
                if (!controller) throw new Error('The consumed screen fixture has no captured controller');
                const isControllerCurrent = controller.accountLifetime.isCurrent;
                const { ConnectedAccountServiceContent } = await import('@/components/settings/connectedServices/account/ConnectedAccountServiceContent');
                function PoolScreen() {
                    const groups = useQualifiedConnectedAccountGroups({ serverId, service });
                    currentGroups = groups;
                    return <ConnectedAccountServiceContent
                        serverId={serverId} title="Codex" service={service}
                        focus={{ kind: 'group', groupId: ref.groupId }}
                        modes={[]} accounts={[]} groups={groups} busy={groups.mutating}
                        isControllerCurrent={isControllerCurrent}
                    />;
                }
                screen = await renderScreen(<PoolScreen />);
                return { unmount: screen.unmount, getCurrent: () => {
                    if (!currentGroups) throw new Error('Mounted pool hook did not publish');
                    return currentGroups;
                } };
            })() : await renderHook(() => useQualifiedConnectedAccountGroups({ serverId, service }));
            unmount = rendered.unmount;
            await flushHookEffects();
            expect(rendered.getCurrent().groups).toHaveLength(1);
            const confirmation = holdNativeConfirmation();
            await act(async () => {
                if (screen) screen.pressByTestId('connected-services-pool-detail:delete');
                else pending = rendered.getCurrent().delete(rendered.getCurrent().groups[0]!);
            });
            await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
            await act(async () => { confirmation.settle(true); });
            expect(rendered.getCurrent().groups).toHaveLength(1);
            expect(home.requestsFor(presentationPath).filter(record => record.input !== null)).toEqual([]);
            let result: Awaited<ReturnType<UseQualifiedConnectedAccountGroupsResult['delete']>> = false;
            await act(async () => { deletion.resolve(); if (pending) result = await pending; });
            if (retireAfterDelete) {
                expect(groupDeleted).toBe(true);
                expect(deletionRequests).toBe(1);
                expect(result).toEqual({ applied: true,
                    metadataCleanup: { status: 'cleanup-pending', reason: 'connected_metadata_cleanup_pending' } });
                expect(home.requestsFor(presentationPath).filter(record => record.input !== null)).toEqual([]);
                return;
            }
            if (consumedScreen) {
                if (retireDuringAlert) {
                    await alertEntered.promise;
                    await home.switchAccount(serverId, 'another-pool-owner');
                    expect(controller?.accountLifetime.isCurrent()).toBe(false);
                    await act(async () => { pendingAlert.resolve(); await flushHookEffects(); });
                    expect(navigationBoundary.events).toEqual(['pending']);
                } else {
                    await waitForHomeGovernance(() => expect(navigationBoundary.events).toContain('navigate'));
                    expect(navigationBoundary.events).toEqual(['pending', 'navigate']);
                }
                expect(deletionRequests).toBe(1);
            } else expect(result).toEqual({ applied: true, metadataCleanup: partialAcknowledgements
                ? { status: 'cleanup-pending', reason: 'connected_metadata_cleanup_pending' } : { status: 'complete' } });
            expect(rendered.getCurrent().groups).toEqual([]);
            expect(home.requestsFor(presentationPath).map(record => record.input)).toContainEqual({ expectedRevision: 4,
                content: { t: 'plain', v: { v: 1, entries: [retainedAccountLabel] } } });
            if (partialAcknowledgements) {
                // A destructive rewrite may not discard the unparsed retained neighbor.
                expect(home.requestsFor(acknowledgementsPath).filter(record => record.input !== null)).toEqual([]);
            } else {
                expect(home.requestsFor(acknowledgementsPath).map(record => record.input)).toContainEqual({ expectedRevision: 5,
                    content: { t: 'plain', v: { v: 1, entries: [
                        { v: 1, subject: { kind: 'warning', warningId: 'unrelated', scope: { kind: 'account' } }, acknowledged: true },
                    ] } } });
            }
        } finally {
            pendingAlert.resolve();
            navigationBoundary.onPending = null;
            await act(async () => { deletion.resolve(); await pending?.catch(() => false); });
            await unmount?.();
            controller?.dispose();
            await home.reset();
        }
    }

    it.each([false, true])('retains the exact deletion receipt and clears ready pool metadata (partial acknowledgements: %s)', async (partialAcknowledgements) => {
        await runPoolDeletion(partialAcknowledgements);
    });

    it('presents canonical pending cleanup before leaving the deleted pool through the live Content wrapper', async () => {
        await runPoolDeletion(true, true);
    });

    it('keeps foreign Home navigation untouched when the captured controller retires during pending cleanup presentation', async () => {
        await runPoolDeletion(true, true, true);
    });

    it('preserves the canonical applied receipt through the real Action front door when Home retires with the DELETE acknowledgement', async () => {
        await runPoolDeletion(false, false, false, true);
    });
});
