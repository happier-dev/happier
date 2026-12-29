import { randomUUID } from 'node:crypto';
import { Platform } from 'react-native';
import { expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { AutomationDefinitionCreateRequestSchema, AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import {
    PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1,
    PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1,
    PrivateBrokerDataViewEnrollmentPackageV1Schema,
    SignedPrivateBrokerDataViewArmV1Schema,
} from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';

import { createBrokerTestDatabase } from '../../../../../server/sources/app/deployments/privateBroker/privateBroker.testFixture';
import { createPrivateDeploymentBroker, registerPrivateBrokerCredential } from '../../../../../server/sources/app/deployments/privateBroker/privateDeploymentBroker';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const home = createHomeGovernanceHarness();
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();

it('keeps a stale schedule editable and retries only the committed schedule at the real Broker', async () => {
    const accountId = 'installed-account';
    const homeId = `srv_${'d'.repeat(32)}`;
    const serverUrl = 'https://data-view-authoring.test';
    const artifactId = randomUUID();
    const environmentId = 'analytics-prod';
    const projectId = 'project-source';
    const schedule = { kind: 'interval', everyMs: 900_000, scheduleExpr: null, timezone: null } as const;
    await home.reset();
    await loadSyncSingletonForTests();
    const serverId = await home.addHome({ name: 'Data View Home', serverUrl, accountId, serverIdentityId: homeId, currentAccount: true });
    const features = createRootLayoutFeaturesResponse();
    tryWriteServerEnabledBitInPlace(features, 'workflows', true);
    tryWriteServerEnabledBitInPlace(features, 'automations', true);
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    home.answer(serverId, 'GET /v1/account/encryption', { body: { mode: 'plain', updatedAt: 0 } });
    home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    await home.setActionPolicy(serverId, ['workflow.trigger.add'], 'ui', 'allowed');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });

    // The setup Action emits the real create request. The Home boundary retains its reviewed cursor.
    let startsAt = Date.now() - 86_400_000;
    home.answer(serverId, 'POST /v3/automations/query', { select: () => ({ body: { status: 'ready', nextRunAt: startsAt } }) });
    const automations = createWorkflowAutomationHttpBoundary();
    home.answer(serverId, 'POST /v3/automations', { select: async (raw, request) => {
        const create = AutomationDefinitionCreateRequestSchema.parse(raw);
        const reviewedStart = create.triggers[0]?.intervalStartsAt;
        expect(reviewedStart).toBe(startsAt);
        const response = await automations.handle(new URL(request.url), request.init);
        if (!response?.ok) throw new Error('Expected the Home to create the schedule');
        const row = AutomationDefinitionDetailSchema.parse(await response.json());
        const body = AutomationDefinitionDetailSchema.parse({ ...row, hostedDataViewArtifactId: artifactId,
            triggers: row.triggers.map(trigger => ({ ...trigger, revision: 0, nextRunAt: reviewedStart })) });
        return { body };
    } });

    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    let storage: Awaited<ReturnType<typeof createBrokerTestDatabase>> | undefined;
    let broker: Awaited<ReturnType<typeof createPrivateDeploymentBroker>> | undefined;
    try {
        connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeId, accountId,
            credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request: home.request });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the installed Account scope');
        const { resolvePlainHostedDataViewBrokerPublicKey } = await import('./hostedDataViewBroker');
        const accountSigningPublicKey = await resolvePlainHostedDataViewBrokerPublicKey({ accountLifetime });
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(new Uint8Array(32).fill(71));
        const key = { keyId: 'schedule-broker-fixture', publicKey, privateKey };
        const enrollment = PrivateBrokerDataViewEnrollmentPackageV1Schema.parse({
            v: 1, binding: { homeId, accountId, brokerId: 'schedule-broker', tenantId: accountId, projectId,
                resourceId: 'broker:analytics-prod', resourceRevision: 1 },
            target: { kind: 'analytics_view', environmentId }, proofLifetimeMs: 30_000,
            accountSigningPublicKey, wrappingKey: { keyId: key.keyId, publicKey: encodeBase64(publicKey, 'base64url') },
        });
        storage = await createBrokerTestDatabase();
        await registerPrivateBrokerCredential(storage.url, {
            binding: enrollment.binding, target: enrollment.target, proofLifetimeMs: enrollment.proofLifetimeMs,
            dataViewSigningPublicKey: enrollment.accountSigningPublicKey,
        });
        const token = randomUUID();
        const listener = await createPrivateDeploymentBroker({
            databaseUrl: storage.url, brokerId: enrollment.binding.brokerId, submissionTokens: [{ homeId, token }], key,
        });
        broker = listener;
        const brokerResponses: number[] = [];
        const attemptedArms: Array<{ automationId: string; triggerId: string; triggerRevision: number; startsAt: number }> = [];
        home.answer(serverId, `POST ${PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1}`, { select: async input => {
            const { request } = SignedPrivateBrokerDataViewArmV1Schema.parse(input);
            if (request.operation !== 'dataView.arm') throw new Error('Expected the schedule arm');
            const { automationId, triggerId, triggerRevision, startsAt: signedStart } = request;
            attemptedArms.push({ automationId, triggerId, triggerRevision, startsAt: signedStart });
            if (attemptedArms.length === 1) {
                return { status: 503, body: { ok: false, errorCode: 'broker_operation_unavailable', error: 'broker_operation_unavailable' } };
            }
            const response = await listener.app.inject({
                method: 'POST', url: PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1,
                payload: JSON.stringify(input), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            });
            brokerResponses.push(response.statusCode);
            return { status: response.statusCode, body: response.json() };
        } });

        const { newHostedDataViewAutomationDraft, readCommittedHostedDataViewSchedule, saveHostedDataViewAutomation } =
            await import('./hostedDataViewAutomation');
        const draft = newHostedDataViewAutomationDraft(artifactId);
        draft.enrollment = enrollment;
        // The schedule step follows completed consent and source publication.
        draft.publication = {
            target: { dataViewId: randomUUID(), revision: 1 },
            source: { kind: 'analytics_view', definition: { operation: 'funnel',
                input: { serverId: homeId, environmentId, since: 0, until: 60_000, bucketMs: 60_000,
                    steps: [{ event: 'signup' }, { event: 'activated' }] }, measure: 'conversionFromStart' } },
        };
        const trigger = { kind: 'schedule', enabled: true, schedule } as const;
        draft.reviewedSchedule = { schedule, startsAt };
        await expect(saveHostedDataViewAutomation(draft, trigger, accountLifetime)).rejects.toMatchObject({
            rawCode: 'hosted_data_view_schedule_start_past',
        });
        expect(attemptedArms).toEqual([]);
        expect(automations.creates).toHaveLength(0);
        expect(readCommittedHostedDataViewSchedule(draft)).toBeNull();

        const editedSchedule = { ...schedule, everyMs: 2 * schedule.everyMs };
        startsAt = Date.now() + editedSchedule.everyMs;
        draft.reviewedSchedule = { schedule: editedSchedule, startsAt };
        await expect(saveHostedDataViewAutomation(draft, { ...trigger, schedule: editedSchedule }, accountLifetime))
            .rejects.toMatchObject({ rawCode: 'broker_operation_unavailable' });
        expect(automations.creates).toHaveLength(1);
        expect(readCommittedHostedDataViewSchedule(draft)).toEqual({ schedule: editedSchedule, startsAt });

        await expect(saveHostedDataViewAutomation(draft, 'retry_committed', accountLifetime)).resolves.toBe(true);
        expect(attemptedArms).toHaveLength(2);
        expect(attemptedArms[0]).toMatchObject({ startsAt });
        expect(attemptedArms[1]).toEqual(attemptedArms[0]);
        expect(brokerResponses).toEqual([200]);
        expect(automations.creates).toHaveLength(1);
    } finally {
        Object.defineProperty(Platform, 'OS', os);
        try {
            await connection?.dispose();
        } finally {
            try { await broker?.close(); } finally { await storage?.close(); }
        }
    }
});
