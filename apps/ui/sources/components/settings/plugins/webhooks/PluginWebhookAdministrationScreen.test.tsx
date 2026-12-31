import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { Platform } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    PluginWebhookAccountStatusResultV1Schema,
    PluginWebhookAccountStatusRequestV1Schema,
    PluginWebhookDeliveryDiscardResultV1Schema,
    PluginWebhookDeliveryReplayResultV1Schema,
} from '@happier-dev/protocol/plugins/webhooks/statusV1';
import { PluginWebhookEndpointCredentialConfigureResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { SignedPrivateWebhookCredentialV1Schema } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';

import { createDeferred, createRootLayoutFeaturesResponse, pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { PluginWebhookAdministrationHttpClient } from '@/sync/api/plugins/webhooks/endpointActions';
import { HappyError } from '@/utils/errors/errors';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

// Device layout is external to this renderer; keep the canonical list adapter real.
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({
        original: await importOriginal<Record<string, unknown>>(), renderItemLimit: 4,
    }).module;
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const translate = (key: string, params?: Record<string, unknown>) => params
        ? `${key}(${Object.entries(params).map(([name, value]) => `${name}=${String(value)}`).join(',')})`
        : key;
    return createTextModuleMock({ translate, translateLoose: translate });
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

// Load the real screen after its platform boundaries during collection, so
// transform/initialization is not charged to an individual interaction test.
await import('./PluginWebhookAdministrationScreen');

const { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } =
    await import('@/sync/api/capabilities/serverFeaturesClient');

function setWebhookFeature(enabled: boolean): void {
    primeServerFeaturesSnapshot({
        snapshot: {
            status: 'ready',
            features: createRootLayoutFeaturesResponse({ features: { plugins: { enabled: true, webhooks: { enabled } } } }),
        },
    });
}

beforeEach(() => {
    setWebhookFeature(true);
});

afterEach(() => {
    standardCleanup();
    resetServerFeaturesClientForTests();
});

function createClient(): PluginWebhookAdministrationHttpClient {
    return {
        executeAction: vi.fn(async () => ({ kind: 'revoked', revision: 2 })),
        readStatus: vi.fn(async () => PluginWebhookAccountStatusResultV1Schema.parse({
            endpoints: [{
                webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
                revision: 1,
                contribution: { pluginId: 'acme.github', localId: 'issues' },
                targetMaterialization: {
                    machineId: 'machine-1',
                    materializationId: 'materialization-1',
                    pluginId: 'acme.github',
                },
                sourceInstanceId: 'source-1',
                routing: 'accountEndpoint',
                readiness: 'ready',
                targetStatus: 'current',
                publicUrl: 'https://server.example/v1/plugins/webhooks/opaque',
                createdAt: 1,
                queue: { queued: 1, retrying: 2, claimed: 0, deadLetter: 1, oldestPendingAtMs: 1 },
            }],
            nextEndpointCursor: null,
            deadLetters: [{
                deliveryId: 'delivery-dead',
                webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
                revision: 3,
                deliveryIdentityDigestPrefix: 'aaaaaaaaaaaa',
                errorCode: 'handler_failed',
                attemptCount: 12,
                replayCount: 0,
                receivedAtMs: 1,
                deadLetteredAtMs: 2,
                targetMaterialization: {
                    machineId: 'machine-1',
                    materializationId: 'materialization-1',
                    pluginId: 'acme.github',
                },
                automationAdmissionUnresolved: {
                    v: 1,
                    kind: 'automationAdmissionUnresolved',
                    totalCount: 2,
                    entries: [
                        {
                            automationId: 'automation-a',
                            status: { kind: 'blocked', reason: 'capacity' },
                        },
                        {
                            automationId: 'automation-b',
                            status: { kind: 'refreshDefinition', reason: 'definitionStale' },
                        },
                    ],
                    omittedCount: 0,
                },
            }],
        })),
        replayDelivery: vi.fn(async () => PluginWebhookDeliveryReplayResultV1Schema.parse({ kind: 'requeued', revision: 4 })),
        discardDelivery: vi.fn(async () => PluginWebhookDeliveryDiscardResultV1Schema.parse({ kind: 'discarded', revision: 4 })),
    };
}

describe('PluginWebhookAdministrationScreen', () => {
    it('hides private webhook enrollment without a Broker and keeps existing endpoint controls', async () => {
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const { createProviderSettingsAccountHarness } = await import('@/dev/testkit/harness/providerSettingsHarness');
        const harness = createProviderSettingsAccountHarness();
        const platform = Platform.OS;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        try {
            const features = createRootLayoutFeaturesResponse({ features: { plugins: { enabled: true, webhooks: { enabled: true } } } });
            const { serverId } = await harness.restore({ serverIdentityId: 'srv_webhook_no_broker',
                accountId: 'webhook-owner', currentAccount: true, features });
            harness.home.answer(serverId, 'GET /v1/account/plan', {
                status: 404, body: { error: 'not_found', offers: { deploymentCredentialCustody: 'home', privateBrokerConfigured: false } },
            });
            const client = createClient();
            const initial = await client.readStatus(PluginWebhookAccountStatusRequestV1Schema.parse({}));
            const endpoint = initial.endpoints[0]!;
            const enrolledId = 'wh_ep_AQECAwQFBgcICQoLDA0ODw';
            vi.mocked(client.readStatus).mockResolvedValue(PluginWebhookAccountStatusResultV1Schema.parse({ ...initial,
                endpoints: [{ ...endpoint, privateCredential: { status: 'available' } },
                    { ...endpoint, webhookEndpointId: enrolledId, privateCredential: { status: 'enrolled', resourceRevision: 1 } }],
            }));
            const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);
            await waitForHomeGovernance(() => {
                expect(screen.findByTestId(`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.revoke`)).not.toBeNull();
                expect(screen.findByTestId(`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.privateCredential`)).toBeNull();
                expect(screen.findByTestId(`settings.plugins.webhooks.endpoint.${enrolledId}.withdrawPrivateCredential`)).not.toBeNull();
            });
            await screen.unmount();
        } finally {
            Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
            await harness.reset();
        }
    });

    it('reopens and reuses a webhook enrollment for rotation and withdrawal', async () => {
        const { Modal } = await import('@/modal');
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { withInstalledBrokerJobSigningSeed } = await import('@/sync/ops/actions/actionAccountAutomationArming');
        const { createProviderSettingsAccountHarness } = await import('@/dev/testkit/harness/providerSettingsHarness');
        const harness = createProviderSettingsAccountHarness();
        const homes = harness.home;
        const platform = Platform.OS;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        const homeId = 'srv_webhook_enrollment_reuse';
        const accountId = 'webhook-enrollment-owner';
        const client = createClient();
        const initial = await client.readStatus(PluginWebhookAccountStatusRequestV1Schema.parse({}));
        const endpoint = initial.endpoints[0]!;
        let current = PluginWebhookAccountStatusResultV1Schema.parse({ ...initial, endpoints: [{
            ...endpoint, privateCredential: { status: 'available' },
        }] });
        vi.mocked(client.readStatus).mockImplementation(async () => current);
        const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(19));
        try {
            const features = createRootLayoutFeaturesResponse({
                features: { plugins: { enabled: true, webhooks: { enabled: true } } },
                capabilities: { serverIdentity: { serverIdentityId: homeId } },
            });
            const { serverId } = await harness.restore({ serverIdentityId: homeId, accountId, currentAccount: true, features });
            const account = await captureLazyActionAccountContext(serverId);
            const accountSigningPublicKey = await withInstalledBrokerJobSigningSeed({
                homeId, accountId, credentials: account.credentials, encryptionMode: 'plain',
                isCurrent: () => account.accountLifetime.isCurrent(),
            }, true, async (_home, seed) => encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url'))
                .finally(() => account.dispose());
            const enrollment = { v: 1, binding: { homeId, accountId, brokerId: 'broker', tenantId: 'tenant', projectId: 'project',
                resourceId: 'broker:webhook', resourceRevision: 1 }, target: { provider: 'github-hmac', routeId: 'route',
                endpointId: endpoint.webhookEndpointId, endpointRevision: endpoint.revision },
            wrappingKey: { keyId: 'test-wrap', publicKey: encodeBase64(recipient.publicKey, 'base64url') },
            accountSigningPublicKey, proofLifetimeMs: 60_000 };
            const path = '/v1/plugins/webhooks/private-credential';
            const requests: string[] = [];
            homes.answer(serverId, `POST ${path}`, { select: payload => {
                const { request } = SignedPrivateWebhookCredentialV1Schema.parse(payload);
                expect(request.endpointId).toBe(endpoint.webhookEndpointId);
                if (request.operation !== 'webhook.withdraw') expect(request.envelope).toBeDefined();
                requests.push(request.operation);
                const privateCredential = request.operation === 'webhook.withdraw' ? { status: 'withdrawn' }
                    : { status: 'enrolled', resourceRevision: request.resourceRevision };
                current = PluginWebhookAccountStatusResultV1Schema.parse({ ...initial, endpoints: [{ ...endpoint, privateCredential }] });
                return { body: { ok: true } };
            } });
            const prompt = vi.mocked(Modal.prompt).mockReset();
            prompt.mockResolvedValueOnce(JSON.stringify(enrollment)).mockResolvedValueOnce('original-signing-secret');
            vi.mocked(Modal.confirm).mockResolvedValue(true);
            vi.mocked(Modal.alertAsync).mockClear();
            const control = (suffix: string) => `settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.${suffix}`;
            const open = () => renderScreen(<PluginWebhookAdministrationScreen client={client} />);
            const enrollmentScreen = await open();
            await waitForHomeGovernance(() => expect(enrollmentScreen.findByTestId(control('privateCredential'))).not.toBeNull());
            await enrollmentScreen.pressByTestIdAsync(control('privateCredential'));
            await waitForHomeGovernance(() => {
                expect(vi.mocked(Modal.alertAsync).mock.calls).toEqual([]);
                expect(prompt).toHaveBeenCalledTimes(2);
                expect(vi.mocked(Modal.confirm)).toHaveBeenCalled();
                expect(homes.requestsFor(path)).toHaveLength(1);
                expect(requests).toEqual(['webhook.enroll']);
            });
            await act(async () => enrollmentScreen.unmount());

            prompt.mockClear();
            prompt.mockImplementation(async (_title, _body, options) => options?.inputType === 'secure-text' ? 'rotated-signing-secret' : null);
            const reopened = await open();
            await waitForHomeGovernance(() => expect(reopened.findByTestId(control('rotatePrivateCredential'))).not.toBeNull());
            await reopened.pressByTestIdAsync(control('rotatePrivateCredential'));
            expect(prompt.mock.calls.map(([, , options]) => options?.inputType)).toEqual(['secure-text']);
            await waitForHomeGovernance(() => expect(requests).toEqual(['webhook.enroll', 'webhook.rotate']));
            await waitForHomeGovernance(() => expect(reopened.findAllByTestId(control('withdrawPrivateCredential'))
                .some(node => node.props.disabled === false && typeof node.props.onPress === 'function')).toBe(true));
            await reopened.pressByTestIdAsync(control('withdrawPrivateCredential'));
            await waitForHomeGovernance(() => expect(requests).toEqual(['webhook.enroll', 'webhook.rotate', 'webhook.withdraw']));
            expect(prompt).toHaveBeenCalledTimes(1);
            await waitForHomeGovernance(() => expect(reopened.findByTestId(control('withdrawPrivateCredential'))).toBeNull());
        } finally {
            recipient.secretKey.fill(0);
            vi.mocked(Modal.prompt).mockReset();
            vi.mocked(Modal.confirm).mockReset();
            Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
            await harness.reset();
        }
    });

    it.each([
        { operation: 'webhook.rotate', failure: 'broker_operation_unavailable', replace: true },
        { operation: 'webhook.withdraw', failure: 'broker_operation_unavailable', replace: true },
        { operation: 'webhook.rotate', failure: 'broker_scope_mismatch', replace: true },
        { operation: 'webhook.rotate', failure: 'approval_canceled', replace: false },
        { operation: 'webhook.rotate', failure: 'broker_operation_outcome_uncertain', replace: false },
    ] as const)('handles the saved enrollment on $operation retry after $failure', async ({ operation, failure, replace }) => {
        const { Modal } = await import('@/modal');
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { withInstalledBrokerJobSigningSeed } = await import('@/sync/ops/actions/actionAccountAutomationArming');
        const { createProviderSettingsAccountHarness } = await import('@/dev/testkit/harness/providerSettingsHarness');
        const { readPrivateWebhookEnrollment, retainPrivateWebhookEnrollment } = await import('@/sync/api/plugins/webhooks/privateCredential');
        const harness = createProviderSettingsAccountHarness();
        const homes = harness.home;
        const platform = Platform.OS;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        const homeId = 'srv_webhook_enrollment_retry';
        const accountId = 'webhook-enrollment-owner';
        const client = createClient();
        const initial = await client.readStatus(PluginWebhookAccountStatusRequestV1Schema.parse({}));
        const endpoint = initial.endpoints[0]!;
        let current = PluginWebhookAccountStatusResultV1Schema.parse({ ...initial, endpoints: [{
            ...endpoint, privateCredential: { status: 'available' },
        }] });
        vi.mocked(client.readStatus).mockImplementation(async () => current);
        const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(19));
        try {
            const features = createRootLayoutFeaturesResponse({
                features: { plugins: { enabled: true, webhooks: { enabled: true } } },
                capabilities: { serverIdentity: { serverIdentityId: homeId } },
            });
            const { serverId } = await harness.restore({ serverIdentityId: homeId, accountId, currentAccount: true, features });
            const account = await captureLazyActionAccountContext(serverId);
            const accountSigningPublicKey = await withInstalledBrokerJobSigningSeed({
                homeId, accountId, credentials: account.credentials, encryptionMode: 'plain',
                isCurrent: () => account.accountLifetime.isCurrent(),
            }, true, async (_home, seed) => encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url'))
                .finally(() => account.dispose());
            if (!accountSigningPublicKey) throw new Error('The test Account has no signing key');
            const enrollment = { v: 1 as const, binding: { homeId, accountId, brokerId: 'broker', tenantId: 'tenant', projectId: 'project',
                resourceId: 'broker:webhook', resourceRevision: 1 }, target: { provider: 'github-hmac', routeId: 'route',
                endpointId: endpoint.webhookEndpointId, endpointRevision: endpoint.revision } as const,
            wrappingKey: { keyId: 'test-wrap', publicKey: encodeBase64(recipient.publicKey, 'base64url') },
            accountSigningPublicKey, proofLifetimeMs: 60_000 };
            const path = '/v1/plugins/webhooks/private-credential';
            const requests: ReturnType<typeof SignedPrivateWebhookCredentialV1Schema.parse>[] = [];
            const updatedRecipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(23));
            const refreshedEnrollment = { ...enrollment, wrappingKey: {
                keyId: 'updated-wrap', publicKey: encodeBase64(updatedRecipient.publicKey, 'base64url'),
            } };
            updatedRecipient.secretKey.fill(0);
            homes.answer(serverId, `POST ${path}`, { select: payload => {
                const signed = SignedPrivateWebhookCredentialV1Schema.parse(payload);
                const { request } = signed;
                expect(request.endpointId).toBe(endpoint.webhookEndpointId);
                if (request.operation !== 'webhook.withdraw') expect(request.envelope).toBeDefined();
                requests.push(signed);
                if (request.operation === operation && (
                    (failure === 'broker_operation_unavailable' && (requests.length === 2
                        || (request.operation === 'webhook.rotate' && request.envelope.keyId === enrollment.wrappingKey.keyId)))
                    || (failure === 'broker_operation_outcome_uncertain' && requests.length === 2)
                )) {
                    return { status: 409, body: { ok: false, errorCode: failure, error: failure } };
                }
                const privateCredential = request.operation === 'webhook.withdraw' ? { status: 'withdrawn' }
                    : { status: 'enrolled', resourceRevision: request.resourceRevision };
                current = PluginWebhookAccountStatusResultV1Schema.parse({ ...initial, endpoints: [{ ...endpoint, privateCredential }] });
                return { body: { ok: true } };
            } });
            const prompt = vi.mocked(Modal.prompt).mockReset();
            prompt.mockResolvedValueOnce(JSON.stringify(enrollment)).mockResolvedValueOnce('original-signing-secret');
            vi.mocked(Modal.confirm).mockResolvedValue(true);
            vi.mocked(Modal.alertAsync).mockClear();
            const control = (suffix: string) => `settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.${suffix}`;
            const command = control(operation === 'webhook.rotate' ? 'rotatePrivateCredential' : 'withdrawPrivateCredential');
            const secretPrompts = operation === 'webhook.rotate' ? ['secure-text'] : [];
            const open = () => renderScreen(<PluginWebhookAdministrationScreen client={client} />);
            const enrollmentScreen = await open();
            await waitForHomeGovernance(() => expect(enrollmentScreen.findByTestId(control('privateCredential'))).not.toBeNull());
            await enrollmentScreen.pressByTestIdAsync(control('privateCredential'));
            await waitForHomeGovernance(() => {
                expect(vi.mocked(Modal.alertAsync).mock.calls).toEqual([]);
                expect(prompt).toHaveBeenCalledTimes(2);
                expect(vi.mocked(Modal.confirm)).toHaveBeenCalled();
                expect(homes.requestsFor(path)).toHaveLength(1);
                expect(requests.map(({ request }) => request.operation)).toEqual(['webhook.enroll']);
            });
            await act(async () => enrollmentScreen.unmount());
            if (failure === 'broker_scope_mismatch') {
                // Simulate a persisted package from before the local binding was corrected.
                await retainPrivateWebhookEnrollment(account.accountLifetime, {
                    signed: requests[0]!, enrollment: { ...enrollment, binding: { ...enrollment.binding, homeId: 'previous-home' } },
                });
            }
            if (failure === 'approval_canceled') vi.mocked(Modal.confirm).mockResolvedValueOnce(false);

            prompt.mockClear();
            prompt.mockImplementation(async (_title, _body, options) => options?.inputType === 'secure-text' ? 'rotated-signing-secret' : null);
            const reopened = await open();
            await waitForHomeGovernance(() => expect(reopened.findByTestId(command)).not.toBeNull());
            await reopened.pressByTestIdAsync(command);
            expect(prompt.mock.calls.map(([, , options]) => options?.inputType)).toEqual(secretPrompts);
            const reachedBroker = failure !== 'approval_canceled' && failure !== 'broker_scope_mismatch';
            await waitForHomeGovernance(() => {
                expect(vi.mocked(Modal.alertAsync)).toHaveBeenCalledTimes(failure === 'approval_canceled' ? 0 : 1);
                expect(requests.map(({ request }) => request.operation)).toEqual(reachedBroker ? ['webhook.enroll', operation] : ['webhook.enroll']);
                expect(reopened.findAllByTestId(command)
                    .some(node => node.props.disabled === false && typeof node.props.onPress === 'function')).toBe(true);
            });
            if (!replace) expect(readPrivateWebhookEnrollment(account.accountLifetime, endpoint.webhookEndpointId)?.wrappingKey.keyId).toBe('test-wrap');
            prompt.mockClear();
            prompt.mockImplementation(async (_title, _body, options) => options?.inputType === 'secure-text'
                ? 'new-signing-secret' : JSON.stringify(refreshedEnrollment));
            await reopened.pressByTestIdAsync(command);
            const retryPrompts = failure === 'broker_operation_outcome_uncertain' ? [] : replace ? [undefined, ...secretPrompts] : secretPrompts;
            expect(prompt.mock.calls.map(([, , options]) => options?.inputType)).toEqual(retryPrompts);
            await waitForHomeGovernance(() => {
                expect(homes.requestsFor(path)).toHaveLength(reachedBroker ? 3 : 2);
                expect(current.endpoints[0]?.privateCredential).toEqual(operation === 'webhook.rotate'
                    ? { status: 'enrolled', resourceRevision: 2 } : { status: 'withdrawn' });
            });
            if (failure === 'broker_operation_outcome_uncertain') {
                expect(JSON.stringify(requests[1]) === JSON.stringify(requests[2])).toBe(true);
            }
            const saved = readPrivateWebhookEnrollment(account.accountLifetime, endpoint.webhookEndpointId);
            expect(saved?.wrappingKey.keyId).toBe(operation === 'webhook.withdraw' ? undefined : replace ? 'updated-wrap' : 'test-wrap');
        } finally {
            recipient.secretKey.fill(0);
            vi.mocked(Modal.prompt).mockReset();
            vi.mocked(Modal.confirm).mockReset();
            Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
            await harness.reset();
        }
    });

    it.each(['approval_rejected', 'approval_canceled', 'action_disabled'])('preserves a refused delivery and only reports true failures: %s', async code => {
        const client = createClient();
        vi.mocked(client.replayDelivery).mockRejectedValue(new HappyError(code, false, { code }));
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alertAsync).mockClear();
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);
        await vi.waitFor(() => expect(screen.findByTestId('settings.plugins.webhooks.delivery.delivery-dead.replay')).not.toBeNull());
        await screen.pressByTestIdAsync('settings.plugins.webhooks.delivery.delivery-dead.replay');
        expect(screen.findByTestId('settings.plugins.webhooks.delivery.delivery-dead.replay')).not.toBeNull();
        expect(vi.mocked(Modal.alertAsync).mock.calls.length > 0).toBe(code === 'action_disabled');
        expect(client.readStatus).toHaveBeenCalledTimes(1);
    });
    it.each([
        ['configureCredential', null, 'approvals.conflictFailure'],
        ['rotateCredential', null, 'approvals.conflictFailure'],
        ['finishRotation', 'credentialChanged', 'approvals.conflictFailure'],
        ['revoke', null, 'approvals.conflictFailure'],
        ['movePending', 'targetMismatch', 'settingsPlugins.webhookAdministration.targetChanged'],
        ['replay', 'replayLimit', 'settingsPlugins.webhookAdministration.replayLimitReached'],
        ['replay', 'endpointUnavailable', 'settingsPlugins.webhookAdministration.endpointUnavailable'],
        ['discard', 'unavailable', 'settingsPlugins.webhookAdministration.deliveryUnavailable'],
    ] as const)(
        'shows the owner’s reason and recovery when %s is refused',
        async (operation, resultKind, messageKey) => {
            const client = createClient();
            const status = await client.readStatus({ pageSize: 100, deadLetterPageSize: 100 });
            const endpoint = { ...status.endpoints[0]!, pendingTargetTransfer: { eligibleDeliveryCount: 2 },
                credentialRotation: { previousCredentialVersionId: 'previous-credential', previousAcceptUntilMs: 100 } };
            vi.mocked(client.readStatus).mockResolvedValue({ ...status, endpoints: [endpoint] });
            const failure = new HappyError('private transport diagnostic', false, { code: 'revision_conflict' });
            vi.mocked(client.executeAction).mockRejectedValue(failure);
            vi.mocked(client.replayDelivery).mockRejectedValue(failure);
            vi.mocked(client.discardDelivery).mockRejectedValue(failure);
            if (resultKind === 'replayLimit' || resultKind === 'endpointUnavailable') vi.mocked(client.replayDelivery).mockResolvedValueOnce({ kind: resultKind });
            if (resultKind === 'unavailable') vi.mocked(client.discardDelivery).mockResolvedValueOnce({ kind: resultKind });
            if (resultKind === 'credentialChanged' || resultKind === 'targetMismatch') {
                vi.mocked(client.executeAction).mockResolvedValueOnce({ kind: resultKind });
            }
            const { Modal } = await import('@/modal');
            vi.mocked(Modal.alertAsync).mockClear();
            const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
            const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);
            const row = operation === 'replay' || operation === 'discard' ? 'delivery.delivery-dead'
                : `endpoint.${endpoint.webhookEndpointId}`;
            const control = `settings.plugins.webhooks.${row}.${operation}`;
            await vi.waitFor(() => expect(screen.findHostByTestId(control)).not.toBeNull());
            await screen.pressByTestIdAsync(control);
            await vi.waitFor(() => expect(Modal.alertAsync).toHaveBeenCalledExactlyOnceWith(
                'common.error', messageKey,
            ));
            expect(screen.findHostByTestId(control)).not.toBeNull();
            await screen.unmount();
        },
    );

    it('publishes acknowledged revocation before rereading unrelated endpoint queues', async () => {
        const client = createClient();
        const initialStatus = await client.readStatus({ pageSize: 100, deadLetterPageSize: 100 });
        const endpoint = initialStatus.endpoints[0]!;
        const revalidation = createDeferred<void>();
        vi.mocked(client.readStatus).mockResolvedValueOnce(initialStatus)
            .mockImplementation(() => revalidation.promise.then(() => initialStatus));
        vi.mocked(client.executeAction).mockResolvedValueOnce({
            kind: 'revoked', webhookEndpointId: endpoint.webhookEndpointId, revision: 2,
        });
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockClear().mockResolvedValue(false);
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);
        try {
            screen.pressByTestId(`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.revoke`);
            await vi.waitFor(() => expect(client.executeAction).toHaveBeenCalled());
            await vi.waitFor(() => expect(client.readStatus).toHaveBeenCalledTimes(3));
            await act(async () => { await Promise.resolve(); });
            const revoke = screen.findHostByTestId(`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.revoke`)!;
            expect(Boolean(revoke.props.accessibilityState?.busy)).toBe(false);
            expect(Boolean(revoke.props.disabled)).toBe(true);
        } finally {
            revalidation.resolve();
            await screen.unmount();
        }
    });

    it.each(['configureCredential', 'movePending'] as const)('settles acknowledged %s while status admission revalidates', async operation => {
        const client = createClient();
        const initialStatus = await client.readStatus({ pageSize: 100, deadLetterPageSize: 100 });
        const endpoint = { ...initialStatus.endpoints[0]!, readiness: 'credentialDisclosureLost' as const,
            pendingTargetTransfer: { eligibleDeliveryCount: 2 } };
        const revalidation = createDeferred<void>();
        vi.mocked(client.readStatus).mockResolvedValueOnce({ ...initialStatus, endpoints: [endpoint] })
            .mockImplementation(() => revalidation.promise.then(() => ({ ...initialStatus, endpoints: [{
                ...initialStatus.endpoints[0]!, revision: operation === 'configureCredential' ? 2 : 1,
            }] })));
        vi.mocked(client.executeAction).mockResolvedValueOnce(operation === 'configureCredential' ? {
            kind: 'configured', webhookEndpointId: endpoint.webhookEndpointId, revision: 2, credentialVersionId: 'current-credential',
        } : { moved: 2, skippedClaimed: 0, nextCursor: null, done: true });
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);
        try {
            await act(async () => screen.pressByTestId(`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.${operation}`));
            await vi.waitFor(() => expect(client.readStatus).toHaveBeenCalledTimes(3));
            await act(async () => { await Promise.resolve(); });
            const control = screen.findHostByTestId(`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.${operation}`)!;
            expect(Boolean(control.props.accessibilityState?.busy)).toBe(false);
            expect(Boolean(control.props.disabled)).toBe(true);
            expect(screen.getTextContent()).toContain('credentialDisclosureLost');
        } finally {
            revalidation.resolve();
            await screen.unmount();
        }
    });

    it.each(['replay', 'discard'] as const)('publishes acknowledged %s before rereading unrelated endpoint queues', async operation => {
        const client = createClient();
        const initialStatus = await client.readStatus({ pageSize: 100, deadLetterPageSize: 100 });
        const revalidation = createDeferred<void>();
        vi.mocked(client.readStatus).mockResolvedValueOnce(initialStatus).mockImplementation(() => revalidation.promise.then(() => ({
            ...initialStatus, deadLetters: [],
        })));
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockClear().mockResolvedValue(false);
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);
        try {
            screen.pressByTestId(`settings.plugins.webhooks.delivery.delivery-dead.${operation}`);
            await vi.waitFor(() => expect(client[operation === 'replay' ? 'replayDelivery' : 'discardDelivery']).toHaveBeenCalled());
            await vi.waitFor(() => expect(screen.findByTestId(`settings.plugins.webhooks.delivery.delivery-dead.${operation}`)).toBeNull());
            expect(screen.findByTestId('settings.plugins.webhooks.endpoint.wh_ep_AAECAwQFBgcICQoLDA0ODw.revoke')).not.toBeNull();
        } finally {
            revalidation.resolve();
            await screen.unmount();
        }
    });

    it('does not restore an acknowledged delivery from an earlier pending status read', async () => {
        const client = createClient();
        const initialStatus = await client.readStatus({ pageSize: 100, deadLetterPageSize: 100 });
        const earlierRead = createDeferred<void>();
        const revalidation = createDeferred<void>();
        const acknowledgement = createDeferred<void>();
        vi.mocked(client.replayDelivery).mockImplementationOnce(() => acknowledgement.promise.then(() =>
            PluginWebhookDeliveryReplayResultV1Schema.parse({ kind: 'requeued', revision: 4 })));
        vi.mocked(client.readStatus).mockClear().mockResolvedValueOnce(initialStatus)
            .mockImplementationOnce(() => earlierRead.promise.then(() => initialStatus))
            .mockImplementation(() => revalidation.promise.then(() => ({ ...initialStatus, deadLetters: [] })));
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);
        try {
            screen.pressByTestId('settings.plugins.webhooks.delivery.delivery-dead.replay');
            await vi.waitFor(() => expect(client.replayDelivery).toHaveBeenCalled());
            screen.pressByTestId('settings.plugins.webhooks.refresh');
            await vi.waitFor(() => expect(client.readStatus).toHaveBeenCalledTimes(2));
            await act(async () => { acknowledgement.resolve(); });
            await vi.waitFor(() => expect(client.readStatus).toHaveBeenCalledTimes(3));
            await act(async () => { earlierRead.resolve(); });
            await vi.waitFor(() => expect(screen.findByTestId('settings.plugins.webhooks.delivery.delivery-dead.replay')).toBeNull());
        } finally {
            acknowledgement.resolve();
            earlierRead.resolve();
            revalidation.resolve();
            await screen.unmount();
        }
    });

    it.each(['configure', 'rotate'] as const)('collects an issued signing secret on credential %s without showing it again', async operation => {
        const { Modal } = await import('@/modal');
        const secret = 'ff00b52a25a34087a053c20de4ca04fd';
        vi.mocked(Modal.prompt).mockResolvedValueOnce(secret);
        vi.mocked(Modal.alertAsync).mockClear();
        const client = createClient();
        const status = await client.readStatus({ pageSize: 100, deadLetterPageSize: 100 });
        const endpoint = { ...status.endpoints[0]!, providerSigningSecretRequired: true as const };
        vi.mocked(client.readStatus).mockResolvedValue({ ...status, endpoints: [endpoint] });
        vi.mocked(client.executeAction).mockResolvedValue({
            kind: operation === 'configure' ? 'configured' : 'rotated',
            webhookEndpointId: endpoint.webhookEndpointId,
            revision: 2,
            credentialVersionId: 'current-credential',
            ...(operation === 'rotate' ? { previousCredentialVersionId: 'previous-credential', previousAcceptUntilMs: 200 } : {}),
        });
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);
        try {
            screen.pressByTestId(`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.${operation}Credential`);
            await vi.waitFor(() => expect(client.executeAction).toHaveBeenCalledWith(
                `plugin.webhook.endpoint.credential.${operation}`,
                { webhookEndpointId: endpoint.webhookEndpointId, expectedRevision: 1, providerSigningSecret: secret },
            ));
            expect(Modal.prompt).toHaveBeenCalledWith(
                'settingsPlugins.webhookAdministration.privateCredentialSecret', undefined,
                expect.objectContaining({ inputType: 'secure-text' }),
            );
            expect(Modal.alertAsync).not.toHaveBeenCalled();
            expect(screen.getTextContent()).not.toContain(secret);
        } finally {
            await screen.unmount();
        }
    });

    it.each(['rotate', 'finishRotation'] as const)('publishes acknowledged credential %s before rereading endpoint queues', async operation => {
        const client = createClient();
        const initialStatus = await client.readStatus({ pageSize: 100, deadLetterPageSize: 100 });
        const endpoint = { ...initialStatus.endpoints[0]!, ...(operation === 'finishRotation' ? { credentialRotation: {
            previousCredentialVersionId: 'previous-credential', previousAcceptUntilMs: 100,
        } } : {}) };
        const revalidatedEndpoint = { ...initialStatus.endpoints[0]!, revision: 2,
            ...(operation === 'rotate' ? { credentialRotation: {
                previousCredentialVersionId: 'new-previous', previousAcceptUntilMs: 200,
            } } : {}) };
        const revalidation = createDeferred<void>();
        vi.mocked(client.readStatus).mockResolvedValueOnce({ ...initialStatus, endpoints: [endpoint] })
            .mockImplementation(() => revalidation.promise.then(() => ({ ...initialStatus, endpoints: [revalidatedEndpoint] })));
        vi.mocked(client.executeAction).mockResolvedValue({ kind: 'retired', webhookEndpointId: endpoint.webhookEndpointId, revision: 3 })
            .mockResolvedValueOnce(operation === 'rotate' ? {
            kind: 'rotated', webhookEndpointId: endpoint.webhookEndpointId, revision: 2,
            credentialVersionId: 'current-credential', previousCredentialVersionId: 'new-previous', previousAcceptUntilMs: 200,
        } : { kind: 'retired', webhookEndpointId: endpoint.webhookEndpointId, revision: 2 });
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);
        try {
            screen.pressByTestId(`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.${operation === 'rotate' ? 'rotateCredential' : operation}`);
            await vi.waitFor(() => expect(client.executeAction).toHaveBeenCalled());
            await vi.waitFor(() => expect(client.readStatus).toHaveBeenCalledTimes(3));
            await act(async () => { await Promise.resolve(); });
            if (operation === 'rotate') {
                const rotate = screen.findHostByTestId(`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.rotateCredential`)!;
                expect(Boolean(rotate.props.accessibilityState?.busy)).toBe(false);
                expect(Boolean(rotate.props.disabled)).toBe(true);
                const finishId = `settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.finishRotation`;
                expect(screen.findHostByTestId(finishId)).not.toBeNull();
                expect(Boolean(screen.findHostByTestId(finishId)!.props.disabled)).toBe(true);
                await act(async () => { revalidation.resolve(); });
                await vi.waitFor(() => expect(Boolean(screen.findHostByTestId(finishId)?.props.disabled)).toBe(false));
                screen.pressByTestId(`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.finishRotation`);
                await vi.waitFor(() => expect(client.executeAction).toHaveBeenCalledWith('plugin.webhook.endpoint.credential.finishRotation', {
                    webhookEndpointId: endpoint.webhookEndpointId, expectedRevision: 2, expectedPreviousCredentialVersionId: 'new-previous',
                }));
            } else {
                expect(screen.findHostByTestId(`settings.plugins.webhooks.endpoint.${endpoint.webhookEndpointId}.finishRotation`)).toBeNull();
            }
        } finally {
            revalidation.resolve();
            await screen.unmount();
        }
    });

    it('renders endpoint and bounded dead-letter status without a raw delivery body', async () => {
        const client = createClient();
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);

        expect(client.readStatus).toHaveBeenCalledWith({ pageSize: 100, deadLetterPageSize: 100 });
        expect(screen.getTextContent()).toContain('acme.github / issues');
        expect(screen.getTextContent()).toContain('aaaaaaaaaaaa');
        expect(screen.getTextContent()).toContain('totalCount=2');
        expect(screen.getTextContent()).toContain('automation-a (blocked:capacity)');
        expect(screen.getTextContent()).toContain('omittedCount=0');
        expect(screen.getTextContent()).not.toContain('rawBody');
        expect(screen.getTextContent()).not.toContain('providerDeliveryId');
    });

    it.each([
        ['gitlab.version-unavailable', 'gitlabVersionUnavailable'],
        ['bitbucket.revision-unavailable', 'bitbucketCommitUnavailable'],
        ['not-found', 'accountAccessLost'],
        ['insufficient-scope', 'accountAccessLost'],
        ['unauthorized', 'accountUnusable'],
        ['sentry-token-invalid', 'accountUnusable'],
        ['target_offline', 'computerOffline'],
        ['acme.unknown-code', 'other'],
    ] as const)('explains %s beside the endpoint queue counts without showing the code', async (retryErrorCode, reason) => {
        const client = createClient();
        const status = await client.readStatus({ pageSize: 100, deadLetterPageSize: 100 });
        const readStatus = (code?: string) => vi.fn(async () => PluginWebhookAccountStatusResultV1Schema.parse({
            ...status,
            endpoints: status.endpoints.map(endpoint => ({
                ...endpoint,
                queue: { ...endpoint.queue, ...(code ? { retryErrorCode: code } : {}) },
            })),
        }));
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');

        const failing = await renderScreen(<PluginWebhookAdministrationScreen client={{ ...client, readStatus: readStatus(retryErrorCode) }} />);
        expect(failing.getTextContent()).toContain('retrying=2');
        expect(failing.getTextContent()).toContain(`settingsPlugins.webhookAdministration.retryReason.${reason}`);
        expect(failing.getTextContent()).not.toContain(retryErrorCode);

        const withoutCause = await renderScreen(<PluginWebhookAdministrationScreen client={{ ...client, readStatus: readStatus() }} />);
        expect(withoutCause.getTextContent()).toContain('retrying=2');
        expect(withoutCause.getTextContent()).not.toContain('retryReason');
    });

    it.each([
        ['gitlab.version-unavailable', 'gitlabVersionUnavailable'],
        ['bitbucket.revision-unavailable', 'bitbucketCommitUnavailable'],
        ['not-found', 'accountAccessLost'],
        ['insufficient-scope', 'accountAccessLost'],
        ['unauthorized', 'accountUnusable'],
        ['sentry-token-invalid', 'accountUnusable'],
        ['target_offline', 'computerOffline'],
        ['acme.unknown-code', 'other'],
        [null, 'other'],
    ] as const)('explains why a delivery ended with %s without showing the code or promising a retry', async (errorCode, reason) => {
        const client = createClient();
        const status = await client.readStatus({ pageSize: 100, deadLetterPageSize: 100 });
        const readStatus = vi.fn(async () => PluginWebhookAccountStatusResultV1Schema.parse({
            ...status, deadLetters: status.deadLetters.map(delivery => ({ ...delivery, errorCode })),
        }));
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={{ ...client, readStatus }} />);

        const text = screen.getTextContent();
        expect(text).toContain(`settingsPlugins.webhookAdministration.endedReason.${reason}`);
        expect(text).toContain('attempts=12');
        expect(text).not.toContain('retryReason');
        if (errorCode) expect(text).not.toContain(errorCode);
        expect(screen.findByTestId('settings.plugins.webhooks.delivery.delivery-dead.replay')).toBeTruthy();
    });

    it('renders the unavailable state without reading status when the server webhook feature is off', async () => {
        setWebhookFeature(false);
        const client = createClient();
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);

        expect(client.readStatus).not.toHaveBeenCalled();
        expect(screen.getTextContent()).toContain('settingsPlugins.webhookAdministration.unavailableTitle');
        expect(screen.getTextContent()).toContain('settingsPlugins.webhookAdministration.unavailableSubtitle');
        expect(screen.findAllByTestId('settings.plugins.webhooks.refresh')).toHaveLength(0);
    });

    it('replays a dead letter with its displayed revision and refreshes current status', async () => {
        const client = createClient();
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);
        const replay = screen.find((node) => node.props?.testID === 'settings.plugins.webhooks.delivery.delivery-dead.replay');

        await pressTestInstanceAsync(replay, 'replay dead-letter delivery');

        expect(client.replayDelivery).toHaveBeenCalledWith({ deliveryId: 'delivery-dead', expectedRevision: 3 });
        expect(client.readStatus).toHaveBeenCalledTimes(2);
    });

    it('reads one endpoint page per request and keeps unavailable endpoints reachable through Load more', async () => {
        const client = createClient();
        const fixture = await client.readStatus({ pageSize: 100, deadLetterPageSize: 100 });
        const readStatus = vi.mocked(client.readStatus);
        readStatus.mockReset();
        readStatus
            .mockResolvedValueOnce({
                ...fixture,
                nextEndpointCursor: fixture.endpoints[0]!.webhookEndpointId,
            })
            .mockResolvedValueOnce({
                endpoints: [{
                    ...fixture.endpoints[0]!,
                    webhookEndpointId: 'wh_ep_AQECAwQFBgcICQoLDA0ODw',
                    sourceInstanceId: 'source-unattached',
                    readiness: 'targetUnavailable',
                    targetStatus: 'unavailable',
                }],
                nextEndpointCursor: null,
                deadLetters: [],
            });
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);

        expect(readStatus).toHaveBeenNthCalledWith(1, { pageSize: 100, deadLetterPageSize: 100 });
        expect(readStatus).toHaveBeenCalledTimes(1);
        expect(screen.getTextContent()).not.toContain('source-unattached');
        await screen.pressByTestIdAsync('settings.plugins.webhooks.loadMore');
        expect(readStatus).toHaveBeenNthCalledWith(2, {
            endpointCursor: fixture.endpoints[0]!.webhookEndpointId,
            pageSize: 100,
            deadLetterPageSize: 0,
        });
        expect(screen.getTextContent()).toContain('source-unattached');
        expect(screen.findHostByTestId('settings.plugins.webhooks.loadMore')).toBeNull();

        const refreshFirst = createDeferred<Awaited<ReturnType<typeof client.readStatus>>>();
        readStatus.mockImplementationOnce(() => refreshFirst.promise).mockResolvedValueOnce({
            ...fixture,
            endpoints: [{ ...fixture.endpoints[0]!, webhookEndpointId: 'wh_ep_AQECAwQFBgcICQoLDA0ODw', sourceInstanceId: 'source-recovered' }],
            nextEndpointCursor: null,
        });
        screen.pressByTestId('settings.plugins.webhooks.refresh');
        expect(screen.getTextContent()).toContain('source-unattached');
        await act(async () => { refreshFirst.resolve({ ...fixture, nextEndpointCursor: fixture.endpoints[0]!.webhookEndpointId }); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('source-recovered'));
        expect(readStatus).toHaveBeenCalledTimes(4);

        readStatus.mockRejectedValueOnce(new Error('offline'));
        await screen.pressByTestIdAsync('settings.plugins.webhooks.refresh');
        expect(screen.getTextContent()).toContain('source-recovered');
        expect(screen.findHostByTestId('settings.plugins.webhooks.loadError')).not.toBeNull();
        await screen.unmount();
    });

    it('sends a complete protocol-sized endpoint page to the virtualized owner without mounting the whole page', async () => {
        const client = createClient();
        const fixture = await client.readStatus({ pageSize: 100, deadLetterPageSize: 100 });
        const endpoints = Array.from({ length: 100 }, (_, index) => ({
            ...fixture.endpoints[0]!, webhookEndpointId: `wh_ep_${index.toString(16).padStart(22, '0')}`,
        }));
        const readStatus = vi.mocked(client.readStatus).mockReset().mockResolvedValue({
            ...fixture, endpoints, nextEndpointCursor: endpoints.at(-1)!.webhookEndpointId,
        });
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const { VirtualizedItemList } = await import('@/components/ui/lists/VirtualizedItemList');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);
        expect(readStatus).toHaveBeenCalledTimes(1);
        expect(screen.findByType(VirtualizedItemList).props.data).toHaveLength(101);
        expect(screen.findAll(node => typeof node.type === 'string'
            && typeof node.props.testID === 'string' && node.props.testID.endsWith('.revoke'))).toHaveLength(4);
        await screen.unmount();
    });

    it('retains the endpoint section while a user operation is pending and releases it after settlement', async () => {
        const client = createClient();
        const operation = createDeferred<unknown>();
        vi.mocked(client.executeAction).mockImplementationOnce(() => operation.promise);
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const { VirtualizedItemList } = await import('@/components/ui/lists/VirtualizedItemList');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);
        const endpointId = 'wh_ep_AAECAwQFBgcICQoLDA0ODw';
        await act(async () => { screen.pressByTestId(`settings.plugins.webhooks.endpoint.${endpointId}.revoke`); });
        await vi.waitFor(() => expect(client.executeAction).toHaveBeenCalled());
        expect(screen.findByType(VirtualizedItemList).props.retainedItemKeys ?? []).toContain(endpointId);
        await act(async () => { operation.resolve({ kind: 'revoked', webhookEndpointId: endpointId, revision: 2 }); });
        await vi.waitFor(() => expect(screen.findByType(VirtualizedItemList).props.retainedItemKeys).not.toContain(endpointId));
        await screen.unmount();
    });

    it('does not present another Account’s retained endpoints while its status request is pending', async () => {
        const client = createClient();
        const pending = createDeferred<Awaited<ReturnType<typeof client.readStatus>>>();
        const { useWebhookAdministrationStatus } = await import('./useWebhookAdministrationStatus');
        function Probe({ accountId }: Readonly<{ accountId: string }>) {
            const observation = useWebhookAdministrationStatus(client, { serverId: 'home', accountId }, true);
            return React.createElement('WebhookStatusProbe', { status: observation.status });
        }
        const screen = await renderScreen(<Probe accountId="account-one" />);
        expect(screen.findByType('WebhookStatusProbe').props.status?.endpoints).toHaveLength(1);
        vi.mocked(client.readStatus).mockImplementationOnce(() => pending.promise);
        await act(async () => { screen.update(<Probe accountId="account-two" />); });
        expect(screen.findByType('WebhookStatusProbe').props.status).toBeNull();
        await screen.unmount();
    });

    it('resumes a partial stale-target delivery move from persisted endpoint status', async () => {
        const client = createClient();
        const fixture = await client.readStatus({ pageSize: 100, deadLetterPageSize: 100 });
        vi.mocked(client.readStatus).mockResolvedValue({
            ...fixture,
            endpoints: [{
                ...fixture.endpoints[0]!,
                pendingTargetTransfer: { eligibleDeliveryCount: 2 },
            }],
        });
        vi.mocked(client.executeAction).mockResolvedValueOnce({
            moved: 2,
            skippedClaimed: 0,
            nextCursor: null,
            done: true,
        });
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);
        const resume = screen.find((node) => (
            node.props?.testID === 'settings.plugins.webhooks.endpoint.wh_ep_AAECAwQFBgcICQoLDA0ODw.movePending'
        ));

        await pressTestInstanceAsync(resume, 'resume prior-target delivery move');

        expect(client.executeAction).toHaveBeenCalledWith('plugin.webhook.delivery.movePending', {
            webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
            endpointRevision: 1,
            targetMaterialization: {
                machineId: 'machine-1',
                materializationId: 'materialization-1',
                pluginId: 'acme.github',
            },
            pageSize: 500,
        });
        expect(client.readStatus).toHaveBeenCalledTimes(3);
    });

    it('offers the delivery move only while its target can take it and keeps the waiting count', async () => {
        const client = createClient();
        const fixture = await client.readStatus({ pageSize: 100, deadLetterPageSize: 100 });
        const waiting = (targetStatus: 'current' | 'unavailable') => ({
            ...fixture,
            endpoints: [{ ...fixture.endpoints[0]!, targetStatus, pendingTargetTransfer: { eligibleDeliveryCount: 2 } }],
        });
        vi.mocked(client.readStatus).mockResolvedValue(waiting('unavailable'));
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);
        const move = () => screen.find((node) => (
            node.props?.testID === 'settings.plugins.webhooks.endpoint.wh_ep_AAECAwQFBgcICQoLDA0ODw.movePending'
        ));
        const subtitle = move().props.subtitle;
        expect(subtitle).toBeTruthy();
        expect(move().props.disabled).toBe(true);

        vi.mocked(client.readStatus).mockResolvedValue(waiting('current'));
        await screen.pressByTestIdAsync('settings.plugins.webhooks.refresh');
        await vi.waitFor(() => expect(move().props.disabled).toBe(false));
        expect(move().props.subtitle).toBe(subtitle);
        await screen.unmount();
    });

    it('configures a missing account-endpoint credential through the canonical present-user action', async () => {
        const client = createClient();
        const fixture = await client.readStatus({ pageSize: 100, deadLetterPageSize: 100 });
        vi.mocked(client.executeAction).mockResolvedValueOnce(
            PluginWebhookEndpointCredentialConfigureResultV1Schema.parse({
                kind: 'configured',
                webhookEndpointId: fixture.endpoints[0]!.webhookEndpointId,
                revision: 2,
                credentialVersionId: 'credential-current',
                oneTimeGeneratedSecret: 'one-time-secret',
            }),
        );
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);
        const configure = screen.find((node) => (
            node.props?.testID === 'settings.plugins.webhooks.endpoint.wh_ep_AAECAwQFBgcICQoLDA0ODw.configureCredential'
        ));

        await pressTestInstanceAsync(configure, 'configure signing credential');

        expect(client.executeAction).toHaveBeenCalledWith('plugin.webhook.endpoint.credential.configure', {
            webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
            expectedRevision: 1,
        });
        const { Modal } = await import('@/modal');
        expect(Modal.alertAsync).toHaveBeenCalledWith(
            'settingsPlugins.webhookAdministration.credentialSecretTitle',
            'settingsPlugins.webhookAdministration.credentialSecretBody(secret=one-time-secret)',
        );
        // The fixture read establishes the endpoint revision; the screen then
        // loads status and refreshes it after the present-user action.
        expect(client.readStatus).toHaveBeenCalledTimes(3);
    });

    it('finishes a credential rotation recovered from persisted non-secret status', async () => {
        const client = createClient();
        const fixture = await client.readStatus({ pageSize: 100, deadLetterPageSize: 100 });
        vi.mocked(client.readStatus).mockResolvedValue({
            ...fixture,
            endpoints: [{
                ...fixture.endpoints[0]!,
                revision: 3,
                credentialRotation: {
                    previousCredentialVersionId: 'credential-previous',
                    previousAcceptUntilMs: 2,
                },
            }],
        });
        vi.mocked(client.executeAction).mockResolvedValueOnce({
            kind: 'retired',
            webhookEndpointId: fixture.endpoints[0]!.webhookEndpointId,
            revision: 4,
        });
        const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
        const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);
        const finish = screen.find((node) => (
            node.props?.testID === 'settings.plugins.webhooks.endpoint.wh_ep_AAECAwQFBgcICQoLDA0ODw.finishRotation'
        ));

        await pressTestInstanceAsync(finish, 'finish recovered credential rotation');

        expect(client.executeAction).toHaveBeenCalledWith('plugin.webhook.endpoint.credential.finishRotation', {
            webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
            expectedRevision: 3,
            expectedPreviousCredentialVersionId: 'credential-previous',
        });
    });
});
