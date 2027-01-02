import { machineRegistrationKeys } from "../../../testkit/machineRegistrationKeys.testkit";
import { signMachineInstallationMessage } from '@happier-dev/protocol/machines/identity/installationSignature';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { createManagedPolicyCensusProofV1 } from '@happier-dev/protocol/machines/managed/managedPolicySignature';
import { AutomationTriggerIdSchema, AutomationV3WorkerClaimResponseSchema } from '@happier-dev/protocol';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { signPluginInstallationPublisherHeader } from '../../../../../cli/src/plugins/installations/publisherProof';
import { createConnectedAccountPurposeBindingOwner } from '../../../../../cli/src/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { ManagedMachinePresetRecipientCensusResultV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { deleteQualifiedConnectedServiceCredential, mutateQualifiedConnectedServiceCredential,
    readQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { createAutomation } from '@/app/automations/automationCrudService';
import { getWorkflowPublicationAudienceInTx } from '@/app/workflows/workflowPublicationAudience';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import {
    WORKFLOW_RUN_STORAGE_HTTP_PATH, sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { MANAGED_PENDING_ACQUISITIONS_HEADER_V1 } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { ManagedListOutputV1Schema, managedMachineActionEndpointPathV1, type ManagedEnrollmentCorrelationV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { claimTerminalProvisioningV3Response } from '@happier-dev/protocol/crypto/terminalProvisioningV2';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { decodeBase64, encodeBase64, encodeHex } from 'privacy-kit';
import { MACHINE_PLAIN_DATA_KEY_MARKER, computeContentPublicKeyFingerprint, encodePlainMachineStoredContent, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { sealTerminalProvisioningV3Payload, sealTerminalProvisioningV3TokenOnlyPayload } from '@happier-dev/protocol/crypto/terminalProvisioningV2';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveManagedRestrictedMachineIdV1, ManagedRestrictedEnrollmentContextV1Schema } from '@happier-dev/protocol/machines/enrollmentV1';
import { sealMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { encodeBase64 as encodeProtocolBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealMachineInstallationKeySelfBindingV1, signMachineInstallationBindingV1, signMachineInstallationBindingV3,
    tagMachineInstallationPairingCandidateV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { TerminalApprovalSuccessSchema } from '@happier-dev/protocol/auth/terminalApproval';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { ManagedAdmissionOutputV1Schema, type ManagedAcquireInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_SERVER_ENROLLMENT_IDENTITY_V1 } from '@happier-dev/protocol/machines/managed/enrollmentIdentityV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1, MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1, MANAGED_REBUILD_ACTION_ID_V1, MANAGED_RETENTION_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { db } from '@/storage/db';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import * as inTxModule from '@/storage/inTx';
import { auth } from '@/app/auth/auth';
import { readExternalActionManagedRecoveryAdmission } from '@/app/auth/externalActionManagedAdmission';
import { cancelManagedCreation, readManagedPairingBinding } from './managedRead';
import { readManagedEnrollmentAccessInTx } from './restrictedControllerEnrollment';
import { resolveCanonicalMachineId } from '@happier-dev/protocol/machines/identity/canonicalMachineId';
import { admitManagedControl, reportManagedIntent, submitManagedIntent } from './managedMutations';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerTerminalAuthRequestRoutes } from '@/app/api/routes/auth/registerTerminalAuthRequestRoutes';
import { resolveTerminalAuthRequestPolicyFromEnv } from '@/app/api/routes/auth/terminalAuthRequestPolicy';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createReleaseLessDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { defineMachineProvisionerSchemas, MachineProvisionerCheckResultProtocolV1Schema, MachineProvisionerBootstrapCarrierV1Schema,
    MachineProvisionerObservationV1Schema, MachineProvisionerPowerResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { formatManagedBootstrapReasonV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { machinePresetOccupiedSlotsWhere } from './machinePresetService';
import { storeOpaquePresetLaunch } from './managedRows';

const sendPush = vi.hoisted(() => vi.fn(async (messages: unknown[]) => messages.map(() => ({ status: 'ok' }))));
vi.mock('expo-server-sdk', () => ({ Expo: class {
    static isExpoPushToken() { return true; }
    chunkPushNotifications(messages: unknown[]) { return [messages]; }
    async sendPushNotificationsAsync(messages: unknown[]) { return await sendPush(messages); }
    async getPushNotificationReceiptsAsync() { return {}; }
} }));

// P03 ORCH 10:07 UTC / SECURITY-BATCH-PQC-1210 10:55 UTC: atomic approval and all route controls.
// The ordinary present-user pairing gate must remain intact. No internal services are mocked.
describe('managed guest pairing by a terminal-paired Full controller', () => {
    const homeId = `srv_${'a'.repeat(32)}`;
    const path = '/v1/machines/managed/controller/enrollment-context';
    const postgres = process.env.HAPPIER_DB_PROVIDER === 'postgres' && Boolean(process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID);
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    const statements: string[] = [];
    let observeSqliteStatement: ((sql: string) => void) | undefined;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ onSqliteStatementAttempt: sql => {
            statements.push(sql);
            observeSqliteStatement?.(sql);
        }, tempDirPrefix: 'happier-managed-pairing-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId, AUTH_REQUIRED_LOGIN_PROVIDERS: '',
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: 'true' } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    const sealMachineKey = (recipientPublicKey: Uint8Array) => new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy',
        dataKey: tweetnacl.randomBytes(32), recipientPublicKey, randomBytes: tweetnacl.randomBytes }));
    type PairingController = Readonly<{ accountId: string; machineId: string; installationId: string; publicKey: Uint8Array }>;

    async function fixture(cloud = false, rootAuthKind: 'terminal' | 'account' = 'terminal', guestProcess = false, encrypted = false,
        starter?: 'app' | 'machine-account', cloudDefaultAccess: 'full' | 'restricted' = 'restricted',
        controllerSignIn: 'terminal' | 'key-challenge' = 'terminal',
        prepareController?: (controller: PairingController) => Promise<void>) {
        const content = encrypted ? tweetnacl.box.keyPair() : null;
        const contentBinding = content ? createSignedAccountContentBinding(content.publicKey) : null;
        const account = await db.account.create({ data: { encryptionMode: encrypted ? 'e2ee' : 'plain', ...contentBinding,
            ...(cloud || starter === 'app' ? { cloudMachineDefaultAccess: cloudDefaultAccess } : {}) } });
        const hostToken = controllerSignIn === 'terminal' ? await auth.createToken(account.id, undefined,
            { kind: 'terminal', authority: 'account_automation', signIn: 'new' })
            : await inTxModule.inTx(tx => auth.createKeyChallengeTokenInTx(tx, account.id, undefined, {
                kind: 'account', authority: 'present_user', signIn: 'new', signInMethod: 'key_challenge',
                authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
            }));
        const verified = await auth.verifyToken(hostToken);
        if (!verified?.signIn?.id) throw new Error('Expected a recorded controller sign-in');
        const keys = installationKeyPairFixture();
        const host = await db.machine.create({ data: { id: randomUUID(), accountId: account.id,
            signInId: verified.signIn.id, active: true, accessClass: 'full', installationId: randomUUID(),
            installationMlDsa65PublicKey: keys.publicKey, pluginMaterializationRevision: 1n,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
            ...(content ? { metadata: 'encrypted-controller', dataEncryptionKey: sealMachineKey(content.publicKey) } : {
                metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux' }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) }) } });
        const controller = { machineId: host.id, installationId: host.installationId! };
        await prepareController?.({ ...controller, accountId: account.id, publicKey: keys.publicKey });
        const launch = defineProtocolObject({ image: defineProtocolString({ minLength: 1 }) }, { policy: "closed" });
        const native = defineProtocolObject({ id: defineProtocolString({ minLength: 1 }) }, { policy: "closed" });
        const roles = defineMachineProvisionerSchemas({ launch, resource: native });
        const actions = [
            { id: "check", inputSchema: roles.checkInput.jsonSchema, resultSchema: MachineProvisionerCheckResultProtocolV1Schema.jsonSchema },
            { id: "acquire", inputSchema: roles.acquireInput.jsonSchema, resultSchema: roles.acquireResult.jsonSchema },
            { id: "bootstrap", inputSchema: roles.bootstrapInput.jsonSchema, resultSchema: MachineProvisionerBootstrapCarrierV1Schema.jsonSchema },
            { id: "inspect", inputSchema: roles.resourceInput.jsonSchema, resultSchema: MachineProvisionerObservationV1Schema.jsonSchema },
            { id: "destroy", inputSchema: roles.resourceInput.jsonSchema, resultSchema: MachineProvisionerPowerResultV1Schema.jsonSchema },
            { id: "rebuild", inputSchema: roles.rebuildInput.jsonSchema, resultSchema: roles.rebuildResult.jsonSchema },
            { id: "power", inputSchema: roles.powerInput.jsonSchema, resultSchema: MachineProvisionerPowerResultV1Schema.jsonSchema },
        ];
        const manifest = PluginManifestV2Schema.parse({ schemaVersion: 2, id: "fixture.compute", version: "1.0.0", displayName: "Managed integration fixture", engines: { happier: "^1.0.0" }, runtime: { apiVersion: 1 }, contributes: {
            machineProvisioners: [{ id: "compute", title: "Guest", icon: "machine", resourceKind: "vm", schemaVersion: 1, launchSchema: launch.jsonSchema, resourceSchema: native.jsonSchema, platforms: ["linux"], prerequisites: [], billing: { location: cloud ? 'cloud' : 'local', stoppedBilling: cloud ? 'billed' : 'not-billed' }, retention: { supportedIntents: ["start", "stop", "delete", "resume", "rebuild"] }, actions: { check: "check", acquire: "acquire", bootstrap: "bootstrap", inspect: "inspect", power: "power", rebuild: "rebuild", destroy: "destroy" } }],
            actions: actions.map(action => ({ ...action, title: action.id, execution: { target: "daemon" }, surfaces: ["plugin"], scopes: ["global"], dangerLevel: "safe" })),
        } });
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.accountPluginIntent.create({ data: { accountId: account.id, pluginId: manifest.id, enabled: true, writableCollections: [], releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.create({ data: { accountId: account.id, serverIdentityId: homeId, machineId: controller.machineId, materializationId: controller.installationId, pluginId: manifest.id, version: manifest.version, sourceClass: "bundledFirstParty", portableRelease: false, archiveDigestSha256: declaration.manifestDigestSha256, uiArtifacts: [], enabled: true, trustState: "trusted", observedAt: new Date() } });
        const input = { enrollmentIdentity: starter && cloud && encrypted ? MANAGED_SERVER_ENROLLMENT_IDENTITY_V1
            : guestProcess ? { kind: 'guestProcess', role: 'sandbox' } : { kind: 'existingUser', role: 'adopted' }, selection: {
            kind: 'one-off', homeId, controller, launch: { provider: { pluginId: manifest.id, localId: 'compute' },
                schemaVersion: 1, name: 'Guest', choices: { image: 'linux' } },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: starter === 'app' } } satisfies ManagedAcquireInputV1;
        const requestId = randomUUID();
        const target = { kind: 'machine', machineId: host.id } as const;
        const envelope = { v: 1, requestId, target, input } as const;
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        const observedAuth: Array<{ url: string; authSignInId: string | undefined; boundMachineSignInId: string | undefined }> = [];
        app.addHook('preSerialization', async request => {
            if (request.url === path || request.url === '/v1/machines/managed/controller/admit') {
                observedAuth.push({
                    url: request.url,
                    authSignInId: request.authSignInId,
                    boundMachineSignInId: request.externalActionBoundMachineSignInId,
                });
            }
        });
        // Runs between the request's authentication and the approval's own transaction.
        const afterAuthentication: { run?: () => Promise<void> } = {};
        app.addHook('onRoute', route => {
            if (route.url !== path) return;
            route.preHandler = [route.preHandler ?? []].flat().concat(async () => { await afterAuthentication.run?.(); });
        });
        const terminalAuthPolicy = resolveTerminalAuthRequestPolicyFromEnv(process.env);
        registerTerminalAuthRequestRoutes(app, { terminalAuthPolicy,
            isTerminalAuthExpired: created => Date.now() >= created.getTime() + terminalAuthPolicy.ttlMs });
        // machinesRoutes includes registerManagedMachineRoutes; avoid duplicate registration.
        machinesRoutes(app);
        registerAutomationV3Routes(app);
        registerWorkflowRunStorageRoutes(app);
        registerAccountProfileRoute(app);
        if (starter) registerExternalActionRoutes(app);
        onTestFinished(() => app.close());
        const mintAppStart = async (input: ManagedAcquireInputV1, requestId: string) => {
            const token = await auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
            const authentication = { kind: 'account', tokenEpoch: account.tokenEpoch } as const;
            if (starter === 'machine-account') {
                const signInId = (await auth.verifyToken(token))?.signIn?.id;
                if (!signInId) throw new Error('Expected recorded Account sign-in');
                await db.machine.create({ data: { id: randomUUID(), accountId: account.id, signInId, metadata: 'encrypted-source' } });
            }
            const request = encrypted ? sealExternalActionRequestV2({
                binding: { serverIdentityId: homeId, accountId: account.id, authentication, actionId: MANAGED_ACQUIRE_ACTION_ID_V1, requestId, target },
                input, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                material: { type: 'dataKey', machineKey: new Uint8Array(randomBytes(32)) }, randomBytes,
            }) : { v: 1, input, requestId, target };
            const answer = await app.inject({ method: 'POST', url: `/v1/actions/${MANAGED_ACQUIRE_ACTION_ID_V1}/execution-authorization`,
                headers: headers(token), payload: { v: 1, machineId: host.id, envelope: request } });
            expect(answer.statusCode, answer.body).toBe(200);
            return ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: answer.json().token, binding: answer.json().binding });
        };
        const root = starter ? await mintAppStart(input, requestId) : await auth.mintExternalActionExecutionAuthorization({ accountId: account.id, serverIdentityId: homeId,
            machineId: host.id, actionId: MANAGED_ACQUIRE_ACTION_ID_V1, requestId, target,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            authentication: { kind: rootAuthKind, tokenEpoch: account.tokenEpoch } }, { input });
        const signed = (url: string, payload: Record<string, unknown>, authorization = root,
            effectActionId: typeof MANAGED_ACQUIRE_ACTION_ID_V1 | typeof MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1 | typeof MANAGED_REBUILD_ACTION_ID_V1 = MANAGED_ACQUIRE_ACTION_ID_V1) => app.inject({ method: 'POST', url, payload,
            headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(authorization.binding.target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId, target: authorization.binding.target, installationId: controller.installationId,
                    requestId: authorization.binding.requestId, method: 'POST', path: url, body: payload, privateKey: keys.secretKey }),
            } });
        if (starter === 'app' && encrypted) {
            const changed = await signed('/v1/machines/managed/controller/admit', { requestId,
                input: { ...input, selection: { ...input.selection, wakeOnAcceptedMessage: false } }, continuationPresent: false });
            expect(changed.statusCode, changed.body).toBe(409);
            expect(changed.json()).toMatchObject({ code: 'request_conflict' });
        }
        const admission = await signed('/v1/machines/managed/controller/admit', { requestId, input, continuationPresent: false });
        expect(admission.statusCode, admission.body).toBe(200);
        const { machine } = ManagedAdmissionOutputV1Schema.parse(admission.json());
        const original = { homeId, managedId: machine.id, requestId, controller, expectedIntentRevision: 0 };
        const submitted = await signed('/v1/machines/managed/controller/submit', original);
        expect(submitted.statusCode, submitted.body).toBe(200);
        const resource = { contributionRef: input.selection.launch.provider, schemaVersion: 1, value: { id: randomUUID() } };
        const reported = await signed('/v1/machines/managed/controller/report', { ...original, result: { kind: 'bound', resource } });
        expect(reported.statusCode, reported.body).toBe(200);
        const correlation = { ...original, resource };
        // Known-good control proves signed admission and current enrollment context before testing the new branch.
        const context = await signed(path, correlation);
        expect(context.statusCode, context.body).toBe(200);

        async function guest() {
            const pair = tweetnacl.box.keyPair();
            const keys = installationKeyPairFixture();
            const machineId = randomUUID();
            const installationId = randomUUID();
            const xwing = await createXWingDraft11Recipient(new Uint8Array(randomBytes(32)));
            const publicKey = encodeBase64(pair.publicKey);
            const secret = randomBytes(32);
            const claimBytes = randomBytes(32);
            const claimSecret = claimBytes.toString('base64url');
            const installationBindingCandidate = tagMachineInstallationPairingCandidateV1({
                candidate: { v: 1, machineId, installationId,
                    installationMlDsa65Pk: encodeProtocolBase64(keys.publicKey, 'base64url'),
                    installationXWingPk: encodeProtocolBase64(xwing.publicKey, 'base64url') },
                pairingSecret: secret, terminalPublicKey: pair.publicKey,
            });
            const requested = await app.inject({ method: 'POST', url: '/v1/auth/request', payload: {
                publicKey, supportsV2: true, claimSecretHash: createHash('sha256').update(claimBytes).digest('base64url'),
                installationBindingCandidate } });
            expect(requested.statusCode, requested.body).toBe(200);
            const answer = { terminalEphemeralPublicKey: pair.publicKey,
                pairingSecret: secret, createdAtMs: Date.now(), expiresAtMs: Date.now() + terminalAuthPolicy.ttlMs,
                randomBytes: (length: number) => new Uint8Array(randomBytes(length)) };
            const response = encodeBase64(content
                ? sealTerminalProvisioningV3Payload({ ...answer, contentPrivateKey: content.secretKey, contentRoot: tweetnacl.randomBytes(32) })
                : sealTerminalProvisioningV3TokenOnlyPayload(answer));
            return { publicKey, publicKeyHex: encodeHex(pair.publicKey), response, responseKind: content ? 'dataKey' as const : 'tokenOnly' as const,
                claimSecret, machineId, installationId, keys, pair,
                pairing: { secretB64Url: secret.toString('base64url'), createdAtMs: answer.createdAtMs, expiresAtMs: answer.expiresAtMs } };
        }
        const approve = (candidate: Awaited<ReturnType<typeof guest>>, extra: Record<string, unknown> = {}) => signed(path,
            { ...correlation, pairingApproval: { publicKey: candidate.publicKey, machineId: candidate.machineId, installationId: candidate.installationId, response: candidate.response,
                responseKind: candidate.responseKind, ...extra } });
        async function prepareRetry(candidate: Awaited<ReturnType<typeof guest>>) {
            const retryRequestId = randomUUID();
            const retryInput = { homeId, managedId: correlation.managedId, expectedIntentRevision: correlation.expectedIntentRevision };
            const retryEnvelope = { v: 1, requestId: retryRequestId, target, input: retryInput } as const;
            const retry = await auth.mintExternalActionExecutionAuthorization({ accountId: account.id, serverIdentityId: homeId,
                machineId: host.id, actionId: MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1, requestId: retryRequestId, target,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(retryEnvelope),
                managedAdmission: readExternalActionManagedRecoveryAdmission(MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1, retryEnvelope),
                authentication: { kind: 'terminal', tokenEpoch: account.tokenEpoch } }, { input: retryInput });
            return () => signed(path, { ...correlation, pairingApproval: {
                publicKey: candidate.publicKey, machineId: candidate.machineId, installationId: candidate.installationId,
                response: candidate.response, responseKind: candidate.responseKind,
            } }, retry, MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1);
        }
        async function approveViaRebuild(candidate: Awaited<ReturnType<typeof guest>>, rebuildRequest: Awaited<ReturnType<typeof submitRebuild>>['current']) {
            const { requestId, expectedIntentRevision } = rebuildRequest;
            const input = { homeId, managedMachineId: correlation.managedId, expectedRevision: expectedIntentRevision - 1,
                kind: 'rebuild', reviewedEffectDigest: 'reviewed' } as const;
            const envelope = { v: 1, requestId, target, input } as const;
            const authorization = await auth.mintExternalActionExecutionAuthorization({ accountId: account.id, serverIdentityId: homeId,
                machineId: host.id, actionId: MANAGED_REBUILD_ACTION_ID_V1, requestId, target,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                authentication: { kind: 'terminal', tokenEpoch: account.tokenEpoch } }, { input });
            return signed(path, { ...correlation, ...rebuildRequest, pairingApproval: {
                publicKey: candidate.publicKey, machineId: candidate.machineId, installationId: candidate.installationId,
                response: candidate.response, responseKind: candidate.responseKind,
            } }, authorization, MANAGED_REBUILD_ACTION_ID_V1);
        }
        const pending = async (candidate: Awaited<ReturnType<typeof guest>>) => {
            expect(await db.terminalAuthRequest.findUniqueOrThrow({ where: { publicKey: candidate.publicKeyHex } }))
                .toMatchObject({ response: null, responseAccountId: null });
        };
        const approveViaRetry = async (candidate: Awaited<ReturnType<typeof guest>>) => (await prepareRetry(candidate))();
        return { app, account, contentBinding, host, hostToken, signInId: verified.signIn.id, correlation, signed, guest, approve, approveViaRetry, approveViaRebuild, prepareRetry, pending,
            launch: input.selection.launch, observedAuth, afterAuthentication, installationKeys: keys, mintAppStart };
    }
    type Fixture = Awaited<ReturnType<typeof fixture>>;
    type Guest = Awaited<ReturnType<Fixture['guest']>>;
    async function accept(f: Fixture, guest: Awaited<ReturnType<Fixture['guest']>>) {
        const approved = await f.approve(guest);
        expect(approved.statusCode, approved.body).toBe(200);
        expect(TerminalApprovalSuccessSchema.parse(approved.json())).toEqual({ success: true });
    }
    const claim = (f: Fixture, guest: Guest) => f.app.inject({ method: 'POST', url: '/v1/auth/request/claim',
            payload: { publicKey: guest.publicKey, claimSecret: guest.claimSecret } });
    const headers = (token: string) => ({ authorization: `Bearer ${token}`,
        ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) });
    async function claimToken(f: Fixture, guest: Guest) {
        const claimed = await claim(f, guest);
        expect(claimed.statusCode, claimed.body).toBe(200);
        expect(claimed.json()).toMatchObject({ state: 'authorized', response: guest.response });
        const token: string = claimed.json().token;
        expect(token).toEqual(expect.any(String));
        expect(await auth.verifyToken(token)).toMatchObject({ userId: f.account.id, authTokenKind: 'terminal', authTokenMintedAuthority: 'account_automation' });
        return token;
    }
    function register(f: Fixture, guest: Guest, token: string, overrides: {
        id?: string; installationId?: string; invalidProof?: boolean; managedEnrollment?: ManagedEnrollmentCorrelationV1 | null;
    } = {}) {
        const id = overrides.id ?? guest.machineId;
        const installationId = overrides.installationId ?? guest.installationId;
        const { contentBinding } = f;
        const contentPublicKeyFingerprint = contentBinding ? computeContentPublicKeyFingerprint(contentBinding.contentPublicKey) : undefined;
        return f.app.inject({ method: 'POST', url: '/v1/machines', headers: headers(token),
            payload: { id, ...(contentBinding ? { metadata: 'encrypted-guest', contentPublicKeyFingerprint,
                dataEncryptionKey: encodeBase64(sealMachineKey(contentBinding.contentPublicKey)),
                contentPublicKey: encodeBase64(contentBinding.contentPublicKey), contentPublicKeySig: encodeBase64(contentBinding.contentPublicKeySig),
            } : { metadata: encodePlainMachineStoredContent({ host: 'guest', platform: 'linux' }),
                dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER }), installationId, ...machineRegistrationKeys(guest.keys),
                installationProof: signMachineInstallationProof({ payload: { version: 1, ...machineRegistrationKeys(guest.keys), machineId: id, installationId,
                    accountId: f.account.id, ...(contentPublicKeyFingerprint ? { contentPublicKeyFingerprint } : {}) }, privateKey: overrides.invalidProof ? tweetnacl.sign.keyPair().secretKey : guest.keys.secretKey }),
                ...(overrides.managedEnrollment === null ? {} : { managedEnrollment: overrides.managedEnrollment ?? f.correlation }) } });
    }
    async function enroll(f: Fixture, guest: Guest) {
        const token = await claimToken(f, guest);
        for (const url of ['/v1/machines', '/v1/account/profile']) {
            const before = await f.app.inject({ method: 'GET', url, headers: headers(token) });
            expect(before.statusCode, before.body).toBe(403);
        }
        const registered = await register(f, guest, token);
        expect(registered.statusCode, registered.body).toBe(200);
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: f.correlation.managedId } }))
            .toMatchObject({ enrolledMachineId: guest.machineId });
        const authRequest = await db.terminalAuthRequest.findUniqueOrThrow({ where: { publicKey: guest.publicKeyHex } });
        expect(await db.machine.findUniqueOrThrow({ where: { id: guest.machineId } }))
            .toMatchObject({ signInId: authRequest.id, installationId: guest.installationId, accessClass: 'full' });
        const after = await f.app.inject({ method: 'GET', url: '/v1/machines', headers: headers(token) });
        expect(after.statusCode, after.body).toBe(200);
    }

    function publisherPost(f: Fixture, url: string, payload: object, signer: {
        token: string; machineId: string; installationId: string; privateKey: Uint8Array;
    } = { token: f.hostToken, ...f.correlation.controller, privateKey: f.installationKeys.secretKey }) {
        return f.app.inject({ method: 'POST', url, payload, headers: {
            ...headers(signer.token),
            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: signPluginInstallationPublisherHeader({
                identity: { installationId: signer.installationId, privateKey: signer.privateKey },
                machineId: signer.machineId, path: url, body: payload,
            }),
        } });
    }

    async function saveScheduledFixture(payerMode?: 'plain' | 'e2ee') {
        const mode = payerMode ?? 'plain';
        const f = await fixture(false, 'terminal', false, mode === 'e2ee');
        if (mode === 'e2ee') await createRotatedE2eeAccount({ existingAccountId: f.account.id });
        const payer = { accountId: f.account.id, ref: { service: { pluginId: 'fixture.compute', localId: 'billing' }, accountId: 'payer' } };
        const purpose = { consumer: f.launch.provider, purpose: 'payer' };
        const savedPayer = payerMode ? await mutateQualifiedConnectedServiceCredential({
            ...payer, authenticationModeId: 'api-key', expectedCredentialRevision: null,
            content: mode === 'plain' ? { t: 'plain', v: { token: 'fixture-only' } }
                : { t: 'encrypted', c: Buffer.alloc(64, 13).toString('base64') },
            metadata: { kind: 'token', scopes: [] },
        }) : undefined;
        if (savedPayer && savedPayer.status !== 'written') throw new Error(`Payer fixture write failed: ${savedPayer.status}`);
        const starter = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Scheduled computers' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: presetOwner.id, role: 'owner' },
            { teamId: team.id, accountId: f.account.id, role: 'admin' },
            { teamId: team.id, accountId: starter.id, role: 'member' },
        ] });
        const token = await auth.createToken(f.account.id, undefined,
            { kind: 'account', authority: 'present_user', signIn: 'new' });
        const presetId = randomUUID();
        const target = { homeId, owner: { kind: 'team', teamId: team.id }, controller: f.correlation.controller } as const;
        const definition = { v: 1 as const, name: 'Scheduled computer', launch: { ...f.launch,
            ...(savedPayer ? { credentials: [{ purpose, account: payer.ref }] } : {}) } };
        const sealed = mode === 'plain' ? await sealManagedMachinePresetContentV1({ presetId, mode, content: definition }) : await (async () => {
            const response = await f.app.inject({ method: 'POST', url: '/v1/machines/presets/recipient-census', headers: headers(token), payload: target });
            expect(response.statusCode, response.body).toBe(200);
            const census = ManagedMachinePresetRecipientCensusResultV1Schema.parse(response.json());
            if (census.kind !== 'ready') throw new Error(`Unexpected refusal ${census.code}`);
            return await sealManagedMachinePresetContentV1({ presetId, mode, homeId, actor: null, teamId: team.id,
                content: definition, recipientCensus: census.recipients, randomBytes: tweetnacl.randomBytes });
        })();
        const preset = await f.app.inject({ method: 'POST', url: '/v1/machines/presets/create', headers: headers(token), payload: {
            ...target, id: presetId, contentEncryptionMode: mode, teamAcquireDelegated: true, retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: false, ...sealed,
        } });
        expect(preset.statusCode, preset.body).toBe(200);
        expect(preset.json()).toMatchObject({ kind: 'saved' });
        const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '~', prompt: 'private starter prompt' });
        const { id } = await createAutomation({ accountId: starter.id, input: {
            automationId: randomUUID(), name: 'Scheduled', enabled: true, assignments: [],
            executionRecipe: { ...recipe, presetTarget: { homeId, presetId } },
            triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null } } }],
        } });
        await db.machine.update({ where: { id: f.host.id }, data: { active: false } });
        const savedTrigger = await db.automationTrigger.findFirstOrThrow({ where: { automationId: id } });
        const dueAt = new Date();
        const trigger = await db.automationTrigger.update({ where: { id: savedTrigger.id }, data: { nextRunAt: dueAt } });
        const runAtDue = () => runAutomationScheduleWorkerPass({ now: dueAt, io: { in: () => ({ fetchSockets: async () => [] }) } });
        return { f, starter, outsider, presetId, team, id, trigger, recipe, content: sealed.content, runAtDue, payer, purpose, savedPayer };
    }

    async function scheduledFixture(start: 'due' | 'pressed' = 'due') {
        const { f, starter, outsider, presetId, team, id, trigger, recipe, content, runAtDue } = await saveScheduledFixture();
        if (start === 'pressed') {
            const token = await auth.createToken(starter.id, undefined,
                { kind: 'account', authority: 'present_user', signIn: 'new' });
            const press = (extraHeaders?: Record<string, string>) => f.app.inject({
                method: 'POST', url: `/v3/automations/${id}/run-now`, headers: { ...headers(token), ...extraHeaders },
            });
            const agent = await press({ [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' });
            expect([agent.statusCode, agent.json()]).toEqual([409, { error: 'placement_preset_managed_by_other_member' }]);
            const person = await press();
            expect(person.statusCode, person.body).toBe(200);
        } else {
            await Promise.all([runAtDue(), runAtDue()]);
        }
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: id } });
        expect(run).toMatchObject({ state: 'queued', managedCreationId: expect.any(String) });
        const allocation = await db.managedMachine.findUniqueOrThrow({ where: { id: run.managedCreationId! } });
        expect(await db.managedMachine.count({ where: { presetId } })).toBe(1);
        expect(allocation.allocation).toBe('unsubmitted');
        const listFor = async (accountId: string) => {
            const token = await auth.createToken(accountId, undefined,
                { kind: 'account', authority: 'present_user', signIn: 'new' });
            const inventory = await f.app.inject({ method: 'POST', url: managedMachineActionEndpointPathV1('machines.managed.list'),
                headers: headers(token), payload: { homeId } });
            expect(inventory.statusCode, inventory.body).toBe(200);
            return ManagedListOutputV1Schema.parse(inventory.json()).machines.map((row) => 'machine' in row ? row.machine : row);
        };
        expect((await listFor(starter.id)).find((machine) => machine.id === allocation.id)).toMatchObject({
            creationRequestId: run.id, controller: f.correlation.controller,
        });
        expect((await listFor(f.account.id)).find((machine) => machine.id === allocation.id)?.creationRequestId).toBeUndefined();
        expect((await listFor(outsider.id)).some((machine) => machine.id === allocation.id)).toBe(false);
        await db.machine.update({ where: { id: f.host.id }, data: { active: true } });
        const { controller } = f.correlation;
        const correlation = { homeId, controller, managedId: allocation.id, requestId: run.id, expectedIntentRevision: allocation.intentRevision };
        const census = () => f.app.inject({ method: 'POST', url: '/v1/machines/managed/controller/policies',
            headers: { ...headers(f.hostToken), [MANAGED_PENDING_ACQUISITIONS_HEADER_V1]: '1' },
            payload: { homeId, controller, proof: createManagedPolicyCensusProofV1({
                homeId, controller, custodianAccountId: f.account.id, privateKey: f.installationKeys.secretKey,
            }) } });
        const { requestId: _runId, ...wake } = correlation;
        const audience = await inTxModule.inTx(tx => getWorkflowPublicationAudienceInTx(tx, {
            accountId: starter.id, runIds: [run.id], includeManagedWakes: true,
        }));
        expect(audience.accountIds).toContain(f.account.id);
        expect(audience.accountIds).not.toContain(outsider.id);
        const wakes = await Promise.all([census(), census()]);
        for (const response of wakes) {
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ pendingAcquisitions: [wake] });
            expect(response.json().presetAcquisitions).toBeUndefined();
            expect(response.body).not.toContain('private starter prompt');
            expect(response.body).not.toMatch(/workflowAccepted|recipeEnvelope|admittedPresetPlacement|signIn|token/i);
        }
        const submitted = await publisherPost(f, '/v1/machines/managed/controller/submit', correlation);
        expect(submitted.statusCode, submitted.body).toBe(200);
        const reported = await publisherPost(f, '/v1/machines/managed/controller/report', {
            ...correlation, result: { kind: 'bound' }, presetContent: content,
        });
        expect(reported.statusCode, reported.body).toBe(200);
        return { f, starter, outsider, presetId, team, run, trigger, correlation, recipe };
    }

    it.each(['plain', 'e2ee'] as const)('ends a scheduled %s creation when the payer connection is withdrawn before due time', async mode => {
        const { f, starter, id, runAtDue, payer, purpose, savedPayer } = await saveScheduledFixture(mode);
        if (!savedPayer) throw new Error('Missing fixture payer');
        const unavailable = () => { throw new Error('This fixture only reads an explicit payer binding'); };
        const owner = createConnectedAccountPurposeBindingOwner({
            credentialOwnerAccountId: payer.accountId,
            store: { read: unavailable, update: unavailable, subscribe: unavailable },
            selectTarget: unavailable, materializeAccount: unavailable,
            resolveTarget: async target => {
                if (target.kind !== 'account') throw new Error('Expected the preset’s exact payer');
                const read = await readQualifiedConnectedServiceCredential({ accountId: payer.accountId, ref: target.account });
                return read.status === 'resolved' ? { account: target.account, displayName: target.account.accountId } : null;
            },
        });
        const operationId = randomUUID();
        const lease = owner.activatePurposeBindings({
            subject: { kind: 'managed_provider_operation', operationId, pluginId: purpose.consumer.pluginId,
                providerLocalId: purpose.consumer.localId, isCurrent: () => true },
            purposes: [purpose], bindings: [{ purpose, target: { kind: 'account', account: payer.ref } }],
        });
        onTestFinished(() => lease.dispose());
        const readPayer = () => owner.getBinding({ purpose, serviceRefs: [payer.ref.service], exactPurposeBindingSubjectId: lease.subjectId,
            requireSelected: true, signal: new AbortController().signal });
        await expect(readPayer()).resolves.not.toBeNull();
        expect(await deleteQualifiedConnectedServiceCredential({ ...payer,
            expectedCredentialRevision: savedPayer.credentialRevision, cleanupGroupReferences: false })).toEqual({ status: 'deleted' });
        await db.accountPushToken.create({ data: { accountId: starter.id, token: `ExponentPushToken[${randomUUID()}]` } });

        await runAtDue();
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: id } });
        expect(run).toMatchObject({ state: 'queued', managedCreationId: expect.any(String) });
        const row = await db.managedMachine.findUniqueOrThrow({ where: { id: run.managedCreationId! } });
        const { controller } = f.correlation;
        const wake = { homeId, controller, managedId: row.id, expectedIntentRevision: row.intentRevision };
        await db.machine.update({ where: { id: f.host.id }, data: { active: true } });
        const census = () => f.app.inject({ method: 'POST', url: '/v1/machines/managed/controller/policies',
            headers: { ...headers(f.hostToken), [MANAGED_PENDING_ACQUISITIONS_HEADER_V1]: '1' },
            payload: { homeId, controller, proof: createManagedPolicyCensusProofV1({
                homeId, controller, custodianAccountId: f.account.id, privateKey: f.installationKeys.secretKey,
            }) } });
        const offered = await census();
        expect(offered.statusCode, offered.body).toBe(200);
        expect(offered.json().pendingAcquisitions).toEqual([wake]);
        const correlation = { ...wake, requestId: run.id };
        const submitted = await publisherPost(f, '/v1/machines/managed/controller/submit', correlation);
        expect(submitted.statusCode, submitted.body).toBe(200);

        const refusal = await readPayer().catch((error: unknown) => error);
        if (!(refusal instanceof PluginError)) throw new Error('Expected the connected-account owner’s typed refusal');
        expect(refusal.code).toBe('plugin_connected_account_binding_unavailable');
        const report = () => publisherPost(f, '/v1/machines/managed/controller/report', {
            ...correlation, result: { kind: 'rejected', code: refusal.code },
        });
        const reported = await report();
        expect(reported.statusCode, reported.body).toBe(200);
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } }))
            .toMatchObject({ state: 'failed', errorCode: refusal.code });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } }))
            .toMatchObject({ allocation: 'confirmed-absent', enrolledMachineId: null });

        await report();
        const next = await census();
        expect(next.statusCode, next.body).toBe(200);
        expect(next.json().pendingAcquisitions ?? []).toEqual([]);
        const notice = { topic: 'workflow_run_update', runId: run.id, updateKind: 'failed', accountId: starter.id };
        const notices = () => sendPush.mock.calls.flatMap(([batch]) => batch)
            .filter(message => message && typeof message === 'object' && 'data' in message
                && message.data && typeof message.data === 'object' && 'runId' in message.data && message.data.runId === run.id);
        await vi.waitFor(() => expect(notices()).toEqual([expect.objectContaining({ data: notice })]));
    });

    const approvalBody = (correlation: ManagedEnrollmentCorrelationV1, guest: Guest) => ({
        ...correlation, pairingApproval: { publicKey: guest.publicKey, machineId: guest.machineId, installationId: guest.installationId, pairing: guest.pairing },
    });

    it('retires a scheduled allocation when a signed report confirms a bound setup failure', async () => {
        const { f, run, correlation } = await scheduledFixture();
        const reportUrl = '/v1/machines/managed/controller/report';
        const code = 'bootstrap_install_failed';
        const result = { kind: 'rejected', code };
        const before = await db.managedMachine.findUniqueOrThrow({ where: { id: correlation.managedId } });
        const delayedRejection = await publisherPost(f, reportUrl, { ...correlation, result });
        expect(delayedRejection.statusCode, delayedRejection.body).toBe(409);
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({ state: 'queued' });

        const report = await publisherPost(f, reportUrl, {
            ...correlation, result, observation: {
                observedAt: Date.now(), availability: 'unavailable', reason: formatManagedBootstrapReasonV1(code),
            },
        });
        expect(report.statusCode, report.body).toBe(200);
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({ state: 'failed', errorCode: code });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: correlation.managedId } })).toMatchObject({
            creationState: 'canceled', allocation: 'bound', desired: 'delete', cleanup: { disposition: 'pending' }, launch: before.launch,
        });
    });

    it.each(['offline', 'bound'] as const)('stops the waiting scheduled Run and retires its %s computer', async stage => {
        const { f, starter, presetId, run } = stage === 'bound' ? await scheduledFixture() : await (async () => {
            const saved = await saveScheduledFixture();
            await saved.runAtDue();
            return { ...saved, run: await db.automationRun.findFirstOrThrow({ where: { automationId: saved.id } }) };
        })();
        const where = { id: run.managedCreationId! };
        const before = await db.managedMachine.findUniqueOrThrow({ where });
        expect(before.allocation).toBe(stage === 'bound' ? 'bound' : 'unsubmitted');
        const occupied = () => db.managedMachine.count({ where: machinePresetOccupiedSlotsWhere({ homeId, presetId }) });
        expect(await occupied()).toBe(1);
        const token = await auth.createToken(starter.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const stopped = await f.app.inject({ method: 'POST', url: `/v3/automations/runs/${run.id}/cancel`, headers: headers(token) });
        expect(stopped.statusCode, stopped.body).toBe(200);
        expect(stopped.json().run.state).toBe('cancelled');
        expect(await db.managedMachine.findUniqueOrThrow({ where })).toMatchObject(stage === 'bound'
            ? { creationState: 'canceled', allocation: 'bound', desired: 'delete', cleanup: { disposition: 'pending' }, launch: before.launch }
            : { creationState: 'canceled', allocation: 'confirmed-absent', desired: 'delete', cleanup: null });
        expect(await occupied()).toBe(stage === 'bound' ? 1 : 0);
    });

    it.each(['due', 'pressed'] as const)('pairs a plain starter of a %s Run through the exact allocation, then starts normally', async start => {
        const { f, starter, outsider, run, correlation, recipe } = await scheduledFixture(start);
        const guest = await f.guest();
        const body = approvalBody(correlation, guest);
        const wrongInstallation = await publisherPost(f, path, body, { token: f.hostToken,
            machineId: f.host.id, installationId: randomUUID(), privateKey: f.installationKeys.secretKey });
        expect(wrongInstallation.statusCode, wrongInstallation.body).toBe(403);
        const wrongRun = await publisherPost(f, path, { ...body, requestId: randomUUID() });
        expect(wrongRun.statusCode, wrongRun.body).toBeGreaterThanOrEqual(400);
        const otherToken = await auth.createToken(outsider.id, undefined,
            { kind: 'account', authority: 'present_user', signIn: 'new' });
        const other = await publisherPost(f, path, body, { token: otherToken,
            ...f.correlation.controller, privateKey: f.installationKeys.secretKey });
        expect(other.statusCode, other.body).toBe(403);
        const pressed = await publisherPost(f, path, approvalBody(f.correlation, guest));
        expect(pressed.statusCode, pressed.body).toBe(403);
        await f.pending(guest);

        for (let replay = 0; replay < 2; replay++) {
            const approved = await publisherPost(f, path, body);
            expect(approved.statusCode, approved.body).toBe(200);
            expect(approved.json()).toEqual({ success: true });
        }
        const claimed = await claim(f, guest);
        expect(claimed.statusCode, claimed.body).toBe(200);
        const answer = claimed.json();
        expect(answer).toMatchObject({ state: 'authorized', token: expect.any(String) });
        expect(claimTerminalProvisioningV3Response({
            terminalEphemeralPublicKey: guest.pair.publicKey, recipientSecretKey: guest.pair.secretKey,
            pairingSecret: Buffer.from(guest.pairing.secretB64Url, 'base64url'),
            createdAtMs: guest.pairing.createdAtMs, expiresAtMs: guest.pairing.expiresAtMs,
            nowMs: Date.now(), payload: decodeBase64(answer.response),
        })).toMatchObject({ ok: true, material: { type: 'tokenOnly' } });
        expect(await auth.verifyToken(answer.token)).toMatchObject({ userId: starter.id, authTokenKind: 'terminal' });
        const registered = await register({ ...f, account: starter }, guest, answer.token, { managedEnrollment: correlation });
        expect(registered.statusCode, registered.body).toBe(200);
        expect(await db.automationRunAssignment.findFirstOrThrow({ where: { runId: run.id } })).toMatchObject({ machineId: guest.machineId });
        const signer = { token: answer.token, machineId: guest.machineId, installationId: guest.installationId, privateKey: guest.keys.secretKey };
        const picked = await publisherPost(f, '/v3/automations/runs/claim', { machineId: guest.machineId, leaseDurationMs: 30_000, scope: 'workflow' }, signer);
        expect(picked.statusCode, picked.body).toBe(200);
        const claimResponse = AutomationV3WorkerClaimResponseSchema.parse(picked.json());
        expect(claimResponse.run?.id).toBe(run.id);
        expect(claimResponse.restrictedRunGrant).toBeUndefined();
        if (!claimResponse.run?.automationId || !claimResponse.run.executionInputEnvelope || !claimResponse.accountCurrentness) throw new Error('Expected Workflow claim');
        const { automationId, revision, attempt, executionInputEnvelope } = claimResponse.run;
        if (recipe.workflow.t !== 'plain' || !recipe.workflow.v.inlineDefinition) throw new Error('Expected inline Plain definition');
        const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
            definition: recipe.workflow.v.inlineDefinition,
            context: { source: { kind: 'automation', automationId }, machineId: guest.machineId, inputs: {},
                executionTarget: { kind: 'session' }, authorization: { principal: { kind: 'host' } },
                workspaceTarget: { project: { machineId: guest.machineId, directory: '/repo', checkoutRootPath: '/repo' } } },
        });
        const binding = { v: 1 as const, accountId: starter.id, runId: run.id };
        const worker = { publisherMachineId: guest.machineId, runId: run.id, accountCurrentness: claimResponse.accountCurrentness };
        const resolved = await publisherPost(f, WORKFLOW_RUN_STORAGE_HTTP_PATH, {
            ...worker, operation: 'accepted-snapshot.resolve', automationId, expectedRevision: revision, expectedAttempt: attempt,
            definitionEnvelope: executionInputEnvelope,
            acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: 'plain', binding: { ...binding, purpose: 'accepted_snapshot' }, acceptedSnapshot,
            })),
        }, signer);
        expect(resolved.statusCode, resolved.body).toBe(200);
        const rootId = randomUUID();
        const started = await publisherPost(f, WORKFLOW_RUN_STORAGE_HTTP_PATH, {
            ...worker, operation: 'initialize', parentAttempt: attempt, expectedRevision: resolved.json().run.revision,
            rootLifecycle: 'running',
            checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                mode: 'plain', binding: { ...binding, purpose: 'checkpoint' },
                checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '1',
                    frontier: { nextBlockOrdinal: 0, paused: false } },
            })),
            rootInvocation: { id: rootId, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: 'plain', binding: { ...binding, purpose: 'invocation_progress', recordId: rootId, sequence: '0',
                    parentRecordId: null, memberOrdinal: '0', attempt: '0' },
                progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
                    blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId },
            })) },
        }, signer);
        expect(started.statusCode, started.body).toBe(200);
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id },
            select: { state: true, claimedByMachineId: true, startedAt: true } })).toEqual({
            state: 'running', claimedByMachineId: guest.machineId, startedAt: expect.any(Date),
        });
    });

    it('ends a due Run without making a computer when the starter loses Preset Use after saving', async () => {
        const { starter, presetId, team, id, runAtDue } = await saveScheduledFixture();
        await db.teamMembership.delete({ where: { teamId_accountId: { teamId: team.id, accountId: starter.id } } });
        await runAtDue();
        expect(await db.automationRun.findFirstOrThrow({ where: { automationId: id } })).toMatchObject({
            state: 'failed', errorCode: 'preset_not_found', managedCreationId: null,
        });
        expect(await db.managedMachine.count({ where: { presetId } })).toBe(0);
    });

    it.each([
        { start: 'due', change: 'use' },
        { start: 'due', change: 'archive' },
        { start: 'due', change: 'disable' },
        { start: 'due', change: 'encrypt' },
        { start: 'pressed', change: 'use' },
        { start: 'pressed', change: 'disable' },
        { start: 'pressed', change: 'encrypt' },
    ] as const)('settles the $start Run if $change changes before pairing', async ({ start, change }) => {
        const { f, starter, run, trigger, correlation, presetId, team } = await scheduledFixture(start);
        if (change === 'use') await db.teamMembership.delete({ where: { teamId_accountId: { teamId: team.id, accountId: starter.id } } });
        if (change === 'archive') await db.managedMachinePreset.update({ where: { id: presetId }, data: { archivedAt: new Date() } });
        if (change === 'disable') {
            if (start === 'due') await db.automationTrigger.update({ where: { id: trigger.id }, data: { enabled: false } });
            else await db.automation.update({ where: { id: trigger.automationId }, data: { enabled: false } });
        }
        if (change === 'encrypt') await db.account.update({ where: { id: starter.id }, data: { encryptionMode: 'e2ee' } });
        const guest = await f.guest();
        const denied = await publisherPost(f, path, approvalBody(correlation, guest));
        expect(denied.statusCode, denied.body).toBeGreaterThanOrEqual(400);
        await f.pending(guest);
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({
            state: 'failed', errorCode: { use: 'preset_not_found', archive: 'preset_archived', disable: 'automation_disabled', encrypt: 'automation_rearm_required' }[change],
        });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: correlation.managedId } })).toMatchObject({
            creationState: 'canceled', desired: 'delete', cleanup: { disposition: 'pending', reason: 'creation_canceled' },
        });
    });

    it('keeps direct /v1/auth/response forbidden with present_user_required', async () => {
        const f = await fixture();
        const guest = await f.guest();
        const response = await f.app.inject({ method: 'POST', url: '/v1/auth/response',
            headers: { authorization: `Bearer ${f.hostToken}`, 'x-happier-authority-ceiling': 'account_automation' }, payload: {
                publicKey: guest.publicKey, response: guest.response, responseKind: guest.responseKind } });
        expect(response.statusCode, response.body).toBe(403);
        expect(response.json()).toEqual({ error: 'present_user_required' });
        await f.pending(guest);
    });

    it.each([
        ['cloud install', 'terminal'], ['local install', 'terminal'], ['retry', 'terminal'], ['rebuild', 'terminal'],
        ['cloud install', 'key-challenge'], ['retry', 'key-challenge'],
    ] as const)('enrolls an encrypted guest after person’s App Start (%s, %s controller)', async (stage, controllerSignIn) => {
        const f = await fixture(stage !== 'local install', 'account', true, true, 'app', 'full', controllerSignIn);
        const context = await f.signed(path, { ...f.correlation, restrictedEnrollment: { kind: 'prepare' } });
        expect(context.statusCode, context.body).toBe(200);
        expect(context.json()).toEqual({ kind: 'full' });
        const guest = await f.guest();
        if (stage === 'retry') {
            const approved = await f.approveViaRetry(guest);
            expect(approved.statusCode, approved.body).toBe(200);
        } else {
            await accept(f, guest);
        }
        await enroll(f, guest);
        if (stage === 'rebuild') {
            const rebuildRequest = await rebuild(f);
            const replacement = await f.guest();
            const approved = await f.approveViaRebuild(replacement, rebuildRequest);
            expect(approved.statusCode, approved.body).toBe(200);
            const registered = await register(f, replacement, await claimToken(f, replacement),
                { managedEnrollment: { ...f.correlation, ...rebuildRequest } });
            expect(registered.statusCode, registered.body).toBe(200);
            expect(await db.machine.findUniqueOrThrow({ where: { id: replacement.machineId } }))
                .toMatchObject({ accessClass: 'full' });
        }
    });

    it.each(['already Restricted', 'changed to Restricted after Start'] as const)('honors the current cloud access preference after the App Start (%s)', async preference => {
        const changed = preference === 'changed to Restricted after Start';
        const seed = changed ? 18 : 17;
        const pairController = async ({ publicKey, ...controller }: PairingController, mlDsa65Pk: string) => {
            const xwing = await createXWingDraft11Recipient(randomBytes(32));
            const approver = await signMachineInstallationBindingV1({
                payload: { v: 1, homeId, ...controller,
                    installationMlDsa65Pk: Buffer.from(publicKey).toString('base64url'),
                    installationXWingPk: Buffer.from(xwing.publicKey).toString('base64url') },
                // The rotated Account fixture uses seed + 12 for its replacement recovery key.
                recoverySecret: new Uint8Array(32).fill(seed + 12), accountMlDsa65Pk: mlDsa65Pk, randomBytes,
            });
            if (!approver) throw new Error('Expected the rotated Account to pair its controller');
            await db.machine.update({ where: { id: controller.machineId }, data: {
                installationBinding: approver, installationXWingPublicKey: xwing.publicKey,
            } });
            return approver;
        };
        const setup: { early?: Awaited<ReturnType<typeof createRotatedE2eeAccount>> & {
            approver: Awaited<ReturnType<typeof pairController>>;
        } } = {};
        const f = await fixture(true, 'account', true, true, 'app', changed ? 'full' : 'restricted', 'terminal',
            changed ? undefined : async controller => {
                const rotated = await createRotatedE2eeAccount({ existingAccountId: controller.accountId, seed });
                const { pqSigningPublicKey } = await db.account.findUniqueOrThrow({
                    where: { id: controller.accountId }, select: { pqSigningPublicKey: true },
                });
                if (!pqSigningPublicKey) throw new Error('Expected the current Account signing key');
                setup.early = { ...rotated, approver: await pairController(controller, Buffer.from(pqSigningPublicKey).toString('base64url')) };
            });
        if (changed) await db.account.update({ where: { id: f.account.id }, data: { cloudMachineDefaultAccess: 'restricted' } });

        const guest = await f.guest();
        const denied = await f.approve(guest);
        expect(denied.statusCode, denied.body).toBe(403);
        expect(denied.json()).toEqual({ error: 'present_user_required' });
        await f.pending(guest);

        const accountId = f.account.id;
        const { managedId } = f.correlation;
        const { rotatedRoot, currentRecipient } = setup.early ?? await createRotatedE2eeAccount({ existingAccountId: accountId, seed });
        const context = await f.signed(path, { ...f.correlation, restrictedEnrollment: { kind: 'prepare' } });
        expect(context.statusCode, context.body).toBe(200);
        const prepared = ManagedRestrictedEnrollmentContextV1Schema.parse(context.json());
        if (prepared.kind !== 'machine') throw new Error(`Expected Restricted machine enrollment, received ${prepared.kind}`);
        const { mlDsa65Pk } = prepared.accountBinding.binding;
        const approver = setup.early?.approver ?? await pairController({
            accountId, ...f.correlation.controller, publicKey: f.installationKeys.publicKey,
        }, mlDsa65Pk);

        const installationId = randomUUID();
        const machineId = deriveManagedRestrictedMachineIdV1({ homeId, accountId, managedId, installationId });
        const keys = installationKeyPairFixture();
        const xwing = await createXWingDraft11Recipient(randomBytes(32));
        const expected = { v: 1 as const, homeId, accountId, machineId, installationId,
            installationMlDsa65Pk: Buffer.from(keys.publicKey).toString('base64url'),
            installationXWingPk: Buffer.from(xwing.publicKey).toString('base64url') };
        const installationBinding = signMachineInstallationBindingV3({
            payload: expected, approver, approverInstallationSecretKey: f.installationKeys.secretKey, signMessage: signMachineInstallationMessage });
        const issued = await f.signed(path, { ...f.correlation, restrictedEnrollment: { kind: 'issue-machine', installationBinding,
            installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1({ contentRoot: rotatedRoot, randomBytes, restricted: true,
                target: { homeId, accountId, machineId, installationId, installationMlDsa65PublicKey: keys.publicKey,
                    installationXWingPublicKey: xwing.publicKey } }) } });
        expect(issued.statusCode, issued.body).toBe(200);
        const { token } = issued.json<{ token: string }>();
        expect(await auth.verifyToken(token)).toMatchObject({ authTokenKind: 'restricted_machine' });

        const dataKey = randomBytes(32);
        const dataEncryptionKey = sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'other', dataKey,
            recipientPublicKey: currentRecipient.publicKey, kem: await loadXWingDraft11(), randomBytes });
        const installationDataEncryptionKey = await sealMachineInstallationDataKeyEnvelopeV1({
            dataKey, binding: installationBinding, expected, accountMlDsa65Pk: mlDsa65Pk,
            scope: { purpose: 'machine' }, randomBytes });
        if (!installationDataEncryptionKey) throw new Error('Expected the guest to seal its machine key');
        const contentPublicKeyFingerprint = computeContentPublicKeyFingerprint(currentRecipient.publicKey);
        const installationXWingPublicKey = expected.installationXWingPk;
        const registered = await f.app.inject({ method: 'POST', url: '/v1/machines', headers: headers(token), payload: {
            id: machineId, metadata: 'encrypted-guest', dataEncryptionKey: encodeBase64(dataEncryptionKey),
            installationDataEncryptionKey: encodeBase64(installationDataEncryptionKey), installationBinding, installationId,
            ...machineRegistrationKeys(keys), installationXWingPublicKey, contentPublicKeyFingerprint,
            installationProof: signMachineInstallationProof({ payload: { version: 1, ...machineRegistrationKeys(keys), machineId, installationId, accountId,
                installationXWingPublicKey, contentPublicKeyFingerprint }, privateKey: keys.secretKey }),
            managedEnrollment: f.correlation,
        } });
        expect(registered.statusCode, registered.body).toBe(200);
        expect(await db.machine.findUniqueOrThrow({ where: { id: machineId } })).toMatchObject({ accessClass: 'restricted' });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).toMatchObject({ enrolledMachineId: machineId });
    });

    it('keeps a Team Preset Restricted after a present App Start through the requester’s own controller', async () => {
        const f = await fixture(true, 'account', true, false, 'app');
        const team = await db.team.create({ data: { name: 'Team computers' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: f.account.id, role: 'owner' } });
        const token = await auth.createToken(f.account.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const presetId = randomUUID();
        const sealed = await sealManagedMachinePresetContentV1({ presetId, mode: 'plain',
            content: { v: 1, name: 'Team guest', launch: f.launch } });
        const controller = f.correlation.controller;
        const retention = { kind: 'until-delete' } as const;
        const preset = await f.app.inject({ method: 'POST', url: '/v1/machines/presets/create', headers: headers(token), payload: {
            homeId, owner: { kind: 'team', teamId: team.id }, controller, id: presetId, contentEncryptionMode: 'plain',
            retention, wakeOnAcceptedMessage: true, ...sealed,
        } });
        expect(preset.statusCode, preset.body).toBe(200);
        const saved = preset.json<{ kind: 'saved'; preset: { revision: number } }>();
        expect(saved).toMatchObject({ kind: 'saved', preset: { revision: expect.any(Number) } });
        const input = { selection: { kind: 'preset', homeId, id: presetId, revision: saved.preset.revision }, controller,
            retention, wakeOnAcceptedMessage: true } as const;
        const requestId = randomUUID();
        const root = await f.mintAppStart(input, requestId);
        const admitted = await f.signed('/v1/machines/managed/controller/admit', { requestId, input, continuationPresent: false }, root);
        expect(admitted.statusCode, admitted.body).toBe(200);
        const { machine } = ManagedAdmissionOutputV1Schema.parse(admitted.json());
        const row = await db.managedMachine.findUniqueOrThrow({ where: { id: machine.id } });
        const access = await inTxModule.inReadSnapshot(tx => readManagedEnrollmentAccessInTx(tx, row));
        expect(access).toMatchObject({ accessClass: 'restricted', controllerPairingAllowed: false });
        expect(row.admittedInput).not.toHaveProperty('controllerFullEnrollment');
    });

    it('requires a separate person for cloud pairing after a Machine-bound Account Start', async () => {
        const f = await fixture(true, 'account', true, true, 'machine-account', 'full');
        const guest = await f.guest();
        const denied = await f.approve(guest);
        expect(denied.statusCode, denied.body).toBe(403);
        expect(denied.json()).toEqual({ error: 'present_user_required' });
        await f.pending(guest);
    });

    it.each(['full', 'restricted'] as const)('Decision 5: a cloud controller cannot approve Full guest pairing with the %s Account default', async cloudMachineDefaultAccess => {
        const f = await fixture(true);
        await db.account.update({ where: { id: f.account.id }, data: { cloudMachineDefaultAccess } });
        const guest = await f.guest();
        const denied = await f.approve(guest);
        expect(denied.statusCode, denied.body).toBe(403);
        expect(denied.json()).toEqual({ error: 'present_user_required' });
        await f.pending(guest);
        const row = await db.managedMachine.findUniqueOrThrow({ where: { id: f.correlation.managedId } });
        expect(row.admittedInput).not.toHaveProperty('managedPairingBinding');
        if (cloudMachineDefaultAccess === 'full') {
            const presentUserToken = await auth.createToken(f.account.id, undefined,
                { kind: 'account', authority: 'present_user', signIn: 'new' });
            const approved = await f.app.inject({ method: 'POST', url: '/v1/auth/response',
                headers: { authorization: `Bearer ${presentUserToken}` }, payload: {
                    publicKey: guest.publicKey, response: guest.response, responseKind: guest.responseKind } });
            expect(approved.statusCode, approved.body).toBe(200);
            expect(TerminalApprovalSuccessSchema.parse(approved.json())).toEqual({ success: true });
            const claimed = await claim(f, guest);
            expect(claimed.statusCode, claimed.body).toBe(200);
            expect(claimed.json()).toMatchObject({ state: 'authorized', response: guest.response });
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).admittedInput)
                .not.toHaveProperty('managedPairingBinding');
        }
    });

    it('1: atomically binds and approves a Full guest, confines its terminal token until matching managed enrollment', async () => {
        const f = await fixture();
        const guest = await f.guest();
        await accept(f, guest);
        await enroll(f, guest);
    });

    it('replays the exact approval before enrollment without opening direct pairing', async () => {
        const f = await fixture();
        const guest = await f.guest();
        await accept(f, guest);
        await accept(f, guest);
        const direct = await f.app.inject({ method: 'POST', url: '/v1/auth/response',
            headers: { authorization: `Bearer ${f.hostToken}`, 'x-happier-authority-ceiling': 'account_automation' }, payload: {
                publicKey: guest.publicKey, response: guest.response, responseKind: guest.responseKind } });
        expect(direct.statusCode).toBe(403);
        expect(direct.json()).toEqual({ error: 'present_user_required' });
        await enroll(f, guest);
    });

    it('approves through an exact Retry root while retaining the original enrollment correlation', async () => {
        const f = await fixture();
        const guest = await f.guest();
        const approved = await f.approveViaRetry(guest);
        expect(approved.statusCode, approved.body).toBe(200);
        expect(TerminalApprovalSuccessSchema.parse(approved.json())).toEqual({ success: true });
        await enroll(f, guest);
    });

    it('replaces a revoked pairing on Retry while keeping a live pairing bound to its original request', async () => {
        const f = await fixture();
        const first = await f.guest();
        await accept(f, first);
        const firstToken = await claimToken(f, first);
        const second = await f.guest();
        const refused = await f.approveViaRetry(second);
        expect(refused.statusCode, refused.body).toBe(409);
        await f.pending(second);

        const rejectedRegistration = await register(f, first, firstToken, { managedEnrollment: null });
        expect(rejectedRegistration.statusCode, rejectedRegistration.body).toBe(409);
        expect((await register(f, first, firstToken)).statusCode).toBe(401);
        expect((await f.approve(second)).statusCode).toBe(409);
        await f.pending(second);

        const approved = await f.approveViaRetry(second);
        expect(approved.statusCode, approved.body).toBe(200);
        await enroll(f, second);
        expect((await register(f, first, firstToken)).statusCode).toBe(401);
    });

    it('replaces an unclaimed approval on Retry and enrolls only the new guest Machine', async () => {
        const f = await fixture();
        const first = await f.guest();
        await accept(f, first);
        const second = await f.guest();
        expect((await f.approve(second)).statusCode).toBe(409);

        const approved = await f.approveViaRetry(second);
        expect(approved.statusCode, approved.body).toBe(200);
        const lateClaim = await claim(f, first);
        expect(lateClaim.statusCode).toBe(410);
        expect(lateClaim.json()).toEqual({ error: 'consumed' });
        await enroll(f, second);
        expect(await db.machine.findMany({
            where: { accountId: f.account.id, OR: [{ id: first.machineId }, { installationId: first.installationId }, { id: second.machineId }] },
            select: { id: true, installationId: true },
        })).toEqual([{ id: second.machineId, installationId: second.installationId }]);
    });

    it('replaces an unused approval after request expiry removes its pending sign-in', async () => {
        const f = await fixture();
        const first = await f.guest();
        await accept(f, first);
        const expired = await db.terminalAuthRequest.update({
            where: { publicKey: first.publicKeyHex }, data: { createdAt: new Date(0) },
        });
        expect(expired.claimedAt).toBeNull();
        const status = await f.app.inject({ method: 'GET', url: '/v1/auth/request/status',
            query: { publicKey: first.publicKey } });
        expect(status.json()).toMatchObject({ status: 'not_found' });
        expect(await db.terminalAuthRequest.findUnique({ where: { id: expired.id } })).toBeNull();
        expect(await db.accountSignIn.count({ where: { id: expired.id } })).toBe(0);

        const second = await f.guest();
        const retried = await f.approveViaRetry(second);
        expect(retried.statusCode, retried.body).toBe(200);
        await enroll(f, second);
    });

    it('preserves a claimed credential after request expiry and refuses replacement', async () => {
        const f = await fixture();
        const first = await f.guest();
        await accept(f, first);
        const credential = await claimToken(f, first);
        const expired = await db.terminalAuthRequest.update({
            where: { publicKey: first.publicKeyHex }, data: { createdAt: new Date(0) },
        });
        const status = await f.app.inject({ method: 'GET', url: '/v1/auth/request/status',
            query: { publicKey: first.publicKey } });
        expect(status.json()).toMatchObject({ status: 'not_found' });
        expect(await db.terminalAuthRequest.findUnique({ where: { id: expired.id } })).toBeNull();

        const second = await f.guest();
        expect((await f.approveViaRetry(second)).statusCode).toBe(409);
        expect((await register(f, first, credential)).statusCode).toBe(200);
    });

    it.each(['claim', 'Retry'] as const)('settles parallel claim and Retry when %s arrives first', async winner => {
        const f = await fixture();
        const first = await f.guest();
        await accept(f, first);
        const second = await f.guest();
        const retry = await f.prepareRetry(second);
        const claimFirst = winner === 'claim';
        const winnerRequest = claimFirst ? () => claim(f, first) : retry;
        const contenderRequest = claimFirst ? retry : () => claim(f, first);
        type Outcome = Awaited<ReturnType<typeof winnerRequest>>;
        let winnerResponse: Outcome;
        let contenderResponse: Outcome;

        if (postgres) {
            // Hold the first real route transaction after its decisive write.
            // The second route must reach a database lock or return while the first is held.
            const table = claimFirst ? '"TerminalAuthRequest"' : '"AccountSignIn"';
            const event = claimFirst ? 'UPDATE' : 'DELETE';
            await db.$executeRawUnsafe(`CREATE FUNCTION managed_pairing_test_barrier() RETURNS trigger AS $$
                BEGIN
                    PERFORM pg_advisory_xact_lock(194701);
                    RETURN NULL;
                END
                $$ LANGUAGE plpgsql`);
            await db.$executeRawUnsafe(`CREATE TRIGGER managed_pairing_test_barrier AFTER ${event} ON ${table}
                FOR EACH ROW EXECUTE FUNCTION managed_pairing_test_barrier()`);
            let release!: () => void;
            let admit!: (pid: number) => void;
            const held = new Promise<number>(resolve => { admit = resolve; });
            const unlocked = new Promise<void>(resolve => { release = resolve; });
            const blocker = db.$transaction(async tx => {
                const [backend] = await tx.$queryRawUnsafe<Array<{ pid: number }>>(
                    'SELECT pg_backend_pid() AS pid FROM pg_advisory_xact_lock(194701)');
                admit(backend.pid);
                await unlocked;
            });
            const waitingOn = (pid: number) => db.$queryRawUnsafe<Array<{ pid: number; query: string }>>(
                'SELECT pid, query FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))', pid);
            let leading: Promise<Outcome> | undefined;
            let following: Promise<Outcome> | undefined;
            try {
                const holderPid = await Promise.race([held, blocker.then(() => { throw new Error('Barrier ended before admission'); })]);
                leading = winnerRequest();
                const firstPid = await vi.waitFor(async () => {
                    const blocked = await waitingOn(holderPid);
                    expect(blocked).toHaveLength(1);
                    expect(blocked[0].query).toContain(table);
                    return blocked[0].pid;
                });
                let finished = false;
                following = contenderRequest().finally(() => { finished = true; });
                await vi.waitFor(async () => {
                    if (finished) return;
                    expect(await waitingOn(firstPid)).toEqual([
                        expect.objectContaining({ query: expect.stringContaining('"TerminalAuthRequest"') }),
                    ]);
                });
                release();
                [winnerResponse, contenderResponse] = await Promise.all([leading, following]);
            } finally {
                release();
                await Promise.allSettled([blocker, leading, following]);
                await db.$executeRawUnsafe(`DROP TRIGGER managed_pairing_test_barrier ON ${table}`);
                await db.$executeRawUnsafe('DROP FUNCTION managed_pairing_test_barrier()');
            }
        } else {
            // Start the competing request during the first SQLite write transaction.
            // Its write can begin only after SQLite releases the first writer.
            let following: Promise<Outcome> | undefined;
            const decisiveWrite = claimFirst ? /UPDATE.*TerminalAuthRequest/i : /DELETE.*AccountSignIn/i;
            observeSqliteStatement = sql => {
                if (!decisiveWrite.test(sql)) return;
                observeSqliteStatement = undefined;
                following = contenderRequest();
            };
            try {
                winnerResponse = await winnerRequest();
                if (!following) throw new Error('Competing request did not start during the first transaction');
                contenderResponse = await following;
            } finally {
                observeSqliteStatement = undefined;
                await Promise.allSettled([following]);
            }
        }

        expect(winnerResponse.statusCode).toBe(200);
        if (claimFirst) {
            expect(contenderResponse.statusCode).toBe(409);
            expect(contenderResponse.json()).toEqual({ code: 'enrollment_retired' });
            expect(winnerResponse.json()).toMatchObject({ state: 'authorized', response: first.response, token: expect.any(String) });
            expect((await register(f, first, winnerResponse.json().token)).statusCode).toBe(200);
            await f.pending(second);
        } else {
            expect(contenderResponse.statusCode).toBe(410);
            expect(contenderResponse.json()).toEqual({ error: 'consumed' });
            await enroll(f, second);
        }
    });

    it('3: refuses a different live request presented first after binding guestA', async () => {
        const f = await fixture();
        const guestA = await f.guest();
        const otherB = await f.guest();
        await accept(f, guestA);
        const denied = await f.approve(otherB);
        expect([403, 409], denied.body).toContain(denied.statusCode);
        await f.pending(otherB);
        expect(await db.terminalAuthRequest.findUniqueOrThrow({ where: { publicKey: guestA.publicKeyHex } })).toMatchObject({ response: guestA.response });
        // A refused substitution must not consume the legitimate binding.
        await accept(f, guestA);
        await enroll(f, guestA);
    });

    it('3: refuses a candidate identity mismatch without retaining a binding', async () => {
        const f = await fixture();
        const guest = await f.guest();
        const denied = await f.approve(guest, { machineId: randomUUID() });
        expect([403, 409], denied.body).toContain(denied.statusCode);
        await f.pending(guest);
        await accept(f, guest);
    });

    it('rolls back the pairing binding when terminal response completion fails', async () => {
        const f = await fixture();
        const invalid = await f.guest();
        const denied = await f.approve(invalid, { response: 'not-a-provisioning-envelope' });
        expect([400, 403, 409], denied.body).toContain(denied.statusCode);
        await f.pending(invalid);
        const row = await db.managedMachine.findUniqueOrThrow({ where: { id: f.correlation.managedId } });
        expect(row.admittedInput).not.toHaveProperty('managedPairingBinding');
        const valid = await f.guest();
        await accept(f, valid);
        await enroll(f, valid);
    });

    it.each([false, true])('4: refuses a second guest/request after first use (enrolled=%s)', async enrolled => {
        const f = await fixture();
        const first = await f.guest();
        await accept(f, first);
        if (enrolled) await enroll(f, first);
        const second = await f.guest();
        const denied = await f.approve(second);
        expect([403, 409], denied.body).toContain(denied.statusCode);
        await f.pending(second);
    });

    it.each(['requester', 'caller'] as const)('refuses cross-Account %s pairing', async mode => {
        const f = await fixture();
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await f.guest();
        if (mode === 'requester') {
            const row = await db.managedMachine.findUniqueOrThrow({ where: { id: f.correlation.managedId } });
            const admitted = row.admittedInput;
            if (!admitted || typeof admitted !== 'object' || Array.isArray(admitted)) throw new Error('Expected retained admission');
            await db.managedMachine.update({ where: { id: row.id }, data: { admittedInput: { ...admitted, enrollmentAccountId: foreign.id } } });
        }
        const denied = mode === 'requester' ? await f.approve(guest) : await f.app.inject({ method: 'POST', url: path,
            headers: { authorization: `Bearer ${await auth.createToken(foreign.id, undefined,
                { kind: 'terminal', authority: 'account_automation', signIn: 'new' })}` },
            payload: { ...f.correlation, pairingApproval: { publicKey: guest.publicKey, machineId: guest.machineId, installationId: guest.installationId, response: guest.response, responseKind: guest.responseKind } } });
        expect([401, 403, 409], denied.body).toContain(denied.statusCode);
        await f.pending(guest);
    });

    async function withdraw(f: Fixture, withdrawal: 'canceled' | 'delete' | 'deleted' | 'archived' | 'host-revoked' | 'epoch' | 'sign-in-deleted') {
        const where = { id: f.correlation.managedId };
        if (withdrawal === 'canceled') await db.managedMachine.update({ where, data: { creationState: 'canceled' } });
        if (withdrawal === 'delete') await db.managedMachine.update({ where, data: { desired: 'delete' } });
        if (withdrawal === 'deleted') await db.managedMachine.delete({ where });
        if (withdrawal === 'archived') await db.managedMachine.update({ where, data: { archivedAt: new Date() } });
        if (withdrawal === 'host-revoked') await db.machine.update({ where: { id: f.host.id }, data: { revokedAt: new Date() } });
        if (withdrawal === 'epoch') await db.account.update({ where: { id: f.account.id }, data: { tokenEpoch: { increment: 1 } } });
        if (withdrawal === 'sign-in-deleted') await db.accountSignIn.delete({ where: { id: f.signInId } });
    }

    it.each(['canceled', 'delete', 'deleted', 'archived', 'host-revoked', 'epoch', 'sign-in-deleted'] as const)
    ('6: refuses withdrawal before atomic approval: %s', async withdrawal => {
        const f = await fixture();
        const guest = await f.guest();
        await withdraw(f, withdrawal);
        const denied = await f.approve(guest);
        expect([401, 403, 409], denied.body).toContain(denied.statusCode);
        await f.pending(guest);
    });

    it('6: refuses when the approving computer is signed out after the request was authenticated', async () => {
        const f = await fixture();
        const guest = await f.guest();
        f.afterAuthentication.run = () => withdraw(f, 'sign-in-deleted');
        const denied = await f.approve(guest);
        expect(denied.statusCode, denied.body).toBe(403);
        expect(denied.json()).toEqual({ code: 'permission_denied' });
        await f.pending(guest);
        const row = await db.managedMachine.findUniqueOrThrow({ where: { id: f.correlation.managedId } });
        expect(row.admittedInput).not.toHaveProperty('managedPairingBinding');
        expect(await db.accountSignIn.count({ where: { accountId: f.account.id } })).toBe(0);
    });

    it.each(['canceled', 'deleted', 'host-revoked', 'sign-in-deleted', 'epoch'] as const)
    ('7: refuses claim with no minted token after completed approval is withdrawn: %s', async withdrawal => {
        const f = await fixture();
        const guest = await f.guest();
        await accept(f, guest);
        await withdraw(f, withdrawal);
        const denied = await claim(f, guest);
        expect([401, 403, 409, 410], denied.body).toContain(denied.statusCode);
        expect(denied.json()).not.toHaveProperty('token');
        expect(denied.json()).not.toMatchObject({ state: 'authorized' });
        expect(await db.machine.findUnique({ where: { id: guest.machineId } })).toBeNull();
    });

    it.each(['missing-correlation', 'wrong-machine', 'wrong-installation', 'wrong-installation-invalid-proof'] as const)
    ('8: refuses claimed-token registration with %s and revokes the pending sign-in', async mode => {
        const f = await fixture();
        const guest = await f.guest();
        await accept(f, guest);
        const token = await claimToken(f, guest);
        const id = mode === 'wrong-machine' ? randomUUID() : guest.machineId;
        const denied = await register(f, guest, token, { id,
            ...(mode.startsWith('wrong-installation') ? { installationId: randomUUID() } : {}),
            ...(mode === 'wrong-installation-invalid-proof' ? { invalidProof: true } : {}),
            ...(mode === 'missing-correlation' ? { managedEnrollment: null } : {}) });
        expect([403, 409], denied.body).toContain(denied.statusCode);
        expect(await db.machine.findUnique({ where: { id } })).toBeNull();
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: f.correlation.managedId } }))
            .toMatchObject({ enrolledMachineId: null });
        const registered = await register(f, guest, token);
        expect(registered.statusCode, registered.body).toBe(401);
        const authRequest = await db.terminalAuthRequest.findUniqueOrThrow({ where: { publicKey: guest.publicKeyHex } });
        expect(await db.accountSignIn.findUnique({ where: { id: authRequest.id } })).toBeNull();
    });

    it.each(['restricted', 'unattended', 'cloud-default-restricted'] as const)('refuses wrong access class: %s', async mode => {
        const f = await fixture(mode === 'cloud-default-restricted');
        const guest = await f.guest();
        const denied = await f.approve(guest, mode === 'restricted' ? { responseKind: 'restricted' }
            : mode === 'unattended' ? { authorizeUnattendedTeamAccess: true } : {});
        expect([400, 403, 409], denied.body).toContain(denied.statusCode);
        await f.pending(guest);
    });

    async function retireCreation(f: Fixture, mode: 'cancel' | 'delete' | 'retire') {
        const target = { homeId, managedId: f.correlation.managedId, expectedIntentRevision: 0 };
        if (mode === 'cancel') {
            await cancelManagedCreation({ actorAccountId: f.account.id, input: target });
        } else {
            await admitManagedControl({ actorAccountId: f.account.id, custodianAccountId: f.account.id,
                input: mode === 'retire'
                    ? { action: 'machines.managed.retire', requestId: randomUUID(), input: { ...target, manualResponsibility: true } }
                    : { action: 'machines.managed.delete', requestId: randomUUID(), input: {
                        homeId, managedId: f.correlation.managedId, when: 'now', intent: 'delete',
                        expectedRevision: 0, reviewedDependencies: true } } });
        }
    }

    /** An admitted rebuild, up to the provider's answer. */
    async function submitRebuild(f: Fixture) {
        const { resource, ...submitted } = f.correlation;
        const requestId = randomUUID();
        const expectedRevision = submitted.expectedIntentRevision;
        await admitManagedControl({ actorAccountId: f.account.id, custodianAccountId: f.account.id, input: {
            action: 'machines.managed.rebuild', requestId, input: { homeId, managedMachineId: submitted.managedId,
                expectedRevision, kind: 'rebuild', reviewedEffectDigest: 'reviewed' } } });
        const current = { ...submitted, requestId, expectedIntentRevision: expectedRevision + 1 };
        expect(await submitManagedIntent(current)).toMatchObject({ submitted: true });
        return { current, resource };
    }
    /** The provider replaced the container, and with it the installation that held the sign-in. */
    async function rebuild(f: Fixture) {
        const { current, resource } = await submitRebuild(f);
        const replacement = { ...resource, value: { id: randomUUID() } };
        await reportManagedIntent({ ...current, result: { kind: 'bound', resource: replacement } });
        Object.assign(f.correlation, { resource: replacement, expectedIntentRevision: current.expectedIntentRevision });
        return current;
    }
    const approveAsPerson = async (f: Fixture, guest: Guest, accountId = f.account.id) => f.app.inject({ method: 'POST', url: '/v1/auth/response',
        headers: { authorization: `Bearer ${await auth.createToken(accountId, undefined,
            { kind: 'account', authority: 'present_user', signIn: 'new' })}` },
        payload: { publicKey: guest.publicKey, response: guest.response, responseKind: guest.responseKind } });
    const readBinding = async (f: Fixture) =>
        readManagedPairingBinding((await db.managedMachine.findUniqueOrThrow({ where: { id: f.correlation.managedId } })).admittedInput);

    it.each([
        { mode: 'plain', approver: 'controller' }, { mode: 'plain', approver: 'person' },
        { mode: 'encrypted', approver: 'controller' }, { mode: 'encrypted', approver: 'person' },
    ] as const)('signs a rebuilt computer in again on an Account ($mode) through the $approver, in place of the old one', async ({ mode, approver }) => {
        const f = await fixture(false, 'terminal', false, mode === 'encrypted');
        const first = await f.guest();
        await accept(f, first);
        const firstToken = await claimToken(f, first);
        const firstRegistered = await register(f, first, firstToken);
        expect(firstRegistered.statusCode, firstRegistered.body).toBe(200);
        const original = { ...f.correlation };
        const rebuildRequest = await rebuild(f);

        // The old container can't come back as this computer, not with its answered request and not with its sign-in.
        expect((await claim(f, first)).json()).not.toHaveProperty('token');
        for (const managedEnrollment of [null, original]) {
            expect((await register(f, first, firstToken, { managedEnrollment })).statusCode).toBe(409);
        }
        const second = await f.guest();
        const approved = approver === 'controller' ? await f.approveViaRebuild(second, rebuildRequest) : await approveAsPerson(f, second);
        expect(approved.statusCode, approved.body).toBe(200);
        const registered = await register(f, second, await claimToken(f, second),
            approver === 'controller' ? { managedEnrollment: { ...f.correlation, ...rebuildRequest } } : {});
        expect(registered.statusCode, registered.body).toBe(200);
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: f.correlation.managedId } }))
            .toMatchObject({ enrolledMachineId: second.machineId });
        // Its Sessions name the old Machine; clients and daemon follow this pointer to the new one.
        const machines = await db.machine.findMany({ where: { accountId: f.account.id }, select: { id: true, replacedByMachineId: true } });
        expect(resolveCanonicalMachineId(first.machineId, machines)).toMatchObject({ machineId: second.machineId, reason: 'replacement' });
        expect((await register(f, first, firstToken)).statusCode).not.toBe(200);
    });

    it.each(['unclaimed', 'claimed'] as const)('retries a rebuilt computer after Keep supersedes its %s pairing', async claimState => {
        const f = await fixture();
        const original = await f.guest();
        await accept(f, original);
        await enroll(f, original);

        const rebuilt = await rebuild(f);
        const replacement = await f.guest();
        const approved = await f.approveViaRebuild(replacement, rebuilt);
        expect(approved.statusCode, approved.body).toBe(200);
        const retired = await readBinding(f);
        expect(retired).toMatchObject({ requestId: rebuilt.requestId, machineId: replacement.machineId });
        const oldToken = claimState === 'claimed' ? await claimToken(f, replacement) : undefined;

        await admitManagedControl({ actorAccountId: f.account.id, custodianAccountId: f.account.id, input: {
            action: MANAGED_RETENTION_UPDATE_ACTION_ID_V1, requestId: randomUUID(), input: { homeId,
                managedId: rebuilt.managedId, expectedIntentRevision: rebuilt.expectedIntentRevision,
                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } } });
        f.correlation.expectedIntentRevision = rebuilt.expectedIntentRevision + 1;
        const lateClaim = await claim(f, replacement);
        expect(lateClaim.statusCode, lateClaim.body).toBe(410);
        expect(lateClaim.json()).toEqual({ error: 'consumed' });

        const next = await f.guest();
        const retried = await f.approveViaRetry(next);
        expect(retried.statusCode, retried.body).toBe(200);
        await enroll(f, next);
        expect(await db.accountSignIn.findUnique({ where: { id: retired!.terminalAuthRequestId } })).toBeNull();
        if (oldToken) expect((await register(f, replacement, oldToken, { managedEnrollment: { ...f.correlation, ...rebuilt } })).statusCode).toBe(401);
        expect((await claim(f, replacement)).json()).not.toHaveProperty('token');
        expect(await db.machine.findUnique({ where: { id: replacement.machineId } })).toBeNull();
    });

    it('keeps the Machine of a rebuilt computer whose installation outlived the container', async () => {
        const f = await fixture();
        const guest = await f.guest();
        await accept(f, guest);
        const token = await claimToken(f, guest);
        expect((await register(f, guest, token)).statusCode).toBe(200);
        await rebuild(f);
        const registered = await register(f, guest, token);
        expect(registered.statusCode, registered.body).toBe(200);
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: f.correlation.managedId } })).toMatchObject({ enrolledMachineId: guest.machineId });
    });

    it("refuses another Account's sign-in for a rebuilt computer", async () => {
        const f = await fixture();
        const first = await f.guest();
        await accept(f, first);
        await enroll(f, first);
        await rebuild(f);
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
        const second = await f.guest();
        // Anybody may answer a pairing with their own Account; it never makes the computer theirs.
        expect((await approveAsPerson(f, second, foreign.id)).statusCode).toBe(200);
        const claimed = (await claim(f, second)).json();
        const denied = await register({ ...f, account: { ...f.account, id: foreign.id } }, second, claimed.token);
        expect(denied.statusCode, denied.body).toBe(409);
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: f.correlation.managedId } })).toMatchObject({ enrolledMachineId: null });
        expect(await db.machine.findUnique({ where: { id: second.machineId } })).toBeNull();
    });

    it('withdraws an unused approval when the computer is rebuilt before its first sign-in', async () => {
        const f = await fixture();
        const first = await f.guest();
        await accept(f, first);
        const token = await claimToken(f, first);
        await rebuild(f);
        expect((await register(f, first, token)).statusCode).toBe(401);
        const second = await f.guest();
        expect((await f.approve(second)).statusCode).toBe(200);
        await enroll(f, second);
    });

    it.each(['refused', 'unknown', 'same container'] as const)('keeps the sign-in of a computer whose rebuild was %s', async outcome => {
        const f = await fixture();
        const first = await f.guest();
        await accept(f, first);
        const token = await claimToken(f, first);
        expect((await register(f, first, token)).statusCode).toBe(200);
        const binding = await readBinding(f);
        expect(binding).not.toBeNull();
        const devcontainerObservation = { nativeResourceId: 'container-1', user: 'dev', workspaceFolder: '/workspace',
            storage: { kind: 'child' as const, childPath: '/workspace' } };
        if (outcome === 'same container') await db.managedMachine.update({ where: { id: f.correlation.managedId },
            data: { resource: { ...f.correlation.resource, devcontainerObservation } } });
        const { current, resource } = await submitRebuild(f);
        const report = reportManagedIntent({ ...current, result: outcome === 'refused' ? { kind: 'refused', code: 'build_failed' }
            : outcome === 'unknown' ? { kind: 'unknown', recovery: { reference: 'container-1', reason: 'native_rebuild_unknown' } }
            : { kind: 'bound', resource: { ...resource, devcontainerObservation } } });
        if (outcome === 'same container') await expect(report).rejects.toMatchObject({ code: 'resource_mismatch' });
        else await report;
        expect(await readBinding(f)).toEqual(binding);
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: f.correlation.managedId } })).toMatchObject({ enrolledMachineId: first.machineId });
        expect((await register(f, first, token, { managedEnrollment: null })).statusCode).toBe(200);
    });

    it.each(['cancel', 'delete', 'retire'] as const)('withdraws the pending sign-in through the actual %s lifecycle owner', async mode => {
        const f = await fixture();
        const guest = await f.guest();
        await accept(f, guest);
        const token = await claimToken(f, guest);
        const request = await db.terminalAuthRequest.findUniqueOrThrow({ where: { publicKey: guest.publicKeyHex } });
        expect(await db.accountSignIn.findUnique({ where: { id: request.id } })).not.toBeNull();
        await retireCreation(f, mode);
        expect(await db.accountSignIn.findUnique({ where: { id: request.id } })).toBeNull();
        const denied = await register(f, guest, token);
        expect(denied.statusCode, denied.body).toBe(401);
        expect(await db.machine.findUnique({ where: { id: guest.machineId } })).toBeNull();
    });

    it.each(['delete', 'retire'] as const)('preserves the installed guest sign-in through %s', async mode => {
        const f = await fixture();
        const guest = await f.guest();
        await accept(f, guest);
        await enroll(f, guest);
        const request = await db.terminalAuthRequest.findUniqueOrThrow({ where: { publicKey: guest.publicKeyHex } });
        await retireCreation(f, mode);
        expect(await db.accountSignIn.findUnique({ where: { id: request.id } })).not.toBeNull();
        expect(await db.machine.findUniqueOrThrow({ where: { id: guest.machineId } })).toMatchObject({ signInId: request.id });
    });

    it.each(['full', 'restricted'] as const)('saved opaque preset pairing honours %s custody without a present user', async accessClass => {
        const f = await fixture(true);
        const guest = await f.guest();
        await db.account.update({ where: { id: f.account.id }, data: { cloudMachineDefaultAccess: accessClass } });
        const launch = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [], content: {
            t: 'plain', v: { v: 1, name: 'Guest', launch: f.launch,
                nativeResult: { kind: 'bound', resource: f.correlation.resource } },
        } });
        const preset = await db.managedMachinePreset.create({ data: {
            homeId, custodianAccountId: f.account.id, name: '', launch,
        } });
        await db.managedMachine.update({ where: { id: f.correlation.managedId }, data: {
            presetId: preset.id, presetRevision: preset.revision, launch,
        } });
        const { resource: _resource, ...correlation } = f.correlation;
        const denied = await f.signed(path, { ...correlation, pairingApproval: {
            publicKey: guest.publicKey, machineId: guest.machineId, installationId: guest.installationId,
            response: guest.response, responseKind: guest.responseKind,
        } });
        if (accessClass === 'restricted') {
            expect(denied.statusCode, denied.body).toBe(403);
            expect(denied.json()).toEqual({ error: 'present_user_required' });
            await f.pending(guest);
        } else {
            expect(denied.statusCode, denied.body).toBe(200);
            expect(TerminalApprovalSuccessSchema.parse(denied.json())).toEqual({ success: true });
            await claimToken(f, guest);
        }
    });

    it('keeps Restricted local guest-process custody out of Full controller pairing', async () => {
        const f = await fixture(false, 'terminal', true);
        await db.account.update({ where: { id: f.account.id }, data: { cloudMachineDefaultAccess: 'restricted' } });
        const guest = await f.guest();
        const denied = await f.approve(guest);
        expect(denied.statusCode, denied.body).toBe(403);
        expect(denied.json()).toEqual({ error: 'present_user_required' });
        await f.pending(guest);
    });

    it('pairs a local guest process through the Full controller under the Full Account default', async () => {
        const f = await fixture(false, 'terminal', true);
        const context = await f.signed(path, { ...f.correlation, restrictedEnrollment: { kind: 'prepare' } });
        expect(context.statusCode, context.body).toBe(200);
        expect(context.json()).toEqual({ kind: 'full' });
        const guest = await f.guest();
        await accept(f, guest);
        await enroll(f, guest);
    });

    it('allows known local billing under the Restricted cloud default', async () => {
        const f = await fixture();
        await db.account.update({ where: { id: f.account.id }, data: { cloudMachineDefaultAccess: 'restricted' } });
        const guest = await f.guest();
        await accept(f, guest);
        await enroll(f, guest);
    });

    it.skipIf(postgres)('ordinary claim uses only the token-mint sign-in read and no managed reads', async () => {
        const f = await fixture();
        const ordinary = await f.guest();
        const request = await db.terminalAuthRequest.findUniqueOrThrow({ where: { publicKey: ordinary.publicKeyHex } });
        await db.accountSignIn.create({ data: { id: request.id, accountId: f.account.id, kind: 'terminal', method: 'terminal_pairing' } });
        await db.terminalAuthRequest.update({ where: { id: request.id }, data: {
            response: ordinary.response, responseAccountId: f.account.id,
        } });
        const countReads = () => ({
            signIn: statements.filter(sql => /^\s*SELECT\b/i.test(sql) && /\bAccountSignIn\b/.test(sql)).length,
            managed: statements.filter(sql => /^\s*SELECT\b/i.test(sql) && /\bManagedMachine\b/.test(sql)).length,
        });
        statements.length = 0;
        await auth.createToken(f.account.id, undefined, { kind: 'terminal', authority: 'account_automation', signIn: { existing: request.id } });
        const baseline = countReads();
        expect(baseline).toEqual({ signIn: 1, managed: 0 });
        statements.length = 0;
        const ordinaryClaim = await claim(f, ordinary);
        expect(ordinaryClaim.statusCode, ordinaryClaim.body).toBe(200);
        expect(ordinaryClaim.json()).toMatchObject({ state: 'authorized', token: expect.any(String) });
        const ordinaryReads = countReads();
        expect(ordinaryReads).toEqual(baseline);
        const managed = await f.guest();
        await accept(f, managed);
        statements.length = 0;
        const managedClaim = await claim(f, managed);
        expect(managedClaim.statusCode, managedClaim.body).toBe(200);
        expect(managedClaim.json()).toMatchObject({ state: 'authorized', token: expect.any(String) });
        const managedReads = countReads();
        expect(managedReads.managed).toBe(1);
        console.info('claim SQL SELECT counts', { baseline, ordinary: ordinaryReads, managed: managedReads });
    });

    it.skipIf(postgres)('adds zero extra database reads for an ordinary terminal sign-in', async () => {
        const f = await fixture();
        const guest = await f.guest();
        await accept(f, guest);
        const pendingToken = await claimToken(f, guest);
        const inTxSpy = vi.spyOn(inTxModule, 'inTx');
        const client = await createDbMaintenanceClient('sqlite', undefined, { log: [{ emit: 'event', level: 'query' }] });
        const queries: string[] = [];
        onDbClientQuery(client, event => queries.push(event.query));
        try {
            const verifiedHost = await auth.verifyToken(f.hostToken);
            expect(verifiedHost).toMatchObject({ userId: f.account.id, authTokenKind: 'terminal' });
            expect(inTxSpy).toHaveBeenCalledTimes(1);
            expect(inTxSpy).toHaveBeenLastCalledWith(expect.any(Function), { readOnly: true, singleStatementRead: true });

            const current = await auth.isSignedCredentialCurrent(client, {
                accountId: f.account.id, tokenEpoch: f.account.tokenEpoch, signInId: f.signInId,
                terminal: { extras: {} },
            });
            expect(current?.signIn?.id).toBe(f.signInId);
            const reads = queries.filter(query => /^\s*SELECT\b/i.test(query));
            expect(reads).toHaveLength(1);
            expect(reads.some(query => /ManagedMachine/i.test(query))).toBe(false);

            inTxSpy.mockClear();
            const verifiedPending = await auth.verifyToken(pendingToken);
            expect(verifiedPending).toMatchObject({ userId: f.account.id, authTokenKind: 'terminal' });
            expect(inTxSpy).toHaveBeenLastCalledWith(expect.any(Function), { readOnly: true, singleStatementRead: false });
        } finally {
            inTxSpy.mockRestore();
            await client.$disconnect();
        }
    });

    it('completes managed guest pairing for an account-approved root without stamping request.authSignInId', async () => {
        const f = await fixture(false, 'account');
        const guest = await f.guest();
        await accept(f, guest);
        expect(f.observedAuth.length).toBeGreaterThanOrEqual(2);
        expect(f.observedAuth).toContainEqual({ url: '/v1/machines/managed/controller/admit', authSignInId: undefined, boundMachineSignInId: f.signInId });
        expect(f.observedAuth).toContainEqual({ url: path, authSignInId: undefined, boundMachineSignInId: f.signInId });
        expect(f.observedAuth.every(entry => entry.authSignInId === undefined && entry.boundMachineSignInId === f.signInId)).toBe(true);
        await enroll(f, guest);
        const enrolled = await db.machine.findUniqueOrThrow({
            where: { id: guest.machineId },
            select: { signInId: true },
        });
        expect(enrolled.signInId).toBeTruthy();
        const signIn = await db.accountSignIn.findUniqueOrThrow({
            where: { id: enrolled.signInId! },
        });
        expect(signIn.method).toBe('managed_pairing');
    });
});
