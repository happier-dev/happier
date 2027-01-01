import { Text } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1, buildConnectedServicesAccountChangeV1, PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred, flushHookEffects, renderHook, renderWithAppProviders } from '@/dev/testkit';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { applyUsageSocketUpdate } from '@/sync/engine/socket/usageUpdates';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { publishHomeAccountChange, publishHomeAccountChangeWake } from '@/sync/runtime/orchestration/homeAccountChange';
import { useQualifiedConnectedAccountTargetPresentations } from './useQualifiedConnectedAccountTargetPresentations';
import { getConnectedMetadataCatalog } from '@/sync/store/settings/connectedMetadataCatalogSnapshot';
import { storage } from '@/sync/domains/state/storageStore';

installApprovalCommonModuleMocks();
afterEach(() => { retireActiveServerAccountScopeLifetime(); resetRuntimeFetch(); invalidateAccountEncryptionModeCache(); vi.restoreAllMocks(); });
const service = { pluginId: 'custom.safe-profile', localId: 'compute' };
const ref = { service, accountId: 'opaque-profile-routing-id' };
const targets = [{ key: 'credential:0', target: { kind: 'account' as const, account: ref }, serviceTitle: 'Cloud' }];
const profile = (id: string, displayName: string) => ({ ...profileDefaults, id, connectedAccountsV4: [{ ref, displayName,
    status: 'connected' as const, authenticationModeId: 'manual', revisionSemantics: 'revisioned' as const,
    credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false, configurationRevision: null, scopes: [] }] });

describe('captured Home qualified Account presentation', () => {
    it('renders focused, secondary and unsigned Session connection labels without reacting to unrelated profile edits', async () => {
        const home = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(home);
        setRuntimeFetch(home.request);
        const initial = storage.getState();
        const focused = { serverId: await home.addHome({ name: 'Focused Home', serverUrl: 'https://session-profile-a.test',
            accountId: 'session-profile-a', currentAccount: true, active: true }), accountId: 'session-profile-a' };
        const secondaryId = await home.addHome({ name: 'Secondary Home', serverUrl: 'https://session-profile-b.test',
            accountId: 'session-profile-b', currentAccount: true, active: false });
        home.answer(secondaryId, 'GET /v1/account/profile', { body: profile('session-profile-b', 'Secondary connection') });
        let focusedRenders = 0;
        function SessionConnectionLabel({ serverId, testID }: { serverId: string | null; testID: string }) {
            const { binding } = useServerCredentialAccountScopeBinding(serverId);
            const { presentationsByKey, error } = useQualifiedConnectedAccountTargetPresentations({ binding, targets });
            if (serverId === focused.serverId) focusedRenders++;
            return <Text testID={testID}>{error ?? presentationsByKey['credential:0']?.primaryLabel}</Text>;
        }
        let screen: Awaited<ReturnType<typeof renderWithAppProviders>> | undefined;
        try {
            storage.getState().activateProfileScope(focused);
            storage.getState().applyProfileForScope(focused, profile(focused.accountId, 'Focused connection'));
            screen = await renderWithAppProviders(<>
                <SessionConnectionLabel serverId={focused.serverId} testID="focused-connection" />
                <SessionConnectionLabel serverId={secondaryId} testID="secondary-connection" />
                <SessionConnectionLabel serverId={null} testID="unsigned-connection" />
            </>);
            const text = (testID: string) => screen?.tree.root.findAllByType(Text).find(node => node.props.testID === testID)?.props.children;
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(text('focused-connection')).toBe('Focused connection');
                expect(text('secondary-connection')).toBe('Secondary connection');
                expect(text('unsigned-connection')).toBe('common.unavailable');
            });
            const rendered = focusedRenders;
            await act(async () => storage.getState().applyProfileForScope(focused, { ...storage.getState().profile, firstName: 'Renamed' }));
            expect(focusedRenders).toBe(rendered);
        } finally {
            await screen?.unmount();
            storage.setState({ profile: initial.profile, profileScope: initial.profileScope });
            await home.reset();
        }
    });
    it('names the refused pool of a Run and of a Workflow step from the starter’s own Home inventory', async () => {
        const { useExecutionRunEmptyPoolName, useWorkflowStepEmptyPoolName } = await import('@/components/sessions/runs/useExecutionRunEmptyPoolName');
        const { WorkflowProgressEnvelopeV1Schema } = await import('@happier-dev/protocol/workflows/workflowProgressV1');
        const { QualifiedConnectedAccountGroupV4Schema } = await import('@happier-dev/protocol/connect/qualified-connected-account-projections');
        const home = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(home);
        setRuntimeFetch(home.request);
        const initial = storage.getState();
        const owner = 'pool-owner';
        const scope = { accountId: owner, serverId: await home.addHome({ name: 'Owner Home',
            serverUrl: 'https://review-pool-owner.test', accountId: owner, currentAccount: true, active: true }) };
        const reader = 'pool-reader';
        const readerServerId = await home.addHome({ name: 'Reader Home', serverUrl: 'https://review-pool-reader.test',
            accountId: reader, currentAccount: true, active: false });
        const group = QualifiedConnectedAccountGroupV4Schema.parse({
            v: 1, ref: { service, groupId: 'review-pool' }, incarnation: 'review-pool-incarnation',
            displayName: 'Review pool', policy: { v: 2 }, activeConnectedAccountId: null,
            generation: 1, runtimeStateRevision: 1, state: { v: 1 }, createdAt: 1, updatedAt: 1, members: [],
        });
        const run: Parameters<typeof useExecutionRunEmptyPoolName>[0] = {
            startedByAccountId: owner,
            resolvedSelection: { source: 'explicit' as const, connectedServices: { v: 2 as const, bindingsByServiceId: {
                'custom.safe-profile/compute': { source: 'connected' as const, selection: 'group' as const, groupId: group.ref.groupId },
            } } },
            error: { code: 'no_eligible_member' },
        };
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            attempt: '0', logicalInvocationRecordId: '44444444-4444-4444-8444-444444444444', invocationPath: { blockId: 'a', scope: [] },
            reason: { code: 'no_eligible_member' }, execution: { kind: 'detached_run', runId: 'refused', localInputId: 'refused-input',
                runtimeSelection: { connectedServices: run.resolvedSelection?.connectedServices } } });
        let hook: Readonly<{ unmount(): Promise<void> }> | undefined;
        try {
            storage.getState().activateProfileScope(scope);
            storage.getState().applyProfileForScope(scope, { ...profileDefaults, id: owner, connectedAccountGroupsV4: [group] });
            home.answer(readerServerId, 'GET /v1/account/profile', { body: { ...profileDefaults, id: reader,
                connectedAccountGroupsV4: [{ ...group, displayName: 'Reader pool' }],
            } });
            const rendered = await renderHook(() => ({
                owner: useExecutionRunEmptyPoolName(run, scope.serverId, true),
                reader: useExecutionRunEmptyPoolName(run, readerServerId, true),
                stepOwner: useWorkflowStepEmptyPoolName({ ownerAccountId: owner }, progress, scope.serverId),
                stepReader: useWorkflowStepEmptyPoolName({ ownerAccountId: owner }, progress, readerServerId),
            }), { flushOptions: { cycles: 30 } });
            hook = rendered;
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(rendered.getCurrent()).toEqual({ owner: 'Review pool', reader: undefined,
                    stepOwner: 'Review pool', stepReader: undefined });
            });
        } finally {
            await hook?.unmount();
            storage.setState({ profile: initial.profile, profileScope: initial.profileScope });
            await home.reset();
        }
    });
    it('reads only the scoped synced account inventory when no target names are demanded', async () => {
        const browserStorage = installLocalStorageMock();
        const browserLocks = installWebLockManagerMock();
        const initial = storage.getState();
        let hook: Readonly<{ unmount(): Promise<void> }> | undefined;
        try {
            const home = await upsertAndActivateServer({ serverUrl: 'https://inventory-only.test', scope: 'tab' });
            const owner = 'inventory-owner';
            await setServerProfileIdentityForUrl(home.serverUrl, 'srv_inventory_only');
            await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id },
                { token: createAccountTokenForTests(owner, { currentAccount: true }) });
            const scope = { serverId: home.id, accountId: owner };
            storage.getState().activateProfileScope(scope);
            storage.getState().applyProfileForScope(scope, profile(owner, 'Connected account'));
            const requests: string[] = [];
            setRuntimeFetch(async input => { requests.push(new URL(String(input)).pathname); return Response.json({}); });
            const rendered = await renderHook(() => {
                const { binding } = useServerCredentialAccountScopeBinding(home.id);
                return useQualifiedConnectedAccountTargetPresentations({ binding, targets: [], readAccounts: true });
            }, { flushOptions: { cycles: 30 } });
            hook = rendered;
            expect(rendered.getCurrent()).toMatchObject({ resolved: true, accounts: [{ ref }], presentationsByKey: {} });
            await act(async () => storage.getState().applyProfileForScope(scope, { ...profileDefaults, id: owner }));
            expect(rendered.getCurrent().accounts).toEqual([]);
            expect(requests.filter(path => path === '/v1/account/profile' || path.includes('connected-metadata') || path.includes('/machines/'))).toEqual([]);
        } finally {
            await hook?.unmount();
            storage.setState({ profile: initial.profile, profileScope: initial.profileScope });
            browserLocks.restore(); browserStorage.restore();
        }
    });
    it('reads synced names without profile or Machine requests across route mounts and follows profile changes', async () => {
        const browserStorage = installLocalStorageMock();
        const browserLocks = installWebLockManagerMock();
        const initial = storage.getState();
        let hook: Readonly<{ unmount(): Promise<void> }> | undefined;
        try {
            const target = await upsertAndActivateServer({ serverUrl: 'https://synced-target-names.test', scope: 'tab' });
            const owner = 'synced-target-owner';
            await setServerProfileIdentityForUrl(target.serverUrl, 'srv_synced_target_names');
            expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.id },
                { token: createAccountTokenForTests(owner, { currentAccount: true }) })).toBe(true);
            const scope = { serverId: target.id, accountId: owner };
            storage.getState().activateProfileScope(scope);
            storage.getState().applyProfileForScope(scope, profile(owner, 'Synced name'));
            const reads: string[] = [];
            setRuntimeFetch(async input => {
                const path = new URL(String(input)).pathname;
                reads.push(path);
                if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json({ mode: 'plain', version: 1,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
                if (path === '/v1/account/profile') return Response.json(profile(owner, 'Synced name'));
                if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
                if (path.startsWith('/v1/account/entity-rows/connected-metadata/')) return Response.json({
                    status: 'present', revision: 0, content: { t: 'plain', v: { v: 1, entries: [] } },
                });
                return Response.json({ error: 'not_found' }, { status: 404 });
            });
            const readNames = () => {
                const { binding } = useServerCredentialAccountScopeBinding(target.id);
                return useQualifiedConnectedAccountTargetPresentations({ binding, targets });
            };
            const start = performance.now();
            const rendered = await renderHook(readNames, { flushOptions: { cycles: 30 } });
            hook = rendered;
            console.info('TARGET_NAMES_MEASUREMENT', JSON.stringify({ phase: 'first-mount', elapsedMs: performance.now() - start,
                profileReads: reads.filter(path => path === '/v1/account/profile').length, requestsByPath: reads }));
            expect(reads.filter(path => path === '/v1/account/profile')).toHaveLength(0);
            expect(reads.filter(path => path.includes('/machines/') || path.includes('/rpc'))).toHaveLength(0);
            expect(rendered.getCurrent()).toMatchObject({ resolved: true,
                presentationsByKey: { 'credential:0': { primaryLabel: 'Synced name' } } });
            reads.length = 0;
            await act(async () => {
                storage.getState().applyProfileForScope(scope, profile(owner, 'Pushed name'));
            });
            expect(rendered.getCurrent().presentationsByKey['credential:0']?.primaryLabel).toBe('Pushed name');
            await act(async () => {
                publishHomeAccountChange(target.id, ['unrelated-row'], { accountSettingsAffects: false });
            });
            await flushHookEffects();
            await rendered.unmount();
            const remountStart = performance.now();
            const remounted = await renderHook(readNames, { flushOptions: { cycles: 30 } });
            hook = remounted;
            console.info('TARGET_NAMES_MEASUREMENT', JSON.stringify({ phase: 'profile-push-and-route-remount',
                elapsedMs: performance.now() - remountStart, requestsByPath: reads }));
            expect(reads.filter(path => path === '/v1/account/profile')).toHaveLength(0);
            expect(reads.filter(path => path.includes('/machines/') || path.includes('/rpc'))).toHaveLength(0);
            expect(remounted.getCurrent().presentationsByKey['credential:0']?.primaryLabel).toBe('Pushed name');
            await act(async () => {
                await TokenStorage.removeCredentialsForServerUrl(target.serverUrl, { serverId: target.id });
            });
            await flushHookEffects();
            expect(remounted.getCurrent().resolved).toBe(false);
            expect(JSON.stringify(remounted.getCurrent().presentationsByKey)).not.toContain('Pushed name');
            expect(remounted.getCurrent().accounts).toEqual([]);
        } finally {
            await hook?.unmount();
            storage.setState({ profile: initial.profile, profileScope: initial.profileScope });
            browserLocks.restore(); browserStorage.restore();
        }
    });
    it.each(['unauthorized', 'forbidden', 'unsupported', 'offline', 'missing-credentials'] as const)('withdraws sensitive catalog labels on %s admission loss, retaining them only offline', async (failure) => {
        const browserStorage = installLocalStorageMock();
        const browserLocks = installWebLockManagerMock();
        let hook: Readonly<{ unmount(): Promise<void> }> | undefined;
        let failCurrentnessRead = false;
        const rejectedCurrentnessPaths: string[] = [];
        const transportError = new TypeError('Network request failed');
        try {
            const target = await upsertAndActivateServer({ serverUrl: `https://catalog-admission-${failure}.test`, scope: 'tab' });
            await setServerProfileIdentityForUrl(target.serverUrl, `srv_catalog_admission_${failure}`);
            const owner = `catalog-${failure}-owner`;
            expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.id },
                { token: createAccountTokenForTests(owner, { currentAccount: true }) })).toBe(true);
            setRuntimeFetch(async input => {
                const path = new URL(String(input)).pathname;
                if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') {
                    if (failCurrentnessRead) {
                        rejectedCurrentnessPaths.push(path);
                        if (failure === 'offline') throw transportError;
                        return Response.json({ error: failure === 'unauthorized' ? 'invalid_token' : failure }, { status: failure === 'unauthorized' ? 401
                            : failure === 'forbidden' ? 403 : 404 });
                    }
                    return Response.json({ mode: 'plain', version: 1,
                        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
                }
                if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
                if (path === '/v1/account/profile') return Response.json(profile(owner, 'Native display name'));
                if (path === '/v1/account/entity-rows/connected-metadata/presentation') return Response.json({
                    status: 'present', revision: 0, content: { t: 'plain', v: { v: 1, entries: [
                        { v: 1, subject: { kind: 'account', account: ref }, label: 'Private catalog label' },
                    ] } },
                });
                if (path === '/v1/account/entity-rows/connected-metadata/acknowledgements') return Response.json({
                    status: 'present', revision: 0, content: { t: 'plain', v: { v: 1, entries: [] } },
                });
                return Response.json({ error: 'not_found' }, { status: 404 });
            });
            const readTargets = () => {
                const { binding, resolution } = useServerCredentialAccountScopeBinding(target.id);
                return { binding, resolution, ...useQualifiedConnectedAccountTargetPresentations({ binding, targets }) };
            };
            let rendered = await renderHook(readTargets, { flushOptions: { cycles: 30 } });
            hook = rendered;
            await vi.waitFor(async () => {
                await flushHookEffects();
                expect(rendered.getCurrent().presentationsByKey['credential:0']?.primaryLabel).toBe('Private catalog label');
            });
            const scope = rendered.getCurrent().binding?.scope;
            if (!scope) throw new Error('The credential scope did not publish its Account');

            if (failure === 'missing-credentials') {
                await rendered.unmount();
                hook = undefined;
                expect(await TokenStorage.removeCredentialsForServerUrl(target.serverUrl, { serverId: target.id })).toBe(true);
                // Retained catalog admission is withdrawn even without a mounted observer.
                expect(getConnectedMetadataCatalog(scope)).toMatchObject({
                    presentation: { status: 'unavailable', reason: 'unauthorized' },
                });
                expect(getConnectedMetadataCatalog(scope).labelsByKey).toEqual({});
                rendered = await renderHook(readTargets, { flushOptions: { cycles: 30 } });
                hook = rendered;
            } else {
                failCurrentnessRead = true;
                await act(async () => {
                    publishHomeAccountChange(target.id);
                });
            }

            await vi.waitFor(async () => {
                await flushHookEffects();
                if (failure !== 'missing-credentials') {
                    expect(rejectedCurrentnessPaths).toContain('/v1/account/encryption/currentness');
                }
                const current = rendered.getCurrent();
                expect(Object.values(current.labelsByKey)).toEqual(failure === 'offline' ? ['Private catalog label'] : []);
                if (failure === 'unauthorized' || failure === 'missing-credentials') {
                    expect(current).toMatchObject({
                        resolution: { kind: 'signed_out' },
                        binding: null,
                        loading: false,
                        resolved: false,
                        accounts: [],
                        presentationsByKey: { 'credential:0': { primaryLabel: 'common.unavailable', targetMissing: true } },
                    });
                } else {
                    expect(getConnectedMetadataCatalog(scope).presentation).toMatchObject({
                        status: 'unavailable',
                        reason: failure === 'offline' ? 'unreachable' : failure,
                    });
                }
            });
        } finally { await hook?.unmount(); browserLocks.restore(); browserStorage.restore(); }
    });
    it('renders the canonical presentation row while obsolete Settings loading remains pending', async () => {
        const browserStorage = installLocalStorageMock();
        const browserLocks = installWebLockManagerMock();
        const settingsReply = createDeferred<Response>();
        let hook: Readonly<{ unmount(): Promise<void> }> | undefined;
        try {
            const target = await upsertAndActivateServer({ serverUrl: 'https://safe-profile-catalog.test', scope: 'tab' });
            await setServerProfileIdentityForUrl(target.serverUrl, 'srv_safe_profile_catalog');
            expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.id },
                { token: createAccountTokenForTests('catalog-owner', { currentAccount: true }) })).toBe(true);
            setRuntimeFetch(async input => {
                const path = new URL(String(input)).pathname;
                if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json({ mode: 'plain', version: 1,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
                if (path === '/v2/account/settings') return settingsReply.promise;
                if (path === '/v1/account/profile') return Response.json(profile('catalog-owner', 'Native display name'));
                if (path === '/v1/account/entity-rows/connected-metadata/presentation') return Response.json({
                    status: 'present', revision: 0, content: { t: 'plain', v: { v: 1, entries: [
                        { v: 1, subject: { kind: 'account', account: ref }, label: 'Canonical custom label' },
                    ] } },
                });
                if (path === '/v1/account/entity-rows/connected-metadata/acknowledgements') return Response.json({
                    status: 'present', revision: 0, content: { t: 'plain', v: { v: 1, entries: [] } },
                });
                return Response.json({ error: 'not_found' }, { status: 404 });
            });
            const rendered = await renderHook(() => {
                const { binding } = useServerCredentialAccountScopeBinding(target.id);
                return useQualifiedConnectedAccountTargetPresentations({ binding, targets });
            }, { flushOptions: { cycles: 30 } });
            hook = rendered;
            await vi.waitFor(async () => {
                await flushHookEffects();
                expect(rendered.getCurrent().presentationsByKey['credential:0']?.primaryLabel).toBe('Canonical custom label');
                // Read names are resolved: a consumer stops holding its pending value (R6).
                expect(rendered.getCurrent().resolved).toBe(true);
            });
        } finally {
            settingsReply.resolve(Response.json({ content: { t: 'plain', v: {} }, version: 1 }));
            await hook?.unmount(); browserLocks.restore(); browserStorage.restore();
        }
    });
    it('reads the captured profile only on relevant pushes and rejects late responses after credential retirement', async () => {
        const browserStorage = installLocalStorageMock();
        const browserLocks = installWebLockManagerMock();
        let hook: Readonly<{ unmount(): Promise<void> }> | undefined;
        try {
            const target = await upsertAndActivateServer({ serverUrl: 'https://safe-profile-retirement.test', scope: 'tab' });
            await setServerProfileIdentityForUrl(target.serverUrl, 'srv_safe_profile_retirement');
            const credentials = { token: createAccountTokenForTests('original-profile-owner', { currentAccount: true }) };
            expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.id }, credentials)).toBe(true);
            const delayed = createDeferred<Response>();
            let profileReads = 0;
            let displayName = 'Original provider name';
            let delayProfileResponses = false;
            setRuntimeFetch(async (input, init) => {
                const url = new URL(String(input));
                expect(url.origin).toBe(target.serverUrl);
                if (url.pathname === '/health' || url.pathname === '/v1/auth/ping') return Response.json({});
                if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (url.pathname === '/v1/account/encryption/currentness') return Response.json({ mode: 'plain', version: 1,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
                if (url.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
                if (url.pathname === '/v1/account/entity-rows/connected-metadata/presentation') {
                    return Response.json({ status: 'present', revision: 0, content: { t: 'plain', v: { v: 1, entries: [
                        { v: 1, subject: { kind: 'account', account: ref }, label: 'Original Work' },
                    ] } } });
                }
                if (url.pathname === '/v1/account/entity-rows/connected-metadata/acknowledgements') {
                    return Response.json({ status: 'present', revision: 0, content: { t: 'plain', v: { v: 1, entries: [] } } });
                }
                if (url.pathname === '/v1/account/profile') {
                    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${credentials.token}`);
                    profileReads += 1;
                    return delayProfileResponses ? delayed.promise : Response.json(profile('original-profile-owner', displayName));
                }
                return Response.json({ error: 'not_found' }, { status: 404 });
            });
            const rendered = await renderHook(() => {
                const { binding } = useServerCredentialAccountScopeBinding(target.id);
                return useQualifiedConnectedAccountTargetPresentations({ binding, targets });
            }, { flushOptions: { cycles: 30 } });
            hook = rendered;
            await vi.waitFor(async () => {
                await flushHookEffects();
                expect(rendered.getCurrent().presentationsByKey['credential:0']?.primaryLabel).toBe('Original Work');
                expect(rendered.getCurrent().accounts[0]?.displayName).toBe('Original provider name');
            });
            const initialProfileReads = profileReads;
            const connectedChange = buildConnectedServicesAccountChangeV1(service);
            const connectedWake = { t: 'account-change' as const, changeKinds: ['account' as const], entityIds: [connectedChange.entityId] };
            for (const entityId of [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1, ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1]) {
                await act(async () => {
                    publishHomeAccountChangeWake(target.id, {
                        t: 'account-change', changeKinds: ['account'], entityIds: [entityId],
                    }, 'socket');
                });
                await flushHookEffects();
            }
            await act(async () => {
                publishHomeAccountChangeWake(target.id, { t: 'account-settings-changed', settingsVersion: 2 }, 'socket');
            });
            await flushHookEffects();
            await act(async () => {
                publishHomeAccountChangeWake('another-home', connectedWake, 'socket');
            });
            await flushHookEffects();
            expect(profileReads - initialProfileReads).toBe(0);
            await act(async () => {
                applyUsageSocketUpdate({ type: 'usage-sources-invalidated', machineId: 'machine',
                    installationId: 'installation' }, target.id, 'original-profile-owner');
            });
            await flushHookEffects();
            expect(profileReads - initialProfileReads).toBe(0);

            displayName = 'Updated provider name';
            await act(async () => {
                publishHomeAccountChangeWake(target.id, connectedWake, 'socket');
            });
            await flushHookEffects({ cycles: 20 });
            expect(profileReads - initialProfileReads).toBe(1);
            expect(rendered.getCurrent().accounts[0]?.displayName).toBe('Updated provider name');

            delayProfileResponses = true;
            await act(async () => {
                publishHomeAccountChange(target.id);
            });
            await flushHookEffects({ cycles: 20 });
            expect(profileReads - initialProfileReads).toBe(2);
            expect(rendered.getCurrent().presentationsByKey['credential:0']?.primaryLabel).toBe('Original Work');
            await act(async () => {
                expect(await TokenStorage.removeCredentialsForServerUrl(target.serverUrl, { serverId: target.id })).toBe(true);
            });
            await flushHookEffects({ cycles: 20 });
            expect(rendered.getCurrent().presentationsByKey['credential:0']?.primaryLabel).toBe('common.unavailable');
            await act(async () => {
                delayed.resolve(Response.json(profile('original-profile-owner', 'Late Original Work')));
            });
            await flushHookEffects({ cycles: 20 });
            expect(rendered.getCurrent().presentationsByKey['credential:0']?.primaryLabel).toBe('common.unavailable');
            expect(JSON.stringify(rendered.getCurrent())).not.toContain('Late Original Work');
            expect(JSON.stringify(rendered.getCurrent().presentationsByKey)).not.toContain(ref.accountId);
        } finally { await hook?.unmount(); browserLocks.restore(); browserStorage.restore(); }
    });

    it('does not disclose a valid profile returned for a different Account than the captured bearer', async () => {
        const browserStorage = installLocalStorageMock();
        const browserLocks = installWebLockManagerMock();
        const initial = storage.getState();
        let hook: Readonly<{ unmount(): Promise<void> }> | undefined;
        try {
            const target = await upsertAndActivateServer({ serverUrl: 'https://safe-profile-subject.test', scope: 'tab' });
            await setServerProfileIdentityForUrl(target.serverUrl, 'srv_safe_profile_subject');
            expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.id },
                { token: createAccountTokenForTests('profile-owner', { currentAccount: true }) })).toBe(true);
            const otherHome = { serverId: 'another-home', accountId: 'profile-owner' };
            storage.getState().activateProfileScope(otherHome);
            storage.getState().applyProfileForScope(otherHome, profile('profile-owner', 'Other Home label'));
            const reads: string[] = [];
            setRuntimeFetch(async input => {
                const path = new URL(String(input)).pathname;
                if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json({ mode: 'plain', version: 1,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
                if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
                if (path === '/v1/account/entity-rows/connected-metadata/presentation'
                    || path === '/v1/account/entity-rows/connected-metadata/acknowledgements') {
                    return Response.json({ status: 'present', revision: 0, content: { t: 'plain', v: { v: 1, entries: [] } } });
                }
                if (path === '/v1/account/profile') { reads.push(path); return Response.json(profile('different-owner', 'Other Account label')); }
                return Response.json({ error: 'not_found' }, { status: 404 });
            });
            const rendered = await renderHook(() => {
                const { binding } = useServerCredentialAccountScopeBinding(target.id);
                return useQualifiedConnectedAccountTargetPresentations({ binding, targets });
            }, { flushOptions: { cycles: 30 } });
            hook = rendered;
            expect(reads).toContain('/v1/account/profile');
            expect(rendered.getCurrent()).toMatchObject({ error: 'qualified_account_profile_unavailable', loading: false, resolved: false,
                presentationsByKey: { 'credential:0': { primaryLabel: 'common.unavailable' } } });
            expect(rendered.getCurrent().accounts).toEqual([]);
            expect(JSON.stringify(rendered.getCurrent())).not.toContain('Other Account label');
            expect(JSON.stringify(rendered.getCurrent())).not.toContain('Other Home label');
        } finally {
            await hook?.unmount();
            storage.setState({ profile: initial.profile, profileScope: initial.profileScope });
            browserLocks.restore(); browserStorage.restore();
        }
    });
});
