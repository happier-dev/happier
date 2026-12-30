import { randomBytes, randomUUID } from 'node:crypto';
import { createElement } from 'react';
import { encodeAnalyticsViewArtifact } from '@happier-dev/database-protocol/v1';
import { Platform } from 'react-native';
import { expect, it, vi } from 'vitest';
import { ARTIFACT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { WORKFLOW_TRIGGER_LIST_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationDefinitionDetailSchema, AutomationDefinitionDetailsRequestSchema, AutomationDefinitionReconcileRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { parseAutomationObservationOnlyDefinitionV1 } from '@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2';
import { BrokerPermissionEnrollmentV1Schema, computeBrokerPermissionDigestV1, HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { sealBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { deriveBrokerScheduledJobOperationIdV1 } from '@happier-dev/protocol/broker/brokerScheduledJobOperationIdV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openXWingBoxV1WithPortableKem } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import {
    BrokerDataViewDeliveryOperandV1Schema,
    BROKER_DATA_VIEW_DELIVERY_SCHEDULED_READING_ANSWER_KIND_V1, createBrokerDataViewDeliveryOperandContextV1,
} from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { WorkflowRunReadingsRequestV1Schema } from '@happier-dev/protocol/workflows/workflowRunReadingsV1';
import { deriveWorkflowObservationTriggerIdentityV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';

import {
    createE2eeAccountScopedStorageFixture, createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture,
    PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE,
} from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { renderScreen } from '@/dev/testkit';
import { createWorkflowAutomationHttpBoundary, createWorkflowAutomationTriggerDetailFixture } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

it.each(['rearm', 'switch encryption twice'] as const)('opens an old hosted Analytics reading on another device after %s', async transition => {
    await home.reset();
    await loadSyncSingletonForTests();
    const accountId = 'check-reading-account';
    const homeId = `srv_${'e'.repeat(32)}`;
    const serverUrl = 'https://check-readings.test';
    const seed = new Uint8Array(32).fill(83);
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(seed, 'base64url') };
    const serverId = await home.addHome({ name: 'Check Home', serverUrl, accountId, serverIdentityId: homeId, currentAccount: true });
    const features = createRootLayoutFeaturesResponse();
    tryWriteServerEnabledBitInPlace(features, 'workflows', true);
    tryWriteServerEnabledBitInPlace(features, 'automations', true);
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    await home.setActionPolicy(serverId, [ARTIFACT_GET_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
        WORKFLOW_TRIGGER_LIST_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID], 'ui', 'allowed');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    home.answer(serverId, 'GET /v1/account/encryption', { body: { mode: 'e2ee', updatedAt: 1 } });
    home.answer(serverId, '/v1/account/encryption/currentness', { body: createLegacyAccountEncryptionCurrentnessFixture({ secret: seed }) });
    const connect = (nextCredentials = credentials) => restoreServerAccountForTest({
        serverUrl, serverIdentityId: homeId, accountId, credentials: nextCredentials, request: home.request,
    });
    let connection = await connect();
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    try {
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { bindUiBrokerAccount } = await import('@/sync/ops/connectedAccounts/connectedAccountBroker');
        const { prepareHostedDataViewBrokerDelivery, readHostedDataViewBrokerReview } = await import('./hostedDataViewDeliveryBroker');
        const signal = new AbortController().signal;
        const captureLifetime = () => {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected the installed Account scope');
            return lifetime;
        };
        const captureAccount = () => captureLazyActionAccountContext(serverId, signal, undefined, captureLifetime().scope);
        const account = await captureAccount();
        const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(71));
        const pin = { v: 1, brokerId: 'schedule-broker', homeId, homeOrigin: serverUrl,
            callbackUrl: 'https://broker.test/v1/broker/oauth/callback', appCallbackUrl: 'https://app.test/oauth/connected-account/callback',
            wrappingKey: { keyId: 'schedule-key', publicKey: encodeBase64(recipient.publicKey, 'base64url') }, proofLifetimeMs: 30_000 } as const;
        const appConfig = await import('@/sync/runtime/appConfig');
        vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ ...appConfig.loadAppConfig(), happierCloudBrokerPin: pin });
        const custody = bindUiBrokerAccount(account, signal);
        if (custody.kind !== 'bound') throw new Error('Expected the installed Broker pin');
        const { broker } = custody;
        const identity = deriveWorkflowObservationTriggerIdentityV1(accountId, randomUUID());
        const address = { ...identity, triggerId: AutomationTriggerIdSchema.parse(identity.triggerId),
            artifactId: randomUUID(), target: { dataViewId: randomUUID(), revision: 1 } };
        const environmentId = randomUUID();
        const projectId = randomUUID();
        const view = encodeAnalyticsViewArtifact({ title: 'Audience', source: { kind: 'product-analytics',
            query: { operation: 'trend', input: { serverId, environmentId, since: 0, until: 60_000, bucketMs: 60_000 } } },
            presentation: { kind: 'chart', measure: 'uniqueActors' } });
        const dataKey = getRandomBytes(32);
        const codec = new ArtifactEncryption(dataKey);
        home.artifacts(serverId).replaceStoredRow({ id: address.artifactId, kind: 'other', ownerAccountId: accountId, access: 'owner',
            encryptionMode: 'e2ee', publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            header: await codec.encryptHeader(view.header), body: await codec.encryptBody({ body: view.body }),
            dataEncryptionKey: encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'artifact', dataKey,
                contentRoot: deriveAccountContentRootV2(seed), randomBytes: getRandomBytes })),
        });
        home.answer(serverId, `GET /v1/deployments/environments/${environmentId}`, { body: { ok: true, targetLinks: [],
            environment: createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId: homeId, projectSourceId: projectId,
                owner: { kind: 'account', accountId } }),
        } });
        const request = {
            ...address, name: 'A private activity check', entries: [],
            source: { kind: 'analytics_view', projectId, environmentId, definition: {
                operation: 'trend', measure: 'uniqueActors', input: { serverId: homeId, environmentId, since: 0, until: 60_000, bucketMs: 60_000 },
            } },
            delivery: { kind: 'alert', condition: { kind: 'threshold', seasonality: 'none', direction: 'above', threshold: 10,
                cooldownMs: 900_000, series: { kind: 'result', producer: { blockId: 'data-view', scope: { kind: 'current' } }, path: [] } } },
            schedule: { kind: 'interval', everyMs: 900_000, scheduleExpr: null, timezone: null }, startsAt: Date.now() + 900_000,
        } satisfies Omit<Parameters<typeof prepareHostedDataViewBrokerDelivery>[1], 'triggerRevision'>;
        const first = await prepareHostedDataViewBrokerDelivery(broker, { ...request, triggerRevision: 7 });
        const before = await readHostedDataViewBrokerReview(broker, first.brokerDelivery, first.brokerDeliveryReview, address);
        expect(before.stop.permission).toEqual(first.brokerDelivery.permission);
        expect(JSON.parse(first.brokerDeliveryReview)).toMatchObject({ t: 'encrypted' });
        const firstPermissionId = first.brokerDelivery.permission.permissionId;
        const { sealedOperand } = first.brokerDelivery.input;
        const operandBytes = await openXWingBoxV1WithPortableKem({
            envelope: decodeBase64(sealedOperand.ciphertext, 'base64url'), recipient, purpose: 'private-deployment-broker',
            context: createBrokerDataViewDeliveryOperandContextV1(firstPermissionId, sealedOperand.keyId),
        });
        if (!operandBytes) throw new Error('Expected Broker to open the granted operand');
        const operand = BrokerDataViewDeliveryOperandV1Schema.parse(JSON.parse(new TextDecoder().decode(operandBytes)));
        if (!operand.answerKey) throw new Error('Expected the granted answer key');
        const operationId = deriveBrokerScheduledJobOperationIdV1({
            accountId, homeId, brokerId: pin.brokerId, permissionId: firstPermissionId, triggerId: address.triggerId,
            triggerRevision: 7, actionId: HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1, scheduledFor: request.startsAt,
        });
        const answerKind = BROKER_DATA_VIEW_DELIVERY_SCHEDULED_READING_ANSWER_KIND_V1;
        const reading = { at: request.startsAt, outcome: 'crossed', value: 42, limits: [10] };
        const sealedAnswer = sealBrokerAnswerV1(decodeBase64(operand.answerKey, 'base64url'), operationId, answerKind, { reading }, randomBytes);
        let observation = parseAutomationObservationOnlyDefinitionV1(JSON.stringify({
            kind: 'observationOnly', templateVersion: 1, brokerDelivery: first.brokerDelivery,
            brokerDeliveryReview: first.brokerDeliveryReview,
        }));
        if (!observation) throw new Error('Expected the saved observation-only template');
        const runId = randomUUID();
        const { createUiWorkflowAction } = await import('@/sync/ops/actions/workflowActionDeps');
        const automations = createWorkflowAutomationHttpBoundary();
        const path = `/v3/automations/${address.automationId}`;
        function retainObservation(viewState: 'current' | 'changed', enabled: boolean) {
            if (!observation?.brokerDelivery || !observation.brokerDeliveryReview) throw new Error('Expected the retained schedule review');
            const row = AutomationDefinitionDetailSchema.parse({
                id: address.automationId, name: 'Activity check', description: null, enabled, targetType: null, existingSessionId: null,
                templateVersion: observation.templateVersion, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
                hostedDataViewArtifactId: address.artifactId, observationOnly: observation,
                hostedDataViewDeliveryReview: viewState === 'changed' ? { kind: 'view_changed' }
                    : { kind: 'broker_delivery', target: address.target, brokerDelivery: observation.brokerDelivery,
                        brokerDeliveryReview: observation.brokerDeliveryReview },
                triggers: [{ ...createWorkflowAutomationTriggerDetailFixture(address.automationId, {
                    triggerId: address.triggerId, trigger: { kind: 'schedule', enabled, schedule: request.schedule },
                }, 7), nextRunAt: request.startsAt }],
            });
            automations.rows.set(address.automationId, row);
        }
        home.answer(serverId, `GET ${path}`, { select: () => ({ body: automations.rows.get(address.automationId) }) });
        home.answer(serverId, `PUT ${path}`, { select: async (raw, { url, init }) => {
            const input = AutomationDefinitionReconcileRequestSchema.parse(raw);
            const response = await automations.handle(new URL(url), init);
            if (!response?.ok || !input.observationOnly) throw new Error('Expected the Home to keep the rearmed schedule');
            const row = AutomationDefinitionDetailSchema.parse(await response.json());
            observation = { ...input.observationOnly, templateVersion: row.templateVersion };
            const saved = AutomationDefinitionDetailSchema.parse({
                ...row, observationOnly: observation, hostedDataViewArtifactId: address.artifactId,
                hostedDataViewDeliveryReview: { kind: 'broker_delivery', target: address.target,
                    brokerDelivery: observation.brokerDelivery, brokerDeliveryReview: observation.brokerDeliveryReview },
            });
            automations.rows.set(saved.id, saved);
            return { body: saved };
        } });
        home.answer(serverId, 'POST /v3/automations/query', { select: async (raw, { url, init }) => {
            if (typeof raw === 'object' && raw !== null && 'proposedSchedule' in raw) {
                return { body: { status: 'ready', nextRunAt: request.startsAt } };
            }
            if (typeof raw === 'object' && raw !== null && 'details' in raw && raw.details === true) {
                const query = AutomationDefinitionDetailsRequestSchema.parse(raw);
                const row = automations.rows.get(address.automationId);
                return { body: { automations: row && query.automationIds?.includes(row.id) ? [row] : [], nextCursor: null } };
            }
            const response = await automations.handle(new URL(url), init);
            if (!response?.ok) throw new Error('Expected the Home to list the saved schedule');
            return { body: await response.json() };
        } });
        let attemptedWithdrawal = false;
        home.answer(serverId, `POST ${HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1}`, { select: () => {
            attemptedWithdrawal = true;
            return { status: 503, body: { error: 'unavailable' } };
        } });
        home.answer(serverId, `POST ${HOME_BROKER_PERMISSIONS_PATH_V1}`, { select: raw => {
            const { permission } = BrokerPermissionEnrollmentV1Schema.parse(raw);
            return { body: { ok: true, permissionId: permission.permissionId, permissionDigest: computeBrokerPermissionDigestV1(permission) } };
        } });
        async function rearm(enable: boolean) {
            retainObservation('current', !enable);
            const { newHostedDataViewAutomationDraft, readHostedDataViewScheduleEdit, renewHostedDataViewAutomation } =
                await import('./hostedDataViewAutomation');
            const operation = { accountLifetime: captureLifetime(), signal };
            const saved = await readHostedDataViewScheduleEdit(address, operation);
            expect(saved.kind).toBe(enable ? 'rearm_required' : 'ready');
            const draft = newHostedDataViewAutomationDraft(address.artifactId, request.delivery);
            const { ModalProvider } = await import('@/modal');
            const screen = await renderScreen(createElement(ModalProvider));
            try {
                const renewed = renewHostedDataViewAutomation(address, draft, operation, enable, {
                    expectedRevision: saved.revision, schedule: request.schedule, name: 'Updated activity check',
                });
                void renewed.catch(() => {});
                await vi.waitFor(() => expect(screen.findByTestId('hosted-terms-accept')).not.toBeNull());
                await screen.pressByTestIdAsync('hosted-terms-accept');
                await screen.pressByTestIdAsync('hosted-terms-continue');
                await expect(renewed).resolves.toEqual(enable ? { saved: true, brokerPermissionWithdrawal: 'not_withdrawn' } : true);
            } finally { await screen.unmount(); }
            expect(attemptedWithdrawal).toBe(!enable);
            if (!observation?.brokerDelivery || !observation.brokerDeliveryReview) throw new Error('Expected a new Broker grant');
            const binding = bindUiBrokerAccount(await captureAccount(), signal);
            if (binding.kind !== 'bound') throw new Error('Expected the rearmed Broker pin');
            const next = await readHostedDataViewBrokerReview(binding.broker, observation.brokerDelivery, observation.brokerDeliveryReview, address);
            expect(next.readingGrants?.[firstPermissionId]).toEqual(before.readingGrants?.[firstPermissionId]);
            const nextKey = next.readingGrants?.[next.stop.permission.permissionId];
            expect(nextKey).toMatchObject({ answerKey: expect.stringMatching(/^[\w-]{43}$/), homeId, brokerId: pin.brokerId, triggerRevision: 8 });
            expect(nextKey?.answerKey).not.toBe(before.readingGrants?.[firstPermissionId]?.answerKey);
        }
        const openedReading = async () => {
            retainObservation('changed', false);
            home.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { select: raw => {
                const query = WorkflowRunReadingsRequestV1Schema.parse(raw);
                const entries = [{
                    runId, automationId: address.automationId, reading: { at: request.startsAt - 10_000, outcome: 'good' },
                    sealedReading: { kind: 'scheduled', permissionId: firstPermissionId, plannedAt: request.startsAt, sealedAnswer },
                }];
                return { body: { readingsByTriggerId: query.triggerIds.includes(address.triggerId) ? { [address.triggerId]: entries } : {} } };
            } });
            return createUiWorkflowAction({ account: await captureAccount() }).readCheckHistoryPage(address.triggerId, undefined, signal);
        };
        if (transition === 'rearm') {
            await rearm(false);
            await connection.dispose();
            connection = await connect();
        } else {
            const { convertAccountEncryptionMigrationTemplate } = await import('@/sync/ops/account/buildAccountEncryptionMigrationAutomations');
            const encryptedStorage = createE2eeAccountScopedStorageFixture(credentials);
            const plainAuthority = await broker.authority();
            const toPlain = await convertAccountEncryptionMigrationTemplate({
                id: address.automationId, templateCiphertext: JSON.stringify(observation), toMode: 'plain',
                brokerReviewMigration: { source: encryptedStorage, plainAuthority },
            });
            observation = parseAutomationObservationOnlyDefinitionV1(toPlain);
            expect(JSON.parse(observation?.brokerDeliveryReview ?? '')).toMatchObject({ t: 'plain' });

            const { plainInstalledBrokerSignerKey } = await import('@/sync/ops/actions/plainInstalledBrokerSigner');
            const { removeDeviceLocalStorageString } = await import('@/auth/storage/deviceLocalStorage');
            await removeDeviceLocalStorageString(await plainInstalledBrokerSignerKey(homeId, accountId));
            await connection.dispose();
            home.answer(serverId, 'GET /v1/account/encryption', { body: { mode: 'plain', updatedAt: 2 } });
            home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture({ version: 2, updatedAt: 2 }) });
            // The second device has the same Account but neither its old recovery material nor the first device's plain signer.
            connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeId, accountId,
                credentials: { token: credentials.token }, request: home.request });
            const plainBinding = bindUiBrokerAccount(await captureAccount(), signal, pin);
            if (plainBinding.kind !== 'bound') throw new Error('Expected the second device Broker pin');
            await expect(openedReading()).resolves.toEqual({ readings: [{ runId, ...reading }] });
            const toEncrypted = await convertAccountEncryptionMigrationTemplate({
                id: address.automationId, templateCiphertext: JSON.stringify(observation), toMode: 'e2ee',
                target: encryptedStorage, brokerReviewMigration: { source: PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE, plainAuthority: await plainBinding.broker.authority() },
            });
            observation = parseAutomationObservationOnlyDefinitionV1(toEncrypted);
            await connection.dispose();
            home.answer(serverId, 'GET /v1/account/encryption', { body: { mode: 'e2ee', updatedAt: 1 } });
            home.answer(serverId, '/v1/account/encryption/currentness', { body: createLegacyAccountEncryptionCurrentnessFixture({ secret: seed }) });
            connection = await connect();
            await expect(openedReading()).resolves.toEqual({ readings: [{ runId, ...reading }] });

        }
        await expect(openedReading()).resolves.toEqual({ readings: [{ runId, ...reading }] });
    } finally {
        vi.restoreAllMocks();
        Object.defineProperty(Platform, 'OS', os);
        await connection.dispose();
        await home.reset();
    }
});
