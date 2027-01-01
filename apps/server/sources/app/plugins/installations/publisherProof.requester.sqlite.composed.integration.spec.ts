import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import type { Socket } from 'socket.io';
import { CAPTURED_DATABASE_FINDING_EVENT_REF_V1, SERVICE_DATABASE_FINDING_SOCKET_EVENT } from '@happier-dev/database-protocol';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { createLocalServiceActionConfirmationNonceV1, LocalServiceActionRequestV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import { LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1, LOCAL_SERVICE_RESTART_MANAGED_ACTION_ID_V1 } from '@happier-dev/protocol/local/services/actionIdsV1';
import { DaemonLocalServiceLauncherStartRequestV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { machineUpdateHandler } from '@/app/api/socket/machineUpdateHandler';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '@/app/api/socket/machineSocketInstallationProof';
import { createFakeSocket, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { ACTION_OPERATION_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { auth } from '@/app/auth/auth';
import { removeMachineAccessGrantInTx, resolveMachineAdmission } from '@/app/machines/machineAccess';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedPluginInstallationPublisherHeader, createTrustedMachineInstallation } from '@/testkit/pluginInstallationPublisherTestkit';
import { PluginInstallationPublisherProofError, verifyPluginInstallationPublisherHeader } from './publisherProof';
import { createPluginAvailabilityOperations } from '@/app/plugins/availability/operations';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAutomationEventRoutes } from '@/app/api/routes/automations/registerAutomationEventRoutes';
import { AutomationEventActionHttpPathsV1, AutomationEventActionHttpRequestSchemasV1, AutomationEventAdmitHttpResultV1Schema,
    AutomationEventStoredDefinitionsReadHttpRequestV1Schema } from '@happier-dev/protocol/automations/event';
import {
    AutomationEventStoredDefinitionsReadResultV1Schema,
    AutomationSourceSelectorIdV1Schema,
    AutomationTriggerIdSchema,
    buildAutomationPluginEventOccurrenceEvidenceV1,
    convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
    createAccountScopedCryptoMaterialSnapshotV1,
    deriveAutomationOccurrenceKeyV1,
    deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1,
    sealAccountScopedBlobCiphertext,
    sealAutomationRunTriggerEvidenceEnvelopeV1,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
    serializeAutomationStoredDefinitionExecutionRecipeV1,
    type AutomationEventDeclarationReleaseV1,
} from '@happier-dev/protocol';
import {
    ExternalActionExecutionAuthorizationV1Schema,
    bindExternalActionExecutionAuthorizationHttpPathV1,
    sealExternalActionRequestV2,
} from '@happier-dev/protocol/actions';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { verifyExternalActionMachinePublicationRequester } from '@/app/auth/externalActionExecutionAuthorization';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createPluginEventAutomationSetupResultV1JsonSchema } from '@happier-dev/protocol/automations/event-setup-result';
import { reportAutomationEventSourceStatusV1 } from '@/app/automations/automationEventSourceStatusService';

describe('admitted requester Event publisher', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-requester-event-', initAuth: true,
            env: { HAPPIER_SQL_TELEMETRY: '1' } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('reopens a teammate finding report after a reconnect, for Start and managed Restart', async () => {
        const requester = await db.account.create({ data: { id: randomUUID(), encryptionMode: 'plain', publicKey: null } });
        const custodian = await db.account.create({ data: { id: randomUUID(), encryptionMode: 'plain', publicKey: null } });
        const machineId = randomUUID();
        const installationId = randomUUID();
        const keyPair = installationKeyPairFixture();
        await createTrustedMachineInstallation({ accountId: custodian.id, machineId, installationId, keyPair });
        await db.machine.update({ where: { id: machineId }, data: {
            metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/custodian', happyHomeDir: '/home/custodian/.happier' }),
            daemonState: encodePlainMachineStoredContent({ status: 'running' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        } });
        const grant = await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
            machineId, principal: { kind: 'account', accountId: requester.id }, level: 'admin' }));
        expect(grant.kind).toBe('saved');
        const admission = await resolveMachineAdmission({ actorAccountId: requester.id, machineId, requiredRole: 'use' });
        if (admission.kind !== 'admitted') throw new Error(`Expected admitted requester: ${admission.code}`);
        const serverIdentityId = await getOrCreateServerIdentityId();
        const workspaceId = randomUUID();
        const target = { kind: 'machine' as const, machineId };
        const rootPath = '/checkout';
        const serviceId = 'application';
        const declaration = { workspaceRefId: workspaceId, selection: { kind: 'manifest' as const, name: serviceId } };
        const start = DaemonLocalServiceLauncherStartRequestV1Schema.parse({ machineId, targetId: serviceId,
            workspace: { serverId: serverIdentityId, workspaceId, rootPath, machineId }, declaration });
        const restart = { requestId: randomUUID(), action: 'restart_managed' as const, force: false,
            target: { kind: 'managed_service' as const, machineId, managedServiceId: randomUUID(),
                workspaceId, cwd: rootPath, declaration },
            expectedEffectDigest: 'a'.repeat(64) };
        const restartInput = LocalServiceActionRequestV1Schema.parse({
            ...restart, confirmationNonce: createLocalServiceActionConfirmationNonceV1(restart),
        });
        const member = { kind: 'worktree' as const, accountId: requester.id, installationId, projectKey: 'project',
            workspace: { serverId: serverIdentityId, machineId, rootPath, workspaceId },
            source: { kind: 'service' as const, serviceId, variable: 'DATABASE_URL' } };
        const sourceScope = { serverId: serverIdentityId, machineId };
        let retiredLease: string | undefined;
        for (const [actionId, input] of [[LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1, start],
            [LOCAL_SERVICE_RESTART_MANAGED_ACTION_ID_V1, restartInput]] as const) {
            const requestId = randomUUID();
            const envelope = { v: 1 as const, requestId, target, input };
            const authorization = await auth.mintExternalActionExecutionAuthorization({
                serverIdentityId, accountId: requester.id, authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch },
                machineId, admittedMachineRole: admission.role, actionId, requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target,
            });
            expect(authorization.binding.accountEncryptionMode).toBe('plain');
            const disconnectHandlers: Array<() => void> = [];
            const socket = Object.assign(createFakeSocket({ id: randomUUID(), data: { clientType: 'machine-scoped', machineId,
                [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: installationId } }), {
                once(event: string, handler: () => void) {
                    if (event === 'disconnect') disconnectHandlers.push(handler);
                },
            });
            machineUpdateHandler(custodian.id, socket as unknown as Socket, { operationSocketBatchLimits: {
                ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 },
            }, isMachineSocketCurrent: async () => socket.connected });
            const receive = getSocketHandler(socket, SERVICE_DATABASE_FINDING_SOCKET_EVENT);
            const send = async (message: unknown) => new Promise<unknown>(resolve => { void receive(message, resolve); });
            const open = await send({ kind: 'open', authorizationToken: authorization.token, requestId, member });
            expect(open, actionId).toMatchObject({ kind: 'opened', id: expect.any(String) });
            if (!open || typeof open !== 'object' || !('id' in open) || typeof open.id !== 'string') throw new Error('No lease');
            const observedAt = Date.now();
            const report = { kind: 'report', id: open.id, finding: {
                subject: projectAutomationDatabaseFindingSubjectV1(serverIdentityId, member),
                observationReceivedAt: observedAt, observedDelta: 1,
                observation: { v: 1, sourceRef: CAPTURED_DATABASE_FINDING_EVENT_REF_V1,
                    sourceScope, evidenceIdentity: randomUUID(), kind: 'suspected_n_plus_one',
                    observedWindow: { fromMs: observedAt, toMs: observedAt }, coverage: { status: 'complete' }, summary: { records: 3 } },
            } };
            if (retiredLease) await expect(send({ ...report, id: retiredLease })).resolves.toEqual({ kind: 'closed' });
            await expect(send(report)).resolves.toEqual({ kind: 'reported' });
            socket.connected = false;
            for (const disconnect of disconnectHandlers) disconnect();
            await expect(send(report)).resolves.toEqual({ kind: 'closed' });
            retiredLease = open.id;
        }
    });

    it.each(['plain', 'e2ee'] as const)('spends the existing %s requester root while retaining the installed custodian publisher', async encryptionMode => {
        const requester = await db.account.create({ data: { id: randomUUID(), encryptionMode,
            ...(encryptionMode === 'e2ee' ? createSignedAccountContentBinding(tweetnacl.box.keyPair().publicKey) : { publicKey: null }) } });
        const custodian = await db.account.create({ data: { id: randomUUID(), publicKey: null, encryptionMode: 'plain' } });
        const machineId = randomUUID();
        const installationId = randomUUID();
        const keyPair = installationKeyPairFixture();
        await createTrustedMachineInstallation({ accountId: custodian.id, machineId, installationId, keyPair });
        await db.machine.update({ where: { id: machineId }, data: {
            metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/custodian', happyHomeDir: '/home/custodian/.happier' }),
            daemonState: encodePlainMachineStoredContent({ status: 'running' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        } });
        const grant = await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
            machineId, principal: { kind: 'account', accountId: requester.id }, level: 'admin' }));
        expect(grant.kind).toBe('saved');
        const admission = await resolveMachineAdmission({ actorAccountId: requester.id, machineId, requiredRole: 'use' });
        expect(admission).toMatchObject({ kind: 'admitted' });
        if (admission.kind !== 'admitted') throw new Error(`Expected genuine requester Machine admission: ${admission.code}`);
        const target = { kind: 'machine' as const, machineId };
        const requestId = randomUUID();
        const envelope = { v: 1 as const, requestId, target, input: {} };
        // This is the production Home mint, not a fabricated decoded binding.
        const authorization = await auth.mintExternalActionExecutionAuthorization({
            serverIdentityId: await getOrCreateServerIdentityId(), accountId: requester.id,
            authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch },
            machineId, admittedMachineRole: admission.role, actionId: 'scm.worktree.remove', requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target,
        });
        const requesterOperation = { authorizationToken: authorization.token, requestId };
        const carrierRequestId = randomUUID();
        const carrier = await auth.mintExternalActionExecutionAuthorization({
            serverIdentityId: authorization.binding.serverIdentityId, accountId: requester.id,
            authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch },
            machineId, target, actionId: ACTION_OPERATION_GET_ACTION_ID_V1, requestId: carrierRequestId,
            requesterOperationRead: true,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ ...envelope, requestId: carrierRequestId }),
        });
        const carrierOperation = { authorizationToken: carrier.token, requestId: carrierRequestId };
        const path = '/v1/automations/events/stored-definitions/read';
        const verify = async (operation = requesterOperation, publisherAccountId = custodian.id,
            settlement?: Readonly<{ pluginId: string; materializationId: string }>) => {
            const body = { caller: { requesterOperation: operation } };
            return await verifyPluginInstallationPublisherHeader({ accountId: publisherAccountId,
                requesterOperation: operation, path, required: true, ...(settlement ? { settlement } : {}),
                request: { method: 'POST', body, headers: {
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        keyPair, machineId, installationId, path, body,
                    }),
                } },
            });
        };
        await expect(verify()).resolves.toEqual({ machineId, installationId,
            requesterOperation: { accountId: requester.id, custodianAccountId: custodian.id, requestId } });
        await expect(verify({ ...requesterOperation, requestId: randomUUID() }))
            .rejects.toBeInstanceOf(PluginInstallationPublisherProofError);
        await expect(verify(requesterOperation, requester.id))
            .rejects.toBeInstanceOf(PluginInstallationPublisherProofError);

        // The settling plugin declares the Event that completes the admitted root (R25);
        // the unrelated plugin on the same installation declares no such completion.
        const pluginId = 'com.acme.requester-event';
        const unrelatedPluginId = 'com.acme.unrelated-event';
        const materializationId = randomUUID();
        const unrelatedMaterializationId = randomUUID();
        const availability = createPluginAvailabilityOperations();
        for (const [id, completesActionIds] of [[pluginId, ['scm.worktree.remove']], [unrelatedPluginId, undefined]] as const) {
            await availability.claimCollectionWriters({ accountId: custodian.id, input: { manifest: {
                schemaVersion: 2, id, version: '1.0.0', displayName: 'Requester Event fixture',
                engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 },
                entrypoints: { daemon: './dist/index.js' }, contributes: {
                    actions: [{ id: 'setup', title: 'Choose source', scopes: ['global'], surfaces: ['plugin'],
                        dangerLevel: 'safe', readOnly: true, execution: { target: 'daemon' },
                        inputSchema: { type: 'object', additionalProperties: false },
                        resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, { type: 'object', additionalProperties: false }) }],
                    events: [{ id: 'settled', kind: 'event', title: 'Settled', payloadSchema: { type: 'object', additionalProperties: false },
                        automation: { v: 1, eligible: true, ...(completesActionIds ? { completesActionIds: [...completesActionIds],
                            completionOutcome: 'succeeded' as const } : {}), source: { sourceContractVersion: 1,
                            supportedObservationTransports: ['checkpointedPull'], sourceConfigSchema: { type: 'object', additionalProperties: false },
                            setupActionRef: { pluginId: id, localId: 'setup' } } } },
                    { id: 'other', kind: 'event', title: 'Other', payloadSchema: { type: 'object', additionalProperties: false },
                        automation: { v: 1, eligible: true, source: { sourceContractVersion: 1,
                            supportedObservationTransports: ['checkpointedPull'], sourceConfigSchema: { type: 'object', additionalProperties: false },
                            setupActionRef: { pluginId: id, localId: 'setup' } } } }],
                },
            } } });
        }
        const observedAt = Date.now();
        await availability.reportMaterializations({ accountId: custodian.id, publisherMachineId: machineId, input: {
            expectedRevision: null, snapshot: { serverIdentityId: authorization.binding.serverIdentityId, machineId,
                materializations: [[pluginId, materializationId], [unrelatedPluginId, unrelatedMaterializationId]].map(([id, materialization]) => ({
                    serverIdentityId: authorization.binding.serverIdentityId, machineId, pluginId: id,
                    materializationId: materialization, version: '1.0.0', sourceClass: 'bundledFirstParty' as const, portableRelease: false,
                    uiArtifacts: [], enabled: true, trustState: 'trusted' as const, observedAt })) },
        } });
        await db.automationEventCatalogState.create({ data: { accountId: requester.id, eventSourceDefinitionsRevision: 7n } });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerAutomationEventRoutes(app);
        try {
            const custodianBearer = await auth.createToken(custodian.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const caller = { pluginId, materialization: { machineId, materializationId, pluginId },
                occurrenceId: 'installed-occurrence', sourceCustody: { kind: 'bundled_first_party',
                    packagedRuntime: { kind: 'cli_version_root', versionRootId: 'fixture-cli' } }, requesterOperation };
            const unrelatedCaller = { ...caller, pluginId: unrelatedPluginId,
                materialization: { machineId, materializationId: unrelatedMaterializationId, pluginId: unrelatedPluginId } };
            const post = async (url: string, body: unknown, signedInstallationId = installationId) => await app.inject({
                method: 'POST', url, payload: body as Record<string, unknown>, headers: {
                    Authorization: `Bearer ${custodianBearer}`,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        keyPair, machineId, installationId: signedInstallationId, path: url, body }),
                } });
            const read = async (operation = requesterOperation, signedInstallationId = installationId, readCaller = caller) =>
                await post(path, AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse({ v: 1,
                    caller: { ...readCaller, requesterOperation: operation }, input: { transport: { kind: 'checkpointedPull' } } }),
                signedInstallationId);
            const admit = async (localId = 'settled') => await post(AutomationEventActionHttpPathsV1['automation.event.admit'],
                AutomationEventActionHttpRequestSchemasV1['automation.event.admit'].parse({ v: 1, caller,
                    input: { eventRef: { pluginId, localId }, occurrenceId: randomUUID(), occurredAt: Date.now(),
                        observationReceivedAt: Date.now(), payload: {}, definitions: [{ automationId: randomUUID(),
                            triggerId: randomUUID(), triggerRevision: 1, sourceSelectorId: randomUUID() }] },
                    hostEvidence: { v: 1, t: 'plain', accountCurrentness: { mode: 'plain', version: 0, contentKeyFingerprint: null } } }));
            const reportStatus = async () => await post(AutomationEventActionHttpPathsV1['automation.event.source.status.report'],
                AutomationEventActionHttpRequestSchemasV1['automation.event.source.status.report'].parse({ v: 1, caller,
                    input: { kind: 'catalogReconciliation', scope: { kind: 'checkpointedPull' }, observedRevision: '7',
                        adoptedRevision: '7', state: 'current', scanStartedAt: null, nextRetryAt: null } }));
            // Socket Machine-update publication spends the same shared verifier without a settlement.
            const machineUpdateRequester = async () => await verifyExternalActionMachinePublicationRequester({
                authorizationToken: authorization.token, custodianAccountId: custodian.id, machineId, installationId });
            const result = await read();
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toMatchObject({ kind: 'page', revision: '7', definitions: [] });
            expect((await read({ ...requesterOperation, requestId: randomUUID() })).statusCode).toBe(401);
            expect((await read(requesterOperation, randomUUID())).statusCode).toBe(401);
            await reportAutomationEventSourceStatusV1({ accountId: requester.id,
                caller: { pluginId, machineId, machineInstallationId: installationId, materializationId,
                    materializationAccountId: custodian.id, occurrenceId: caller.occurrenceId,
                    sourceCustody: caller.sourceCustody },
                input: { kind: 'catalogReconciliation', scope: { kind: 'checkpointedPull' }, observedRevision: '7',
                    adoptedRevision: '7', state: 'current', scanStartedAt: null, nextRetryAt: null } });
            const reported = await reportStatus();
            expect(reported.statusCode, reported.body).toBe(200);
            expect(await db.automationEventSourceCatalogStatus.findFirst({ where: { accountId: requester.id } }))
                .toMatchObject({ accountId: requester.id, reporterMachineId: machineId,
                    reporterMachineInstallationId: installationId, reporterMaterializationId: materializationId });
            expect(await db.automationEventSourceCatalogStatus.count({ where: { accountId: custodian.id } })).toBe(0);
            const carrierWithGrant = await read(carrierOperation);
            expect(carrierWithGrant.statusCode, 'operation carrier cannot publish even with a current grant').toBe(401);
            // With a current grant the shared role decision still admits unrelated reads and Machine updates.
            const unrelatedWithGrant = await read(requesterOperation, installationId, unrelatedCaller);
            expect(unrelatedWithGrant.statusCode, unrelatedWithGrant.body).toBe(200);
            expect(await machineUpdateRequester()).toBe(requester.id);
            expect((await reportStatus()).statusCode).toBe(200);
            const otherEventWithGrant = await admit('other');
            expect(otherEventWithGrant.statusCode, otherEventWithGrant.body).toBe(200);
            const removed = await inTx(tx => removeMachineAccessGrantInTx(tx, {
                actorAccountId: custodian.id, machineId,
                principal: { kind: 'account', accountId: requester.id },
            }));
            expect(removed.kind).toBe('removed');
            expect(await resolveMachineAdmission({ actorAccountId: requester.id, machineId, requiredRole: 'use' }))
                .toMatchObject({ kind: 'denied' });
            // AM3: the already-admitted operation still settles into the requester's
            // Account through the plugin whose Event completes it, from the same
            // physical installation, with no role re-read.
            const settledRead = await read();
            expect(settledRead.statusCode, settledRead.body).toBe(200);
            expect(settledRead.json()).toMatchObject({ kind: 'page', revision: '7', definitions: [] });
            const settledAdmit = await admit();
            expect(settledAdmit.statusCode, settledAdmit.body).toBe(200);
            expect(AutomationEventAdmitHttpResultV1Schema.safeParse(settledAdmit.json()).success).toBe(true);
            await expect(verify(requesterOperation, custodian.id, { pluginId, materializationId })).resolves.toEqual({
                machineId, installationId, requesterOperation: { accountId: requester.id, custodianAccountId: custodian.id, requestId } });
            // Everything else the root could reach stays refused after withdrawal.
            await expect(verify()).rejects.toBeInstanceOf(PluginInstallationPublisherProofError);
            await expect(verify(requesterOperation, custodian.id, { pluginId: unrelatedPluginId,
                materializationId: unrelatedMaterializationId })).rejects.toBeInstanceOf(PluginInstallationPublisherProofError);
            expect((await read(requesterOperation, installationId, unrelatedCaller)).statusCode, 'unrelated plugin catalog').toBe(401);
            expect((await read(requesterOperation, randomUUID())).statusCode, 'another installation').toBe(401);
            expect((await read({ ...requesterOperation, requestId: randomUUID() })).statusCode, 'another operation').toBe(401);
            expect((await read(carrierOperation)).statusCode, 'read/cancel carrier').toBe(401);
            expect((await reportStatus()).statusCode, 'source status report').toBe(401);
            expect((await admit('other')).statusCode, 'non-completing Event of the settling plugin').toBe(401);
            expect(await machineUpdateRequester(), 'Machine update publication').toBeNull();
        } finally { await app.close(); }
    });

    it.each(['plain', 'e2ee'] as const)(
        'settles an already-admitted %s contributed Action through action.invoke into an actual downstream Run after Machine grant withdrawal',
        async encryptionMode => {
            const contentKeyPair = tweetnacl.box.keyPair();
            const snapshot = encryptionMode === 'e2ee'
                ? createAccountScopedCryptoMaterialSnapshotV1({
                    accountEncryptionMode: 'e2ee',
                    material: { type: 'dataKey', machineKey: contentKeyPair.secretKey },
                    dataKeyPublicKey: contentKeyPair.publicKey,
                })
                : null;
            const contentKeyFingerprint = snapshot
                ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                    snapshot.contentPublicKeyFingerprint,
                )
                : null;
            const requester = await db.account.create({
                data: {
                    id: randomUUID(),
                    encryptionMode,
                    ...(encryptionMode === 'e2ee'
                        ? createSignedAccountContentBinding(contentKeyPair.publicKey)
                        : { publicKey: null }),
                },
            });
            const custodian = await db.account.create({
                data: { id: randomUUID(), publicKey: null, encryptionMode: 'plain' },
            });
            const machineId = randomUUID();
            const installationId = randomUUID();
            const keyPair = installationKeyPairFixture();
            await createTrustedMachineInstallation({ accountId: custodian.id, machineId, installationId, keyPair });
            await db.machine.update({
                where: { id: machineId },
                data: {
                    metadata: encodePlainMachineStoredContent({
                        host: 'shared-contributed',
                        platform: 'linux',
                        happyCliVersion: 'test',
                        homeDir: '/home/custodian',
                        happyHomeDir: '/home/custodian/.happier',
                    }),
                    daemonState: encodePlainMachineStoredContent({ status: 'running' }),
                    dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
                },
            });
            const grant = await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
                actorAccountId: custodian.id,
                machineId,
                principal: { kind: 'account', accountId: requester.id },
                level: 'admin',
            }));
            expect(grant.kind).toBe('saved');
            const admission = await resolveMachineAdmission({
                actorAccountId: requester.id,
                machineId,
                requiredRole: 'use',
            });
            expect(admission).toMatchObject({ kind: 'admitted' });

            const serverIdentityId = await getOrCreateServerIdentityId();
            const settlingPluginId = `com.acme.contributed-settler-${encryptionMode}`;
            const unrelatedPluginId = `com.acme.contributed-unrelated-${encryptionMode}`;
            const contributedAction = { pluginId: settlingPluginId, localId: 'run' };
            const contributedActionId = formatQualifiedPluginActionId(contributedAction);
            const otherAction = { pluginId: unrelatedPluginId, localId: 'run' };
            const materializationId = randomUUID();
            const unrelatedMaterializationId = randomUUID();

            const availability = createPluginAvailabilityOperations();
            await availability.claimCollectionWriters({
                accountId: custodian.id,
                input: {
                    manifest: {
                        schemaVersion: 2,
                        id: settlingPluginId,
                        version: '1.0.0',
                        displayName: 'Contributed Action Settler fixture',
                        engines: { happier: '^1.0.0' },
                        runtime: { apiVersion: 1 },
                        entrypoints: { daemon: './dist/index.js' },
                        contributes: {
                            actions: [
                                {
                                    id: 'setup',
                                    title: 'Choose source',
                                    scopes: ['global'],
                                    surfaces: ['plugin'],
                                    dangerLevel: 'safe',
                                    readOnly: true,
                                    execution: { target: 'daemon' },
                                    inputSchema: { type: 'object', additionalProperties: false },
                                    resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(
                                        1,
                                        { type: 'object', additionalProperties: false },
                                    ),
                                },
                                {
                                    id: 'run',
                                    title: 'Run contributed workflow',
                                    scopes: ['global'],
                                    surfaces: ['plugin'],
                                    dangerLevel: 'safe',
                                    execution: { target: 'daemon' },
                                    inputSchema: {
                                        type: 'object',
                                        properties: { secret: { type: 'string' } },
                                        additionalProperties: false,
                                    },
                                },
                            ],
                            events: [
                                {
                                    id: 'settled',
                                    kind: 'event',
                                    title: 'Settled contributed Action',
                                    payloadSchema: { type: 'object', additionalProperties: false },
                                    automation: {
                                        v: 1,
                                        eligible: true,
                                        completesActionIds: [contributedActionId],
                                        completionOutcome: 'succeeded' as const,
                                        source: {
                                            sourceContractVersion: 1,
                                            supportedObservationTransports: ['checkpointedPull'],
                                            sourceConfigSchema: { type: 'object', additionalProperties: false },
                                            setupActionRef: { pluginId: settlingPluginId, localId: 'setup' },
                                        },
                                    },
                                },
                                {
                                    id: 'wrong-action',
                                    kind: 'event',
                                    title: 'Settled different contributed Action',
                                    payloadSchema: { type: 'object', additionalProperties: false },
                                    automation: {
                                        v: 1,
                                        eligible: true,
                                        completesActionIds: [`${settlingPluginId}/actions/other-run`],
                                        completionOutcome: 'succeeded' as const,
                                        source: {
                                            sourceContractVersion: 1,
                                            supportedObservationTransports: ['checkpointedPull'],
                                            sourceConfigSchema: { type: 'object', additionalProperties: false },
                                            setupActionRef: { pluginId: settlingPluginId, localId: 'setup' },
                                        },
                                    },
                                },
                                ...['other', GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1].map(id => ({
                                    id,
                                    kind: 'event' as const,
                                    title: 'Other non-completing Event',
                                    payloadSchema: { type: 'object', additionalProperties: false },
                                    automation: {
                                        v: 1,
                                        eligible: true,
                                        source: {
                                            sourceContractVersion: 1,
                                            supportedObservationTransports: ['checkpointedPull'],
                                            sourceConfigSchema: { type: 'object', additionalProperties: false },
                                            setupActionRef: { pluginId: settlingPluginId, localId: 'setup' },
                                        },
                                    },
                                })),
                            ],
                        },
                    },
                },
            });
            await availability.claimCollectionWriters({
                accountId: custodian.id,
                input: {
                    manifest: {
                        schemaVersion: 2,
                        id: unrelatedPluginId,
                        version: '1.0.0',
                        displayName: 'Unrelated Plugin fixture',
                        engines: { happier: '^1.0.0' },
                        runtime: { apiVersion: 1 },
                        entrypoints: { daemon: './dist/index.js' },
                        contributes: {
                            actions: [
                                {
                                    id: 'setup',
                                    title: 'Choose source',
                                    scopes: ['global'],
                                    surfaces: ['plugin'],
                                    dangerLevel: 'safe',
                                    readOnly: true,
                                    execution: { target: 'daemon' },
                                    inputSchema: { type: 'object', additionalProperties: false },
                                    resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(
                                        1,
                                        { type: 'object', additionalProperties: false },
                                    ),
                                },
                                {
                                    id: 'run',
                                    title: 'Other contributed Action',
                                    scopes: ['global'],
                                    surfaces: ['plugin'],
                                    dangerLevel: 'safe',
                                    execution: { target: 'daemon' },
                                    inputSchema: { type: 'object', additionalProperties: false },
                                },
                            ],
                            events: [
                                {
                                    id: 'settled',
                                    kind: 'event',
                                    title: 'Unrelated Settled',
                                    payloadSchema: { type: 'object', additionalProperties: false },
                                    automation: {
                                        v: 1,
                                        eligible: true,
                                        source: {
                                            sourceContractVersion: 1,
                                            supportedObservationTransports: ['checkpointedPull'],
                                            sourceConfigSchema: { type: 'object', additionalProperties: false },
                                            setupActionRef: { pluginId: unrelatedPluginId, localId: 'setup' },
                                        },
                                    },
                                },
                            ],
                        },
                    },
                },
            });
            const observedAt = Date.now();
            await availability.reportMaterializations({
                accountId: custodian.id,
                publisherMachineId: machineId,
                input: {
                    expectedRevision: null,
                    snapshot: {
                        serverIdentityId,
                        machineId,
                        materializations: [
                            [settlingPluginId, materializationId],
                            [unrelatedPluginId, unrelatedMaterializationId],
                        ].map(([id, materialization]) => ({
                            serverIdentityId,
                            machineId,
                            pluginId: id,
                            materializationId: materialization,
                            version: '1.0.0',
                            sourceClass: 'bundledFirstParty' as const,
                            portableRelease: false,
                            uiArtifacts: [],
                            enabled: true,
                            trustState: 'trusted' as const,
                            observedAt,
                        })),
                    },
                },
            });

            const requesterMachineId = randomUUID();
            await db.machine.create({
                data: {
                    id: requesterMachineId,
                    accountId: requester.id,
                    metadata: '{}',
                },
            });

            const automationId = randomUUID();
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
            const sourceInstanceId = `contributed-source-${encryptionMode}`;
            await db.automationEventCatalogState.create({
                data: { accountId: requester.id, eventSourceDefinitionsRevision: 7n },
            });
            const serializedRecipe = serializeAutomationStoredDefinitionExecutionRecipeV1({
                v: 1,
                templateVersion: 1,
                template: encryptionMode === 'e2ee' && snapshot
                    ? {
                        t: 'encrypted',
                        c: sealAccountScopedBlobCiphertext({
                            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                            kind: 'automation_template_payload',
                            material: snapshot.material,
                            payload: { v: 1, prompt: 'contributed settlement e2ee' },
                            randomBytes: length => new Uint8Array(tweetnacl.randomBytes(length)),
                        }),
                    }
                    : { t: 'plain', v: { v: 1, prompt: 'contributed settlement plain' } },
                triggerEvidence: null,
                target: {
                    kind: 'newSession',
                    spawn: {
                        executionTarget: { serverId: serverIdentityId, machineId: requesterMachineId },
                        directory: { kind: 'path', path: '/tmp/am3-contributed' },
                        agentTarget: {
                            kind: 'agent',
                            identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
                        },
                    },
                },
            });
            if (serializedRecipe.kind !== 'available') {
                throw new Error('Contributed settlement recipe must serialize cleanly');
            }
            const sealDefinitionEnvelope = (localId: string) => JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                ...(encryptionMode === 'e2ee' && snapshot
                    ? {
                        mode: 'e2ee' as const, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                        material: snapshot.material,
                        randomBytes: length => new Uint8Array(tweetnacl.randomBytes(length)),
                    }
                    : { mode: 'plain' as const }),
                binding: {
                    v: 1,
                    automationId,
                    triggerId,
                    triggerRevision: 1,
                    triggerKind: 'pluginEvent',
                    eventRef: { pluginId: settlingPluginId, localId },
                    sourceSelectorId,
                },
                definition: {
                    v: 1,
                    sourceInstanceId,
                    sourceConfig: {},
                    displayLabel: 'Contributed workflow source',
                    filter: null,
                    maximumObservationAgeMs: null,
                },
            }));
            const storedDefinitionEnvelope = sealDefinitionEnvelope('settled');
            await db.automation.create({
                data: {
                    id: automationId,
                    accountId: requester.id,
                    name: `Contributed settlement (${encryptionMode})`,
                    enabled: true,
                    targetType: 'new_session',
                    templateCiphertext: serializedRecipe.serialized,
                    templateVersion: 1,
                    triggers: {
                        create: {
                            id: triggerId,
                            kind: 'pluginEvent',
                            enabled: true,
                            revision: 1,
                            eventPluginId: settlingPluginId,
                            eventLocalId: 'settled',
                            sourceSelectorId,
                            sourceContractVersion: 1,
                            observationTransport: 'checkpointedPull',
                            watcherMachineId: machineId,
                            watcherMachineInstallationId: installationId,
                            watcherPluginId: settlingPluginId,
                            watcherMaterializationId: materializationId,
                            definitionEnvelope: storedDefinitionEnvelope,
                        },
                    },
                },
            });
            await db.automationAssignment.create({
                data: { automationId, machineId: requesterMachineId, enabled: true },
            });

            const app = createAuthenticatedTestApp({ authentication: 'real' });
            registerAutomationEventRoutes(app);
            registerExternalActionRoutes(app, {
                dispatch: async () => ({ kind: 'invalid_request', errorCode: 'target_unavailable' }),
            });
            try {
                const requesterBearer = await auth.createToken(requester.id, undefined, {
                    signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
                });
                const custodianBearer = await auth.createToken(custodian.id, undefined, {
                    signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
                });
                const target = { kind: 'machine' as const, machineId };
                const mintEnvelope = (
                    mintRequestId: string,
                    action: { pluginId: string; localId: string },
                    actionInput: Record<string, unknown>,
                ) => {
                    const wrappedInput = { action, input: actionInput };
                    if (encryptionMode === 'plain') {
                        return { v: 1 as const, requestId: mintRequestId, target, input: wrappedInput };
                    }
                    return sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                        binding: {
                            serverIdentityId,
                            accountId: requester.id,
                            authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch },
                            actionId: 'action.invoke',
                            requestId: mintRequestId,
                            target,
                        },
                        input: wrappedInput,
                        material: snapshot!.material,
                        randomBytes: length => new Uint8Array(tweetnacl.randomBytes(length)),
                    });
                };

                const requestId = randomUUID();
                const primaryEnvelope = mintEnvelope(requestId, contributedAction, { secret: 'requester-private' });
                if (encryptionMode === 'e2ee') {
                    expect(JSON.stringify(primaryEnvelope)).not.toContain('requester-private');
                }
                const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1('action.invoke');
                const mintedPrimary = await app.inject({
                    method: 'POST',
                    url: mintPath,
                    headers: { authorization: `Bearer ${requesterBearer}` },
                    payload: { v: 1, machineId, envelope: primaryEnvelope },
                });
                expect(mintedPrimary.statusCode, mintedPrimary.body).toBe(200);
                const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(mintedPrimary.json());
                expect(authorization.binding.actionId).toBe('action.invoke');
                expect(authorization.binding.contributedActionId).toBe(contributedActionId);
                const requesterOperation = { authorizationToken: authorization.token, requestId };

                const otherRequestId = randomUUID();
                const otherEnvelope = mintEnvelope(otherRequestId, otherAction, {});
                const mintedOther = await app.inject({
                    method: 'POST',
                    url: mintPath,
                    headers: { authorization: `Bearer ${requesterBearer}` },
                    payload: { v: 1, machineId, envelope: otherEnvelope },
                });
                expect(mintedOther.statusCode, mintedOther.body).toBe(200);
                const otherAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse(mintedOther.json());
                const otherOperation = { authorizationToken: otherAuthorization.token, requestId: otherRequestId };

                // Forged caller-supplied contributedActionId and stripped V2 contributedAction must fail closed at Home mint.
                await expect(auth.mintExternalActionExecutionAuthorization({
                    serverIdentityId,
                    accountId: requester.id,
                    authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch },
                    machineId,
                    admittedMachineRole: 'manage',
                    actionId: 'action.invoke',
                    requestId: randomUUID(),
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(primaryEnvelope),
                    target,
                    contributedActionId,
                } as never, { input: { action: contributedAction, input: {} } })).rejects.toMatchObject({
                    code: 'credential_scope_denied',
                });
                if (primaryEnvelope.v === 2) {
                    const { contributedAction: _stripped, ...strippedEnvelope } = primaryEnvelope;
                    const strippedMint = await app.inject({
                        method: 'POST',
                        url: mintPath,
                        headers: { authorization: `Bearer ${requesterBearer}` },
                        payload: { v: 1, machineId, envelope: strippedEnvelope },
                    });
                    expect(strippedMint.statusCode).toBe(400);
                }

                const carrierRequestId = randomUUID();
                const carrierEnvelope = { v: 1 as const, requestId: carrierRequestId, target, input: {} };
                const carrier = await auth.mintExternalActionExecutionAuthorization({
                    serverIdentityId,
                    accountId: requester.id,
                    authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch },
                    machineId,
                    target,
                    actionId: ACTION_OPERATION_GET_ACTION_ID_V1,
                    requestId: carrierRequestId,
                    requesterOperationRead: true,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(carrierEnvelope),
                });
                const carrierOperation = { authorizationToken: carrier.token, requestId: carrierRequestId };

                const readPath = '/v1/automations/events/stored-definitions/read';
                const caller = {
                    pluginId: settlingPluginId,
                    materialization: { machineId, materializationId, pluginId: settlingPluginId },
                    occurrenceId: `contributed-occurrence-${encryptionMode}`,
                    sourceCustody: {
                        kind: 'bundled_first_party' as const,
                        packagedRuntime: { kind: 'cli_version_root' as const, versionRootId: 'fixture-cli' },
                    },
                    requesterOperation,
                };
                const unrelatedCaller = {
                    ...caller,
                    pluginId: unrelatedPluginId,
                    materialization: { machineId, materializationId: unrelatedMaterializationId, pluginId: unrelatedPluginId },
                };
                const post = async (url: string, body: unknown, signedInstallationId = installationId) =>
                    await app.inject({
                        method: 'POST',
                        url,
                        payload: body as Record<string, unknown>,
                        headers: {
                            Authorization: `Bearer ${custodianBearer}`,
                            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                                keyPair, machineId, installationId: signedInstallationId, path: url, body,
                            }),
                        },
                    });
                const read = async (
                    operation = requesterOperation,
                    signedInstallationId = installationId,
                    readCaller = caller,
                ) => await post(
                    readPath,
                    AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse({
                        v: 1,
                        caller: { ...readCaller, requesterOperation: operation },
                        input: { transport: { kind: 'checkpointedPull' } },
                    }),
                    signedInstallationId,
                );
                const verify = async (
                    operation = requesterOperation,
                    publisherAccountId = custodian.id,
                    settlement?: Readonly<{
                        pluginId: string;
                        materializationId: string;
                        eventRef?: Readonly<{ pluginId: string; localId: string }>;
                    }>,
                ) => {
                    const body = { caller: { requesterOperation: operation } };
                    return await verifyPluginInstallationPublisherHeader({
                        accountId: publisherAccountId,
                        requesterOperation: operation,
                        path: readPath,
                        required: true,
                        ...(settlement ? { settlement } : {}),
                        request: {
                            method: 'POST',
                            body,
                            headers: {
                                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                                    keyPair, machineId, installationId, path: readPath, body,
                                }),
                            },
                        },
                    });
                };

                const initialRead = await read();
                expect(initialRead.statusCode, initialRead.body).toBe(200);
                const parsedRead = AutomationEventStoredDefinitionsReadResultV1Schema.parse(initialRead.json());
                expect(parsedRead.definitions).toHaveLength(1);
                expect(parsedRead.definitions[0]).toMatchObject({
                    automationId,
                    triggerId,
                    triggerRevision: 1,
                    sourceSelectorId,
                });
                const project = await db.projectSource.create({ data: { createdByAccountId: requester.id,
                    owner: { kind: 'account', accountId: requester.id }, name: 'Preview Source fixture', audience: [], attachments: [] } });
                const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: requester.id,
                    header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
                const template = await db.deploymentEnvironment.create({ data: { createdByAccountId: requester.id,
                    projectSourceId: project.id, purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers',
                    contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 } });
                const runtime = await db.deploymentTargetLink.create({ data: { environmentId: template.id,
                    createdByAccountId: requester.id, role: 'runtime', state: 'deployed', sourceKind: 'host', hostTargetId: 'own-server',
                    targetKind: 'ownServer', contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 } });
                await db.deploymentEnvironment.update({ where: { id: template.id }, data: { runtimeTargetLinkId: runtime.id } });
                await db.automation.update({ where: { id: automationId }, data: { deploymentEnvironmentId: template.id,
                    deploymentPreviewRole: 'preview_admission' } });
                const sourceInstallationId = randomUUID();
                await db.machine.update({ where: { id: requesterMachineId }, data: { installationId: sourceInstallationId,
                    ...(encryptionMode === 'plain' ? { metadata: encodePlainMachineStoredContent({ host: 'session-source',
                        platform: 'linux', happyCliVersion: 'test', homeDir: '/home/requester', happyHomeDir: '/home/requester/.happier' }),
                    dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } : {}) } });
                const session = await db.session.create({ data: { accountId: requester.id,
                    tag: randomUUID(), metadata: '{}', encryptionMode } });
                await db.accessKey.create({ data: { accountId: requester.id, machineId: requesterMachineId, sessionId: session.id, data: 'source' } });
                const sourceWatcher = await db.pluginMachineMaterialization.create({ data: {
                    accountId: requester.id, serverIdentityId, machineId: requesterMachineId, materializationId: randomUUID(),
                    pluginId: settlingPluginId, version: '1.0.0', enabled: true, trustState: 'trusted',
                    sourceClass: 'bundledFirstParty', portableRelease: false, uiArtifacts: [], observedAt: new Date(),
                } });
                // Only the managed pull-request Event creates a preview (81b2bdbb5b8).
                await db.automationTrigger.update({ where: { id: triggerId }, data: { eventLocalId: GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1,
                    definitionEnvelope: sealDefinitionEnvelope(GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1), watcherMachineId: requesterMachineId,
                    watcherMachineInstallationId: sourceInstallationId, watcherMaterializationId: sourceWatcher.materializationId } });
                const previewAuthorization = (previewRequestId: string, agentSession: boolean) => auth.mintExternalActionExecutionAuthorization({
                    serverIdentityId, accountId: requester.id,
                    authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch },
                    machineId, target, actionId: DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, requestId: previewRequestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, target, requestId: previewRequestId, input: {} }),
                    deploymentPreparationAdmission: { operation: 'create', mode: 'apply', source: { id: project.id },
                        requestKey: randomUUID(), protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers',
                        preview: { templateEnvironmentId: template.id, expectedTemplateRevision: 1,
                            pullRequestId: '12345', runtimeTargetLinkId: runtime.id } },
                    ...(agentSession ? { sessionActionOrigin: { v: 1 as const, caller: { kind: 'session' as const,
                        sessionId: session.id, starterDepth: 0, turnDepth: 0 }, sourceTurnId: 'turn',
                        callerPermissionMode: null, requestId: previewRequestId }, sessionActionSource: {
                        machineId: requesterMachineId, installationId: sourceInstallationId } } : {}),
                }, { resolveCurrentSessionMachine: async () => requesterMachineId });
                const { requesterOperation: _requesterOperation, ...unsignedCaller } = caller;
                const selector = { automationId, triggerId, triggerRevision: 1, sourceSelectorId };
                const readPreview = (operation: typeof requesterOperation | undefined, previewEnvironmentId = template.id) => post(
                    readPath, AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse({ v: 1, previewEnvironmentId,
                        caller: { ...unsignedCaller, ...(operation ? { requesterOperation: operation } : {}) },
                        input: { transport: { kind: 'checkpointedPull' }, pageSize: 1, definition: selector },
                    }),
                );
                for (const agentSession of [false, true]) {
                    const previewRequestId = randomUUID();
                    const createAuthorization = await previewAuthorization(previewRequestId, agentSession);
                    const previewOperation = { authorizationToken: createAuthorization.token, requestId: previewRequestId };
                    const previewRead = await readPreview(previewOperation);
                    expect(previewRead.statusCode).toBe(200);
                    expect(previewRead.json()).toMatchObject({ kind: 'page', definitions: [{ ...selector,
                        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                            machineId: requesterMachineId, materializationId: sourceWatcher.materializationId, pluginId: settlingPluginId } },
                        deploymentPreview: { serverId: serverIdentityId, environmentId: template.id } }] });
                    expect((await readPreview(previewOperation, randomUUID())).statusCode).toBe(401);
                }
                const differentPerson = await readPreview(undefined);
                expect(differentPerson.statusCode).toBe(200);
                expect(differentPerson.json()).toMatchObject({ kind: 'page', definitions: [] });
                expect((await readPreview(requesterOperation)).statusCode).toBe(401);
                await db.automationTrigger.update({ where: { id: triggerId }, data: { eventLocalId: 'settled',
                    definitionEnvelope: storedDefinitionEnvelope, watcherMachineId: machineId,
                    watcherMachineInstallationId: installationId, watcherMaterializationId: materializationId } });
                await db.automation.update({ where: { id: automationId }, data: { deploymentEnvironmentId: null,
                    deploymentPreviewRole: null } });
                const eventDeclarationRelease: AutomationEventDeclarationReleaseV1 = parsedRead.eventDeclarationRelease;
                const unrelatedInitialRead = await read(requesterOperation, installationId, unrelatedCaller);
                expect(unrelatedInitialRead.statusCode, unrelatedInitialRead.body).toBe(200);
                const unrelatedEventDeclarationRelease = AutomationEventStoredDefinitionsReadResultV1Schema.parse(
                    unrelatedInitialRead.json(),
                ).eventDeclarationRelease;

                const admit = async (params: Readonly<{
                    operation?: typeof requesterOperation;
                    eventRef?: Readonly<{ pluginId: string; localId: string }>;
                    occurrenceId?: string;
                    includeDefinition?: boolean;
                }> = {}) => {
                    const eventRef = params.eventRef ?? { pluginId: settlingPluginId, localId: 'settled' };
                    const occurrenceId = params.occurrenceId ?? randomUUID();
                    const occurredAt = 1_723_247_200_000;
                    const observationReceivedAt = occurredAt + 1_000;
                    const accountRow = await db.account.findUniqueOrThrow({
                        where: { id: requester.id },
                        select: { seq: true },
                    });
                    const includeDefinition = params.includeDefinition ?? true;
                    const requestCaller = {
                        ...caller,
                        requesterOperation: params.operation ?? requesterOperation,
                    };
                    if (encryptionMode === 'e2ee' && snapshot && contentKeyFingerprint) {
                        const occurrenceEvidence = buildAutomationPluginEventOccurrenceEvidenceV1({
                            eventRef,
                            sourceSelectorId,
                            occurrenceId,
                            occurredAt,
                            payload: {},
                        });
                        const triggerEvidenceEnvelope = sealAutomationRunTriggerEvidenceEnvelopeV1({
                            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: snapshot.material,
                            evidence: {
                                ...occurrenceEvidence,
                                sourceInstanceId,
                                sourceContractVersion: 1,
                                observationReceivedAt,
                                filter: { version: null, result: 'matched' as const },
                            },
                            randomBytes: length => new Uint8Array(tweetnacl.randomBytes(length)),
                        });
                        const body = AutomationEventActionHttpRequestSchemasV1['automation.event.admit'].parse({
                            v: 1,
                            caller: requestCaller,
                            hostEvidence: {
                                v: 1,
                                t: 'encrypted',
                                accountCurrentness: {
                                    mode: 'e2ee',
                                    version: accountRow.seq,
                                    contentKeyFingerprint,
                                },
                                adoptedRevision: '7',
                                eventRef,
                                eventDeclarationRelease: eventRef.pluginId === unrelatedPluginId
                                    ? unrelatedEventDeclarationRelease
                                    : eventDeclarationRelease,
                                definitions: includeDefinition
                                    ? [{
                                        automationId,
                                        triggerId,
                                        triggerRevision: 1,
                                        sourceSelectorId,
                                        sourceContractVersion: 1,
                                        observationTransport: 'checkpointedPull',
                                        occurrenceKey: deriveAutomationOccurrenceKeyV1({
                                            triggerId,
                                            evidence: occurrenceEvidence,
                                        }),
                                        occurredAt,
                                        triggerEvidenceEnvelope,
                                        occurrenceEvidenceEqualityTag: deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({
                                            material: snapshot.material,
                                            accountId: requester.id,
                                            automationId,
                                            triggerId,
                                            evidence: occurrenceEvidence,
                                        }),
                                        outcome: { kind: 'matched' },
                                    }]
                                    : [],
                            },
                        });
                        return await post(AutomationEventActionHttpPathsV1['automation.event.admit'], body);
                    }
                    const body = AutomationEventActionHttpRequestSchemasV1['automation.event.admit'].parse({
                        v: 1,
                        caller: requestCaller,
                        input: {
                            eventRef,
                            occurrenceId,
                            occurredAt,
                            observationReceivedAt,
                            payload: {},
                            definitions: includeDefinition
                                ? [{ automationId, triggerId, triggerRevision: 1, sourceSelectorId }]
                                : [],
                        },
                        hostEvidence: {
                            v: 1,
                            t: 'plain',
                            accountCurrentness: {
                                mode: 'plain',
                                version: accountRow.seq,
                                contentKeyFingerprint: null,
                            },
                        },
                    });
                    return await post(AutomationEventActionHttpPathsV1['automation.event.admit'], body);
                };
                const reportStatus = async (operation = requesterOperation) => await post(
                    AutomationEventActionHttpPathsV1['automation.event.source.status.report'],
                    AutomationEventActionHttpRequestSchemasV1['automation.event.source.status.report'].parse({
                        v: 1,
                        caller: { ...caller, requesterOperation: operation },
                        input: {
                            kind: 'catalogReconciliation',
                            scope: { kind: 'checkpointedPull' },
                            observedRevision: '7',
                            adoptedRevision: '7',
                            state: 'current',
                            scanStartedAt: null,
                            nextRetryAt: null,
                        },
                    }),
                );
                const machineUpdateRequester = async () => await verifyExternalActionMachinePublicationRequester({
                    authorizationToken: authorization.token,
                    custodianAccountId: custodian.id,
                    machineId,
                    installationId,
                });

                // Pre-withdrawal baseline: creates Run #1 and proves current grant permits unrelated uses.
                const preAdmit = await admit({ occurrenceId: `pre-${randomUUID()}`, includeDefinition: true });
                expect(preAdmit.statusCode, preAdmit.body).toBe(200);
                const preResult = AutomationEventAdmitHttpResultV1Schema.parse(preAdmit.json());
                expect(preResult.results).toEqual([{ kind: 'admitted', runId: expect.any(String), checkpointSafe: true }]);
                const preRunId = preResult.results[0]?.kind === 'admitted' ? preResult.results[0].runId : '';
                expect(await read(requesterOperation, installationId, unrelatedCaller)).toMatchObject({ statusCode: 200 });
                expect((await reportStatus()).statusCode).toBe(200);
                expect((await admit({ eventRef: { pluginId: settlingPluginId, localId: 'other' } })).statusCode).toBe(200);
                expect(await machineUpdateRequester()).toBe(requester.id);
                expect((await read(carrierOperation)).statusCode).toBe(401);

                // Withdraw the requester's Machine grant completely.
                const removed = await inTx(tx => removeMachineAccessGrantInTx(tx, {
                    actorAccountId: custodian.id,
                    machineId,
                    principal: { kind: 'account', accountId: requester.id },
                }));
                expect(removed.kind).toBe('removed');
                expect(await resolveMachineAdmission({
                    actorAccountId: requester.id,
                    machineId,
                    requiredRole: 'use',
                })).toMatchObject({ kind: 'denied' });

                // AM3: after grant withdrawal, only the settling plugin's completing Event read/admit succeeds
                // for the admitted contributed Action and actually persists a downstream AutomationRun.
                const postRead = await read();
                expect(postRead.statusCode, postRead.body).toBe(200);
                expect(AutomationEventStoredDefinitionsReadResultV1Schema.parse(postRead.json()).definitions).toHaveLength(1);

                const postOccurrenceId = `post-${randomUUID()}`;
                const settledAdmit = await admit({ occurrenceId: postOccurrenceId, includeDefinition: true });
                expect(settledAdmit.statusCode, settledAdmit.body).toBe(200);
                const postResult = AutomationEventAdmitHttpResultV1Schema.parse(settledAdmit.json());
                expect(postResult.results).toEqual([{ kind: 'admitted', runId: expect.any(String), checkpointSafe: true }]);
                const postRunId = postResult.results[0]?.kind === 'admitted' ? postResult.results[0].runId : '';
                expect(postRunId).not.toBe(preRunId);

                const persistedRun = await db.automationRun.findUniqueOrThrow({
                    where: { id: postRunId },
                    include: { assignments: { select: { machineId: true } } },
                });
                expect(persistedRun).toMatchObject({
                    id: postRunId,
                    accountId: requester.id,
                    automationId,
                    triggerId,
                    causeKind: 'trigger',
                    causeTriggerKind: 'pluginEvent',
                    causeEventPluginId: settlingPluginId,
                    causeEventLocalId: 'settled',
                    assignments: [{ machineId: requesterMachineId }],
                });
                expect(JSON.parse(persistedRun.triggerEvidenceEnvelope ?? 'null')).toMatchObject({
                    t: encryptionMode === 'e2ee' ? 'encrypted' : 'plain',
                });
                expect(await db.automationRun.count({ where: { accountId: requester.id } })).toBe(2);

                await expect(verify(requesterOperation, custodian.id, { pluginId: settlingPluginId, materializationId })).resolves.toEqual({
                    machineId,
                    installationId,
                    requesterOperation: { accountId: requester.id, custodianAccountId: custodian.id, requestId },
                });
                await expect(verify(requesterOperation, custodian.id, {
                    pluginId: settlingPluginId,
                    materializationId,
                    eventRef: { pluginId: settlingPluginId, localId: 'settled' },
                })).resolves.toEqual({
                    machineId,
                    installationId,
                    requesterOperation: { accountId: requester.id, custodianAccountId: custodian.id, requestId },
                });

                // Strictly every non-settlement path stays refused (401 / null) after withdrawal.
                await expect(verify()).rejects.toBeInstanceOf(PluginInstallationPublisherProofError);
                await expect(verify(requesterOperation, custodian.id, {
                    pluginId: settlingPluginId,
                    materializationId,
                    eventRef: { pluginId: settlingPluginId, localId: 'wrong-action' },
                })).rejects.toBeInstanceOf(PluginInstallationPublisherProofError);
                await expect(verify(requesterOperation, custodian.id, {
                    pluginId: unrelatedPluginId,
                    materializationId: unrelatedMaterializationId,
                })).rejects.toBeInstanceOf(PluginInstallationPublisherProofError);

                expect((await admit({ eventRef: { pluginId: settlingPluginId, localId: 'wrong-action' } })).statusCode,
                    'settling plugin Event completing a different contributed Action').toBe(401);
                expect((await read(otherOperation)).statusCode,
                    'different contributed action.invoke root reading settling plugin catalog').toBe(401);
                expect((await admit({ operation: otherOperation, includeDefinition: true })).statusCode,
                    'different contributed action.invoke root admitting settling Event').toBe(401);
                expect((await admit({ eventRef: { pluginId: settlingPluginId, localId: 'other' } })).statusCode,
                    'non-completing Event of settling plugin').toBe(401);
                expect((await read(requesterOperation, installationId, unrelatedCaller)).statusCode,
                    'unrelated plugin catalog').toBe(401);
                expect((await admit({
                    eventRef: { pluginId: unrelatedPluginId, localId: 'settled' },
                })).statusCode, 'foreign eventRef under settling plugin caller').toBe(401);
                expect((await reportStatus()).statusCode, 'source status report').toBe(401);
                expect(await machineUpdateRequester(), 'socket Machine update publication').toBeNull();
                expect((await read(carrierOperation)).statusCode, 'read/cancel carrier').toBe(401);
                expect((await read(requesterOperation, randomUUID())).statusCode, 'another installation').toBe(401);
                expect((await read({ ...requesterOperation, requestId: randomUUID() })).statusCode, 'another requestId').toBe(401);

                const newMintAfterWithdrawal = await app.inject({
                    method: 'POST',
                    url: mintPath,
                    headers: { authorization: `Bearer ${requesterBearer}` },
                    payload: { v: 1, machineId, envelope: mintEnvelope(randomUUID(), contributedAction, {}) },
                });
                expect(newMintAfterWithdrawal.statusCode).toBe(409);
                expect(await db.automationRun.count({ where: { accountId: requester.id } })).toBe(2);
            } finally {
                await app.close();
            }
        },
    );
});
