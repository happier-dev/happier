import { randomBytes } from 'node:crypto';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';

import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveMachineInstallationMlDsa65PublicKey } from '@happier-dev/protocol/machines/identity/installationSignature';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { ManagedBootstrapRegistrationV1Schema } from '@happier-dev/protocol/machines/enrollmentV1';
import { ManagedEnrollmentCorrelationV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1, PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1, signPrivateProvisionBrokerPressV1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { runAutomationNow } from '@/app/automations/automationCrudService';
import { cancelAutomationRun } from '@/app/automations/automationRunService';
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { storeOpaquePresetLaunch } from '@/app/machines/managed/managedRows';
import { recordSandboxCreditEntryInTx } from '@/app/sandboxes/sandboxLedger';
import { createBoatWeb } from '@/app/workers/hostedBoatWeb.testkit';
import { homeGuestCliEnv } from '@/app/workers/hostedE2bWeb.testkit';
import { createHostedPlainGuest } from '@/app/workers/hostedPlainGuest.testkit';
import { startHostedPresetWorker } from '@/app/workers/hostedPresetWorker';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';

import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import { registerAndPersistRestrictedBootstrapEnrollment, verifyRestrictedBootstrapEnrollment } from '../../../../../cli/src/auth/restrictedBootstrapEnrollment';
import { configuration } from '../../../../../cli/src/configuration';
import { createAutomationClaimClient } from '../../../../../cli/src/daemon/automation/automationClaimClient';
import { readInstallationXWingPublicKey } from '../../../../../cli/src/daemon/identity/readInstallationXWingPublicKey';
import { readOrCreateInstallationIdentity } from '../../../../../cli/src/daemon/identity/store';
import { withConfiguredDaemonTestHome } from '../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';

import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';
import { computeProviderSettings, createSignedArm } from './privateProvisionBroker.testFixture';

const homeId = `srv_${'h'.repeat(32)}`;
const brokerId = 'private-broker';
const brokerOrigin = 'https://broker.example.test';
const initialEnv = snapshotEnv();
const closing: (() => Promise<unknown> | void)[] = [];
const soon = { timeout: 15_000, interval: 100 };

beforeAll(async () => { await (await createLightSqliteHarness({ tempDirPrefix: 'private-home-close-template-' })).close(); }, 120_000);
afterEach(async () => {
    try { for (const close of closing.splice(0).reverse()) await close(); }
    finally { restoreEnv(initialEnv); }
});

function httpStatus(error: unknown): number {
    if (error && typeof error === 'object' && 'response' in error && error.response
        && typeof error.response === 'object' && 'status' in error.response && typeof error.response.status === 'number') {
        return error.response.status;
    }
    throw error;
}

it('deletes the Broker computer on cancellation and refuses its first, late Home enrollment', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'broker-close-guest-' }, async () => {
        const submitToken = randomBytes(32).toString('base64url');
        const computeEnv = computeProviderSettings(['first'], 'boat');
        const home = await createLightSqliteHarness({ tempDirPrefix: 'private-home-close-', initAuth: true, initEncrypt: true,
            env: { ...homeGuestCliEnv(), ...computeEnv, HAPPIER_SERVER_IDENTITY_ID: homeId,
                HAPPIER_COMPUTE_ACCESS: JSON.stringify({ who: 'nobody' }), HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: brokerOrigin,
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken } });
        closing.push(() => home.close());
        const { accountId, currentRecipient } = await createRotatedE2eeAccount({ seed: 82 });
        const wrapping = await createXWingDraft11Recipient(randomBytes(32));
        const key = { keyId: 'wrap-key', publicKey: wrapping.publicKey, privateKey: wrapping.secretKey };
        const { arm, reference, runId, managedId, scheduledFor, operationId } = await createSignedArm({
            brokerId, homeId, accountId, ...key, recoverySecret: new Uint8Array(32).fill(94),
            funding: { kind: 'home', size: 'small' }, scheduledAt: Date.now() - 1_000, maxLeaseSeconds: 3_600,
        });

        const app = createAuthenticatedTestApp({ authentication: 'real' });
        machinesRoutes(app);
        automationRoutes(app);
        closing.push(() => app.close());
        const runtimeOrigin = await app.listen({ port: 0, host: '127.0.0.1' });
        const identity = await readOrCreateInstallationIdentity();
        const guest = createHostedPlainGuest(homeId, undefined, { installationId: identity.installationId,
            installationMlDsa65Pk: encodeBase64(deriveMachineInstallationMlDsa65PublicKey(decodeBase64(identity.privateKey, 'base64url')), 'base64url'), installationXWingPk: await readInstallationXWingPublicKey(identity) });
        let claim: (() => ReturnType<ReturnType<typeof createAutomationClaimClient>['claimRun']>) | undefined;
        let enrollmentStatus: number | undefined;
        let arrived = false;
        const gate = Promise.withResolvers<void>();
        const web = createBoatWeb(homeId, Date.now, () => ({
            ...guest,
            async run(command, stdin) {
                if (!command.includes('enroll-remote')) return await guest.run(command, stdin);
                const input = JSON.parse(stdin ?? '');
                const registration = ManagedBootstrapRegistrationV1Schema.parse(input.bootstrapRegistration);
                if (!('kind' in registration) || registration.kind !== 'hosted') throw new Error('Expected the Home-issued Restricted sign-in');
                const enrollment = ManagedEnrollmentCorrelationV1Schema.parse(input.managedEnrollment);
                const verified = await verifyRestrictedBootstrapEnrollment({ registration, enrollment });
                claim = async () => runWithServerHttpBaseUrl(runtimeOrigin, () => createAutomationClaimClient({ token: registration.token }).claimRun({
                    machineId: registration.installationBinding.machineId, scope: 'workflow', leaseDurationMs: 30_000,
                }));
                arrived = true;
                // The command reached the guest while alive. Deliver its Home request even if Boat deletes it meanwhile.
                await gate.promise;
                enrollmentStatus = await registerAndPersistRestrictedBootstrapEnrollment({ verified, runtimeOrigin,
                    serverId: configuration.activeServerId, timeoutMs: () => 10_000 }).then(() => 200, httpStatus);
                if (enrollmentStatus !== 200) throw new Error('Guest enrollment refused by Home');
                return await guest.run(command, stdin);
            },
        }));
        const storage = await createBrokerTestDatabase();
        closing.push(() => storage.close());
        const broker = await createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId, key, computeEnv,
            submissionTokens: [{ homeId, token: submitToken }], fetchProvider: web.request });
        closing.push(() => broker.close());

        const ask = async (path: string, payload: string) => broker.app.inject({ method: 'POST', url: path, payload,
            headers: { authorization: `Bearer ${submitToken}`, 'content-type': 'application/json' } });
        const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
            const { origin, pathname } = new URL(String(url));
            if (origin !== brokerOrigin) throw new Error('Unexpected upstream from Home');
            const response = await ask(pathname, String(init?.body));
            return new Response(response.body, { status: response.statusCode });
        });
        closing.push(() => upstream.mockRestore());
        expect((await ask(PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1, JSON.stringify({ arm }))).json()).toEqual({ state: 'armed' });

        const census = await inTx(tx => readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx,
            { ownerAccountId: accountId, accountIds: [], teamIds: [], groupIds: [], envelopes: [] }));
        const sealed = await sealManagedMachinePresetContentV1({ homeId, presetId: arm.presetId, mode: 'e2ee',
            content: { v: 1, name: 'My computer', funding: arm.funding }, recipientCensus: census.recipients, randomBytes,
            actor: { accountId, readXWingPublicKey: async () => currentRecipient.publicKey } });
        await db.managedMachinePreset.create({ data: { id: arm.presetId, homeId, custodianAccountId: accountId, name: 'My computer',
            launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'e2ee', content: sealed.content, recipients: [...sealed.recipients] }) } });
        const { automationId, templateVersion, triggerId } = arm;
        const recipe = { v: 2 as const, templateVersion, workflow: { t: 'encrypted' as const, c: 'sealed-definition' },
            presetTarget: { homeId, presetId: arm.presetId }, triggerEvidence: null };
        const stored = serializeAutomationStoredWorkflowDefinitionRecipeV2(recipe);
        if (stored.kind !== 'available') throw new Error('Expected the stored Workflow definition');
        await db.automation.create({ data: { id: automationId, accountId, name: 'At night', enabled: true, templateVersion,
            templateCiphertext: stored.serialized, armedWorkflowGrant: { v: 1, homeId, accountId, automationId, templateVersion, armingGrantId: arm.armId,
                resources: [], issuerMode: 'private_provision_broker', brokerArm: arm, tokenEpoch: 0,
                recipientBindingDigest: encodeBase64(randomBytes(32), 'base64url') } } });
        const beforeCloud = snapshotEnv();
        try {
            process.env.HAPPIER_CANONICAL_SERVER_URL = 'https://api.happier.dev';
            const privateProvisionPress = await signPrivateProvisionBrokerPressV1(reference, Date.now(), randomBytes);
            await expect(runAutomationNow({ accountId, automationId, invokedByOwner: true, privateProvisionPress }))
                .rejects.toMatchObject({ message: 'terms_acceptance_required', contexts: ['cloud_machine'] });
            expect(await db.automationRun.count({ where: { automationId } })).toBe(0);
        } finally {
            restoreEnv(beforeCloud);
        }
        const at = new Date(scheduledFor);
        await db.automationRun.create({ data: { id: runId, accountId, linkedAccountId: accountId, automationId, scheduledAt: at, dueAt: at,
            triggerId, causeTriggerKind: 'schedule', causeTriggerRevision: 1, causeScheduledFor: at, causeOccurredAt: at,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor } }),
            originKind: 'automation', executionInputEnvelope: createCanonicalJsonSigningInput(recipe.workflow), workflowCustodyState: 'pending',
            admittedPresetPlacement: { kind: 'hosted', homeId, presetId: arm.presetId, templateVersion } } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, { accountId, kind: 'purchased', credits: 10_000, key: 'hours' }));

        const row = () => db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
        const run = () => db.automationRun.findUniqueOrThrow({ where: { id: runId },
            select: { state: true, revision: true, finishedAt: true, events: { select: { id: true, type: true }, orderBy: { id: 'asc' } } } });
        const operation = async () => (await storage.database.query(
            'SELECT result, completion FROM broker_computer_operation WHERE operation_id = $1', [operationId])).rows;
        const errors: string[] = [];
        const worker = startHostedPresetWorker({ serverRole: 'all',
            onError: error => errors.push(error instanceof Error ? error.message : String(error)) });
        closing.push(() => worker.stop());
        try {
            await vi.waitFor(() => expect(arrived, errors.join('\n')).toBe(true), soon);
            if (!claim) throw new Error('Expected the computer to reach its first Home enrollment');
            expect(web.sandboxes.size).toBe(1);
            expect((await run()).state).toBe('queued');
            expect(enrollmentStatus).toBeUndefined();

            expect(await cancelAutomationRun({ accountId, runId })).toMatchObject({ state: 'cancelled' });
            worker.wake();
            await vi.waitFor(async () => {
                expect((await run()).state, errors.join('\n')).toBe('cancelled');
                expect(web.sandboxes.size).toBe(0);
                expect((await row()).allocation).toBe('confirmed-absent');
                expect(await operation()).toMatchObject([{ result: { state: 'cleaned' } }]);
            }, soon);
            const terminal = await run();
            const settledBroker = await operation();
            const closedMachine = await row();
            const vendorDeletes = () => web.calls.filter(call => call.startsWith('DELETE '));
            expect(terminal.finishedAt).toBeInstanceOf(Date);
            expect(terminal.events.filter(event => event.type === 'run_cancelled')).toHaveLength(1);
            expect(vendorDeletes()).toHaveLength(1);

            gate.resolve();
            await worker.settled();
            expect.soft([401, 403, 409]).toContain(enrollmentStatus);
            const claimAfterClose = await claim().catch(httpStatus);
            if (typeof claimAfterClose === 'number') expect.soft([401, 403, 409]).toContain(claimAfterClose);
            else expect.soft(claimAfterClose).toEqual({ protocol: 'v3', run: null, automation: null });
            expect.soft(await db.automationRunAssignment.count({ where: { runId } })).toBe(0);

            expect(await cancelAutomationRun({ accountId, runId })).toBeNull();
            worker.wake();
            const cleanup = await ask(PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1, JSON.stringify({ v: 1,
                operation: 'managed.lifecycle', brokerId, armId: arm.armId, scheduledFor, intent: 'cleanup' }));
            expect(cleanup.json()).toMatchObject({ state: 'cleaned' });
            await worker.settled();
            expect(await run()).toEqual(terminal);
            expect(await operation()).toEqual(settledBroker);
            expect(await row()).toEqual(closedMachine);
            expect(vendorDeletes()).toHaveLength(1);
        } finally {
            gate.resolve();
            await worker.stop();
        }
    });
}, 90_000);
