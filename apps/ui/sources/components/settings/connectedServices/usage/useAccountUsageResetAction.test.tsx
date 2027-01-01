import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { createRootLayoutFeaturesResponse, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { SidebarUsagePopoverView } from '@/components/navigation/shell/sidebarFooter/SidebarUsagePopoverContent';
import { buildUsageSummary, buildUsageSummaryCache } from '@/components/hub/usage/usageSummaryPresentation';
import type { ConnectedServiceQuotaSummary } from '@/hooks/server/connectedServices/useConnectedServiceQuotaSummaries';
import { presentConnectedAccountIdentity } from '@/sync/domains/connectedServices/maskAccountEmail';
import { AccountDetailFactsSections } from '../account/AccountDetailSections';
import { createHydratedPlainMachineFixture, createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { adoptHomeProfile } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storageStore';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { computeActionReviewDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import type { ConnectedServiceQuotaRecoveryCreditsV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import { buildProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import { QualifiedConnectedAccountQuotaResponseV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { Modal } from '@/modal';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { serverScopedRpcSocketPool } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool';
import { resetScopedMachineTransportCacheForTests } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool';
import { readFreshRecoveryCreditObservationTime } from '@/sync/domains/connectedServices/connectedServiceQuotaRecoveryCreditReceiptPresentation';
import { useQualifiedConnectedAccountQuota } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountQuota';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { AccountUsageResetsLine } from './AccountUsageFacts';
import { useAccountUsageResetAction } from './useAccountUsageResetAction';
import { machineAdministrationTargetPreferencesFixture } from '@/dev/testkit/fixtures/machineAdministrationFixture';
import { UsageWidgetBody } from '@/components/settings/usage/widgets/UsageWidgetBody';
import { UsageSessionPageHost } from '@/components/settings/usage/widgets/usageBodyKit';
import { UsageResetPlannerWidget } from '@/components/settings/usage/widgets/UsageResetPlannerWidget';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { ConnectedServiceQuotaGetResultV1Schema } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { resolveUsagePageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('socket.io-client', async importOriginal => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
// Substitute only Metro's lazy loader; the default and Protocol Action executors stay real.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});

afterEach(() => { standardCleanup(); vi.restoreAllMocks(); });

it.each(['known Machine', 'no Machine', 'opened Session', 'approved reset from opened Session'] as const)('uses only the Home shown in Resets (%s)', async (scenario) => {
    const admitsReset = scenario === 'approved reset from opened Session';
    const openedSession = scenario === 'opened Session' || admitsReset;
    const bridge = await loadSyncSingletonForTests();
    const previous = storage.getState();
    const home = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(home);
    const now = Date.now();
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const accountId = 'personal';
    const attempts: Array<{ serverId: string; machineId: string; input: unknown }> = [];
    const spends: string[] = [];
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(3));
    const resetPath = `/v1/actions/${CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1}`;
    async function addResetHome(name: string) {
        const serverUrl = `https://${name}-reset-wallet.test`;
        const serverIdentityId = `srv_${name}_reset_wallet`;
        const homeAccountId = `${name}-account`;
        const serverId = await home.addHome({ name, serverUrl, serverIdentityId, accountId: homeAccountId, currentAccount: true });
        const machine = createHydratedPlainMachineFixture({ id: `${name}-machine`, accountId: homeAccountId, machine: {
            activeAt: now, presenceProtocolVersion: 1, installationId: `${name}-installation`,
            installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
        } });
        const row = createPlainMachineRowFixture({ id: machine.id, accountId: homeAccountId, machine });
        home.answer(serverId, '/v1/machines', { body: [row] });
        home.answer(serverId, `/v1/machines/${machine.id}`, { body: { machine: row } });
        home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        const installationId = `${name}-installation`;
        home.answer(serverId, `POST ${resetPath}/execution-authorization`, {
            select(input) {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(input);
                attempts.push({ serverId, machineId: request.machineId, input: 'input' in request.envelope ? request.envelope.input : undefined });
                if (!admitsReset || name !== 'other') return { status: 403, body: { error: 'test_refused' } };
                return { body: ExternalActionExecutionAuthorizationV1Schema.parse({
                    v: 1, token: 'other-reset-authorization',
                    installationRecipient: installationRecipientAnswerFixture(installation, installationId), binding: {
                        accountId: homeAccountId, authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId,
                        machineId: machine.id, installationId, custodianAccountId: homeAccountId, accountEncryptionMode: 'plain',
                        actionId: CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1, requestId: request.envelope.requestId, target: request.envelope.target,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
                    },
                }) };
            },
        });
        if (admitsReset && name === 'other') home.answer(serverId, `POST ${resetPath}`, { select(input) {
            const relay = ExternalActionExecutionAuthorizationRequestV1Schema.parse(input);
            expect(relay.executionAuthorization?.token).toBe('other-reset-authorization');
            const request = ExternalActionRequestEnvelopeV1Schema.parse(relay.envelope);
            if (!relay.executionAuthorization) throw new Error('Missing Home B reset authorization');
            const invocation = openExternalActionRequesterAccountContextV1({ authorization: relay.executionAuthorization,
                purpose: { kind: 'external_action' }, machineId: machine.id, installationId, serverIdentityId,
                installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true })?.invocation;
            if (!invocation) throw new Error('Missing Home B reset invocation');
            const review = { actionArgs: request.input, preview: { summary: 'Use a Connected Account reset' } };
            const reviewDigest = computeActionReviewDigestV1(CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1, review);
            if (invocation.presentUserConfirmation) {
                expect(invocation.presentUserConfirmation).toMatchObject({ accountId: homeAccountId, reviewDigest, target: request.target });
                spends.push(serverId);
            }
            const execution = invocation.presentUserConfirmation
                ? { ok: true, result: { ok: true, receipt: { idempotencyKey: 'fixture-receipt', providerCreditId: 'fixture-credit', status: 'consumed' }, snapshot: null } }
                : { ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
                    effectAttempted: false, details: { review, reviewDigest } };
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({
                v: 1, actionId: CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1, requestId: request.requestId, execution,
            }) };
        } });
        const session = createSessionFixture({ id: `${name}-session`, serverId, active: true, activeAt: now, metadata: {
            path: '/repo', host: name, machineId: machine.id, flavor: 'codex',
            connectedServices: { v: 2, bindingsByServiceId: {
                'happier.agent.codex/openai-codex': name === 'other' && openedSession
                    ? { source: 'connected', selection: 'group', groupId: 'pool', profileId: 'other-member', appliedProfileId: accountId }
                    : { source: 'connected', selection: 'profile', profileId: accountId },
            } },
        } });
        return { serverId, serverUrl, serverIdentityId, accountId: homeAccountId, machine, session };
    }
    const front = await addResetHome('front');
    const other = await addResetHome('other');
    const token = home.findByServerUrl(front.serverUrl)?.token;
    if (!token) throw new Error('Missing fixture credentials');
    const account = await restoreServerAccountForTest({
        ...front, credentials: { token }, request: home.request, additionalRequestOrigins: [other.serverUrl],
    });
    const frontScope = { serverId: getActiveServerSnapshot().serverId, accountId: front.accountId };
    expect(frontScope.serverId).toBe(front.serverIdentityId);
    storage.getState().activateProfileScope(frontScope);
    await storage.getState().activateSettingsScope(frontScope);
    storage.getState().applyProfile({ ...profileDefaults, id: front.accountId });
    storage.getState().applyMachines([front.machine], true, { sourceServerId: frontScope.serverId });
    if (!openedSession) {
        storage.getState().applyMachines(scenario === 'known Machine' ? [other.machine] : [], true, { sourceServerId: other.serverId });
    }
    storage.setState(state => ({
        sessions: {
            ...state.sessions,
            [front.session.id]: { ...front.session, serverId: frontScope.serverId },
            ...(openedSession ? {} : { [other.session.id]: other.session }),
        },
        isDataReady: true,
    }));
    if (openedSession) {
        // The Session route reads its full row from the background Home, without hydrating that Home's Fleet.
        home.answer(other.serverId, `/v2/sessions/${other.session.id}`, { body: createPlainSessionByIdResponseFixture(other.session) });
        const { sync } = await import('@/sync/sync');
        await expect(sync.ensureSessionVisibleForMessageRoute(other.session.id, {
            serverId: other.serverId, hydrateMessages: false, includeTurnsProjection: false,
        })).resolves.toMatchObject({ kind: 'available', sessionId: other.session.id });
    }
    const query = normalizeUsageQuery({ session: other.session.id });
    const recordKey = { providerId: 'openai', accountSubjectId: accountId, subjectKind: 'account', quotaScope: 'account' } as const;
    const quota = ConnectedServiceQuotaGetResultV1Schema.parse({
        source: { ref: { service, accountId }, bindingKind: 'account' },
        current: {
            v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
            providerId: 'openai', accountSubject: { kind: 'providerSubject', id: accountId },
            observedAtMs: now, fetchedAtMs: now, staleAfterMs: 3_600_000, source: 'providerHttp',
            confidence: 'confirmed', state: 'loaded_data', meters: [],
            recoveryCredits: { availableCount: 1, credits: [{ id: 'fixture-credit', kind: 'usage_limit_reset', status: 'available' }] },
        },
        history: { nextCursor: null, entries: [] }, pace: [], targets: [],
        waitingWork: { status: 'unavailable', reason: 'unsupported' },
    });
    const slice = resolveUsagePageAggregation({ queries: [query], nowMs: now, quota: { status: 'available', value: [quota] } },
        bundledUsageModelPriceCatalog).results[0]!;
    const screen = await renderScreen(<UsageSessionPageHost value={openedSession ? other.session.id : null}>
        <UsageResetPlannerWidget id="usage_resets" testID="reset" serverId={other.serverId}
            query={query} slice={slice} model={{ refresh: async () => {} }} />
    </UsageSessionPageHost>);
    try {
        if (admitsReset) {
            vi.mocked(Modal.confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
            const consent = vi.mocked(Modal.show).mock.calls.length;
            await screen.pressByTestIdAsync('reset.credits.personal:use');
            await waitForHomeGovernance(() => {
                expect(Modal.show).toHaveBeenCalledTimes(consent + 1);
                expect(screen.findByTestId('reset.credits.personal:waiting')).toBeNull();
            });
            expect(spends).toEqual([]);
            await screen.pressByTestIdAsync('reset.credits.personal:use');
            await waitForHomeGovernance(() => expect(spends).toEqual([other.serverId]));
            expect(Modal.show).toHaveBeenCalledTimes(consent + 2);
            for (const [presentation] of vi.mocked(Modal.show).mock.calls.slice(consent)) {
                expect(presentation).toMatchObject({ chrome: { testID: 'actions.confirmation-review.modal' }, props: {
                    serverId: other.serverIdentityId, actionArgs: { machineId: other.machine.id, sessionId: other.session.id, providerCreditId: 'fixture-credit' },
                } });
            }
            expect(attempts.map(attempt => attempt.serverId)).toEqual([other.serverId, other.serverId, other.serverId]);
            expect(getActiveServerSnapshot().serverId).toBe(front.serverIdentityId);
            return;
        }
        await screen.pressByTestIdAsync('reset.credits.personal:use');
        await waitForHomeGovernance(() => expect(Modal.alert).toHaveBeenCalled());
        if (scenario !== 'no Machine') {
            expect(attempts).toEqual([{ serverId: other.serverId, machineId: other.machine.id, input: expect.objectContaining({
                machineId: other.machine.id, sessionId: other.session.id, profileId: accountId, providerCreditId: 'fixture-credit',
            }) }]);
        } else {
            expect(attempts).toEqual([]);
            expect(Modal.alert).toHaveBeenCalledWith('common.error', 'connectedServices.quota.recoveryCreditMachineUnavailable');
        }
    } finally {
        await screen.unmount();
        storage.setState(previous);
        await account.dispose();
        await home.reset();
        bridge.dispose();
    }
});

it('keeps focused-Home quota out of a standalone Resets widget when its Project Home is signed out', async () => {
    const bridge = await loadSyncSingletonForTests();
    const previous = storage.getState();
    const home = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(home);
    async function addUsageHome(name: string) {
        const serverUrl = `https://${name}-project-wallet.test`;
        const serverIdentityId = `srv_${name}_project_wallet`;
        const accountId = `${name}-project-account`;
        const serverId = await home.addHome({ name, serverUrl, serverIdentityId, accountId, currentAccount: true });
        const profile = { ...profileDefaults, id: accountId, connectedAccountsV4: [{
            ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'personal' },
            status: 'connected' as const, authenticationModeId: 'manual', revisionSemantics: 'revisioned' as const,
            credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false, configurationRevision: null, scopes: [],
        }] };
        const features = createRootLayoutFeaturesResponse({
            features: { connectedServices: { enabled: true, quotas: { enabled: true } } },
            capabilities: { serverIdentity: { serverIdentityId } },
        });
        home.answer(serverId, '/v1/features', { body: features });
        home.answer(serverId, '/v1/features/authenticated', { body: features });
        home.answer(serverId, '/v1/account/profile', { body: profile });
        return { serverId, serverUrl, serverIdentityId, accountId, profile, features };
    }
    const front = await addUsageHome('front');
    const projectServerId = await home.addHome({ name: 'Project Home', serverUrl: 'https://project-wallet.test',
        accountId: null, active: false });
    const token = home.findByServerUrl(front.serverUrl)?.token;
    if (!token) throw new Error('Missing fixture credentials');
    const account = await restoreServerAccountForTest({
        ...front, credentials: { token }, request: home.request, additionalRequestOrigins: ['https://project-wallet.test'],
    });
    const frontScope = { serverId: getActiveServerSnapshot().serverId, accountId: front.accountId };
    storage.getState().activateProfileScope(frontScope);
    await storage.getState().activateSettingsScope(frontScope);
    storage.setState({ profileScope: frontScope, profile: front.profile });
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId: frontScope.serverId, snapshot: { status: 'ready', features: front.features } });
    const screen = await renderScreen(<InjectedAuthProvider credentials={{ token }}>
        <UsageWidgetBody id="usage_resets" input={{ projects: ['fixture-project'], period: { relative: '30days' } }}
            serverId={projectServerId} testID="project-reset"
            widgetSurface={{ serverId: projectServerId, accountId: 'project-account', owner: { kind: 'project', projectId: 'fixture-project' } }} />
    </InjectedAuthProvider>);
    try {
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('project-reset.unavailable')).toBeTruthy());
        expect(home.requests.filter(request => request.serverId === front.serverId
            && request.path.startsWith('/v4/connect/qualified/provider-account-usage/'))).toEqual([]);
    } finally {
        await screen.unmount();
        storage.setState(previous);
        await account.dispose();
        await home.reset();
        bridge.dispose();
    }
});

it.each(['approve', 'bound-session', 'detail-with-bound-session', 'reject', 'disabled', 'stale', 'machine-rpc-failed', 'silent-machine', 'lost-machine-ack', 'daemon-control-timeout', 'available-after-check', 'sidebar-after-check',
    'unconfirmed-provider-receipt', 'consumed-without-projection', 'confirmed-consume', 'cancel-wait', 'detail-machine-withdrawn', 'inventory-admission', 'plugin-inventory-admission'] as const)('settles the Connected Account reset through the shared Action (%s)', async decision => {
    const bridge = await loadSyncSingletonForTests();
    const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1, actions: {
        'connectedServices.quota.reset': decision === 'disabled' ? { disabledSurfaces: ['ui'] } : { approvalRequiredSurfaces: ['ui'] },
    } });
    const home = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(home);
    const serverUrl = 'https://reset-approval.test';
    const serverId = await home.addHome({ name: 'Reset Home', serverUrl, serverIdentityId: 'srv_reset_approval',
        accountId: 'reset-account', currentAccount: true });
    const artifacts = home.artifacts(serverId);
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(3));
    const createResetMachine = (id: string) => createHydratedPlainMachineFixture({ id, accountId: 'reset-account', machine: {
        activeAt: Date.now(), presenceProtocolVersion: 1, installationId: `${id}-installation`,
        installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
    } });
    const machine = createResetMachine('selected-machine');
    const boundMachine = decision === 'bound-session' || decision === 'detail-with-bound-session'
        ? createResetMachine('bound-session-machine') : null;
    const machines = boundMachine ? [machine, boundMachine] : [machine];
    const machineRows = machines.map(machine => createPlainMachineRowFixture({ id: machine.id, accountId: 'reset-account', machine }));
    home.answer(serverId, '/v1/machines', { body: machineRows });
    for (const row of machineRows) home.answer(serverId, `/v1/machines/${row.id}`, { body: { machine: row } });
    home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: { actionsSettingsV1 } }, version: 1 } });
    home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    const token = home.findByServerUrl(serverUrl)?.token;
    if (!token) throw new Error('Missing current Reset Account credential');
    const account = await restoreServerAccountForTest({ serverUrl: 'https://reset-approval.test',
        serverIdentityId: 'srv_reset_approval', accountId: 'reset-account', credentials: { token }, request: home.request });
    const active = getActiveServerSnapshot();
    storage.getState().activateProfileScope({ serverId: active.serverId, accountId: 'reset-account' });
    await storage.getState().activateSettingsScope({ serverId: active.serverId, accountId: 'reset-account' });
    storage.getState().applyProfile({ ...profileDefaults, id: 'reset-account' });
    storage.setState({ settings: { ...settingsDefaults, actionsSettingsV1, ...machineAdministrationTargetPreferencesFixture({
        [MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.connectedAccounts]: { serverIdentityId: 'srv_reset_approval', machineId: machine.id },
    })}, settingsVersion: 1 });
    storage.getState().applyMachines(machines, true, { sourceServerId: active.serverId });
    const boundSession = boundMachine
        ? createSessionFixture({ id: 'profile-bound-session', active: true, activeAt: Date.now(), metadata: {
            path: '/repo', host: 'bound-session-machine', machineId: boundMachine.id, flavor: 'codex',
            connectedServices: { v: 2, bindingsByServiceId: {
                'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' },
            } },
        } }) : null;
    if (boundSession) storage.setState(state => ({ sessions: { ...state.sessions, [boundSession.id]: boundSession } }));
    storage.setState({ isDataReady: true });
    const spends: unknown[] = [];
    const resetTargets: unknown[] = [];
    let unavailableQuotaObservedAtMs: number | null = null;
    const service = decision === 'plugin-inventory-admission'
        ? { pluginId: 'acme.quota', localId: 'usage' }
        : { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const ref = { service, accountId: 'work' };
    const refreshPath = '/v4/connect/qualified/quotas/refresh';
    home.answer(serverId, 'POST ' + refreshPath, { body: { success: true } });
    let refuseCheck = false;
    let finishIssuedConsume: (() => void) | undefined;
    let issuedConsumeSignal: AbortSignal | null | undefined;
    const unconfirmedReceipt = { idempotencyKey: 'reset-receipt', providerCreditId: 'credit-1', status: 'unknown_after_timeout' } as const;
    const refusalCause = { phase: 'rpc.admission.machine', errorClass: 'RpcError', errorCode: 'RPC_FORBIDDEN', httpStatus: null } as const;
    const respond = async (machineId: string, method: string, payload: unknown) => {
        expect(machineId).toBe(machine.id);
        if (method === CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD) {
            expect(payload).toMatchObject({ command: { operation: 'describeService', service, requiredOperation: 'quota_refresh' } });
            if (refuseCheck) return { status: 'unavailable', code: 'quota_refresh_unavailable' };
            return {
                status: 'described', service,
                descriptor: { id: 'openai-codex', title: 'Codex', authentication: { defaultModeId: 'oauth', modes: [
                    { id: 'oauth', kind: 'oauthAuthorizationCode', callbackUrl: 'http://127.0.0.1:4000/auth/callback', pkce: 'required', outcomeReconciliation: 'none' },
                ] } },
                occurrenceId: 'reset-qa-machine', sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'cli_version_root', versionRootId: 'cli-1' } },
                accounts: [], operationTransport: { kind: 'v4' },
            };
        }
        throw new Error(`Unexpected machine RPC ${method}`);
    };
    const readResetExecution = () => {
        if (decision === 'daemon-control-timeout' || decision === 'available-after-check' || decision === 'sidebar-after-check') return {
            ok: false,
            errorCode: 'daemon_control_failed',
            error: 'Request failed: /connected-service-quota-recovery-credit/consume, The operation was aborted due to timeout',
        };
        if (decision === 'unconfirmed-provider-receipt') return {
            ok: false, errorCode: 'connected_service_quota_recovery_credit_failed', error: 'Provider acknowledgement unavailable',
            effectAttempted: true, details: { receipt: unconfirmedReceipt },
        };
        if (decision === 'confirmed-consume' || decision === 'cancel-wait') return {
            ok: true, result: { ok: true, receipt: { ...unconfirmedReceipt, status: 'consumed' }, snapshot: null },
        };
        if (decision === 'consumed-without-projection') return {
            ok: false, errorCode: 'connected_service_quota_recovery_credit_refresh_unavailable', error: 'Quota projection unavailable',
            effectAttempted: true, details: { receipt: { ...unconfirmedReceipt, status: 'consumed' } },
        };
        return { ok: true, result: {
            ok: true, receipt: { idempotencyKey: 'reset-receipt', providerCreditId: 'credit-1', status: 'nothing_to_reset' }, snapshot: null,
        } };
    };
    const resetPath = `/v1/actions/${CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1}`;
    home.answer(serverId, `POST ${resetPath}/execution-authorization`, { select: input => {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(input);
        const target = machines.find(candidate => candidate.id === request.machineId);
        if (!target) throw new Error('Unknown Machine in the Connected Account reset request');
        return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'connected-reset-root', installationRecipient: installationRecipientAnswerFixture(installation, target.installationId), binding: {
            accountId: 'reset-account', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: 'srv_reset_approval',
            machineId: target.id, installationId: target.installationId, custodianAccountId: 'reset-account', accountEncryptionMode: 'plain',
            actionId: CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1, requestId: request.envelope.requestId, target: request.envelope.target,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
        } }) };
    } });
    home.answer(serverId, `POST ${resetPath}`, { select: (input, { signal }) => {
        const relay = ExternalActionExecutionAuthorizationRequestV1Schema.parse(input);
        expect(relay.executionAuthorization?.token).toBe('connected-reset-root');
        const request = ExternalActionRequestEnvelopeV1Schema.parse(relay.envelope);
        resetTargets.push(request.target);
        const answerExecution = (execution: unknown) => ({ body: ExternalActionResponseEnvelopeV1Schema.parse({
            v: 1, actionId: CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1, requestId: request.requestId, execution,
        }) });
        if (decision === 'disabled') return answerExecution({ ok: false, errorCode: 'action_disabled', error: 'action_disabled' });
        if (unavailableQuotaObservedAtMs !== null) return answerExecution({
            ok: false, errorCode: 'connected_service_quota_recovery_credit_not_available', error: 'No reset credit is available',
            effectAttempted: false, details: { observedAtMs: unavailableQuotaObservedAtMs, recoveryActionId: 'connectedServices.quota.refresh' },
        });
        const installationId = machines.find(candidate => candidate.id === relay.machineId)?.installationId;
        if (!installationId || !relay.executionAuthorization) throw new Error('Missing Connected Account reset authorization');
        const invocation = openExternalActionRequesterAccountContextV1({ authorization: relay.executionAuthorization,
            purpose: { kind: 'external_action' }, machineId: relay.machineId, installationId, serverIdentityId: 'srv_reset_approval',
            installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true })?.invocation;
        if (!invocation) throw new Error('Missing Connected Account reset invocation');
        const review = { actionArgs: request.input, preview: { summary: 'Use a Connected Account reset' } };
        const reviewDigest = computeActionReviewDigestV1(CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1, review);
        if (!invocation.presentUserConfirmation) return answerExecution({ ok: false,
            errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required', effectAttempted: false,
            details: { review, reviewDigest },
        });
        expect(invocation.presentUserConfirmation).toMatchObject({ reviewDigest, target: request.target, accountId: 'reset-account' });
        spends.push(request.input);
        if (decision === 'cancel-wait') issuedConsumeSignal = signal;
        const respondAfter = decision === 'cancel-wait' || decision === 'detail-machine-withdrawn'
            ? new Promise<void>(resolve => { finishIssuedConsume = resolve; }) : undefined;
        if (decision === 'lost-machine-ack' || decision === 'detail-machine-withdrawn') {
            return { dispatchThenFail: true, ...(respondAfter ? { respondAfter } : {}) };
        }
        const execution = decision === 'machine-rpc-failed'
            ? { ok: false, errorCode: 'machine_rpc_failed', error: 'Machine refused this request', effectAttempted: false, failureCause: refusalCause }
            // The Machine heartbeats, but its daemon serves no RPC; the relay withholds the transport's own text.
            : decision === 'silent-machine'
                ? { ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE, error: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE, effectAttempted: false,
                    failureCause: { ...refusalCause, phase: 'rpc.forward', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE } }
            : readResetExecution();
        return { ...(respondAfter ? { respondAfter } : {}), ...answerExecution(execution) };
    } });
    installDisconnectedServerSocketBoundary(socket => {
        configureConnectedServerSocketBoundary(socket);
        vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, payload: unknown) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
            if (!payload || typeof payload !== 'object' || !('method' in payload)
                || typeof payload.method !== 'string' || !('params' in payload)) throw new Error('Malformed scoped machine RPC');
            const separator = payload.method.indexOf(':');
            return { ok: true, result: await respond(payload.method.slice(0, separator), payload.method.slice(separator + 1), payload.params) };
        });
    });
    const rpc = vi.spyOn(apiSocket, 'machineRPC').mockImplementation(respond);
    let applied = false;
    const hook = await renderHook(() => useAccountUsageResetAction({ serviceId: 'openai-codex', accountId: 'work',
        // Plans omits detail admission; the sibling detail path supplies its exact fresh choice.
        machineId: decision === 'approve' || decision === 'bound-session' ? undefined : machine.id,
        snapshotFetchedAtMs: 123, onApplied: () => { applied = true; } }));
    let request: ReturnType<ReturnType<typeof useAccountUsageResetAction>['use']> | undefined;
    let answerConsent: ((approved: boolean) => void) | undefined;
    const consentShown = createDeferred<void>();
    // Own UI Ask settles at the native consent boundary, without an Inbox Artifact.
    vi.mocked(Modal.confirm).mockImplementation(() => new Promise(resolve => {
        answerConsent = resolve;
        consentShown.resolve();
    }));
    try {
        if (decision === 'inventory-admission' || decision === 'plugin-inventory-admission') {
            const serviceId = decision === 'plugin-inventory-admission' ? 'acme.quota/usage' : 'openai-codex';
            const executor = createDefaultActionExecutor();
            const reset = () => executor.execute('connectedServices.quota.reset', {
                machineId: machine.id, serviceId, profileId: ref.accountId, providerCreditId: 'credit-1',
            }, { surface: 'ui', authority: 'present_user', serverId: active.serverId });
            const quotaPath = '/v4/connect/qualified/quotas';
            const emptyAt = Date.now() - 100;
            const availableAt = emptyAt + 1;
            function publishQuota(fetchedAt: number, recoveryCredits: ConnectedServiceQuotaRecoveryCreditsV1) {
                unavailableQuotaObservedAtMs = recoveryCredits.availableCount === 0 ? fetchedAt : null;
                const staleAfterMs = 60_000;
                home.answer(serverId, quotaPath, { body: QualifiedConnectedAccountQuotaResponseV4Schema.parse({
                    ref,
                    sourceResolution: {
                        source: { ref, bindingKind: 'account' },
                        recordId: buildProviderAccountUsageRecordId({ providerId: 'openai-codex', accountSubjectId: 'provider-work', subjectKind: 'account', quotaScope: 'account' }),
                        providerAccountId: 'provider-work', fetchedAt, staleAfterMs,
                    },
                    content: { t: 'plain', v: {
                        v: 1, ref, activeAccountId: 'provider-work', fetchedAt, staleAfterMs,
                        planLabel: null, accountLabel: null, meters: [], recoveryCredits,
                    } },
                    metadata: { fetchedAt, staleAfterMs, status: 'ok' },
                }) });
            }
            vi.mocked(Modal.confirm).mockResolvedValue(false);
            // No owner observation exists yet. The existing consent can still be rejected.
            await expect(reset()).resolves.toMatchObject({ ok: false, errorCode: 'approval_canceled' });
            expect(Modal.confirm).toHaveBeenCalledOnce();
            vi.mocked(Modal.confirm).mockClear();
            publishQuota(emptyAt, { availableCount: 0, credits: [] });
            function QuotaSurface() {
                const quota = useQualifiedConnectedAccountQuota(ref);
                return <AccountUsageResetsLine recoveryCredits={quota.snapshot?.recoveryCredits}
                    serviceId={serviceId} accountId={ref.accountId} snapshotFetchedAtMs={quota.snapshot?.fetchedAt ?? null}
                    now={Date.now()} onApplied={() => {}} testID="inventory-credit" />;
            }
            const quotaHook = await renderHook(() => useQualifiedConnectedAccountQuota(ref), {
                wrapper: function QuotaAccount({ children }: React.PropsWithChildren) {
                    return <InjectedAuthProvider credentials={account.credentials}>{children}</InjectedAuthProvider>;
                },
            });
            const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}><QuotaSurface /></InjectedAuthProvider>);
            try {
                await vi.waitFor(() => expect(quotaHook.getCurrent().snapshot?.fetchedAt).toBe(emptyAt));
                expect(screen.findByTestId('inventory-credit:use')).toBeNull();
                const reads = home.requestsFor(quotaPath).length;
                const result = await reset();
                expect(artifacts.list()).toEqual([]);
                expect(result).toMatchObject({
                    ok: false, errorCode: 'connected_service_quota_recovery_credit_not_available', effectAttempted: false,
                    details: { observedAtMs: emptyAt, recoveryActionId: 'connectedServices.quota.refresh' },
                });
                expect(Modal.confirm).not.toHaveBeenCalled();
                expect(home.requestsFor(quotaPath)).toHaveLength(reads);
                expect(home.requestsFor(refreshPath)).toEqual([]);

                publishQuota(availableAt, { availableCount: 1, credits: [
                    { id: 'credit-1', kind: 'usage_limit_reset', status: 'available' },
                ] });
                await act(async () => { await quotaHook.getCurrent().refresh(); });
                expect(quotaHook.getCurrent().snapshot?.fetchedAt).toBe(availableAt);
                expect(screen.findByTestId('inventory-credit:use')).toBeTruthy();
                await expect(reset()).resolves.toMatchObject({ ok: false, errorCode: 'approval_canceled' });
                expect(Modal.confirm).toHaveBeenCalledOnce();
                expect(artifacts.list()).toEqual([]);
                expect(spends).toEqual([]);
            } finally {
                await screen.unmount();
                await quotaHook.unmount();
            }
            return;
        }
        if (decision === 'detail-machine-withdrawn') {
            home.answer(serverId, '/v1/features', { body: createRootLayoutFeaturesResponse({ capabilities: {
                serverIdentity: { serverIdentityId: 'srv_reset_approval' },
                connectedServices: { credentialDelete: { revisionGuard: false }, qualifiedAccounts: { protocolVersion: 4 } },
            } }) });
            const fetchedAt = Date.now();
            const staleAfterMs = 60_000;
            home.answer(serverId, '/v4/connect/qualified/quotas', { body: QualifiedConnectedAccountQuotaResponseV4Schema.parse({
                ref,
                sourceResolution: {
                    source: { ref, bindingKind: 'account' },
                    recordId: buildProviderAccountUsageRecordId({ providerId: 'openai-codex', accountSubjectId: 'provider-work', subjectKind: 'account', quotaScope: 'account' }),
                    providerAccountId: 'provider-work', fetchedAt, staleAfterMs,
                },
                content: { t: 'plain', v: {
                    v: 1, ref, activeAccountId: 'provider-work', fetchedAt, staleAfterMs, planLabel: null, accountLabel: null,
                    meters: [], recoveryCredits: { availableCount: 1, credits: [{ id: 'credit-1', kind: 'usage_limit_reset', status: 'available' }] },
                } },
                metadata: { fetchedAt, staleAfterMs, status: 'ok' },
            }) });
            const detail = (machineId: string | null) => <InjectedAuthProvider credentials={account.credentials}>
                <AccountDetailFactsSections account={ref} legacyServiceId="openai-codex" serviceLabel="Codex" signedOut={false} machineId={machineId} />
            </InjectedAuthProvider>;
            const screen = await renderScreen(detail(machine.id));
            try {
                await vi.waitFor(() => expect(screen.findByTestId('account-detail-resets:credit-1:use'),
                    'detail inventory loaded').toBeTruthy());
                await screen.pressByTestIdAsync('account-detail-resets:credit-1:use');
                await vi.waitFor(() => expect(answerConsent, 'native approval opened').toBeTypeOf('function'));
                await act(async () => { answerConsent!(true); });
                await vi.waitFor(() => expect(finishIssuedConsume, 'approved transport issued').toBeTypeOf('function'));
                expect(spends).toHaveLength(1);
                await screen.update(detail(null));
                await act(async () => { finishIssuedConsume!(); });
                await vi.waitFor(() => expect(screen.findByTestId('account-detail-resets:unknown'), 'same detail presents the issued unknown outcome').toBeTruthy());
                expect(screen.findByTestId('account-detail-resets:check')).toBeTruthy();
                expect(screen.findByTestId('account-detail-resets:credit-1:use')).toBeNull();
                expect(Modal.alert).not.toHaveBeenCalled();
                refuseCheck = true;
                await screen.pressByTestIdAsync('account-detail-resets:check');
                await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledTimes(1));
                expect(screen.findByTestId('account-detail-resets:unknown')).toBeTruthy();
                expect(screen.findByTestId('account-detail-resets:check')).toBeTruthy();
                refuseCheck = false;
                await screen.pressByTestIdAsync('account-detail-resets:check');
                await vi.waitFor(() => expect(home.requestsFor(refreshPath)).toHaveLength(1));
                expect(spends).toHaveLength(1);
            } finally {
                finishIssuedConsume?.();
                await screen.unmount();
            }
            return;
        }
        if (decision === 'reject' || decision === 'daemon-control-timeout' || decision === 'available-after-check' || decision === 'cancel-wait' || decision === 'confirmed-consume' || decision === 'sidebar-after-check') {
            const now = Date.now();
            type QuotaObservation = Readonly<{ fetchedAt: number; recoveryCredits: ConnectedServiceQuotaRecoveryCreditsV1 | null; stale?: boolean }>;
            const available: ConnectedServiceQuotaRecoveryCreditsV1 = {
                availableCount: 1, credits: [{ id: 'credit-1', kind: 'usage_limit_reset', status: 'available' }],
            };
            const spent = { availableCount: 0, credits: [] };
            let publishQuota: React.Dispatch<React.SetStateAction<QuotaObservation>>;
            function CreditRow() {
                const [observation, setObservation] = React.useState<QuotaObservation>({ fetchedAt: 123, recoveryCredits: available });
                publishQuota = setObservation;
                if (decision === 'sidebar-after-check') {
                    const summary: ConnectedServiceQuotaSummary = {
                        key: 'codex:work', serviceGroupKey: 'happier.agent.codex/openai-codex',
                        service, serviceLabel: 'Codex', legacyServiceId: 'openai-codex',
                        accountId: 'work', profileId: 'work', profileLabel: 'Work', accountLabel: null, accountEmail: null,
                        planLabel: null, fetchedAt: now - 1_000 + observation.fetchedAt,
                        staleAfterMs: observation.stale ? 1 : 60_000, primaryMeter: null,
                        meters: [{ meterId: 'session', label: 'Session', remainingPct: 0, utilizationPct: 100, resetsAt: null, status: 'ok' }],
                        recoveryCredits: observation.recoveryCredits,
                    };
                    const usage = buildUsageSummary({
                        live: buildUsageSummaryCache([summary]), liveSummaries: [summary], saved: null, accountsWithoutUsage: [],
                    });
                    return <SidebarUsagePopoverView
                        usage={usage} facts={{ accountsNeedingSignIn: [], keysWithoutLimits: 0,
                            accounts: { [summary.key]: { subscription: null, recoveryCredits: summary.recoveryCredits } } }}
                        privacy={{ hidden: false, setHidden: () => {}, present: input => presentConnectedAccountIdentity({
                            hidden: false, label: input.label ?? null, labelKind: input.labelKind,
                            email: input.email ?? null, accountId: input.accountId ?? null,
                        }) }}
                        onOpenConnectedServices={() => {}} onOpenUsage={() => {}} onSignInAgain={() => {}}
                    />;
                }
                return <AccountUsageResetsLine
                    testID="recovery-credit"
                    serviceId="openai-codex"
                    accountId="work"
                    snapshotFetchedAtMs={observation.fetchedAt}
                    recoveryCreditsObservedAtMs={readFreshRecoveryCreditObservationTime({
                        ...observation, staleSince: observation.stale ? observation.fetchedAt : null,
                    })}
                    recoveryCredits={observation.recoveryCredits}
                    now={now}
                    onApplied={() => { applied = true; setObservation({ fetchedAt: 124, recoveryCredits: spent }); }}
                />;
            }
            const testId = decision === 'sidebar-after-check' ? 'sidebar-usage-resets-codex:work' : 'recovery-credit';
            const screen = await renderScreen(<CreditRow />);
            try {
                await screen.pressByTestIdAsync(`${testId}:use`);
                await waitForHomeGovernance(() => expect(answerConsent).toBeTypeOf('function'));
                expect(spends).toHaveLength(0);
                if (decision === 'reject') {
                    expect(screen.findByTestId(`${testId}:waiting`)).toBeTruthy();
                    expect(screen.findByTestId(`${testId}:use`)).toBeNull();
                    await act(async () => { answerConsent!(false); });
                    await waitForHomeGovernance(() => expect(screen.findByTestId(`${testId}:use`)).toBeTruthy());
                    expect(screen.findByTestId(`${testId}:waiting`)).toBeNull();
                    expect(screen.findByTestId(`${testId}:unknown`)).toBeNull();
                    expect(artifacts.list()).toEqual([]);
                    expect(spends).toHaveLength(0);
                    expect(applied).toBe(false);
                    expect(Modal.alert).not.toHaveBeenCalled();
                    return;
                }
                if (decision === 'daemon-control-timeout' || decision === 'available-after-check' || decision === 'sidebar-after-check') {
                    // A scheduled publication can land while native consent is still open.
                    // This observation predates the pending provider effect.
                    await act(async () => { publishQuota({ fetchedAt: 124, recoveryCredits: available }); });
                }
                await act(async () => { answerConsent!(true); });
                if (decision === 'confirmed-consume') {
                    await waitForHomeGovernance(() => expect(applied).toBe(true));
                    expect(spends).toHaveLength(1);
                    expect(screen.findByTestId(`${testId}:use`)).toBeNull();
                    expect(screen.findByTestId(`${testId}:check`)).toBeNull();
                    expect(screen.findByTestId(`${testId}:used`)).toBeNull();
                    expect(Modal.alert).not.toHaveBeenCalled();
                    return;
                }
                if (decision === 'cancel-wait') {
                    await waitForHomeGovernance(() => expect(finishIssuedConsume).toBeTypeOf('function'));
                    expect(screen.findByTestId(`${testId}:waiting`)).toBeTruthy();
                    expect(screen.findByTestId(`${testId}:cancel-wait`)).toBeTruthy();
                    expect(screen.findByTestId(`${testId}:use`)).toBeNull();
                    await screen.pressByTestIdAsync(`${testId}:cancel-wait`);
                    await waitForHomeGovernance(() => expect(screen.findByTestId(`${testId}:unknown`)).toBeTruthy());
                    expect(screen.findByTestId(`${testId}:check`)).toBeTruthy();
                    expect(screen.findByTestId(`${testId}:use`)).toBeNull();
                    expect(spends).toHaveLength(1);
                    expect(Modal.alert).not.toHaveBeenCalled();
                    expect(issuedConsumeSignal?.aborted).toBe(false);
                    await act(async () => { finishIssuedConsume!(); });
                    expect(spends).toHaveLength(1);
                    expect(screen.findByTestId(`${testId}:unknown`)).toBeTruthy();
                    expect(applied).toBe(false);
                    return;
                }
                await waitForHomeGovernance(() => expect(
                    Boolean(screen.findByTestId(`${testId}:unknown`)) || vi.mocked(Modal.alert).mock.calls.length > 0,
                ).toBe(true));
                expect(screen.findByTestId(`${testId}:check`)).not.toBeNull();
                expect(screen.findByTestId(`${testId}:use`)).toBeNull();
                expect(applied).toBe(false);
                expect(Modal.alert).not.toHaveBeenCalled();
                expect(home.requestsFor(refreshPath)).toHaveLength(0);
                await screen.pressByTestIdAsync(`${testId}:check`);
                await vi.waitFor(() => expect(home.requestsFor(refreshPath).map(request => request.input)).toEqual([{ ref }]));
                expect(screen.findByTestId(`${testId}:check`)).not.toBeNull();
                await act(async () => { publishQuota({ fetchedAt: 124, recoveryCredits: spent }); });
                expect(screen.findByTestId(`${testId}:unknown`)).toBeTruthy();
                await act(async () => { publishQuota({ fetchedAt: 123, recoveryCredits: available }); });
                expect(screen.findByTestId(`${testId}:unknown`)).toBeTruthy();
                await act(async () => { publishQuota({ fetchedAt: 125, recoveryCredits: spent, stale: true }); });
                expect(screen.findByTestId(`${testId}:unknown`)).toBeTruthy();
                await act(async () => { publishQuota({ fetchedAt: 126, recoveryCredits: null }); });
                expect(screen.findByTestId(`${testId}:unknown`)).toBeTruthy();
                await act(async () => {
                    publishQuota({ fetchedAt: 127, recoveryCredits: decision === 'available-after-check' ? available : spent });
                });
                expect(screen.findByTestId(`${testId}:unknown`)).toBeNull();
                expect(screen.findByTestId(`${testId}:check`)).toBeNull();
                expect(Boolean(screen.findByTestId(`${testId}:use`))).toBe(decision === 'available-after-check');
                expect(screen.findByTestId(`${testId}:used`)).toBeNull();
                expect(spends).toHaveLength(1);
            } finally {
                finishIssuedConsume?.();
                await screen.unmount();
            }
            return;
        }
        if (decision === 'stale') storage.getState().applyMachines([{ ...machine, revokedAt: Date.now() }], true, { sourceServerId: active.serverId });
        await act(async () => { request = hook.getCurrent().use('credit-1'); });
        if (decision === 'disabled' || decision === 'stale') {
            await act(async () => { await request; });
            expect(artifacts.list()).toEqual([]);
            expect(rpc).not.toHaveBeenCalled();
            expect(applied).toBe(false);
            if (decision === 'disabled') {
                expect(Modal.alert).toHaveBeenCalledWith('common.error', 'actionConfirmations.turnedOffUnnamedMessage');
            }
            return;
        }
        expect(rpc).not.toHaveBeenCalled();
        const firstSettlement = await Promise.race([
            consentShown.promise.then(() => ({ kind: 'consent' })),
            request?.then(result => ({ kind: 'action', result, targets: resetTargets, alerts: vi.mocked(Modal.alert).mock.calls })),
        ]);
        expect(firstSettlement).toEqual({ kind: 'consent' });
        expect(hook.getCurrent().pending).toBe(true);
        expect(artifacts.list()).toEqual([]);
        expect(rpc).not.toHaveBeenCalled();
        expect(applied).toBe(false);
        expect(spends).toEqual([]);
        await act(async () => { answerConsent!(true); await request; });
        await waitForHomeGovernance(() => expect(hook.getCurrent().pending).toBe(false));
        await request;
        if (decision === 'approve' || decision === 'bound-session' || decision === 'detail-with-bound-session') {
            const machineId = decision === 'bound-session' ? boundMachine?.id : machine.id;
            expect(resetTargets).toEqual([{ kind: 'machine', machineId }, { kind: 'machine', machineId }]);
            expect(spends).toEqual([{
                machineId,
                serviceId: 'openai-codex', profileId: 'work', providerCreditId: 'credit-1', sourceSnapshotFetchedAtMs: 123,
                ...(decision === 'bound-session' ? { sessionId: 'profile-bound-session' } : {}),
            }]);
            expect(applied).toBe(true);
            expect(Modal.alert).toHaveBeenCalledWith('common.info', 'connectedServices.quota.recoveryCreditNothingToReset');
        } else if (decision === 'machine-rpc-failed') {
            expect(await request).toMatchObject({ ok: false, errorCode: 'machine_rpc_failed', effectAttempted: false, failureCause: refusalCause });
            expect(spends).toHaveLength(1);
            expect(applied).toBe(false);
        } else if (decision === 'silent-machine') {
            expect(await request).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
            expect(hook.getCurrent().outcome).toBeNull();
            expect(applied).toBe(false);
            expect(Modal.alert).toHaveBeenCalledWith('common.error', 'connectedServices.quota.recoveryCreditMachineUnavailable');
        } else if (decision === 'lost-machine-ack') {
            expect(await request).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
            expect(hook.getCurrent()).toMatchObject({ outcome: { kind: 'unknown', errorCode: 'outcome_unknown' } });
            expect(spends).toHaveLength(1);
            expect(applied).toBe(false);
            expect(Modal.alert).not.toHaveBeenCalled();
        } else if (decision === 'unconfirmed-provider-receipt') {
            expect(await request).toMatchObject({ ok: false, errorCode: 'connected_service_quota_recovery_credit_failed',
                effectAttempted: true, details: { receipt: unconfirmedReceipt } });
            expect(spends).toHaveLength(1);
            expect(applied).toBe(false);
            expect(Modal.alert).not.toHaveBeenCalled();

        } else if (decision === 'consumed-without-projection') {
            expect(await request).toMatchObject({ ok: false, errorCode: 'connected_service_quota_recovery_credit_refresh_unavailable',
                details: { receipt: { ...unconfirmedReceipt, status: 'consumed' } } });
            expect(hook.getCurrent().outcome).toBeNull();
            expect(applied).toBe(true);
            expect(spends).toHaveLength(1);
            expect(Modal.alert).not.toHaveBeenCalled();
        } else {
            expect(rpc).not.toHaveBeenCalled();
            expect(applied).toBe(false);
        }
    } finally {
        answerConsent?.(false);
        await hook.unmount(); await request;
        if (boundSession) storage.setState(state => {
            const { [boundSession.id]: _fixtureSession, ...sessions } = state.sessions;
            return { sessions };
        });
        await serverScopedRpcSocketPool.stopAll(); resetScopedMachineTransportCacheForTests();
        installDisconnectedServerSocketBoundary();
        await account.dispose(); await home.reset(); bridge.dispose(); storage.getState().clearProfileScope();
    }
});

it.each([null, 'different-machine'])('refuses a usage reset outside the explicitly admitted detail machine (%s)', async machineId => {
    const bridge = await loadSyncSingletonForTests();
    await adoptHomeProfile({ descriptor: { serverUrl: 'https://reset-admission.test', homeServerIdentityId: 'srv_reset_admission' }, source: 'manual' });
    const resetRequests = vi.fn();
    const account = await restoreServerAccountForTest({ serverUrl: 'https://reset-admission.test', accountId: 'reset-account',
        request: async (url, init) => {
            if (init?.method === 'POST' && new URL(String(url)).pathname === `/v1/actions/${CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1}`) {
                resetRequests();
            }
            return Response.json({}, { status: 404 });
        } });
    const active = getActiveServerSnapshot();
    const machine = createMachineFixture({ id: 'selected-machine', activeAt: Date.now() });
    storage.getState().activateProfileScope({ serverId: active.serverId, accountId: 'reset-account' });
    await storage.getState().activateSettingsScope({ serverId: active.serverId, accountId: 'reset-account' });
    storage.getState().applyProfile({ ...profileDefaults, id: 'reset-account' });
    storage.setState({ settings: { ...settingsDefaults, ...machineAdministrationTargetPreferencesFixture({
        [MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.connectedAccounts]: { serverIdentityId: 'srv_reset_admission', machineId: machine.id },
    })}, settingsVersion: 1 });
    storage.getState().applyMachines([machine], true, { sourceServerId: active.serverId });
    storage.setState({ isDataReady: true });
    let applied = false;
    const hook = await renderHook(() => useAccountUsageResetAction({ serviceId: 'openai-codex', accountId: 'work',
        machineId, snapshotFetchedAtMs: 1, onApplied: () => { applied = true; } }));
    try {
        await act(async () => { await hook.getCurrent().use(null); });
        expect(resetRequests).not.toHaveBeenCalled();
        expect(Modal.alert).toHaveBeenCalledWith('common.error', 'connectedServices.quota.recoveryCreditMachineUnavailable');
        expect(applied).toBe(false);
    } finally { await hook.unmount(); await account.dispose(); bridge.dispose(); storage.getState().clearProfileScope(); }
});
