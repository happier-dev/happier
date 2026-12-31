import { randomBytes, randomUUID } from 'node:crypto';
import { createElement } from 'react';
import { encodeAnalyticsViewArtifact } from '@happier-dev/database-protocol/v1';
import { Platform } from 'react-native';
import { expect, it, vi } from 'vitest';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { ARTIFACT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { WORKFLOW_TRIGGER_LIST_ACTION_ID, WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationDefinitionDetailSchema, AutomationDefinitionDetailsRequestSchema, AutomationDefinitionReconcileRequestSchema, AutomationRunNowBodyV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { parseAutomationObservationOnlyDefinitionV1 } from '@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2';
import { BROKER_DATA_VIEW_DELIVERY_SCHEDULE_PRESS_ANSWER_KIND_V1, BrokerPermissionEnrollmentV1Schema, computeBrokerPermissionDigestV1, HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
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
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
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

it.each(['rearm', 'switch encryption twice', 'a key history read fails'] as const)('opens an old hosted Analytics reading on another device after %s', async transition => {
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
    home.answer(serverId, '/v1/account/encryption/currentness', { body: { ...createLegacyAccountEncryptionCurrentnessFixture({ secret: seed }),
        ...(transition === 'a key history read fails' ? { accountScopedWriteV2At: 1 } : {}),
    } });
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
        const { brokerId, permission } = first.brokerDelivery;
        let observation = parseAutomationObservationOnlyDefinitionV1(JSON.stringify({
            kind: 'observationOnly', templateVersion: 1,
            brokerDelivery: transition === 'switch encryption twice' ? { brokerId, permission } : first.brokerDelivery,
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
                const rows = [...automations.rows.values()].filter(row => query.automationIds?.includes(row.id));
                return { body: { automations: rows, nextCursor: null } };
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
        const oldPublicReading = { at: request.startsAt - 10_000, outcome: 'good' };
        const oldEntry = {
            runId, automationId: address.automationId, reading: oldPublicReading,
            sealedReading: { kind: 'scheduled', permissionId: firstPermissionId, plannedAt: request.startsAt, sealedAnswer },
        };
        const openedReading = async () => {
            retainObservation('changed', false);
            home.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { select: raw => {
                const query = WorkflowRunReadingsRequestV1Schema.parse(raw);
                return { body: { readingsByTriggerId: query.triggerIds.includes(address.triggerId) ? { [address.triggerId]: [oldEntry] } : {} } };
            } });
            return createUiWorkflowAction({ account: await captureAccount() }).readCheckHistoryPage(address.triggerId, undefined, signal);
        };
        if (transition === 'rearm') {
            await rearm(false);
            await connection.dispose();
            connection = await connect();
        } else if (transition === 'a key history read fails') {
            await connection.dispose();
            const nextSeed = new Uint8Array(32).fill(84);
            const rotated = await createRotatedRecoveryAccountFixture({ homeId, accountId, previousSecret: seed, currentSecret: nextSeed });
            home.answer(serverId, '/v1/account/encryption/currentness', { body: { ...rotated.currentness, version: 2, updatedAt: 2, accountScopedWriteV2At: 1 } });
            let hasHistory = false;
            home.answer(serverId, `POST ${ACCOUNT_RECOVERY_HISTORY_PATH_V1}`, { select: () => hasHistory
                ? { body: rotated.historyResponse }
                : { status: 503, body: { error: 'unavailable' } } });
            connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeId, accountId, request: home.request,
                credentials: { token: credentials.token, secret: encodeBase64(nextSeed, 'base64url'),
                    recoveryLocator: rotated.recoveryLocator, legacyContentKey: rotated.legacyContentKey } });
            const rotatedAccount = await captureAccount();
            const rotatedBinding = bindUiBrokerAccount(rotatedAccount, signal, pin);
            if (rotatedBinding.kind !== 'bound') throw new Error('Expected the rotated Account’s Broker pin');
            const second = deriveWorkflowObservationTriggerIdentityV1(accountId, randomUUID());
            const nextAddress = { ...address, ...second, triggerId: AutomationTriggerIdSchema.parse(second.triggerId) };
            const next = await prepareHostedDataViewBrokerDelivery(rotatedBinding.broker, { ...request, ...nextAddress, triggerRevision: 7 });
            const nextPermissionId = next.brokerDelivery.permission.permissionId;
            const nextReview = await readHostedDataViewBrokerReview(rotatedBinding.broker, next.brokerDelivery, next.brokerDeliveryReview, nextAddress);
            const nextKey = nextReview.readingGrants?.[nextPermissionId]?.answerKey;
            if (!nextKey) throw new Error('Expected a key for the current review');
            retainObservation('changed', false);
            const oldRow = automations.rows.get(address.automationId);
            const nextRow = AutomationDefinitionDetailSchema.parse({ ...oldRow, id: nextAddress.automationId,
                observationOnly: { ...observation, brokerDelivery: next.brokerDelivery, brokerDeliveryReview: next.brokerDeliveryReview },
                triggers: [createWorkflowAutomationTriggerDetailFixture(nextAddress.automationId, {
                    triggerId: nextAddress.triggerId, trigger: { kind: 'schedule', enabled: false, schedule: request.schedule },
                }, 7)],
            });
            automations.rows.set(nextRow.id, nextRow);
            const currentReading = { ...reading, value: 50 };
            const nextOperation = deriveBrokerScheduledJobOperationIdV1({
                accountId, homeId, brokerId: pin.brokerId, permissionId: nextPermissionId, triggerId: nextAddress.triggerId,
                triggerRevision: 7, actionId: HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1, scheduledFor: request.startsAt,
            });
            const nextRunId = randomUUID();
            home.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { select: () => ({ body: { readingsByTriggerId: {
                [address.triggerId]: [oldEntry],
                [nextAddress.triggerId]: [{ runId: nextRunId, automationId: nextAddress.automationId, reading: oldPublicReading,
                    sealedReading: { kind: 'scheduled', permissionId: nextPermissionId, plannedAt: request.startsAt,
                        sealedAnswer: sealBrokerAnswerV1(decodeBase64(nextKey, 'base64url'), nextOperation, answerKind, { reading: currentReading }, randomBytes) } }],
            } } }) });
            const history = await createUiWorkflowAction({ account: rotatedAccount }).readCheckHistory([address.triggerId, nextAddress.triggerId], signal);
            expect(history.get(address.triggerId)).toEqual([{ runId, ...oldPublicReading }]);
            expect(history.get(nextAddress.triggerId)).toEqual([{ runId: nextRunId, ...currentReading }]);
            hasHistory = true;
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

it.each(['plain', 'e2ee'] as const)('signs Check now for the saved %s Account grant and actual requester', async mode => {
    await home.reset();
    await loadSyncSingletonForTests();
    const accountId = `check-press-${mode}`;
    const homeId = `srv_${'e'.repeat(32)}`;
    const serverUrl = 'https://check-press.test';
    const seed = new Uint8Array(32).fill(83);
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
        ...(mode === 'e2ee' ? { secret: encodeBase64(seed, 'base64url') } : {}) };
    const serverId = await home.addHome({ name: 'Check Home', serverUrl, accountId, serverIdentityId: homeId, currentAccount: true });
    const features = createRootLayoutFeaturesResponse();
    tryWriteServerEnabledBitInPlace(features, 'workflows', true);
    tryWriteServerEnabledBitInPlace(features, 'automations', true);
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    await home.setActionPolicy(serverId, [WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID], 'ui', 'allowed');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    home.answer(serverId, 'GET /v1/account/encryption', { body: { mode, updatedAt: 1 } });
    home.answer(serverId, '/v1/account/encryption/currentness', { body: mode === 'e2ee'
        ? createLegacyAccountEncryptionCurrentnessFixture({ secret: seed })
        : createPlainAccountEncryptionCurrentnessFixture() });
    const connect = () => restoreServerAccountForTest({ serverUrl, serverIdentityId: homeId, accountId, credentials, request: home.request });
    let connection = await connect();
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    try {
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { bindUiBrokerAccount } = await import('@/sync/ops/connectedAccounts/connectedAccountBroker');
        const { prepareHostedCheckPress, prepareHostedDataViewBrokerDelivery } = await import('./hostedDataViewDeliveryBroker');
        const { createBrokerPressSigningInputV1, verifyBrokerOwnerSignatureV1 } = await import('@happier-dev/protocol/broker/brokerJobV1');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the installed Account scope');
        const signal = new AbortController().signal;
        const account = await captureLazyActionAccountContext(serverId, signal, undefined, lifetime.scope);
        const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(71));
        const pin = { v: 1, brokerId: 'schedule-broker', homeId, homeOrigin: serverUrl,
            callbackUrl: 'https://broker.test/v1/broker/oauth/callback', appCallbackUrl: 'https://app.test/oauth/connected-account/callback',
            wrappingKey: { keyId: 'schedule-key', publicKey: encodeBase64(recipient.publicKey, 'base64url') }, proofLifetimeMs: 30_000 } as const;
        const appConfig = await import('@/sync/runtime/appConfig');
        vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ ...appConfig.loadAppConfig(), happierCloudBrokerPin: pin });
        const binding = bindUiBrokerAccount(account, signal);
        if (binding.kind !== 'bound') throw new Error('Expected the installed Broker pin');

        const { checkMonitoringMetricNow, readHostedCheckNowSigner } = await import('@/components/workflows/checks/monitoringCheckNow');
        await expect(readHostedCheckNowSigner(lifetime, signal)).resolves.toEqual(mode === 'plain'
            ? { kind: 'unavailable', errorCode: 'broker_signer_unavailable' } : { kind: 'available' });

        const { automationId, triggerId } = deriveWorkflowObservationTriggerIdentityV1(accountId, randomUUID());
        const address = { automationId, triggerId: AutomationTriggerIdSchema.parse(triggerId), artifactId: randomUUID(),
            target: { dataViewId: randomUUID(), revision: 1 } };
        const startsAt = Date.now() + 900_000;
        const environmentId = randomUUID();
        const schedule = { kind: 'interval', everyMs: 900_000, scheduleExpr: null, timezone: null } as const;
        const saved = await prepareHostedDataViewBrokerDelivery(binding.broker, {
            ...address, name: 'A private activity check', entries: [], startsAt, triggerRevision: 7, schedule,
            source: { kind: 'analytics_view', projectId: randomUUID(), environmentId, definition: {
                operation: 'trend', measure: 'uniqueActors', input: { serverId: homeId, environmentId, since: 0, until: 60_000, bucketMs: 60_000 },
            } },
            delivery: { kind: 'alert', condition: { kind: 'threshold', seasonality: 'none', direction: 'above', threshold: 10,
                cooldownMs: 900_000, series: { kind: 'result', producer: { blockId: 'data-view', scope: { kind: 'current' } }, path: [] } } },
        });
        await expect(readHostedCheckNowSigner(lifetime, signal)).resolves.toEqual({ kind: 'available' });
        const { brokerDelivery, brokerDeliveryReview } = saved;
        const row = AutomationDefinitionDetailSchema.parse({
            id: automationId, name: 'Activity check', description: null, enabled: true, targetType: null, existingSessionId: null,
            templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
            hostedDataViewArtifactId: address.artifactId,
            observationOnly: { kind: 'observationOnly', templateVersion: 1, brokerDelivery, brokerDeliveryReview },
            hostedDataViewDeliveryReview: { kind: 'broker_delivery', target: address.target, brokerDelivery, brokerDeliveryReview },
            triggers: [{ ...createWorkflowAutomationTriggerDetailFixture(automationId, {
                triggerId: address.triggerId, trigger: { kind: 'schedule', enabled: true, schedule },
            }, 7), nextRunAt: startsAt }],
        });
        const requester = { accountId, sessionId: mode === 'e2ee' ? randomUUID() : null };
        const request = { row, triggerId: address.triggerId, idempotencyKey: randomUUID(), requester };
        const job = await prepareHostedCheckPress(binding.broker, request);
        expect(job).toEqual({ press: { request: expect.objectContaining({ requester, entries: [],
            actionId: HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1, schedulePermission: brokerDelivery.permission }), signature: expect.any(String) },
            input: brokerDelivery.input });
        const signer = saved.enrollment.permission.privateAnalytics?.signingPublicKey;
        if (!signer) throw new Error('Expected a private Analytics grant signer');
        expect(await verifyBrokerOwnerSignatureV1(signer, job.press.signature, createBrokerPressSigningInputV1(job.press.request))).toBe(true);
        await expect(prepareHostedCheckPress(binding.broker, request)).resolves.toMatchObject({ press: { request: {
            operationId: job.press.request.operationId,
        } } });
        await expect(prepareHostedCheckPress(binding.broker, { ...request, requester: { ...requester, accountId: 'other-account' } }))
            .rejects.toMatchObject({ rawCode: 'target_unavailable' });
        await expect(prepareHostedCheckPress(binding.broker, { ...request, triggerId: AutomationTriggerIdSchema.parse(deriveWorkflowObservationTriggerIdentityV1(accountId, randomUUID()).triggerId) }))
            .rejects.toMatchObject({ rawCode: 'data_view_rearm_required' });
        const retired = AutomationDefinitionDetailSchema.parse({
            ...row, enabled: false,
            observationOnly: { ...row.observationOnly, brokerDelivery: { brokerId: brokerDelivery.brokerId, permission: brokerDelivery.permission } },
        });
        // Even a readable cached review cannot provide the missing execution input.
        await expect(prepareHostedCheckPress(binding.broker, { ...request, row: retired }))
            .rejects.toMatchObject({ rawCode: 'data_view_rearm_required' });

        home.answer(serverId, `GET /v3/automations/${automationId}`, { body: row });
        const runId = randomUUID();
        const finishedAt = Date.now();
        const run = { id: runId, automationId, revision: 1, triggerId: null, triggerRetired: false,
            state: 'succeeded' as const, cause: { kind: 'manual' as const, invokedAt: finishedAt },
            dueAt: finishedAt, claimedAt: null, startedAt: finishedAt, finishedAt, claimedByMachineId: null,
            leaseExpiresAt: null, attempt: 1, errorCode: null, producedSessionId: null,
            executionDispatchState: null, executionAttempt: 1, replyHandoffState: 'none' as const,
            replyHandoffAttempt: 0, replyHandoffDueAt: null, createdAt: finishedAt, updatedAt: finishedAt };
        const submissions: { body: unknown; authority: string | null }[] = [];
        const reading = { at: finishedAt, outcome: 'crossed', value: 42, limits: [10] };
        let persistedReading: unknown;
        let refusal: string | undefined;
        const { sealedOperand } = brokerDelivery.input;
        const clearOperand = await openXWingBoxV1WithPortableKem({
            envelope: decodeBase64(sealedOperand.ciphertext, 'base64url'), recipient, purpose: 'private-deployment-broker',
            context: createBrokerDataViewDeliveryOperandContextV1(brokerDelivery.permission.permissionId, sealedOperand.keyId),
        });
        if (!clearOperand) throw new Error('Expected the Broker to open the saved operand');
        const { answerKey } = BrokerDataViewDeliveryOperandV1Schema.parse(JSON.parse(new TextDecoder().decode(clearOperand)));
        expect(typeof answerKey).toBe(mode === 'e2ee' ? 'string' : 'undefined');
        home.answer(serverId, `POST /v3/automations/${automationId}/run-now`, { select: (body, { init }) => {
            submissions.push({ body, authority: new Headers(init?.headers).get('x-happier-authority-ceiling') });
            const { hostedCheckPress } = AutomationRunNowBodyV1Schema.parse(body);
            if (!hostedCheckPress) return { status: 409, body: { error: 'check_now_unsupported' } };
            if (refusal) return { status: 409, body: { error: refusal } };
            const { operationId, schedulePermission } = hostedCheckPress.press.request;
            persistedReading = answerKey ? {
                runId, automationId, reading: { at: finishedAt, outcome: 'good' },
                sealedReading: { kind: 'manual', permissionId: schedulePermission.permissionId, operationId,
                    sealedAnswer: sealBrokerAnswerV1(decodeBase64(answerKey, 'base64url'), operationId,
                        BROKER_DATA_VIEW_DELIVERY_SCHEDULE_PRESS_ANSWER_KIND_V1, { reading }, randomBytes) },
            } : { runId, reading };
            return { body: { run } };
        } });
        let result: unknown;
        if (requester.sessionId === null) {
            result = await checkMonitoringMetricNow(address, lifetime, signal);
        } else {
            const { createUiWorkflowAction } = await import('@/sync/ops/actions/workflowActionDeps');
            // Approval replay supplies this host-only context before the App starts the ordinary Account effect.
            const execute = createUiWorkflowAction({ account });
            const args = { actionId: WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID,
                input: { automationId, checkTriggerId: address.triggerId, idempotencyKey: request.idempotencyKey },
                context: { surface: 'ui' as const, authority: 'present_user' as const, serverId, runtimeAccountId: accountId,
                    approvedActionReplay: { hostedCheckNow: true as const, origin: {
                        surface: 'agent' as const, authority: 'account_automation' as const, accountId,
                        caller: { kind: 'session' as const,
                            sessionId: requester.sessionId, starterDepth: 0, turnDepth: 0 },
                    } },
                },
                signal,
            };
            result = await execute(args);
        }
        expect(submissions).toHaveLength(1);
        expect(submissions[0]?.authority).toBeNull();
        const posted = AutomationRunNowBodyV1Schema.parse(submissions[0]?.body);
        expect(posted).toEqual({ checkTriggerId: address.triggerId, hostedCheckPress: {
            input: brokerDelivery.input,
            press: { request: expect.objectContaining({ requester, entries: [], schedulePermission: brokerDelivery.permission }), signature: expect.any(String) },
        } });
        if (!posted.hostedCheckPress) throw new Error('Expected the signed press in the Account HTTP request');
        const { press } = posted.hostedCheckPress;
        expect(await verifyBrokerOwnerSignatureV1(signer, press.signature, createBrokerPressSigningInputV1(press.request))).toBe(true);
        if (requester.sessionId) {
            expect(press.request.operationId).toBe(job.press.request.operationId);
            expect(result).toEqual({ run });
        } else {
            expect(result).toEqual({ kind: 'accepted', run: { id: runId, state: 'succeeded', errorCode: null, finishedAt } });
            refusal = 'broker_credential_withdrawn';
            await expect(checkMonitoringMetricNow(address, lifetime, signal)).resolves.toMatchObject({
                kind: 'refused', error: { rawCode: refusal, failureCause: { errorCode: refusal, httpStatus: 409 } },
            });
            refusal = 'check_now_paused';
            await expect(checkMonitoringMetricNow(address, lifetime, signal)).resolves.toMatchObject({
                kind: 'refused', error: { rawCode: refusal, actionFailure: { effectAttempted: false } },
            });
            refusal = 'broker_operation_outcome_uncertain';
            const uncertain = await checkMonitoringMetricNow(address, lifetime, signal);
            expect(uncertain).toMatchObject({ kind: 'refused', error: { rawCode: refusal } });
            if (uncertain.kind !== 'refused') throw new Error('Expected the Broker’s uncertain outcome');
            expect(uncertain.error.actionFailure?.effectAttempted).toBeUndefined();
        }

        home.answer(serverId, 'POST /v3/automations/query', { select: raw => {
            const query = AutomationDefinitionDetailsRequestSchema.parse(raw);
            return { body: { automations: query.automationIds?.includes(automationId) ? [row] : [], nextCursor: null } };
        } });
        home.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { select: raw => {
            const query = WorkflowRunReadingsRequestV1Schema.parse(raw);
            return { body: { readingsByTriggerId: query.triggerIds.includes(address.triggerId) ? { [address.triggerId]: [persistedReading] } : {} } };
        } });
        account.dispose();
        await connection.dispose();
        connection = await connect();
        const reopenedScope = captureActiveServerAccountScopeLifetime()?.scope;
        if (!reopenedScope) throw new Error('Expected the Account on another device');
        const secondAccount = await captureLazyActionAccountContext(serverId, signal, undefined, reopenedScope);
        try {
            const { createUiWorkflowAction } = await import('@/sync/ops/actions/workflowActionDeps');
            await expect(createUiWorkflowAction({ account: secondAccount }).readCheckHistoryPage(address.triggerId, undefined, signal))
                .resolves.toEqual({ readings: [{ runId, ...reading }] });
        } finally {
            secondAccount.dispose();
        }
    } finally {
        vi.restoreAllMocks();
        Object.defineProperty(Platform, 'OS', os);
        await connection.dispose();
        await home.reset();
    }
});
