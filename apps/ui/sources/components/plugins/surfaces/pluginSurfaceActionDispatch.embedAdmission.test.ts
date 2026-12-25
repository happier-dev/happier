import { afterAll, afterEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
    // The production realm decision is fixed at startup.
    vi.resetModules();
    vi.stubGlobal('window', {
        location: new URL('https://app.example.test/embed/session/s1'),
        addEventListener() {},
        removeEventListener() {},
    });
});
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

import { EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 } from '@happier-dev/protocol/actions/externalActionApi';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpcErrors';
import { AccountApiTokenBearerV1Schema } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { CONVERSATION_MANAGEMENT_ACTION_IDS_V1 } from '@happier-dev/channels-protocol/v1';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE } from '@happier-dev/protocol/plugins/actions/invocation';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const rpcRequests = installSessionActionRpcBoundary(() => undefined, {
    // This embedded viewer can only call registered Actions of its own Session.
    transformAcknowledgement: () => ({ ok: false, error: RPC_ERROR_MESSAGES.FORBIDDEN, errorCode: RPC_ERROR_CODES.FORBIDDEN }),
});
await loadSyncSingletonForTests();
const { sync } = await import('@/sync/sync');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { dispatchAppPageAction: dispatchPluginSurfaceAction } = await import('@/dev/testkit/harness/appPluginPage');

afterEach(async () => {
    sync.disposeEmbedSession();
    await home.reset();
    rpcRequests.length = 0;
});

afterAll(() => vi.unstubAllGlobals());

it.each([
    { name: 'does not borrow a Channels page confirmation for an API-token credential',
        action: 'bindingCreate', admissionOnly: true, refusal: PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE },
    { name: 'asks an API-token viewer before Start conversation, although the page skips that question for the person',
        action: 'conversationStart', admissionOnly: true, refusal: PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE },
    { name: 'refuses the API-token Start conversation before an effect, its schema being unreachable',
        action: 'conversationStart', admissionOnly: undefined, refusal: 'plugin_surface_action_schemas_unavailable' },
    { name: 'refuses a binding Execute whose schema is unreachable for the API-token viewer',
        action: 'bindingCreate', admissionOnly: undefined, refusal: 'plugin_surface_action_schemas_unavailable' },
] as const)('embedded Channels Execute: $name', async ({ action, admissionOnly, refusal }) => {
    const endpointUrl = 'https://channels-embed.example.test';
    const accountId = 'account-a';
    const sessionId = 's1';
    const token = AccountApiTokenBearerV1Schema.parse(
        `hap_v1_00000000-0000-4000-8000-000000000001_${Buffer.alloc(32).toString('base64url')}`,
    );
    const profileId = await home.addHome({ name: 'Channels Home', serverUrl: endpointUrl, accountId, credentials: { token } });
    home.answer(profileId, '/v2/sessions/s1', { body: { session: createPlainSessionCurrentProjectionRecordFixture({ id: sessionId }) } });
    home.answer(profileId, '/v1/sessions/s1/turns', { body: { v: 1, sessionId, updatedAt: 1, turns: [] } });
    home.answer(profileId, '/v1/sessions/s1/messages', { body: { messages: [], nextAfterSeq: null } });
    home.answer(profileId, '/v2/sessions/s1/pending', { body: { pending: [], pendingVersion: 0 } });
    await sync.create({ token }, null, undefined, { scope: { kind: 'embedSession', sessionId },
        accountId, endpointUrl, accountMode: 'plain', approvalGranted: false, isCurrent: () => true });

    const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/channels/src/manifest');
    const normalized = ingestPluginManifestV2(PLUGIN_MANIFEST);
    if (!normalized.ok) throw new Error('Expected the Channels manifest to ingest');
    const pluginId = normalized.manifest.id;
    const localId = CONVERSATION_MANAGEMENT_ACTION_IDS_V1[action];
    const declaration = normalized.manifest.contributes.actions.find(action => action.id === localId);
    if (!declaration) throw new Error('Expected the Channels declaration');
    const projected = PluginProjectedActionV2Schema.parse({
        id: localId, pluginId, occurrenceId: 'channels-occurrence', title: declaration.title,
        scopes: ['global'], surfaces: ['ui'], execution: { target: 'daemon' }, available: true,
        dangerLevel: declaration.dangerLevel, confirmation: declaration.confirmation, confirmationWhen: declaration.confirmationWhen,
        personOnly: declaration.personOnly, sessionTarget: declaration.sessionTarget, approvalScope: declaration.approvalScope,
    });
    const mountAccount = await captureLazyActionAccountContext(endpointUrl);
    const contributed = vi.fn();
    const requestCount = home.requests.length;
    const requestCurrentIntent = vi.fn(async () => ({
        status: 'rejected' as const,
        code: PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE,
    }));
    try {
        expect(mountAccount.credentialAuthorityKind).toBe('api_token');
        const outcome = await dispatchPluginSurfaceAction({
            action: { pluginId, localId },
            input: action === 'bindingCreate'
                ? { connectionId: 'connection-1', expectedConnectionRevision: 2, enabled: true, target: { kind: 'session' } }
                : { routerBindingId: 'router', audienceGroupId: 'audience', subject: 'Subject', content: { text: 'Message' }, sessionId },
            callerPluginId: pluginId, callerContributionLocalId: 'channels-page',
            callerBinding: { pluginId, contributionLocalId: 'channels-page', occurrenceId: 'channels-page-mount',
                materializationRef: { pluginId, machineId: 'machine-1', materializationId: 'channels-materialization' } },
            activeMountedUi: true, admissionOnly, actionAccountLifetime: mountAccount.accountLifetime,
            resolveContributedAction: () => projected, requestCurrentIntent,
            contributedAction: { machineId: 'machine-1', serverId: endpointUrl, execute: contributed },
        });
        expect(contributed).not.toHaveBeenCalled();
        expect(home.requests.slice(requestCount).filter(request => request.method === 'POST'
            && request.path.startsWith(EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1))).toEqual([]);
        if (refusal === PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE) {
            expect({ outcome, presenterCalls: requestCurrentIntent.mock.calls.length }).toMatchObject({
                outcome: { ok: false, reason: refusal, effectAttempted: false }, presenterCalls: 1,
            });
        } else {
            expect(outcome).toMatchObject({ ok: false, code: 'unavailable', reason: refusal });
            expect(requestCurrentIntent).not.toHaveBeenCalled();
        }
    } finally { mountAccount.dispose(); }
});
