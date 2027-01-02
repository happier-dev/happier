import { z } from 'zod/mini';
import { CLAUDE_CONNECTED_ACCOUNT_SERVICE, OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DEFAULT_MANAGED_MACHINE_DELETION_REMINDER_LEAD_TIME_MS } from '@happier-dev/protocol/account/settings/machineRetentionDefaultsV1';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, ACCOUNT_ERASURE_RENTAL_CLOSE_PREVIEW_HTTP_PATH_V1, AccountErasurePreviewResponseV1Schema } from '@happier-dev/protocol/auth/accountErasureReview';
import { ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { registerAccountErasureRoute } from '@/app/api/routes/auth/registerAccountErasureRoute';
import { finishPendingAccountErasures } from '@/app/plugins/data/accountDataErase';
import { db } from '@/storage/db';
import { randomBytes, randomUUID } from 'node:crypto';
import { HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1, HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1, TeamComputeReadV1Schema } from '@happier-dev/protocol/home/governance';
import { TEAM_COMPUTE_START_PERMISSIONS_PATH_V1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { TEAM_COMPUTE_ACTION_IDS_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { registerTeamComputeRoutes } from '@/app/sandboxes/registerHomeComputeRoutes';
import { BROKER_TEAM_COMPUTE_PERMISSIONS_PATH } from './privateBrokerTeamStartPermissionWire';
import {
    computeBrokerPermissionListDigestV1, createBrokerPermissionListSealContextV1, createBrokerPermissionListSigningInputV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { BROKER_PERMISSION_LIST_ANSWER_KIND_V1, BrokerPermissionListAnswerV1Schema } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { readManagedRepairReturn, reportAutomaticMachineRestart } from '@/app/machines/machineAutomaticRestart';
import { registerMachineMaintenanceRoutes } from '@/app/api/routes/machines/registerMachineMaintenanceRoutes';
import { MACHINE_MAINTENANCE_GET_ACTION_ID_V1, MACHINE_MAINTENANCE_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import {
    BROKER_MACHINE_REPAIR_SETUP_ANSWER_V1, BrokerMachineRepairSetupAnswerV1Schema, BrokerMachineRepairSetupReplyV1Schema, BROKER_MACHINE_REPAIR_SETUP_PATH_V1, BROKER_MACHINE_REPAIR_RESTART_PATH_V1,
    HOME_BROKER_MACHINE_REPAIR_SETUP_PATH_V1, HOME_BROKER_MACHINE_REPAIR_RESTART_PATH_V1,
    brokerMachineRepairOperandContextV1, brokerMachineRepairSetupSigningInputV1, brokerMachineRepairRestartSigningInputV1,
} from '@happier-dev/protocol/broker/brokerMachineRepairV1';
import { createManagedBootstrapSshKeyPair } from '@happier-dev/cli-common/machines/managed';
import { computeSshHostKeyFingerprint } from '@happier-dev/protocol/ssh/hostTrust';
import { BROKER_REPAIR_CUSTODY, readManagedRepairCredentialsForMachines, runAdmittedManagedRepairSsh } from '@/app/machines/managed/managedRepairCustody';
import { inTx } from '@/storage/inTx';
import { recordMachineDisconnect } from '@/app/presence/timeout';
import { refreshManagedRepairHomeMonitorInTx } from '@/app/workers/homeMonitorPlacement';
import { managedRepairMonitorSubject } from '@/app/workers/homeMonitorStorage';
import { machinePresenceStartupGraceEndsAt } from '@/app/presence/timeout';
import { publishHomeMonitorWake } from '@/app/workers/homeMonitorWake';
import { startHomeMonitorWorker } from '@/app/workers/homeMonitorWorker';
import { managedServerEnrollmentKey } from '@/app/plans/accountPlanEntitlement';
import { encryptString } from '@/modules/encrypt';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:https';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';

import { ACCOUNT_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import {
    BROKER_JOBS_PATH_V1, BROKER_WITHDRAW_ENTRY_PATH_V1, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1,
    BROKER_ENTRIES_PATH_V1, computeBrokerEntryDigestV1, computeBrokerSealedSecretDigestV1, createBrokerWithdrawalSealContextV1, createBrokerWithdrawalSigningInputV1,
    createBrokerEntrySealContextV1, createBrokerEntrySigningInputV1, createBrokerPressSigningInputV1,
    BrokerJobSuccessV1Schema, type BrokerEntryHeaderV1, type BrokerPressV1, type BrokerWithdrawalV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { openBrokerAnswerV1, sealBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import {
    BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_PERMISSIONS_PATH_V1, computeBrokerPermissionDelegateDigestV1, computeBrokerPermissionDigestV1,
    HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, createBrokerPermissionWithdrawalSigningInputV1,
    createBrokerPermissionDelegateContextV1, createBrokerPermissionSigningInputV1, type BrokerPermissionV1, type BrokerScheduledPermissionSubjectV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { createBrokerRentalReceiptSigningInputV1, openVerifiedBrokerRentalReceiptV1, SignedBrokerRentalReceiptV1Schema, verifyBrokerRentalReceiptV1, type BrokerRentalReceiptV1 } from '@happier-dev/protocol/broker/brokerRentalReceiptV1';
import { deriveHomeBrokerRentalManagedIdV1, digestBrokerRentalPresetLaunchV1, type BrokerRentalPresetLaunchV1 } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { deriveBrokerScheduledJobOperationIdV1 } from '@happier-dev/protocol/broker/brokerScheduledJobOperationIdV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveManagedRestrictedMachineIdV1, sealBrokerComputerSignIn } from '@happier-dev/protocol/machines/enrollmentV1';
import { createMachineInstallationBindingSigningInputV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { BROKER_RENTAL_MANUAL_COMPLETE_PATH_V1 } from '@happier-dev/protocol/broker/brokerRentalManualCompletionV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import {
    MANAGED_ACQUIRE_ACTION_ID_V1, MANAGED_DELETE_ACTION_ID_V1, MANAGED_INSPECT_ACTION_ID_V1, MANAGED_POWER_SET_ACTION_ID_V1, MANAGED_RETENTION_UPDATE_ACTION_ID_V1,
} from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { managedComputerNoticeAccountPrefix } from '@/app/activity/managedComputerNoticeEpisodes';
import { MACHINE_REPAIR_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/repairActionIdsV1';
import { openPrivateProvisionBrokerArmV1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { it, expect, vi } from 'vitest';

import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { registerManagedRepairActions } from '@/app/api/routes/machines/registerManagedRepairActions';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import * as serverRelease from '@/app/runtime/serverRelease';
import { BROKER_RENTAL_LEASE_KIND } from '@/app/sandboxes/homeComputeProviderStorage';
import { reserveHostedSandboxLease, resolveSandboxResourceTier } from '@/app/sandboxes/sandboxLedger';
import { createBoatWeb } from '@/app/workers/hostedBoatWeb.testkit';
import { hostedMachineProvisionerTargets } from '@/app/workers/hostedMachineProvisionerTargets';
import { createE2bWeb, homeGuestCliEnv } from '@/app/workers/hostedE2bWeb.testkit';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';

import { createEphemeralTlsServerFixture } from '../../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';

import { sweepHomeBrokerRentalLeases } from './homeBrokerRentalLifecycle';
import { createBrokerTestDatabase, signBrokerSignerChange } from './privateBroker.testFixture';
import { connectPrivateBrokerStore } from './privateBrokerStore';
import { BROKER_RENTAL_HOME_PATH_V1, brokerRentalOperandContext, type BrokerRentalStartV1, BROKER_RENTAL_PROVIDER_WITHDRAW_PATH_V1 } from './privateBrokerRentalWire';
import { sealBrokerEntrySecret } from './privateBrokerEntrySecret';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';
import { createSignedArm } from './privateProvisionBroker.testFixture';

const sshRemote = vi.hoisted(() => vi.fn<typeof import('@happier-dev/cli-common/ssh').runOpenSshRemoteCommand>());
vi.mock('@happier-dev/cli-common/ssh', async importOriginal => ({
    ...await importOriginal<typeof import('@happier-dev/cli-common/ssh')>(),
    runOpenSshRemoteCommand: sshRemote,
}));

it('serializes the SSH repair refusal for an older rental at the Home route', async () => {
    const homeId = `srv_${'a'.repeat(32)}`;
    const home = await createLightSqliteHarness({ tempDirPrefix: 'broker-older-rental-', initAuth: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: 'https://localhost' } });
    const api = createAuthenticatedTestApp({ authentication: 'real' });
    try {
        registerManagedRepairActions(api);
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}',
            kind: 'persistent', installationId: randomUUID() } });
        await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id, enrolledMachineId: machineId,
            admittedActionRequestId: randomUUID(), admittedInput: { homeFunding: { kind: 'home', size: 'small' } },
            launch: {}, allocation: 'bound', wakeOnAcceptedMessage: false, retention: { kind: 'until-delete' } } });

        const bearer = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const response = await api.inject({
            method: 'POST', url: homeDomainActionPathForMethod(MACHINE_REPAIR_ACTION_IDS_V1.get, 'POST'),
            headers: { authorization: `Bearer ${bearer}` }, payload: { machineId },
        });
        expect(response.statusCode, response.body).toBe(409);
        expect(response.json()).toEqual({ ok: false, error: 'broker_ssh_custody_unverified' });
    } finally {
        try {
            await api.close();
        } finally {
            await home.close();
        }
    }
});

it.each([
    { title: 'lets a different encrypted Account rent on operator entries by press and by authorized repeating slot', failedState: null },
    { title: 'retries replacement after the only standing rental binds', failedState: null, pendingReplacement: true },
    { title: 'replaces a refused key after every Start on it failed', failedState: null, refusedStart: 'refused' },
    { title: 'finds a rental whose answer was lost with the replacement key', failedState: null, refusedStart: 'after' },
    { title: 'replaces a refused key after a create that never arrived', failedState: null, refusedStart: 'before' },
    { title: 'orders one fallback when two later positions arrive together', failedState: null, fallbackCase: 'concurrent' },
    { title: 'refuses a later position while absence is unconfirmed', failedState: null, fallbackCase: 'unconfirmed' },
    { title: 'lets a plain Account use automatic computer repair', failedState: null, plainRepair: true },
    { title: 'notifies the renter when automatic computer repair is refused by the Broker', failedState: null, refuseAutomatic: true },
    { title: 'lets a failed Boat rental (error) change key and be deleted', failedState: 'error' },
    { title: 'lets a failed Boat rental (cancelled) change key and be deleted', failedState: 'cancelled' },
    { title: 'lets the renter delete a computer that was rented before their signing key changed', failedState: null, signerChange: 'renter' },
    { title: 'keeps the rental right of the operator when their signing key changes', failedState: null, signerChange: 'operator' },
    { title: 'moves nothing for a signer change of another key or Account, and refuses a second one that names another key', failedState: null, signerChange: 'foreign' },
    { title: 'moves nothing when the former signing key did not sign the change', failedState: null, signerChange: 'unsigned' },
] as const)('$title', async testCase => {
    const { failedState } = testCase;
    const plainRepair = 'plainRepair' in testCase;
    const signerChange = 'signerChange' in testCase ? testCase.signerChange : undefined;
    const homeId = `srv_${'a'.repeat(32)}`;
    const brokerId = 'rental-broker';
    const token = randomBytes(32).toString('base64url');
    const proofLifetimeMs = 55_000;
    const home = await createLightSqliteHarness({ tempDirPrefix: 'broker-rental-', initAuth: true, initEncrypt: true,
        env: { ...homeGuestCliEnv(), HAPPIER_SERVER_IDENTITY_ID: homeId,
            HAPPIER_COMPUTE_ACCESS: JSON.stringify({ who: 'everyone' }),
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: 'https://localhost', HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: token } });
    const closing: (() => void | Promise<void>)[] = [() => home.close()];
    try {
        const account = async (seed: number, plain = false) => {
            const accountId = plain
                ? (await db.account.create({ data: { encryptionMode: 'plain' } })).id
                : (await createRotatedE2eeAccount({ seed })).accountId;
            const signing = deriveAccountSigningSeedV2(new Uint8Array(32).fill(seed + 12));
            closing.push(() => { signing.fill(0); });
            return { accountId, publicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(signing), 'base64url'),
                sign: async (bytes: Uint8Array) => encodeBase64(await signAccountMlDsa65(bytes, signing, randomBytes), 'base64url'),
                bearer: await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' }) };
        };
        const operator = await account(82);
        const renter = await account(83, plainRepair);
        const stranger = await account(84);
        const storage = await createBrokerTestDatabase();
        closing.push(() => storage.close());
        const wrapping = await createXWingDraft11Recipient(randomBytes(32));
        const key = { keyId: 'rental-key', publicKey: wrapping.publicKey, privateKey: wrapping.secretKey };
        const provider = createBoatWeb(homeId, () => Date.now());
        const e2b = createE2bWeb(homeId, () => Date.now());
        const revoked = new Set<string>();
        const deletionKeys: string[] = [];
        const rentalKeyAccounts = new Map<string, string>();
        let failedInspectionKey: string | undefined;
        let refuseDeletionFor: string | undefined;
        let revokeAfterCreate = false;
        let blockedRequest: { suffix: string; entered: () => void; released: Promise<void> } | undefined;
        const enrollmentCommands: Array<{ command: string; stdin: string }> = [];
        let sealedEnrollment: { machineId: string; oldGuest: boolean } | undefined;
        const fetchProvider: typeof fetch = async (url, init) => {
            if (new URL(String(url)).hostname.endsWith('.e2b.app')) return e2b.request(url, init);
            if (sealedEnrollment && init?.method === 'POST' && String(url).endsWith('/commands')) {
                const { command, stdin } = JSON.parse(await new Response(init.body).text()) as { command: string; stdin?: string };
                if (command.includes('enroll-remote')) {
                    enrollmentCommands.push({ command, stdin: Buffer.from(stdin ?? '', 'base64').toString('utf8') });
                    const stdout = sealedEnrollment.oldGuest ? '' : JSON.stringify({
                        kind: 'remote_home_enrollment_result', protocolVersion: 1, success: true,
                        homeServerIdentityId: homeId, machineId: sealedEnrollment.machineId,
                        encryptionType: 'tokenOnly', pairingAuthentication: 'restrictedBootstrap', remoteProfileId: 'native-test',
                    });
                    return Response.json({ ok: true, exitCode: sealedEnrollment.oldGuest ? 1 : 0, signal: null, stdout, stderr: '' });
                }
                if (/service\W+install\b|daemon\W+start\b/u.test(command)) {
                    return Response.json({ ok: true, exitCode: 0, signal: null, stdout: '{"ok":true}', stderr: '' });
                }
            }
            if (init?.method === 'POST' && blockedRequest && String(url).endsWith(blockedRequest.suffix)) {
                const { entered, released } = blockedRequest;
                blockedRequest = undefined;
                entered();
                await released;
            }
            const credential = new Headers(init?.headers).get('authorization') ?? '';
            const nativeId = /^\/api\/v1\/sandboxes\/(\w+)$/.exec(new URL(String(url)).pathname)?.[1];
            if (nativeId && init?.method === 'GET') {
                const resource = provider.sandboxes.get(nativeId);
                const keyAccount = resource && rentalKeyAccounts.get(resource.managedId);
                if (credential === failedInspectionKey) return new Response(null, { status: 503 });
                if (keyAccount && !credential.startsWith(keyAccount)) {
                    return Response.json({ ok: false, code: 'not_found' }, { status: 404 });
                }
            }
            if (init?.method === 'DELETE') {
                deletionKeys.push(credential);
                if (credential === refuseDeletionFor) return Response.json({ ok: false, code: 'unauthorized' }, { status: 401 });
            }
            if (revoked.has(credential)) return Response.json({ ok: false, code: 'unauthorized' }, { status: 401 });
            if (revokeAfterCreate && init?.method === 'POST' && String(url).endsWith('/sandboxes')) {
                revokeAfterCreate = false;
                revoked.add(credential);
            }
            return provider.request(url, init);
        };
        const rentalReceiptSeed = randomBytes(32);
        closing.push(() => { rentalReceiptSeed.fill(0); });
        const rentalReceiptPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(rentalReceiptSeed), 'base64url');
        const open = (rentalOperatorSigningPublicKey?: string) => createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId, key, proofLifetimeMs,
            rentalOperatorSigningPublicKey, rentalReceiptSeed,
            submissionTokens: [{ homeId, token }], fetchProvider, resolveProviderAddresses: async () => ['1.1.1.1'] });
        let broker = await open(operator.publicKey);
        closing.push(() => broker.close());
        const api = createAuthenticatedTestApp({ authentication: 'real', bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 });
        closing.push(() => api.close());
        registerHomeBrokerRoutes(api);
        registerManagedRepairActions(api);
        registerMachineMaintenanceRoutes(api);
        registerTeamComputeRoutes(api);
        registerAccountErasureRoute(api);
        let brokerOrigin = await broker.app.listen({ host: '127.0.0.1', port: 0 });
        const tls = await createEphemeralTlsServerFixture();
        closing.push(() => tls.cleanup());
        const previousCas = getCACertificates('default');
        const [cert, privateKey, ca] = await Promise.all([
            readFile(tls.leafCertificatePath), readFile(tls.privateKeyPath), readFile(tls.caCertificatePath, 'utf8'),
        ]);
        setDefaultCACertificates([...previousCas, ca]);
        closing.push(() => setDefaultCACertificates(previousCas));
        let closeUnavailable = false;
        const https = createServer({ cert, key: privateKey }, (request, response) => {
            if (closeUnavailable && request.url === DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1) {
                response.writeHead(503, { 'content-type': 'application/json' });
                return response.end(JSON.stringify({ ok: false, errorCode: 'broker_operation_unavailable' }));
            }
            const upstream = httpRequest(new URL(request.url!, brokerOrigin), { method: request.method, headers: request.headers }, incoming => {
                response.writeHead(incoming.statusCode!, incoming.headers);
                incoming.pipe(response);
            });
            upstream.on('error', () => response.destroy());
            request.pipe(upstream);
        });
        closing.push(() => { https.closeAllConnections(); return new Promise<void>((resolve, reject) => {
            https.close(error => error ? reject(error) : resolve());
        }); });
        https.listen(0, '127.0.0.1');
        await once(https, 'listening');
        const address = https.address();
        if (!address || typeof address === 'string') throw new Error('Expected the local HTTPS listener');
        const origin = `https://127.0.0.1:${address.port}`;
        process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN = origin;
        const toBroker = (path: string, input: object) => fetch(new URL(path, origin), {
            method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(input),
        });
        const send = (url: string, payload: object, bearer: string) => api.inject({
            method: 'POST', url, payload, headers: { authorization: `Bearer ${bearer}` },
        });
        const sendRoutedJob = (payload: object) => broker.app.inject({
            method: 'POST', url: BROKER_JOBS_PATH_V1, payload, headers: { authorization: `Bearer ${token}` },
        });

        const setupPress = async (owner: typeof renter, machineId: string) => {
            const answerKey = randomBytes(32);
            const issuedAt = Date.now();
            const header = { brokerId, homeId, machineId, accountId: owner.accountId, operationId: randomUUID(),
                signingPublicKey: owner.publicKey, issuedAt, expiresAt: issuedAt + proofLifetimeMs };
            const sealedOperand = await sealBrokerEntrySecret(key, brokerMachineRepairOperandContextV1(header, key.keyId),
                { answerKey: answerKey.toString('base64url') });
            const request = { ...header, sealedOperand };
            return { answerKey, request: { ...request, signature: await owner.sign(brokerMachineRepairSetupSigningInputV1(request)) } };
        };
        const hostKey = createManagedBootstrapSshKeyPair({ randomBytes }).publicKey;
        const fingerprint = computeSshHostKeyFingerprint(hostKey.split(' ')[1]!);
        const createEnrolment = async (owner: typeof renter) => {
            const machineId = randomUUID();
            const installationId = randomUUID();
            await db.machine.create({ data: { id: machineId, accountId: owner.accountId, metadata: '{}',
                installationId, installationMlDsa65PublicKey: randomBytes(32) } });
            await db.simpleCache.create({ data: { key: managedServerEnrollmentKey(owner.accountId, machineId), value: '1' } });
            return { machineId, installationId };
        };
        const setup = async ({ machineId }: Awaited<ReturnType<typeof createEnrolment>>) => {
            const prepared = await setupPress(renter, machineId);
            const response = await send(HOME_BROKER_MACHINE_REPAIR_SETUP_PATH_V1, prepared.request, renter.bearer);
            expect(response.statusCode, response.body).toBe(200);
            const { publicKey, sealedAnswer } = BrokerMachineRepairSetupReplyV1Schema.parse(response.json());
            expect(openBrokerAnswerV1(prepared.answerKey, prepared.request.operationId, BROKER_MACHINE_REPAIR_SETUP_ANSWER_V1, sealedAnswer, BrokerMachineRepairSetupAnswerV1Schema))
                .toEqual({ homeId, accountId: renter.accountId, machineId, publicKey });
            prepared.answerKey.fill(0);
            return publicKey;
        };
        const press = async (machine: Awaited<ReturnType<typeof createEnrolment>>, publicKey: string,
            signer = renter, address = '1.1.1.1') => {
            const issuedAt = Date.now();
            const input = { brokerId, homeId, ...machine, accountId: renter.accountId, operationId: randomUUID(), issuedAt,
                expiresAt: issuedAt + proofLifetimeMs, target: { address, port: 22, hostKey, fingerprint, publicKey } };
            return { ...input, signature: await signer.sign(brokerMachineRepairRestartSigningInputV1(input)) };
        };

        const fresh = await createEnrolment(renter);
        const freshPublicKey = await setup(fresh);
        expect(await db.machineRepairCredential.findUnique({ where: { machineId: fresh.machineId } })).toBeNull();
        const otherSetup = await setupPress(stranger, fresh.machineId);
        const appFacingOtherSetup = await send(HOME_BROKER_MACHINE_REPAIR_SETUP_PATH_V1, otherSetup.request, stranger.bearer);
        expect(appFacingOtherSetup.statusCode).toBe(403);
        // A second trusted Home transport can exercise the same enrolment ID in another Account's Broker scope.
        // This Home database enforces global Machine ID uniqueness, so the two cannot be enrolled here together.
        const brokerFacingOtherSetup = await toBroker(BROKER_MACHINE_REPAIR_SETUP_PATH_V1, otherSetup.request);
        expect(brokerFacingOtherSetup.status).toBe(200);
        const { publicKey: otherPublicKey } = BrokerMachineRepairSetupReplyV1Schema.parse(await brokerFacingOtherSetup.json());
        expect(otherPublicKey).not.toBe(freshPublicKey);
        otherSetup.answerKey.fill(0);
        const authentic = await press(fresh, freshPublicKey);
        for (const target of [{ ...authentic.target, address: '8.8.8.8' },
            { ...authentic.target, fingerprint: computeSshHostKeyFingerprint(createManagedBootstrapSshKeyPair({ randomBytes }).publicKey.split(' ')[1]!) }]) {
            const refused = await send(HOME_BROKER_MACHINE_REPAIR_RESTART_PATH_V1, { ...authentic, target }, renter.bearer);
            expect(refused.statusCode, refused.body).toBe(403);
        }
        const wrongOwnerKey = await send(HOME_BROKER_MACHINE_REPAIR_RESTART_PATH_V1, await press(fresh, otherPublicKey), renter.bearer);
        expect(wrongOwnerKey.statusCode, wrongOwnerKey.body).toBe(403);
        const foreignPress = await toBroker(BROKER_MACHINE_REPAIR_RESTART_PATH_V1, { ...authentic, accountId: stranger.accountId });
        expect(foreignPress.status).toBe(403);
        expect(sshRemote).not.toHaveBeenCalled();

        sshRemote.mockResolvedValueOnce({ status: 0, stdout: 'BOOTED_AT=12345678\n', stderr: '' });
        const freshRestart = await send(HOME_BROKER_MACHINE_REPAIR_RESTART_PATH_V1, authentic, renter.bearer);
        expect(freshRestart.json(), freshRestart.body).toMatchObject({ ok: true, result: { outcome: 'service_active' } });
        expect(await db.machineRepairCredential.findUnique({ where: { machineId: fresh.machineId } }))
            .toMatchObject({ sealedKey: BROKER_REPAIR_CUSTODY, repairPublicKey: freshPublicKey });

        const readRepair = () => send(homeDomainActionPathForMethod(MACHINE_REPAIR_ACTION_IDS_V1.get, 'POST'),
            { machineId: fresh.machineId }, renter.bearer);
        const openEpisodes = () => db.simpleCache.count({
            where: { key: { startsWith: managedComputerNoticeAccountPrefix(renter.accountId) } },
        });
        expect((await readRepair()).json()).toMatchObject({ state: 'ready' });
        sshRemote.mockResolvedValueOnce({ status: 40, stdout: 'BOOTED_AT=12345678\n', stderr: '' });
        const stopped = await send(HOME_BROKER_MACHINE_REPAIR_RESTART_PATH_V1, await press(fresh, freshPublicKey), renter.bearer);
        expect(stopped.json(), stopped.body).toMatchObject({ ok: true, result: { outcome: 'service_failed', bootedAt: 12345678 } });
        expect((await readRepair()).json()).toMatchObject({ state: 'ready' });
        for (const [outcome, stderr] of [
            ['authentication_failed', 'Permission denied (publickey).\n'],
            ['host_key_changed', 'WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\n'],
        ] as const) {
            sshRemote.mockImplementationOnce(async ({ target }) => ({
                status: 255, stdout: '', stderr: outcome === 'authentication_failed' ? `${target}: ${stderr}` : stderr,
            }));
            const refused = await send(HOME_BROKER_MACHINE_REPAIR_RESTART_PATH_V1, await press(fresh, freshPublicKey), renter.bearer);
            expect(refused.json(), refused.body).toMatchObject({ ok: true, result: { outcome } });
            const read = await readRepair();
            expect(read.statusCode, read.body).toBe(200);
            expect(read.json()).toMatchObject({ state: outcome, broker: { target: { publicKey: freshPublicKey } } });
            expect(await openEpisodes()).toBe(outcome === 'host_key_changed' ? 1 : 0);

            sshRemote.mockResolvedValueOnce({ status: 0, stdout: 'BOOTED_AT=12345678\n', stderr: '' });
            const recovered = await send(HOME_BROKER_MACHINE_REPAIR_RESTART_PATH_V1, await press(fresh, freshPublicKey), renter.bearer);
            expect(recovered.json(), recovered.body).toMatchObject({ ok: true, result: { outcome: 'service_active' } });
            expect((await readRepair()).json()).toMatchObject({ state: 'ready' });
            expect(await openEpisodes()).toBe(0);
        }

        const old = await createEnrolment(renter);
        const oldKey = createManagedBootstrapSshKeyPair({ randomBytes });
        const setupId = randomUUID();
        const sealedKey = Buffer.from(encryptString(['managed-machine-repair', homeId, renter.accountId, old.machineId,
            old.installationId, setupId, '1.1.1.1', '22', oldKey.publicKey, hostKey], oldKey.privateKey)).toString('base64');
        await db.machineRepairCredential.create({ data: { ...old, homeId, setupId, address: '1.1.1.1', port: 22, hostKey,
            repairPublicKey: oldKey.publicKey, sealedKey } });
        const source = { accountId: renter.accountId, machineId: old.machineId };
        const onlineAt = new Date();
        await db.machine.update({ where: { id: old.machineId }, data: { active: true, lastActiveAt: onlineAt } });
        await inTx(tx => refreshManagedRepairHomeMonitorInTx(tx, { ...source, enabled: true, now: onlineAt }));
        const readRepairMonitor = () => db.automationTrigger.findFirstOrThrow({
            where: { subjectKind: managedRepairMonitorSubject, subjectKey: old.machineId, automation: { accountId: renter.accountId } },
            select: { enabled: true, scheduledAt: true },
        });
        expect(await readRepairMonitor()).toMatchObject({ enabled: true, scheduledAt: expect.any(Date) });
        const replacementRepairKey = await setup(old);
        expect(replacementRepairKey).not.toBe(oldKey.publicKey);
        sshRemote.mockResolvedValueOnce({ status: 255, stdout: '', stderr: 'ssh: connect to host 1.1.1.1 port 22: Connection refused\n' });
        const interrupted = await send(HOME_BROKER_MACHINE_REPAIR_RESTART_PATH_V1, await press(old, replacementRepairKey), renter.bearer);
        expect(interrupted.json(), interrupted.body).toMatchObject({ ok: true, result: { outcome: 'ssh_unavailable' } });
        expect(await db.machineRepairCredential.findUnique({ where: { machineId: old.machineId } }))
            .toMatchObject({ sealedKey, repairPublicKey: oldKey.publicKey });
        expect(await readRepairMonitor()).toMatchObject({ enabled: true, scheduledAt: expect.any(Date) });
        delete process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN;
        try {
            const [existing] = await readManagedRepairCredentialsForMachines([old.machineId]);
            expect(existing).toBeDefined();
            sshRemote.mockImplementationOnce(async input => {
                expect(input.auth.mode).toBe('keyFile');
                if (input.auth.mode === 'keyFile') expect(await readFile(input.auth.privateKeyPath, 'utf8')).toBe(oldKey.privateKey);
                return { status: 0, stdout: 'BOOTED_AT=12345678\n', stderr: '' };
            });
            await expect(runAdmittedManagedRepairSsh({ credential: existing!, command: 'restart', signal: new AbortController().signal }))
                .resolves.toMatchObject({ outcome: 'service_active' });
        } finally {
            process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN = origin;
        }
        sshRemote.mockResolvedValueOnce({ status: 0, stdout: 'BOOTED_AT=12345678\n', stderr: '' });
        const retried = await send(HOME_BROKER_MACHINE_REPAIR_RESTART_PATH_V1, await press(old, replacementRepairKey), renter.bearer);
        expect(retried.json(), retried.body).toMatchObject({ ok: true, result: { outcome: 'service_active' } });
        expect(await db.machineRepairCredential.findUnique({ where: { machineId: old.machineId } }))
            .toMatchObject({ sealedKey: BROKER_REPAIR_CUSTODY, repairPublicKey: replacementRepairKey });

        // An outage after the signed setup needs no further press. Manual-only custody has no scheduled repair.
        const callsBeforeOutage = sshRemote.mock.calls.length;
        await recordMachineDisconnect(source, async () => true, async () => {});
        expect(await db.machine.findUniqueOrThrow({ where: { id: old.machineId } })).toMatchObject({ active: false });
        const monitor = startHomeMonitorWorker({ now: () => Date.now() + 120_000, arm: () => () => {} });
        try {
            await monitor.settled();
            expect(await readRepairMonitor()).toEqual({ enabled: false, scheduledAt: null });
            expect(sshRemote).toHaveBeenCalledTimes(callsBeforeOutage);
        } finally {
            await monitor.stop();
        }

        if (!signerChange && failedState === null) {
            const issuedAt = Date.now();
            const clock = (offset: number) => new Date(issuedAt + offset * 60_000).toISOString().slice(11, 16);
            const window = { v: 1 as const, schedule: { kind: 'daily' as const, timeZone: 'UTC', startTime: clock(-30), endTime: clock(30) } };
            const enroll = async (signer = renter, address = '1.1.1.1') => {
                const receiptSeed = randomBytes(32);
                closing.push(() => { receiptSeed.fill(0); });
                const receiptPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(receiptSeed), 'base64url');
                const issuedAt = Date.now();
                const header = { v: 1 as const, brokerId, homeId, ownerAccountId: signer.accountId, permissionId: randomUUID(),
                    subject: { kind: 'repair' as const, actionId: MACHINE_REPAIR_ACTION_IDS_V1.restart,
                        ...old, target: (await press(old, replacementRepairKey, signer, address)).target, window },
                    entries: [] as [], startsAt: issuedAt, issuedAt, withdrawalPublicKey: signer.publicKey, receiptPublicKey };
                const sealedDelegate = await sealBrokerEntrySecret(key, createBrokerPermissionDelegateContextV1(header, key.keyId),
                    { receiptSeed: receiptSeed.toString('base64url') });
                const permission: BrokerPermissionV1 = { ...header, sealedDelegateDigest: computeBrokerPermissionDelegateDigestV1(sealedDelegate) };
                const enrollment = { permission, sealedDelegate, signature: await signer.sign(createBrokerPermissionSigningInputV1(permission)) };
                const enrolled = await send(HOME_BROKER_PERMISSIONS_PATH_V1, enrollment, signer.bearer);
                expect(enrolled.statusCode, enrolled.body).toBe(201);
                return { permission, ref: { permissionId: permission.permissionId, permissionDigest: computeBrokerPermissionDigestV1(permission) },
                    receiptPublicKey };
            };
            const { permission, ref, receiptPublicKey } = await enroll();
            const updates = await send(homeDomainActionPathForMethod(MACHINE_MAINTENANCE_SET_ACTION_ID_V1, 'POST'), {
                machineId: old.machineId, includeServiceRestart: true, grants: { serviceRestart: 'automatic' }, window,
                repairPermission: { ...ref, brokerId, receiptPublicKey },
            }, renter.bearer);
            expect(updates.statusCode, updates.body).toBe(200);
            const maintenancePath = homeDomainActionPathForMethod(MACHINE_MAINTENANCE_SET_ACTION_ID_V1, 'POST');
            const changeWindow = { ...window, schedule: { ...window.schedule, startTime: clock(60), endTime: clock(120) } };
            const changedWithoutPermission = await send(maintenancePath, {
                machineId: old.machineId, window: changeWindow,
            }, renter.bearer);
            expect(changedWithoutPermission.statusCode, changedWithoutPermission.body).toBe(403);
            expect(changedWithoutPermission.json()).toMatchObject({ ok: false, error: 'machine_access_denied' });
            const unchangedWindow = await send(maintenancePath, {
                machineId: old.machineId, window, grants: { osUpdates: 'off' },
            }, renter.bearer);
            expect(unchangedWindow.statusCode, unchangedWindow.body).toBe(200);
            expect(await readRepairMonitor()).toMatchObject({ enabled: true, scheduledAt: expect.any(Date) });
            const calls = sshRemote.mock.calls.length;
            if ('refuseAutomatic' in testCase) {
                const request = { v: 1 as const, ...ref, brokerId, homeId, ownerAccountId: renter.accountId, issuedAt: Date.now() };
                const ended = await send(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, {
                    request, signature: await renter.sign(createBrokerPermissionWithdrawalSigningInputV1(request)),
                }, renter.bearer);
                expect(ended.statusCode, ended.body).toBe(200);
                expect(await readRepairMonitor()).toMatchObject({ enabled: true });
                const occurrence = { v: 1, brokerId, homeId, kind: 'schedule', ownerAccountId: renter.accountId,
                    actionId: MACHINE_REPAIR_ACTION_IDS_V1.restart, permission: ref, scheduledFor: issuedAt };
                expect((await sendRoutedJob({ occurrence, input: old })).json())
                    .toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                const noticeCount = () => db.artifact.count({ where: { accountId: renter.accountId } });
                const before = await noticeCount();
                let checkedAt = issuedAt + 120_000;
                const monitor = startHomeMonitorWorker({ now: () => checkedAt, arm: () => () => {} });
                try {
                    await monitor.settled();
                    checkedAt = machinePresenceStartupGraceEndsAt(checkedAt);
                    publishHomeMonitorWake();
                    await monitor.settled();
                    expect(sshRemote).toHaveBeenCalledTimes(calls);
                    expect(await readManagedRepairReturn({ ...source, installationId: old.installationId })).toBeNull();
                    expect(await db.machine.findUniqueOrThrow({ where: { id: old.machineId } }))
                        .toMatchObject({ repairServiceOccurrence: expect.anything() });
                    expect(await noticeCount()).toBe(before + 1);
                    expect(await db.machine.findUniqueOrThrow({ where: { id: old.machineId } }))
                        .toMatchObject({ maintenancePolicyV1: { grants: { serviceRestart: 'ask' } } });
                } finally {
                    await monitor.stop();
                }
                return;
            }
            sshRemote.mockResolvedValueOnce({ status: 0, stdout: 'BOOTED_AT=12345678\n', stderr: '' });
            let checkedAt = issuedAt + 120_000;
            const automatic = startHomeMonitorWorker({ now: () => checkedAt, arm: () => () => {} });
            try {
                await automatic.settled();
                checkedAt = machinePresenceStartupGraceEndsAt(checkedAt);
                publishHomeMonitorWake();
                await automatic.settled();
                expect(sshRemote).toHaveBeenCalledTimes(calls + 1);
            } finally {
                await automatic.stop();
            }
            const installed = { ...source, installationId: old.installationId };
            expect(await readManagedRepairReturn(installed)).toMatchObject({ repair: { kind: 'service' } });
            const noticeCount = () => db.artifact.count({ where: { accountId: renter.accountId } });
            const beforeNotice = await noticeCount();
            expect(await reportAutomaticMachineRestart(installed, { phase: 'ready', bootedAt: 12345678 })).toBe(true);
            expect(await readManagedRepairReturn(installed)).toBeNull();
            expect(await noticeCount()).toBe(beforeNotice + 1);
            const occurrence = { v: 1, brokerId, homeId, kind: 'schedule', ownerAccountId: renter.accountId,
                actionId: MACHINE_REPAIR_ACTION_IDS_V1.restart, permission: ref, scheduledFor: issuedAt };
            const wrongMachine = await sendRoutedJob({ occurrence, input: fresh });
            expect(wrongMachine.json()).toMatchObject({ ok: false });
            const wrongAction = await sendRoutedJob({
                occurrence: { ...occurrence, actionId: MACHINE_REPAIR_ACTION_IDS_V1.get }, input: old,
            });
            expect(wrongAction.json()).toMatchObject({ ok: false });
            const replay = await sendRoutedJob({ occurrence: { ...occurrence, scheduledFor: issuedAt + 1 }, input: old });
            expect(replay.json()).toMatchObject({ ok: true, result: { outcome: 'service_active' } });
            expect(sshRemote).toHaveBeenCalledTimes(calls + 1);
            let liveSigner = renter;
            if (!plainRepair) {
                const secret = randomBytes(32);
                closing.push(() => { secret.fill(0); });
                liveSigner = { ...renter, publicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(secret), 'base64url'),
                    sign: async bytes => encodeBase64(await signAccountMlDsa65(bytes, secret, randomBytes), 'base64url') };
                const answerKey = randomBytes(32);
                closing.push(() => { answerKey.fill(0); });
                const issuedAt = Date.now();
                const header = { v: 1 as const, brokerId, homeId, accountId: renter.accountId, signingPublicKey: renter.publicKey,
                    issuedAt, expiresAt: issuedAt + proofLifetimeMs };
                const request = { ...header, answerKey: await sealBrokerEntrySecret(key,
                    createBrokerPermissionListSealContextV1(header, key.keyId), answerKey.toString('base64url')) };
                const listed = await toBroker(BROKER_ENTRIES_PATH_V1, { permissionList: {
                    request, signature: await renter.sign(createBrokerPermissionListSigningInputV1(request)),
                } });
                expect(listed.status).toBe(200);
                const { sealedAnswer } = await listed.json();
                const list = openBrokerAnswerV1(answerKey, computeBrokerPermissionListDigestV1(request),
                    BROKER_PERMISSION_LIST_ANSWER_KIND_V1, sealedAnswer, BrokerPermissionListAnswerV1Schema);
                expect(list?.permissions).toContainEqual({ permissionDigest: ref.permissionDigest, permission, paused: false, confirmable: true });
                const change = await signBrokerSignerChange({ brokerId, homeId, accountId: renter.accountId,
                    signingPublicKey: renter.publicKey, nextSigningPublicKey: liveSigner.publicKey,
                    issuedAt: Date.now(), confirmed: [ref.permissionDigest] }, renter.sign,
                    [{ ...ref, signature: await liveSigner.sign(createBrokerPermissionSigningInputV1(permission)) }]);
                const rotated = await toBroker(BROKER_ENTRIES_PATH_V1, change);
                expect(rotated.status, await rotated.text()).toBe(200);
                const continued = await sendRoutedJob({ occurrence, input: old });
                expect(continued.json()).toMatchObject({ ok: true, result: { outcome: 'service_active' } });
            }
            const request = { v: 1 as const, ...ref, brokerId, homeId, ownerAccountId: renter.accountId, issuedAt: Date.now() };
            const ended = await send(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, {
                request, signature: await liveSigner.sign(createBrokerPermissionWithdrawalSigningInputV1(request)),
            }, renter.bearer);
            expect(ended.statusCode, ended.body).toBe(200);
            const off = await send(homeDomainActionPathForMethod(MACHINE_MAINTENANCE_SET_ACTION_ID_V1, 'POST'), {
                machineId: old.machineId, includeServiceRestart: true, grants: { serviceRestart: 'off' }, repairPermission: null,
            }, renter.bearer);
            expect(off.statusCode, off.body).toBe(200);
            expect(await readRepairMonitor()).toEqual({ enabled: false, scheduledAt: null });
            const withdrawn = await sendRoutedJob({ occurrence, input: old });
            expect(withdrawn.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
            expect(sshRemote).toHaveBeenCalledTimes(calls + 1);

            if (plainRepair) {
                const { ref } = await enroll();
                sshRemote.mockImplementationOnce(async ({ target }) =>
                    ({ status: 255, stdout: '', stderr: `${target}: Permission denied (publickey).\n` }));
                const refused = await sendRoutedJob({ occurrence: { ...occurrence, permission: ref }, input: old });
                expect(refused.json()).toMatchObject({ ok: true, result: { outcome: 'authentication_failed' } });
                sshRemote.mockResolvedValueOnce({ status: 0, stdout: 'BOOTED_AT=12345678\n', stderr: '' });
                const changed = await send(HOME_BROKER_MACHINE_REPAIR_RESTART_PATH_V1,
                    await press(old, replacementRepairKey, renter, '8.8.8.8'), renter.bearer);
                expect(changed.json(), changed.body).toMatchObject({ ok: true, result: { outcome: 'service_active' } });
                const endedByTarget = await sendRoutedJob({ occurrence: { ...occurrence, permission: ref }, input: old });
                expect(endedByTarget.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                expect(sshRemote).toHaveBeenCalledTimes(calls + 3);
                const existing = await enroll(renter, '8.8.8.8');
                const existingPin = { ...existing.ref, brokerId, receiptPublicKey: existing.receiptPublicKey };
                const automaticBeforePausing = await send(maintenancePath, {
                    machineId: old.machineId, grants: { serviceRestart: 'automatic' }, repairPermission: existingPin,
                }, renter.bearer);
                expect(automaticBeforePausing.statusCode, automaticBeforePausing.body).toBe(200);
                const paused = await send(maintenancePath, { machineId: old.machineId, window: null }, renter.bearer);
                expect(paused.statusCode, paused.body).toBe(200);
                expect(await readRepairMonitor()).toEqual({ enabled: false, scheduledAt: null });
                for (const repairPermission of [undefined, existingPin]) {
                    const unsignedResume = await send(maintenancePath, {
                        machineId: old.machineId, window, repairPermission,
                    }, renter.bearer);
                    expect(unsignedResume.statusCode, unsignedResume.body).toBe(403);
                    expect(unsignedResume.json()).toMatchObject({ ok: false, error: 'machine_access_denied' });
                }
                const renewed = await enroll(renter, '8.8.8.8');
                const automaticAgain = await send(homeDomainActionPathForMethod(MACHINE_MAINTENANCE_SET_ACTION_ID_V1, 'POST'), {
                    machineId: old.machineId, includeServiceRestart: true, grants: { serviceRestart: 'automatic' }, window,
                    repairPermission: { ...renewed.ref, brokerId, receiptPublicKey: renewed.receiptPublicKey },
                }, renter.bearer);
                expect(automaticAgain.statusCode, automaticAgain.body).toBe(200);
                expect(await readRepairMonitor()).toMatchObject({ enabled: true });
                const withdrawal = { ...request, ...renewed.ref, issuedAt: Date.now() };
                const withdrew = await send(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, {
                    request: withdrawal, signature: await renter.sign(createBrokerPermissionWithdrawalSigningInputV1(withdrawal)),
                }, renter.bearer);
                expect(withdrew.statusCode, withdrew.body).toBe(200);
                const disabled = await send(homeDomainActionPathForMethod(MACHINE_REPAIR_ACTION_IDS_V1.disable, 'POST'),
                    { machineId: old.machineId }, renter.bearer);
                expect(disabled.statusCode, disabled.body).toBe(200);
                const maintenance = await send(homeDomainActionPathForMethod(MACHINE_MAINTENANCE_GET_ACTION_ID_V1, 'POST'),
                    { machineId: old.machineId, includeServiceRestart: true }, renter.bearer);
                expect(maintenance.statusCode, maintenance.body).toBe(200);
                const { policy } = maintenance.json();
                expect(policy).toMatchObject({ window, grants: { serviceRestart: 'ask' } });
                expect(policy.repairPermission).toBeUndefined();
            }
        }
        if (plainRepair) return;

        const service = { pluginId: 'happier.machine.boat', localId: 'boat' };
        const maxStorageMs = 30 * 24 * 60 * 60_000;
        const approvedLaunch = { provider: service, schemaVersion: 1, choices: { image: 'owner-image' } };
        const approvedLaunchDigest = digestBrokerRentalPresetLaunchV1(approvedLaunch);
        const header = { v: 1, brokerId, homeId, accountId: operator.accountId, entryId: randomUUID(), entryVersion: 1,
            ref: { service: { ...service, localId: 'boat-account' }, accountId: 'operator-boat' }, authenticationModeId: 'token', destination: null,
            ownerSigningPublicKey: operator.publicKey,
            settings: { rental: { authority: 'operator', maxStorageMs,
                presetLaunches: [{ size: 'small', digest: approvedLaunchDigest }], provider: { id: 'operator-boat', provider: service,
                state: 'active', allowedSizes: ['small'] } } } } satisfies BrokerEntryHeaderV1;
        const enrollEntry = async (version: number, token: string, owner = operator, entryHeader: BrokerEntryHeaderV1 = header) => {
            const scope = { ...entryHeader, entryId: version === 1 && owner === operator ? entryHeader.entryId : randomUUID(), entryVersion: version,
                accountId: owner.accountId, ownerSigningPublicKey: owner.publicKey };
            const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(scope, key.keyId),
                { credentialValues: { token }, configurationValues: {} });
            const entry = { ...scope, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
            const signature = await owner.sign(createBrokerEntrySigningInputV1(entry));
            const registered = await send(HOME_BROKER_ENTRIES_PATH_V1, { entry, sealedSecret, signature }, owner.bearer);
            expect(registered.statusCode, registered.body).toBe(201);
            return { entryDigest: registered.json().entryDigest as string, signedEntry: { entry, signature } };
        };
        const enroll = async (...params: Parameters<typeof enrollEntry>) => (await enrollEntry(...params)).entryDigest;
        const offered = await enrollEntry(1, 'key-of-operator');
        const { entryDigest } = offered;
        const signed = async (actionId: BrokerPressV1['actionId'], input: object, entries: string[],
            signer = renter, operationId = randomUUID(), deadline?: number, issuedAt = Date.now()) => {
            const request = { v: 1, brokerId, homeId, actionId, operationId, issuedAt, expiresAt: deadline ?? issuedAt + proofLifetimeMs,
                requester: { accountId: signer.accountId, sessionId: null }, entries: entries.toSorted().map(entryDigest => ({ entryDigest })),
                inputDigest: computeActionInputApprovalDigestV1(actionId, input) } satisfies BrokerPressV1;
            return { input, press: { request, signature: await signer.sign(createBrokerPressSigningInputV1(request)) } };
        };
        const prepareRentalKey = async (scope: BrokerEntryHeaderV1, owner: typeof renter, token: string, previousEntryDigest?: string) => {
            const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(scope, key.keyId),
                { credentialValues: { token }, configurationValues: {} });
            const entry = { ...scope, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
            const digest = computeBrokerEntryDigestV1(entry);
            const enrollment = { entry, sealedSecret, signature: await owner.sign(createBrokerEntrySigningInputV1(entry)) };
            const action = previousEntryDigest ? HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1 : HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1;
            return { digest, payload: await signed(action, { kind: 'rental-entry-save', enrollment,
                ...(previousEntryDigest ? { previousEntryDigest } : {}) }, [digest], owner) };
        };
        const rentalBinding = async (id: string) => (await storage.database.query<{ entry_digest: string; gone: boolean }>(
            'SELECT entry_digest, gone FROM broker_rental WHERE managed_id = $1', [id],
        )).rows[0]!;
        const publicOperationId = randomUUID();
        const callsBeforePublicAcquire = provider.calls.length;
        const existingProviders = process.env.HAPPIER_COMPUTE_PROVIDERS;
        process.env.HAPPIER_COMPUTE_PROVIDERS = JSON.stringify([{ ...header.settings.rental.provider, broker: offered }]);
        try {
            const publicStart = await send(HOME_BROKER_JOBS_PATH_V1, await signed(MANAGED_ACQUIRE_ACTION_ID_V1, {
                kind: 'rental-start',
                entries: [{ entryDigest, providerId: header.settings.rental.provider.id }],
                renterSigningPublicKey: renter.publicKey, renterEncryptionPublicKey: encodeBase64(wrapping.publicKey, 'base64url'),
                funding: { kind: 'home', size: 'small' },
                retention: { kind: 'computer', storageMs: 300_000 },
                home: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: 'https://home.example.test', revision: 1,
                    endpoints: [{ kind: 'https', url: 'https://home.example.test' }] },
                sealedOperand: await sealBrokerEntrySecret(key, brokerRentalOperandContext(publicOperationId, key.keyId),
                    { answerKey: encodeBase64(randomBytes(32), 'base64url') }),
            } satisfies BrokerRentalStartV1, [entryDigest], renter, publicOperationId), renter.bearer);
            expect(publicStart.statusCode).toBe(403);
            expect(publicStart.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
            expect(provider.calls).toHaveLength(callsBeforePublicAcquire);
            const unroutedManagedId = deriveHomeBrokerRentalManagedIdV1(homeId, renter.accountId, publicOperationId, 0);
            expect(await db.hostedSandboxLease.findUnique({ where: { managedMachineId: unroutedManagedId } })).toBeNull();
        } finally {
            if (existingProviders === undefined) delete process.env.HAPPIER_COMPUTE_PROVIDERS;
            else process.env.HAPPIER_COMPUTE_PROVIDERS = existingProviders;
        }
        // This fixture reserves a Home hold before it submits the signed Team press.
        const homeHoldEnv = { ...process.env };
        const start = async (digest: string = entryDigest, renterAccount = renter, storageMs?: number, withdrawalPublicKey?: string,
            status = 200, nextDigest?: string | readonly string[], explicit?: { digest: string; launch: BrokerRentalPresetLaunchV1 },
            options: { providerId?: string; teamId?: string; plain?: boolean } = {}) => {
            const { providerId = 'operator-boat', teamId } = options;
            const operationId = randomUUID();
            const answerKey = randomBytes(32);
            const managedId = deriveHomeBrokerRentalManagedIdV1(homeId, renterAccount.accountId, operationId, 0);
            const lease = await reserveHostedSandboxLease({ accountId: renterAccount.accountId, managedMachineId: managedId,
                provider: providerId, resourceTier: resolveSandboxResourceTier('small'), now: new Date(), maxSeconds: 300, env: homeHoldEnv });
            await db.hostedSandboxLease.update({ where: { id: lease.id }, data: {
                resource: { kind: BROKER_RENTAL_LEASE_KIND, homeId, entryDigest: digest },
            } });
            const input = {
                kind: 'rental-start', entries: [digest, ...(typeof nextDigest === 'string' ? [nextDigest] : nextDigest ?? [])].map(entryDigest => ({
                    entryDigest, providerId, ...(explicit ? { presetLaunchDigest: explicit.digest } : {}),
                })),
                renterSigningPublicKey: renterAccount.publicKey,
                ...(options.plain ? {} : { renterEncryptionPublicKey: encodeBase64(wrapping.publicKey, 'base64url') }),
                ...(withdrawalPublicKey ? { withdrawalPublicKey } : {}),
                funding: { kind: 'home', size: 'small' as const, ...(teamId ? { teamId } : {}) },
                retention: storageMs === undefined ? { kind: 'run' as const, endsAt: lease.expiresAt.getTime() }
                    : { kind: 'computer' as const, storageMs },
                home: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: 'https://home.example.test', revision: 1,
                    endpoints: [{ kind: 'https', url: 'https://home.example.test' }] },
                sealedOperand: await sealBrokerEntrySecret(key, new TextEncoder().encode(createCanonicalJsonSigningInput({
                    domain: 'happier:broker:rental-operand:v1', operationId, keyId: key.keyId,
                })), { answerKey: encodeBase64(answerKey, 'base64url'), ...(explicit ? { presetLaunch: explicit.launch } : {}) }),
            };
            const routing = { entryDigest: digest, managedId, lease: { id: lease.id, endsAt: lease.expiresAt.getTime() }, holdId: lease.fenceToken };
            const payload = { ...await signed(MANAGED_ACQUIRE_ACTION_ID_V1, input, input.entries.map(entry => entry.entryDigest), renterAccount, operationId), rentalRouting: routing };
            const response = await sendRoutedJob(payload);
            expect(response.statusCode, response.body).toBe(status);
            return { response, payload, input: { ...input, lease: routing.lease }, managedId, operationId, answerKey };
        };
        const expectIndependent = async <T>(suffix: string, busy: () => Promise<T>, peer: () => Promise<unknown>) => {
            const entered = Promise.withResolvers<void>();
            const release = Promise.withResolvers<void>();
            blockedRequest = { suffix, entered: entered.resolve, released: release.promise };
            const first = busy();
            await Promise.race([entered.promise, first.then(() => { throw new Error('Provider request did not reach the barrier'); })]);
            const timeout = setTimeout(() => release.resolve(), 30_000);
            const blocked = Symbol('blocked');
            try {
                const second = await Promise.race([peer(), release.promise.then(() => blocked)]);
                expect(second).not.toBe(blocked);
            } finally {
                clearTimeout(timeout);
                release.resolve();
                await first;
            }
            return first;
        };
        if ('refusedStart' in testCase) {
            const { refusedStart } = testCase;
            const providerId = randomUUID();
            const scope = { ...header, entryId: providerId, ref: { ...header.ref, accountId: providerId },
                settings: { rental: { ...header.settings.rental, provider: { ...header.settings.rental.provider, id: providerId } } } };
            const original = await prepareRentalKey(scope, operator, 'key-of-original');
            const connected = await sendRoutedJob(original.payload);
            expect(connected.statusCode, connected.body).toBe(200);
            const startRefused = (explicit?: Parameters<typeof start>[6]) =>
                start(original.digest, operator, 86_400_000, undefined, 409, undefined, explicit, { providerId });
            const createdBefore = provider.state.created;
            if (refusedStart === 'refused') {
                revoked.add('Bearer key-of-original');
                await startRefused();
            } else {
                provider.state.losesCreate = refusedStart;
                revokeAfterCreate = true;
            }
            // Boat reads its snapshot list before the create, so a refusal there leaves the Start without a provider answer.
            const launch = { provider: service, schemaVersion: 1,
                choices: { size: 'small', source: { kind: 'named-snapshot', name: 'ready-one' } } };
            const failed = await startRefused(refusedStart === 'refused'
                ? { digest: digestBrokerRentalPresetLaunchV1(launch), launch } : undefined);
            expect(failed.response.json()).toMatchObject({ ok: false, errorCode: 'credential_unavailable' });
            const { rows: [standing] } = await storage.database.query(
                'SELECT native_result, gone FROM broker_rental WHERE managed_id = $1', [failed.managedId]);
            expect(standing).toMatchObject({ native_result: { kind: refusedStart === 'refused' ? 'unknown' : 'pending' }, gone: false });

            const next = await prepareRentalKey({ ...scope, entryVersion: 2 }, operator, 'key-of-replacement', original.digest);
            const replaced = await sendRoutedJob(next.payload);
            expect(replaced.statusCode, `replacement after the old key stopped working: ${replaced.body}`).toBe(200);
            const found = refusedStart === 'after';
            expect.soft(await rentalBinding(failed.managedId)).toEqual({ entry_digest: found ? next.digest : original.digest, gone: false });
            if (found) {
                const deletion = await signed(MANAGED_DELETE_ACTION_ID_V1,
                    { kind: 'rental-control', command: 'delete', managedIds: [failed.managedId] }, [original.digest], operator);
                expect.soft((await sendRoutedJob(deletion)).json()).toMatchObject({
                    ok: true, result: { rentals: [{ managedId: failed.managedId, availability: 'absent' }] },
                });
                expect.soft(deletionKeys).toEqual(['Bearer key-of-replacement']);
                expect.soft(provider.sandboxes.size).toBe(0);
            } else {
                const fresh = await start(next.digest, operator, 86_400_000, undefined, 200, undefined, undefined, { providerId });
                expect.soft([...provider.sandboxes.values()].map(({ managedId }) => managedId)).toEqual([fresh.managedId]);
            }
            expect.soft(provider.state.created - createdBefore).toBe(1);
            return;
        }
        if ('pendingReplacement' in testCase) {
            const providerId = randomUUID();
            const scope = { ...header, entryId: providerId, ref: { ...header.ref, accountId: providerId },
                settings: { rental: { ...header.settings.rental, provider: { ...header.settings.rental.provider, id: providerId } } } };
            const original = await prepareRentalKey(scope, operator, 'key-of-original');
            const connected = await sendRoutedJob(original.payload);
            expect(connected.statusCode, connected.body).toBe(200);
            const next = await prepareRentalKey({ ...scope, entryVersion: 2 }, operator, 'key-of-replacement', original.digest);
            const createdBefore = provider.state.created;
            const rental = await expectIndependent('/sandboxes',
                () => start(original.digest, operator, 86_400_000, undefined, 200, undefined, undefined, { providerId }),
                async () => {
                    const { rows } = await storage.database.query(
                        'SELECT entry_digest, native_result FROM broker_rental WHERE NOT gone AND NOT abandoned');
                    expect(rows).toEqual([{ entry_digest: original.digest, native_result: null }]);
                    const refused = await sendRoutedJob(next.payload);
                    expect.soft(refused.statusCode, 'replacement while the only rental is pending').toBe(503);
                    expect.soft(refused.json()).toMatchObject({ ok: false, errorCode: 'home_compute_provider_unavailable' });
                    expect.soft((await storage.database.query('SELECT 1 FROM broker_credential_binding WHERE entry_digest = $1',
                        [next.digest])).rowCount).toBe(0);
                });
            expect.soft(await rentalBinding(rental.managedId)).toEqual({ entry_digest: original.digest, gone: false });
            const replaced = await sendRoutedJob(next.payload);
            expect(replaced.statusCode, replaced.body).toBe(200);
            expect.soft(await rentalBinding(rental.managedId)).toEqual({ entry_digest: next.digest, gone: false });
            expect.soft((await sendRoutedJob(next.payload)).json()).toEqual(replaced.json());
            expect.soft((await sendRoutedJob(rental.payload)).json()).toEqual(rental.response.json());

            revoked.add('Bearer key-of-original');
            const stopped = await toBroker(BROKER_RENTAL_HOME_PATH_V1, { homeId, command: 'pause', managedIds: [rental.managedId] });
            expect.soft(await stopped.json()).toMatchObject({ ok: true, result: { rentals: [{ managedId: rental.managedId, power: 'stopped' }] } });
            const deletion = await signed(MANAGED_DELETE_ACTION_ID_V1,
                { kind: 'rental-control', command: 'delete', managedIds: [rental.managedId] }, [original.digest], operator);
            expect.soft((await sendRoutedJob(deletion)).json()).toMatchObject({
                ok: true, result: { rentals: [{ managedId: rental.managedId, availability: 'absent' }] },
            });
            expect.soft(deletionKeys.at(-1)).toBe('Bearer key-of-replacement');
            expect.soft(provider.state.created - createdBefore).toBe(1);
            expect.soft((await storage.database.query('SELECT managed_id FROM broker_rental')).rows).toEqual([{ managed_id: rental.managedId }]);
            return;
        }
        if ('fallbackCase' in testCase) {
            const laterEntries = await Promise.all(['second', 'third'].map(position => enroll(1, `key-of-${position}`, operator, {
                ...header, entryId: randomUUID(), ref: { ...header.ref, accountId: `${position}-boat` },
            })));
            provider.state.refusesCreate = { status: 402, code: 'billing_required' };
            const first = await start(entryDigest, operator, undefined, undefined, 409, laterEntries);
            provider.state.refusesCreate = undefined;
            expect(first.response.json()).toMatchObject({ ok: false, details: { canTryNextEntry: true } });
            expect(await rentalBinding(first.managedId)).toMatchObject({ gone: true });

            const laterRequests = laterEntries.map((digest, index) => ({
                ...first.payload,
                rentalRouting: {
                    ...first.payload.rentalRouting,
                    entryDigest: digest,
                    managedId: deriveHomeBrokerRentalManagedIdV1(homeId, operator.accountId, first.operationId, index + 1),
                    holdId: randomUUID(),
                    lease: { ...first.payload.rentalRouting.lease, id: randomUUID() },
                },
            }));
            const providerOrders = () => provider.calls.filter(call => call === 'POST /api/v1/sandboxes').length;
            const before = providerOrders();
            if (testCase.fallbackCase === 'unconfirmed') {
                // Keep the settled rejection and model a retained attempt whose absence was never confirmed.
                await storage.database.query('UPDATE broker_rental SET gone = false WHERE managed_id = $1', [first.managedId]);
                const response = await sendRoutedJob(laterRequests[0]!);
                expect.soft(response.statusCode).toBe(409);
                expect.soft(response.json()).toMatchObject({ ok: false, errorCode: 'broker_rental_routing_mismatch' });
                expect(providerOrders() - before).toBe(0);
                return;
            }

            const responses = await Promise.all(laterRequests.map(sendRoutedJob));
            expect.soft(responses.map(response => response.statusCode).sort()).toEqual([200, 409]);
            for (const [index, response] of responses.entries()) {
                expect.soft(response.json()).toMatchObject(response.statusCode === 200
                    ? { ok: true, result: { managedId: laterRequests[index]!.rentalRouting.managedId } }
                    : { ok: false, errorCode: 'broker_rental_routing_mismatch' });
            }
            expect(providerOrders() - before).toBe(1);
            return;
        }
        if (signerChange) {
            const withNextKey = async (owner: typeof renter): Promise<typeof renter> => {
                const seed = randomBytes(32);
                closing.push(() => { seed.fill(0); });
                return { ...owner, publicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url'),
                    sign: async bytes => encodeBase64(await signAccountMlDsa65(bytes, seed, randomBytes), 'base64url') };
            };
            const change = async (former: typeof renter, next: typeof renter, signer = former, accountId = former.accountId, issuedAt = Date.now()) =>
                signBrokerSignerChange({ brokerId, homeId, accountId, signingPublicKey: former.publicKey,
                    nextSigningPublicKey: next.publicKey, issuedAt }, signer.sign);
            const submit = async (payload: object) => {
                const response = await toBroker(BROKER_ENTRIES_PATH_V1, payload);
                return { status: response.status, body: await response.json() };
            };
            const refused = { status: 403, body: { ok: false, errorCode: 'broker_signer_unavailable' } };
            const control = async (command: 'inspect' | 'delete', managedId: string, signer: typeof renter) => (await toBroker(
                BROKER_JOBS_PATH_V1, await signed(command === 'delete' ? MANAGED_DELETE_ACTION_ID_V1 : MANAGED_INSPECT_ACTION_ID_V1,
                    { kind: 'rental-control', command, managedIds: [managedId] }, [entryDigest], signer),
            )).json();
            const present = (managedId: string) => ({ ok: true, result: { rentals: [{ managedId, availability: 'present' }] } });

            if (signerChange === 'operator') {
                const next = await withNextKey(operator);
                const providerId = randomUUID();
                const scope = { ...header, entryId: providerId, ref: { ...header.ref, accountId: providerId },
                    settings: { rental: { ...header.settings.rental, provider: { ...header.settings.rental.provider, id: providerId } } } };
                const original = await prepareRentalKey(scope, operator, 'key-of-operator-before-change');
                expect((await sendRoutedJob(original.payload)).statusCode).toBe(200);
                expect.soft(await submit(await change(operator, next)), 'The service accepts the change').toMatchObject({ status: 200, body: { ok: true } });
                const renewed = await prepareRentalKey({ ...scope, entryVersion: 2, ownerSigningPublicKey: next.publicKey },
                    next, 'key-of-operator-after-change', original.digest);
                const saved = await sendRoutedJob(renewed.payload);
                expect(saved.statusCode, `The next key replaces the operator's entry: ${saved.body}`).toBe(200);
                // Another person rents on it, so the service must still count its owner as the operator.
                await start(renewed.digest, renter, undefined, undefined, 200, undefined, undefined, { providerId });
                return;
            }

            const { managedId } = await start(entryDigest, renter, 86_400_000);
            const next = await withNextKey(renter);
            expect(await control('inspect', managedId, renter)).toMatchObject(present(managedId));
            if (signerChange === 'unsigned') {
                expect.soft(await submit(await change(renter, next, next)), 'Only the next key signed').toMatchObject(refused);
                expect(await control('inspect', managedId, renter), 'The former key still counts').toMatchObject(present(managedId));
                expect(await control('inspect', managedId, next)).toMatchObject(refused.body);
                return;
            }
            if (signerChange === 'foreign') {
                expect.soft(await submit(await change(renter, next, stranger)), 'Signed by another key').toMatchObject(refused);
                const nothing = { status: 200, body: { ok: true, reconnect: [] } };
                expect.soft(await submit(await change(stranger, next, stranger, renter.accountId)), 'A key this Account never used').toMatchObject(nothing);
                expect.soft(await submit(await change(renter, next, renter, stranger.accountId)), 'For another Account').toMatchObject(nothing);
                expect(await control('inspect', managedId, renter), 'None of them moves anything').toMatchObject(present(managedId));
                const accepted = await change(renter, next);
                expect.soft(await submit(accepted), 'The service accepts the change').toMatchObject({ status: 200, body: { ok: true } });
                expect.soft(await submit(accepted), 'The same statement again').toMatchObject({ status: 200, body: { ok: true } });
                expect.soft(await submit(await change(renter, await withNextKey(renter), renter, renter.accountId, Date.now() + 1)),
                    'A second statement names another key').toMatchObject(refused);
                expect.soft(await control('inspect', managedId, next), 'The first named key counts').toMatchObject(present(managedId));
                return;
            }
            expect.soft(await submit(await change(renter, next)), 'The service accepts the change').toMatchObject({ status: 200, body: { ok: true } });
            expect.soft(await control('inspect', managedId, renter), 'The former key signs nothing any more').toMatchObject(refused.body);
            expect.soft(await control('delete', managedId, next), 'The next key deletes the computer').toMatchObject({
                ok: true, result: { rentals: [{ managedId, availability: 'absent' }] },
            });
            expect.soft([...provider.sandboxes.values()].some(sandbox => sandbox.managedId === managedId), 'The provider removed it').toBe(false);
            return;
        }
        if (failedState) {
            const providerId = randomUUID();
            const scope = { ...header, entryId: providerId, ref: { ...header.ref, accountId: providerId },
                settings: { rental: { ...header.settings.rental, provider: { ...header.settings.rental.provider, id: providerId } } } };
            const original = await prepareRentalKey(scope, operator, 'key-of-failed-boat');
            const connected = await sendRoutedJob(original.payload);
            expect(connected.statusCode, connected.body).toBe(200);

            const beforeStart = provider.calls.length;
            provider.state.createFailure = failedState;
            const failed = await start(original.digest, operator, 86_400_000, undefined, 409, undefined, undefined, { providerId })
                .finally(() => { delete provider.state.createFailure; });
            expect(failed.response.json()).toMatchObject({ ok: false, errorCode: 'native_resource_unavailable' });
            expect(provider.calls.slice(beforeStart).some(call => call.endsWith('/commands'))).toBe(false);
            const resource = [...provider.sandboxes].find(([, sandbox]) => sandbox.managedId === failed.managedId);
            if (!resource) throw new Error('Boat must retain the failed sandbox');
            const [sandboxId, sandbox] = resource;
            expect(sandbox.state).toBe(failedState);

            const replacement = await prepareRentalKey({ ...scope, entryVersion: 2 }, operator, 'key-of-renewed-boat', original.digest);
            const replaced = await sendRoutedJob(replacement.payload);
            expect.soft(replaced.statusCode, `${failedState} / replace key: ${replaced.body}`).toBe(200);
            const binding = await rentalBinding(failed.managedId);
            expect.soft(binding, `${failedState} / moved rental`)
                .toEqual({ entry_digest: replacement.digest, gone: false });

            const deletion = await signed(MANAGED_DELETE_ACTION_ID_V1,
                { kind: 'rental-control', command: 'delete', managedIds: [failed.managedId] }, [binding.entry_digest], operator);
            const beforeDelete = provider.calls.length;
            const removed = await send(HOME_BROKER_JOBS_PATH_V1, deletion, operator.bearer);
            expect.soft(removed.json(), `${failedState} / signed Delete: ${removed.body}`).toMatchObject({
                ok: true, result: { rentals: [{ managedId: failed.managedId, availability: 'absent' }] },
            });
            expect.soft(provider.calls.slice(beforeDelete), `${failedState} / provider DELETE`)
                .toContain(`DELETE /api/v1/sandboxes/${sandboxId}`);
            expect.soft(provider.sandboxes.has(sandboxId), `${failedState} / provider removed sandbox`).toBe(false);
            return;
        }

        const thirdPartyDigest = await enroll(1, 'key-of-stranger', stranger);
        const callsBeforeRefusal = provider.calls.length;
        const unauthorised = await start(thirdPartyDigest, renter, undefined, undefined, 403);
        const deniedAtBroker = await toBroker(BROKER_JOBS_PATH_V1, unauthorised.payload);
        expect(deniedAtBroker.status, await deniedAtBroker.clone().text()).toBe(403);
        expect(await deniedAtBroker.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
        expect(unauthorised.response.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
        expect(provider.calls).toHaveLength(callsBeforeRefusal);
        const differentLaunch = { ...approvedLaunch, choices: { ...approvedLaunch.choices, image: 'renter-image' } };
        for (const digest of [digestBrokerRentalPresetLaunchV1(differentLaunch), approvedLaunchDigest]) {
            const refused = await start(entryDigest, renter, undefined, undefined, 403, undefined, { digest, launch: differentLaunch });
            expect(refused.response.json()).toMatchObject({ ok: false, errorCode: 'home_compute_policy_excluded' });
        }
        expect(provider.calls).toHaveLength(callsBeforeRefusal);
        const beforeParallel = provider.state.created;
        const parallelRenter = Promise.withResolvers<Awaited<ReturnType<typeof start>>>();
        const startPeer = await expectIndependent('/sandboxes', () => start(entryDigest, operator),
            async () => parallelRenter.resolve(await start()));
        expect(provider.state.created - beforeParallel).toBe(2);

        const { response: started, payload, input, managedId, operationId, answerKey } = await start();
        expect(started.statusCode, started.body).toBe(200);
        const { result } = started.json();
        expect(result).toMatchObject({ managedId });
        expect(started.body).not.toContain('installationXWingPk');
        expect(started.body).not.toContain('key-of-operator');
        const schema = SignedBrokerRentalReceiptV1Schema;
        const installation = openBrokerAnswerV1(answerKey, operationId, 'rental-start', result.sealedAnswer, schema);
        const expected = { brokerId, homeId, operationId, managedId, entryDigest, size: input.funding.size, retention: input.retention };
        expect(await verifyBrokerRentalReceiptV1(installation, rentalReceiptPublicKey, expected)).toMatchObject({ managedId });
        expect(await verifyBrokerRentalReceiptV1(installation, operator.publicKey, expected)).toBeNull();
        const substituted = { ...installation!, receipt: { ...installation!.receipt, installation: { ...installation!.receipt.installation,
            installationXWingPk: encodeBase64(wrapping.publicKey, 'base64url') } } };
        expect(await verifyBrokerRentalReceiptV1(substituted, rentalReceiptPublicKey, expected)).toBeNull();
        const reopened = { originalJob: structuredClone(payload), sealedAnswer: result.sealedAnswer, answerKey: new Uint8Array(answerKey),
            accountId: renter.accountId, accountSigningPublicKey: renter.publicKey,
            pin: { brokerId, homeId, rentalReceiptPublicKey }, managedId };
        expect(await openVerifiedBrokerRentalReceiptV1(reopened)).toMatchObject({ managedId });
        const forgedInput = { ...payload.input, funding: { ...input.funding, size: 'medium' } };
        const forgedPress = { ...payload.press.request,
            inputDigest: computeActionInputApprovalDigestV1(MANAGED_ACQUIRE_ACTION_ID_V1, forgedInput) };
        expect(await openVerifiedBrokerRentalReceiptV1({ ...reopened, originalJob: {
            input: forgedInput, press: { request: forgedPress, signature: payload.press.signature },
        } })).toBeNull();
        expect(await openVerifiedBrokerRentalReceiptV1({ ...reopened,
            pin: { ...reopened.pin, rentalReceiptPublicKey: operator.publicKey } })).toBeNull();
        const originalReceipt = installation!.receipt;
        const mismatches: Partial<BrokerRentalReceiptV1>[] = [{ brokerId: 'other-broker' },
            { homeId: `srv_${'b'.repeat(32)}` }, { operationId: randomUUID() },
            { entryDigest: encodeBase64(randomBytes(32), 'base64url') }, { size: 'standard' },
            { retention: { kind: 'computer', storageMs: 1000 } }];
        for (const change of mismatches) {
            const receipt = { ...originalReceipt, ...change };
            const signature = encodeBase64(await signAccountMlDsa65(createBrokerRentalReceiptSigningInputV1(receipt), rentalReceiptSeed, randomBytes), 'base64url');
            const sealedAnswer = sealBrokerAnswerV1(answerKey, operationId, 'rental-start', { receipt, signature }, randomBytes);
            expect(await openVerifiedBrokerRentalReceiptV1({ ...reopened, sealedAnswer }), Object.keys(change).join()).toBeNull();
        }
        expect(openBrokerAnswerV1(randomBytes(32), operationId, 'rental-start', result.sealedAnswer, schema)).toBeNull();
        expect(openBrokerAnswerV1(answerKey, randomUUID(), 'rental-start', result.sealedAnswer, schema)).toBeNull();
        expect(provider.state.created).toBe(beforeParallel + 3);
        const registrationFacts = originalReceipt.installation;
        const machineId = deriveManagedRestrictedMachineIdV1({ accountId: renter.accountId, homeId, managedId,
            installationId: registrationFacts.installationId });
        const secret = 'fixture sign-in that must stay inside the box';
        const bindingFacts = { v: 1 as const, homeId, machineId, accountId: renter.accountId, ...registrationFacts };
        const machineRegistration = {
            kind: 'account-machine' as const, managedId, token: secret, installationId: registrationFacts.installationId,
            accountMlDsa65Pk: renter.publicKey, accountXWingPk: encodeBase64(wrapping.publicKey, 'base64url'),
            installationBinding: { ...bindingFacts, accountSignature: await renter.sign(createMachineInstallationBindingSigningInputV1(bindingFacts)) },
        };
        const registration = await sealBrokerComputerSignIn({ receipt: originalReceipt, registration: machineRegistration,
            expiresAt: Date.now() + proofLifetimeMs, randomBytes });
        if (!registration) throw new Error('Could not seal the fixture registration to the verified receipt');
        const completion = { v: 1, brokerId, homeId, operationId, managedId, intentRevision: 0, registration };
        const complete = (input: object = completion) => toBroker(BROKER_RENTAL_MANUAL_COMPLETE_PATH_V1, input);
        sealedEnrollment = { machineId, oldGuest: true };
        try {
            const callsBeforeMismatches = provider.calls.length;
            expect((await complete({ ...completion, registration: machineRegistration })).status).toBe(403);
            expect((await complete({ ...completion, registration: { ...registration, expiresAt: Date.now() - 1 } })).status).toBe(409);
            const anotherHome = `srv_${'b'.repeat(32)}`;
            expect((await complete({ ...completion, homeId: anotherHome, registration: { ...registration, homeId: anotherHome } })).status).toBe(403);
            const otherOperation = randomUUID();
            expect((await complete({ ...completion, operationId: otherOperation,
                registration: { ...registration, operationId: otherOperation } })).status).toBe(409);
            const otherManagedId = randomUUID();
            expect((await complete({ ...completion, managedId: otherManagedId,
                registration: { ...registration, managedId: otherManagedId } })).status).toBe(409);
            const wrong = await complete({ ...completion, registration: { ...registration,
                installationXWingPk: encodeBase64(wrapping.publicKey, 'base64url') } });
            expect(wrong.status).toBe(409);
            expect(await wrong.json()).toMatchObject({ errorCode: 'machine_identity_mismatch' });
            expect(provider.calls).toHaveLength(callsBeforeMismatches);
            expect(enrollmentCommands).toEqual([]);

            const unknownOldGuest = await complete();
            expect(unknownOldGuest.status).toBe(409);
            expect(await unknownOldGuest.json()).toMatchObject({ errorCode: 'machine_registration_unconfirmed' });
            sealedEnrollment.oldGuest = false;
            const completed = await complete();
            expect(completed.status).toBe(200);
            expect(await completed.json()).toEqual({ state: 'completed' });
        } finally {
            sealedEnrollment = undefined;
        }
        expect(enrollmentCommands).toHaveLength(2);
        for (const { command, stdin } of enrollmentCommands) {
            expect(command).not.toContain(registration.sealedContent);
            expect(command).not.toContain(secret);
            expect(stdin).not.toContain(secret);
            const delivered = JSON.parse(stdin);
            expect(delivered.bootstrapRegistration).toEqual({ ...registration,
                rentalBroker: { brokerId, receiptPublicKey: rentalReceiptPublicKey }, renterTrust: {
                accountMlDsa65Pk: renter.publicKey, accountXWingPk: encodeBase64(wrapping.publicKey, 'base64url'),
            } });
            expect(delivered.managedEnrollment).toMatchObject({ requestId: operationId });
        }
        // The completed rental belongs to renter. The person starting a Session there owns a different sign-in.
        const restrictedScope = { v: 1 as const, homeId, brokerId, entryId: randomUUID(), entryVersion: 1,
            accountId: stranger.accountId, ownerSigningPublicKey: stranger.publicKey, authenticationModeId: 'oauth',
            ref: { service: OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE, accountId: 'requester-codex' }, destination: null, settings: {} };
        const accessToken = 'requester-codex-access-token';
        const refreshToken = 'requester-codex-refresh-token';
        const restrictedEnvelope = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(restrictedScope, key.keyId),
            { credentialValues: { accessToken, refreshToken, expiresAtMs: String(Date.now() + 120_000) }, configurationValues: {} });
        const restrictedEntry = { ...restrictedScope, sealedSecretDigest: computeBrokerSealedSecretDigestV1(restrictedEnvelope) };
        const restrictedEntryDigest = computeBrokerEntryDigestV1(restrictedEntry);
        const restrictedStore = await connectPrivateBrokerStore(storage.url);
        const nativeScope = { ...restrictedScope, entryId: randomUUID(), authenticationModeId: 'native-import',
            ref: { service: CLAUDE_CONNECTED_ACCOUNT_SERVICE, accountId: 'requester-claude' } };
        const nativeEnvelope = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(nativeScope, key.keyId),
            { credentialValues: { accessToken, refreshToken, expiresAtMs: String(Date.now() + 120_000) }, configurationValues: {} });
        const nativeDigest = computeBrokerEntryDigestV1({ ...nativeScope, sealedSecretDigest: computeBrokerSealedSecretDigestV1(nativeEnvelope) });
        try {
            expect(await restrictedStore.enrollEntry(restrictedScope, restrictedEnvelope, restrictedEntryDigest)).toBe(true);
            expect(await restrictedStore.enrollEntry(nativeScope, nativeEnvelope, nativeDigest)).toBe(true);
        } finally {
            await restrictedStore.close();
        }
        const delivery = { kind: 'rental-session-sign-in', managedId, machineId,
            ...registrationFacts, sessionId: randomUUID() };
        const restrictedPress = async (target: typeof delivery, signer = stranger) =>
            sendRoutedJob(await signed(SESSION_SPAWN_NEW_ACTION_ID_V1, target, [restrictedEntryDigest], signer));
        const borrowed = await restrictedPress(delivery);
        expect(borrowed.statusCode, borrowed.body).toBe(200);
        expect(borrowed.json()).toMatchObject({ ok: true, result: { sealedCredential: expect.any(String), signature: expect.any(String) } });
        expect(borrowed.body).not.toContain(accessToken);
        expect(borrowed.body).not.toContain(refreshToken);
        expect((await restrictedPress(delivery, renter)).json()).toMatchObject({ errorCode: 'broker_signer_unavailable' });
        expect((await restrictedPress({ ...delivery, installationId: randomUUID() })).statusCode).toBe(403);
        const ownMachineRequired = await send(HOME_BROKER_JOBS_PATH_V1,
            await signed(SESSION_SPAWN_NEW_ACTION_ID_V1, delivery, [nativeDigest], stranger), stranger.bearer);
        expect(ownMachineRequired.statusCode).toBe(409);
        expect(ownMachineRequired.json()).toMatchObject({ ok: false, errorCode: 'connected_account_own_machine_required' });

        const retiredAt = Date.now();
        const retired = { v: 1, brokerId, homeId, accountId: stranger.accountId, entryId: restrictedScope.entryId,
            entryVersion: restrictedScope.entryVersion, entryDigest: restrictedEntryDigest,
            issuedAt: retiredAt, expiresAt: retiredAt + proofLifetimeMs } satisfies BrokerWithdrawalV1;
        const withdrawSignIn = { ...retired, answerKey: await sealBrokerEntrySecret(key,
            createBrokerWithdrawalSealContextV1(retired, key.keyId), encodeBase64(randomBytes(32), 'base64url')) };
        const retiredSignIn = await send(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, { request: withdrawSignIn,
            signature: await stranger.sign(createBrokerWithdrawalSigningInputV1(withdrawSignIn)) }, stranger.bearer);
        expect(retiredSignIn.statusCode, retiredSignIn.body).toBe(200);
        const renewalAfterWithdrawal = await send(HOME_BROKER_JOBS_PATH_V1,
            await signed(SESSION_SPAWN_NEW_ACTION_ID_V1, delivery, [restrictedEntryDigest], stranger), stranger.bearer);
        expect(renewalAfterWithdrawal.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
        expect(renewalAfterWithdrawal.json()).not.toHaveProperty('result');

        const originalGuestIdentity = serverRelease.readServerGuestCliIdentity();
        const oldGuest = vi.spyOn(serverRelease, 'readServerGuestCliIdentity').mockReturnValue({ ...originalGuestIdentity, line: '0.2' });
        const callsBeforeKnownOldGuest = provider.calls.length;
        try {
            const refused = await start(entryDigest, renter, undefined, undefined, 409);
            expect(refused.response.json()).toMatchObject({ errorCode: 'remote_cli_update_required', details: { definiteAbsence: true } });
            expect(provider.calls).toHaveLength(callsBeforeKnownOldGuest);
        } finally {
            oldGuest.mockRestore();
        }
        const suppliedHold = await send(HOME_BROKER_JOBS_PATH_V1, payload, renter.bearer);
        expect(suppliedHold.statusCode).toBe(403);
        expect(suppliedHold.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
        const replay = await sendRoutedJob(payload);
        expect(replay.json()).toEqual(started.json());
        expect(provider.state.created).toBe(beforeParallel + 3);
        const beforeChangedRoute = provider.calls.length;
        const changedRoute = await toBroker(BROKER_JOBS_PATH_V1, { ...payload,
            rentalRouting: { ...payload.rentalRouting, managedId: randomUUID() } });
        expect(changedRoute.status).toBe(409);
        expect(await changedRoute.json()).toMatchObject({ errorCode: 'broker_rental_routing_mismatch', details: { firstResult: started.json() } });
        expect((await toBroker(BROKER_JOBS_PATH_V1, { ...payload, rentalRouting: { ...payload.rentalRouting, entryDigest: thirdPartyDigest } })).status).toBe(403);
        expect((await toBroker(BROKER_JOBS_PATH_V1, { ...payload, input: { ...payload.input, funding: { kind: 'home', size: 'large' } } })).status).toBe(403);
        expect(provider.calls).toHaveLength(beforeChangedRoute);
        const command = async (command: string, action: BrokerPressV1['actionId'], signer = renter) => {
            const input = { kind: 'rental-control', command, managedIds: [managedId], ...(command === 'wake' ? { lease: { ...payload.rentalRouting.lease, fenceToken: payload.rentalRouting.holdId } } : {}) };
            const at = Date.now();
            const request = { ...payload.press.request, requester: { accountId: signer.accountId, sessionId: null },
                actionId: action, operationId: randomUUID(), issuedAt: at, expiresAt: at + proofLifetimeMs,
                inputDigest: computeActionInputApprovalDigestV1(action, input) } satisfies BrokerPressV1;
            const body = { input, press: { request, signature: await signer.sign(createBrokerPressSigningInputV1(request)) } };
            return signer === renter ? send(HOME_BROKER_JOBS_PATH_V1, body, signer.bearer) : toBroker(BROKER_JOBS_PATH_V1, body);
        };
        const before = provider.calls.length;
        expect((await toBroker(BROKER_JOBS_PATH_V1, { input })).status).toBe(403);
        expect((await toBroker(BROKER_JOBS_PATH_V1, { ...payload, input: { ...input, retention: { kind: 'computer', storageMs: 1 } } })).status).toBe(403);
        const unauthorizedWithdrawalAt = Date.now();
        const withdrawalScope = { v: 1, brokerId, homeId, accountId: operator.accountId, entryId: header.entryId, entryVersion: 1,
            entryDigest, issuedAt: unauthorizedWithdrawalAt, expiresAt: unauthorizedWithdrawalAt + proofLifetimeMs } satisfies BrokerWithdrawalV1;
        const signWithdrawalAnswerKey = (scope: BrokerWithdrawalV1) => sealBrokerEntrySecret(key,
            createBrokerWithdrawalSealContextV1(scope, key.keyId), encodeBase64(randomBytes(32), 'base64url'));
        const unauthorizedWithdrawal = { ...withdrawalScope, answerKey: await signWithdrawalAnswerKey(withdrawalScope) };
        expect((await toBroker(BROKER_WITHDRAW_ENTRY_PATH_V1, { request: unauthorizedWithdrawal,
            signature: await renter.sign(createBrokerWithdrawalSigningInputV1(unauthorizedWithdrawal)) })).status).toBe(403);
        for (const signer of [operator, stranger]) {
            for (const [kind, action] of [
                ['wake', MANAGED_POWER_SET_ACTION_ID_V1], ['delete', MANAGED_DELETE_ACTION_ID_V1],
                ['lookup', MANAGED_INSPECT_ACTION_ID_V1], ['repair', MACHINE_REPAIR_ACTION_IDS_V1.restart],
            ] as const) {
                const denied = await command(kind, action, signer);
                expect(await denied.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
            }
        }
        expect(provider.calls).toHaveLength(before);
        const differentLease = await signed(MANAGED_POWER_SET_ACTION_ID_V1, { kind: 'rental-control', command: 'wake',
            managedIds: [managedId], lease: { ...input.lease, id: randomUUID(), fenceToken: randomUUID() } }, [entryDigest]);
        expect(await (await toBroker(BROKER_JOBS_PATH_V1, differentLease)).json()).toMatchObject({ ok: false, errorCode: 'lease_unavailable' });
        expect(provider.calls).toHaveLength(before);
        const countOperations = async () => (await storage.database.query<{ count: string }>('SELECT count(*) FROM broker_operation')).rows[0]!.count;
        const beforeRead = await countOperations();
        expect((await command('inspect', MANAGED_INSPECT_ACTION_ID_V1)).json()).toMatchObject({
            ok: true, result: { rentals: [{ managedId, availability: 'present' }] },
        });
        expect((await command('lookup', MANAGED_INSPECT_ACTION_ID_V1)).json()).toMatchObject({
            ok: true, result: { rentals: [{ managedId, availability: 'present' }] },
        });
        expect(await countOperations()).toBe(beforeRead);
        const inventory = { homeId, command: 'due', managedIds: [] };
        const beforeInventory = provider.calls.length;
        expect(await (await toBroker(BROKER_RENTAL_HOME_PATH_V1, inventory)).json()).toEqual({
            ok: true, result: { standingManagedIds: expect.arrayContaining([managedId, startPeer.managedId]) },
        });
        expect((await toBroker(BROKER_RENTAL_HOME_PATH_V1, { ...inventory, homeId: `srv_${'b'.repeat(32)}` })).status).toBe(403);
        expect((await toBroker(BROKER_RENTAL_HOME_PATH_V1, { ...inventory, lease: input.lease })).status).toBe(403);
        expect(provider.calls).toHaveLength(beforeInventory);
        const pause = async (id: string) => {
            const response = await toBroker(BROKER_RENTAL_HOME_PATH_V1, { homeId, command: 'pause', managedIds: [id] });
            expect(await response.json()).toMatchObject({ ok: true, result: { rentals: [{ managedId: id, power: 'stopped' }] } });
        };
        await expectIndependent('/stop', () => pause(startPeer.managedId), () => pause(managedId));
        expect(await (await toBroker(BROKER_RENTAL_HOME_PATH_V1, { homeId, command: 'due', managedIds: [managedId] })).json())
            .toMatchObject({ ok: true, result: { rentals: [{ managedId, deleteAt: input.lease.endsAt }] } });
        expect(await (await toBroker(BROKER_RENTAL_HOME_PATH_V1, { homeId, command: 'run-finished', managedIds: [managedId] })).json())
            .toMatchObject({ ok: true, result: { rentals: [{ managedId, power: 'stopped' }] } });
        expect((await command('wake', MANAGED_POWER_SET_ACTION_ID_V1)).json())
            .toMatchObject({ ok: true, result: { rentals: [{ managedId, power: 'running' }] } });
        expect((await command('delete', MANAGED_DELETE_ACTION_ID_V1)).json()).toMatchObject({
            ok: true, result: { rentals: [{ managedId, availability: 'absent' }] },
        });
        expect([...provider.sandboxes.values()].some(sandbox => sandbox.managedId === managedId)).toBe(false);

        // A pre-custody retained resource can still be deleted by its starter.
        const oldResource = startPeer.managedId;
        await storage.database.query('UPDATE broker_rental SET installation = NULL WHERE managed_id = $1', [oldResource]);
        const oldRepair = await signed(MACHINE_REPAIR_ACTION_IDS_V1.restart,
            { kind: 'rental-control', command: 'repair', managedIds: [oldResource] }, [entryDigest], operator);
        const beforeOldRepair = provider.calls.length;
        expect(await (await toBroker(BROKER_JOBS_PATH_V1, oldRepair)).json()).toMatchObject({
            ok: false, errorCode: 'broker_ssh_custody_unverified',
        });
        expect(provider.calls).toHaveLength(beforeOldRepair);
        expect([...provider.sandboxes.values()].some(sandbox => sandbox.managedId === oldResource)).toBe(true);

        for (const [extra, owner] of [[startPeer, operator], [await parallelRenter.promise, renter]] as const) {
            const deletion = await signed(MANAGED_DELETE_ACTION_ID_V1,
                { kind: 'rental-control', command: 'delete', managedIds: [extra.managedId] }, [entryDigest], owner);
            expect((await send(HOME_BROKER_JOBS_PATH_V1, deletion, owner.bearer)).json()).toMatchObject({ ok: true });
        }
        const switchOff = await start(entryDigest, renter, undefined, stranger.publicKey);
        const asWithdrawalKey = { ...renter, sign: stranger.sign };
        const beforeSwitchOff = provider.calls.length;
        const wakeWithWithdrawal = await signed(MANAGED_POWER_SET_ACTION_ID_V1, { kind: 'rental-control', command: 'wake',
            managedIds: [switchOff.managedId], lease: { ...switchOff.input.lease, fenceToken: randomUUID() } }, [entryDigest], asWithdrawalKey);
        expect(await (await toBroker(BROKER_JOBS_PATH_V1, wakeWithWithdrawal)).json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
        const otherTarget = await signed(MANAGED_DELETE_ACTION_ID_V1, { kind: 'rental-control', command: 'delete',
            authority: 'rental-withdrawal', managedIds: [managedId] }, [entryDigest], asWithdrawalKey);
        expect(await (await toBroker(BROKER_JOBS_PATH_V1, otherTarget)).json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
        expect(provider.calls).toHaveLength(beforeSwitchOff);
        const endByWithdrawal = await signed(MANAGED_DELETE_ACTION_ID_V1, { kind: 'rental-control', command: 'delete',
            authority: 'rental-withdrawal', managedIds: [switchOff.managedId] }, [entryDigest], asWithdrawalKey);
        expect(await (await toBroker(BROKER_JOBS_PATH_V1, endByWithdrawal)).json()).toMatchObject({ ok: true,
            result: { rentals: [{ managedId: switchOff.managedId, availability: 'absent' }] } });

        const thirdPartyRental = await start(entryDigest, stranger);
        const thirdPartyStoredRental = await start(entryDigest, stranger, 86_400_000);
        const erasure = { operation: 'account.close', homeId, accountId: stranger.accountId };
        const target = { kind: 'rental-control', command: 'close', managedIds: [thirdPartyRental.managedId] };
        const changedClose = await signed(ACCOUNT_DELETE_ACTION_ID_V1, { ...target, managedIds: [managedId] }, [entryDigest], stranger);
        expect((await toBroker(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1, { ...erasure, rentalPress: changedClose })).status).toBe(403);
        const beforeClosePreview = provider.calls.length;
        const preview = (bearer: string, withRentalList: boolean) => api.inject({
            method: 'GET', url: withRentalList ? ACCOUNT_ERASURE_RENTAL_CLOSE_PREVIEW_HTTP_PATH_V1 : ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1,
            headers: { authorization: `Bearer ${bearer}` },
        });
        expect((await preview(stranger.bearer, false)).json()).not.toHaveProperty('rentalClose');
        expect((await preview(operator.bearer, true)).json()).not.toHaveProperty('rentalClose');
        const reviewedClose = await preview(stranger.bearer, true);
        expect(reviewedClose.statusCode, reviewedClose.body).toBe(200);
        const { rentalClose } = AccountErasurePreviewResponseV1Schema.parse(reviewedClose.json());
        const reviewedIds = [thirdPartyRental.managedId, thirdPartyStoredRental.managedId].sort();
        expect(rentalClose).toEqual({ kind: 'sign', brokerId, expiresAt: thirdPartyRental.input.lease.endsAt,
            rentals: reviewedIds.map(managedId => ({ managedId, entryDigest })) });
        expect(provider.calls).toHaveLength(beforeClosePreview);
        if (rentalClose?.kind !== 'sign') throw new Error('Expected the Broker signing projection');
        const rentalPress = await signed(ACCOUNT_DELETE_ACTION_ID_V1,
            { ...target, managedIds: rentalClose.rentals.map(rental => rental.managedId) },
            [...new Set(rentalClose.rentals.map(rental => rental.entryDigest))], stranger, randomUUID(), rentalClose.expiresAt);
        closeUnavailable = true;
        const closingAccount = await send(ACCOUNT_ERASURE_HTTP_PATH_V1, { confirmation: 'DELETE', rentalPress }, stranger.bearer);
        expect(closingAccount.statusCode, closingAccount.body).toBe(200);
        expect(closingAccount.json()).toMatchObject({ status: 'deleted', unconfirmedExternalSteps: expect.arrayContaining(['deployment_access']) });
        expect(await db.account.findUnique({ where: { id: stranger.accountId } })).toBeNull();
        expect([...provider.sandboxes.values()].map(sandbox => sandbox.managedId).sort()).toEqual(reviewedIds);
        closeUnavailable = false;
        await finishPendingAccountErasures();
        expect(provider.sandboxes.size).toBe(0);
        expect(await (await toBroker(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1, { ...erasure, rentalPress })).json())
            .toMatchObject({ ok: true, rentals: { ok: true, result: { rentals:
                reviewedIds.map(managedId => ({ managedId, availability: 'absent' })) } } });
        const afterCloseDeadline = vi.spyOn(Date, 'now').mockReturnValue(rentalClose.expiresAt + 1);
        try {
            expect(await (await toBroker(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1, { ...erasure, rentalPress })).json())
                .toMatchObject({ ok: true, rentals: { ok: true, result: { rentals:
                    reviewedIds.map(managedId => ({ managedId, availability: 'absent' })) } } });
        } finally { afterCloseDeadline.mockRestore(); }

        // A Home-only close confirms pause and leaves deletion to the signed end.
        provider.state.losesCreate = 'after';
        const first = await start();
        const second = await start(entryDigest, renter, 86_400_000);
        const extendAboveLimit = await signed(MANAGED_RETENTION_UPDATE_ACTION_ID_V1, { kind: 'rental-control', command: 'extend',
            managedIds: [second.managedId], storageMs: maxStorageMs + 1 }, [entryDigest]);
        const overLimit = await send(HOME_BROKER_JOBS_PATH_V1, extendAboveLimit, renter.bearer);
        expect(overLimit.json()).toMatchObject({ ok: false, errorCode: 'home_compute_policy_excluded' });
        const { rows: unchanged } = await storage.database.query('SELECT retention FROM broker_rental WHERE managed_id = $1', [second.managedId]);
        expect(unchanged).toEqual([{ retention: { kind: 'computer', storageMs: 86_400_000 } }]);
        const extend = await signed(MANAGED_RETENTION_UPDATE_ACTION_ID_V1, { kind: 'rental-control', command: 'extend',
            managedIds: [second.managedId], storageMs: maxStorageMs }, [entryDigest]);
        expect((await send(HOME_BROKER_JOBS_PATH_V1, extend, renter.bearer)).json()).toMatchObject({ ok: true });
        const rotatedOffer = await enrollEntry(2, 'key-of-replacement');
        const replacement = rotatedOffer.entryDigest;
        const close = await toBroker(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1, { operation: 'account.close', homeId, accountId: renter.accountId });
        expect(close.status, await close.clone().text()).toBe(200);
        expect(await close.json()).toMatchObject({ ok: true, rentalCleanupPending: true });
        expect([...provider.sandboxes.values()].map(sandbox => sandbox.state)).toEqual(['archived', 'archived']);
        const stored = [...provider.sandboxes.values()].find(machine => machine.managedId === second.managedId)!;
        const stoppedAt = stored.stoppedAt!;
        const refreshAt = stoppedAt + 10.5 * 24 * 60 * 60_000;
        const look = () => toBroker(BROKER_RENTAL_HOME_PATH_V1, { homeId, command: 'due', managedIds: [second.managedId] });
        const callsBeforeRefresh = provider.calls.length;
        const clock = Date.now.bind(Date);
        const nearStorageDeadline = vi.spyOn(Date, 'now').mockReturnValue(refreshAt - 1000);
        try {
            const before = BrokerJobSuccessV1Schema.parse(await (await look()).json());
            expect(provider.calls).toHaveLength(callsBeforeRefresh);
            const { rentals: [{ deleteAt }] } = z.object({
                rentals: z.tuple([z.object({ deleteAt: z.number() })]),
            }).parse(before.result);
            const offset = refreshAt + 1000 - clock();
            nearStorageDeadline.mockImplementation(() => clock() + offset);
            expect(await (await look()).json()).toMatchObject({
                ok: true, result: { rentals: [{ managedId: second.managedId, power: 'stopped', deleteAt }] },
            });
            expect(provider.calls.slice(callsBeforeRefresh).filter(call => call.endsWith('/resume') || call.endsWith('/stop')))
                .toEqual([expect.stringContaining('/resume'), expect.stringContaining('/stop')]);
            expect(stored.stoppedAt).toBeGreaterThan(stoppedAt);
        } finally { nearStorageDeadline.mockRestore(); }

        const withdrawalIssuedAt = Date.now();
        const withdrawal = { ...withdrawalScope, issuedAt: withdrawalIssuedAt, expiresAt: withdrawalIssuedAt + proofLifetimeMs };
        const withdraw = { ...withdrawal, answerKey: await signWithdrawalAnswerKey(withdrawal) };
        const withdrawn = await send(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, { request: withdraw,
            signature: await operator.sign(createBrokerWithdrawalSigningInputV1(withdraw)) }, operator.bearer);
        expect(withdrawn.statusCode, withdrawn.body).toBe(200);
        const beforeDue = deletionKeys.length;
        await broker.close();
        broker = await open();
        brokerOrigin = await broker.app.listen({ host: '127.0.0.1', port: 0 });
        const now = vi.spyOn(Date, 'now').mockReturnValue(first.input.lease.endsAt + 1);
        try {
            const due = await toBroker(BROKER_RENTAL_HOME_PATH_V1, { homeId, command: 'due', managedIds: [first.managedId] });
            expect(await due.json()).toMatchObject({ ok: true, result: { rentals: [{ managedId: first.managedId, availability: 'absent' }] } });
        } finally { now.mockRestore(); }
        expect(deletionKeys.slice(beforeDue)).toEqual(['Bearer key-of-operator']);


        revoked.add('Bearer key-of-operator');
        const deleteSecond = await signed(MANAGED_DELETE_ACTION_ID_V1, { kind: 'rental-control', command: 'delete',
            managedIds: [second.managedId] }, [entryDigest]);
        expect((await send(HOME_BROKER_JOBS_PATH_V1, deleteSecond, renter.bearer)).json()).toMatchObject({ ok: false });

        const permanent = async (command: 'preview' | 'remove', managedIds?: string[]) => {
            const press = await signed(DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1,
                { kind: 'rental-entry-abandon', command, ...(managedIds ? { managedIds } : {}) }, [entryDigest], operator);
            return (await send(HOME_BROKER_JOBS_PATH_V1, press, operator.bearer)).json();
        };
        expect(await permanent('preview')).toMatchObject({ ok: true, result: { managedIds: [second.managedId] } });
        expect(await permanent('remove', [first.managedId])).toMatchObject({ ok: false, errorCode: 'broker_rental_entry_changed' });
        expect(await permanent('remove', [second.managedId])).toMatchObject({ ok: true, result: { entryDigest, managedIds: [second.managedId] } });
        expect(await permanent('preview')).toMatchObject({ ok: true, result: { managedIds: [] } });
        expect((await send(HOME_BROKER_JOBS_PATH_V1, deleteSecond, renter.bearer)).json()).toMatchObject({ ok: false });
        const persisted = await storage.database.query<{ entry_digest: string; has_envelope: boolean }>(
            'SELECT entry_digest, envelope IS NOT NULL AS has_envelope FROM broker_credential_binding WHERE entry_digest IN ($1, $2)',
            [entryDigest, replacement],
        );
        expect(persisted.rows).toEqual(expect.arrayContaining([
            { entry_digest: entryDigest, has_envelope: false }, { entry_digest: replacement, has_envelope: true },
        ]));
        expect(provider.state.created).toBe(8);

        const callsWithoutOperatorPin = provider.calls.length;
        expect((await start(replacement, renter, undefined, undefined, 403)).response.json())
            .toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
        expect(provider.calls).toHaveLength(callsWithoutOperatorPin);
        const crash = await start(replacement, operator);
        const createOrders = () => provider.calls.filter(call => call === 'POST /api/v1/sandboxes').length;
        const beforeRestart = createOrders();
        const originalResource = [...provider.sandboxes].find(([, resource]) => resource.managedId === crash.managedId)?.[0];
        expect(originalResource).toBeDefined();
        // Keep the durable consume and the external side effect, as when the process dies
        // after Boat accepts the order and before the Broker can persist the native result.
        await broker.close();
        await storage.database.query(`UPDATE broker_rental SET native_result = NULL, installation = NULL
            WHERE managed_id = $1`, [crash.managedId]);
        await storage.database.query(`UPDATE broker_operation SET result = NULL
            WHERE operation_id = (SELECT start_operation_id FROM broker_rental WHERE managed_id = $1)`, [crash.managedId]);
        broker = await open();
        brokerOrigin = await broker.app.listen({ host: '127.0.0.1', port: 0 });
        const recovered = await sendRoutedJob(crash.payload);
        expect(recovered.statusCode, recovered.body).toBe(200);
        expect(recovered.json()).toMatchObject({ ok: true, result: { managedId: crash.managedId } });
        expect(createOrders()).toBe(beforeRestart);
        expect(provider.sandboxes.get(originalResource!)?.managedId).toBe(crash.managedId);
        expect((await sendRoutedJob(crash.payload)).json()).toEqual(recovered.json());

        const nextEntry = await enroll(3, 'key-of-next');
        const useNext = (payload: Awaited<ReturnType<typeof start>>['payload'], managedId = deriveHomeBrokerRentalManagedIdV1(
            homeId, payload.press.request.requester.accountId, payload.press.request.operationId, 1,
        )) => toBroker(BROKER_JOBS_PATH_V1, {
            ...payload, rentalRouting: { ...payload.rentalRouting, entryDigest: nextEntry, managedId, holdId: randomUUID(),
                lease: { ...payload.rentalRouting.lease, id: randomUUID() } },
        });
        const beforeFallback = provider.state.created;
        provider.state.refusesCreate = { status: 402, code: 'billing_required' };
        const rejected = await start(replacement, operator, undefined, undefined, 409, nextEntry);
        expect(rejected.response.json()).toMatchObject({ ok: false, details: { canTryNextEntry: true } });
        await storage.database.query(`UPDATE broker_rental SET native_result = $2, gone = false WHERE managed_id = $1`, [
            rejected.managedId, { kind: 'rejected', code: 'billing_required' },
        ]);
        const storedRejection = await toBroker(BROKER_RENTAL_HOME_PATH_V1, { homeId, command: 'run-finished', managedIds: [rejected.managedId] });
        const storedRejectionResult = await storedRejection.json();
        expect(storedRejectionResult).toMatchObject({ ok: true });
        const [storedGone] = (await storage.database.query<{ gone: boolean }>(
            'SELECT gone FROM broker_rental WHERE managed_id = $1', [rejected.managedId],
        )).rows;
        expect(storedGone?.gone).toBe(true);
        provider.state.refusesCreate = undefined;
        const callsBeforeWrongManagedId = provider.calls.length;
        const wrongManagedId = await useNext(rejected.payload, randomUUID());
        expect(wrongManagedId.status).toBe(403);
        expect(provider.calls).toHaveLength(callsBeforeWrongManagedId);
        const skipped = await enroll(1, 'key-of-skipped', operator, {
            ...header, entryId: randomUUID(), ref: { ...header.ref, accountId: 'skipped-boat' },
        });
        provider.state.refusesCreate = { status: 402, code: 'billing_required' };
        const ordered = await start(replacement, operator, undefined, undefined, 409, [skipped, nextEntry]);
        provider.state.refusesCreate = undefined;
        const laterId = deriveHomeBrokerRentalManagedIdV1(homeId, operator.accountId, ordered.operationId, 2);
        const fallback = await useNext(ordered.payload, laterId);
        expect(await fallback.json()).toMatchObject({ ok: true, result: { managedId: laterId } });
        expect(provider.state.created - beforeFallback).toBe(1);

        provider.state.refusesCreate = { status: 402, code: 'billing_required' };
        const twice = await start(replacement, operator, undefined, undefined, 409, [nextEntry, skipped]);
        const nextId = deriveHomeBrokerRentalManagedIdV1(homeId, operator.accountId, twice.operationId, 1);
        const fallbackRequest = { ...twice.payload, rentalRouting: { ...twice.payload.rentalRouting,
            entryDigest: nextEntry, managedId: nextId, holdId: randomUUID(),
            lease: { ...twice.payload.rentalRouting.lease, id: randomUUID() },
        } };
        const secondRefusal = await (await toBroker(BROKER_JOBS_PATH_V1, fallbackRequest)).json();
        expect(secondRefusal).toMatchObject({ ok: false, details: { canTryNextEntry: true } });
        const callsAfterFallback = provider.calls.length;
        expect(await (await toBroker(BROKER_JOBS_PATH_V1, fallbackRequest)).json()).toEqual(secondRefusal);
        const thirdId = deriveHomeBrokerRentalManagedIdV1(homeId, operator.accountId, twice.operationId, 2);
        const third = await toBroker(BROKER_JOBS_PATH_V1, { ...fallbackRequest, rentalRouting: { ...fallbackRequest.rentalRouting,
            entryDigest: skipped, managedId: thirdId, holdId: randomUUID(),
            lease: { ...fallbackRequest.rentalRouting.lease, id: randomUUID() },
        } });
        expect(await third.json()).toMatchObject({ ok: false, errorCode: 'broker_rental_routing_mismatch' });
        expect(provider.calls).toHaveLength(callsAfterFallback);
        provider.state.refusesCreate = undefined;

        provider.state.losesCreate = 'after';
        const uncertain = await start(replacement, operator, undefined, undefined, 200, nextEntry);
        const beforeUncertain = provider.calls.length;
        expect(await (await useNext(uncertain.payload)).json()).toMatchObject({ ok: false, errorCode: 'broker_rental_routing_mismatch' });
        expect(provider.calls).toHaveLength(beforeUncertain);

        const measure = async (count: number) => {
            const admissions = Number(await countOperations());
            const calls = provider.calls.length;
            for (let index = 0; index < count; index++) await start(nextEntry, operator);
            return { admissions: Number(await countOperations()) - admissions, calls: provider.calls.length - calls };
        };
        const two = await measure(2);
        const twenty = await measure(20);
        expect(two.admissions).toBe(2);
        expect(twenty).toEqual({ admissions: 20, calls: two.calls * 10 });
        process.stdout.write(`Rental scaling: ${JSON.stringify({ two, twenty })}\n`);

        await broker.close();
        broker = await open(operator.publicKey);
        brokerOrigin = await broker.app.listen({ host: '127.0.0.1', port: 0 });
        const scheduledAccountSeed = 85;
        const scheduledRenter = await account(scheduledAccountSeed);
        const recoverySecret = new Uint8Array(32).fill(scheduledAccountSeed + 12);
        closing.push(() => { recoverySecret.fill(0); });
        const periodMs = 60_000;
        const leaseSeconds = 300;
        const schedules = [
            { kind: 'interval', everyMs: periodMs, scheduleExpr: null, timezone: null },
            { kind: 'cron', scheduleExpr: '* * * * *', everyMs: null, timezone: 'UTC' },
        ] satisfies BrokerScheduledPermissionSubjectV1['schedule'][];
        for (const schedule of schedules) {
            const issuedAt = Date.now();
            const startsAt = (Math.floor(issuedAt / periodMs) + 1) * periodMs;
            const endsAt = startsAt + periodMs * 3;
            const scope = { v: 1 as const, homeId, brokerId };
            const funding = { kind: 'home', size: 'small' } as const;
            const workflowCopy = schedule.kind === 'interval' ? {
                target: { ref: randomUUID(), metadata: { title: 'Scheduled Workflow' },
                    revision: { headerVersion: 1, bodyVersion: 1 },
                    savedBy: { kind: 'person' as const, accountId: scheduledRenter.accountId },
                    definition: WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [{ kind: 'wait', id: 'wait',
                        document: { text: 'x'.repeat(2 * 1024 * 1024), references: [], attachments: [] } }] }) },
                children: {},
            } : undefined;
            const { arm } = await createSignedArm({ ...key, homeId, brokerId, accountId: scheduledRenter.accountId,
                recoverySecret, scheduledAt: startsAt, schedule, funding, maxLeaseSeconds: leaseSeconds, workflowCopy });
            const opened = await openPrivateProvisionBrokerArmV1(key, arm);
            if (!opened) throw new Error('Expected the signed Workflow operand to open');
            const permissionId = arm.armId;
            const renterSigningPublicKey = scheduledRenter.publicKey;
            const recipient = opened.material.runKeyCensus.ownerWriteRecipient;
            if (recipient?.kind !== 'other') throw new Error('Expected the Account encryption recipient');
            const renterEncryptionPublicKey = encodeBase64(decodeBase64(recipient.publicKey), 'base64url');
            const input = {
                kind: 'rental-start', entries: [{ entryDigest: nextEntry, providerId: 'operator-boat' }], renterSigningPublicKey, renterEncryptionPublicKey,
                funding, retention: { kind: 'scheduled-run', durationMs: leaseSeconds * 1000 }, home: arm.home,
                sealedOperand: await sealBrokerEntrySecret(key, brokerRentalOperandContext(permissionId, key.keyId),
                    { ...opened, armingDelegation: arm.armingDelegation }),
            } satisfies BrokerRentalStartV1;
            if (workflowCopy) expect(Buffer.byteLength(JSON.stringify(input))).toBeGreaterThan(1024 * 1024);
            const receiptSeed = randomBytes(32);
            const header: Omit<Extract<BrokerPermissionV1, { endsAt: number }>, 'sealedDelegateDigest'> = {
                ...scope, permissionId, ownerAccountId: scheduledRenter.accountId, entries: [{ entryDigest: nextEntry }],
                subject: { kind: 'schedule', requester: { accountId: scheduledRenter.accountId, sessionId: null },
                    automationId: arm.automationId, triggerId: arm.triggerId, triggerRevision: 0, schedule },
                actions: [{ actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
                    rule: { kind: 'exact', inputDigest: computeActionInputApprovalDigestV1(MANAGED_ACQUIRE_ACTION_ID_V1, input) } }],
                computer: { renterSigningPublicKey }, issuedAt, startsAt, endsAt,
                withdrawalPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(randomBytes(32)), 'base64url'),
                receiptPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(receiptSeed), 'base64url'),
            };
            const sealedDelegate = await sealBrokerEntrySecret(key, createBrokerPermissionDelegateContextV1(header, key.keyId),
                { receiptSeed: encodeBase64(receiptSeed, 'base64url') });
            receiptSeed.fill(0);
            const permission = { ...header, sealedDelegateDigest: computeBrokerPermissionDelegateDigestV1(sealedDelegate) };
            const ref = { permissionId, permissionDigest: computeBrokerPermissionDigestV1(permission) };
            const enrolled = await send(HOME_BROKER_PERMISSIONS_PATH_V1,
                { permission, signature: await scheduledRenter.sign(createBrokerPermissionSigningInputV1(permission)), sealedDelegate },
                scheduledRenter.bearer);
            expect(enrolled.statusCode, schedule.kind + ' enrollment: ' + enrolled.body).toBe(201);
            expect(enrolled.json()).toEqual({ ok: true, ...ref });

            const route = async (slot: number) => {
                const operationId = deriveBrokerScheduledJobOperationIdV1({
                    brokerId, homeId, accountId: scheduledRenter.accountId, permissionId,
                    triggerId: header.subject.triggerId, triggerRevision: header.subject.triggerRevision,
                    actionId: MANAGED_ACQUIRE_ACTION_ID_V1, scheduledFor: slot,
                });
                const managedId = deriveHomeBrokerRentalManagedIdV1(homeId, scheduledRenter.accountId, operationId, 0);
                const hold = await reserveHostedSandboxLease({
                    accountId: scheduledRenter.accountId, managedMachineId: managedId, provider: 'operator-boat',
                    resourceTier: resolveSandboxResourceTier(funding.size), now: new Date(slot), maxSeconds: leaseSeconds,
                });
                return { entryDigest: nextEntry, managedId, holdId: hold.fenceToken,
                    lease: { id: hold.id, endsAt: hold.expiresAt.getTime() } };
            };
            const firstRoute = await route(startsAt);
            const secondSlot = startsAt + periodMs;
            const secondRoute = await route(secondSlot);
            const thirdSlot = secondSlot + periodMs;
            const thirdRoute = await route(thirdSlot);
            const due = (scheduledFor: number, rentalRouting = firstRoute) => toBroker(BROKER_JOBS_PATH_V1, {
                occurrence: { ...scope, kind: 'schedule', ownerAccountId: scheduledRenter.accountId,
                    permission: ref, actionId: MANAGED_ACQUIRE_ACTION_ID_V1, scheduledFor },
                input, rentalRouting,
            });
            const expectRefusal = async (response: Response, errorCode: string) => {
                expect(response.status).toBe(403);
                expect(await response.json()).toMatchObject({ ok: false, errorCode });
            };
            const initialCalls = provider.calls.length;
            const initialCreated = provider.state.created;
            const scheduleClock = vi.spyOn(Date, 'now').mockReturnValue(startsAt - 1);
            const advanceTo = (instant: number) => {
                const offset = instant - clock();
                scheduleClock.mockImplementation(() => clock() + offset);
            };
            try {
                await expectRefusal(await due(startsAt), 'not_due');
                scheduleClock.mockReturnValue(startsAt + 1);
                await expectRefusal(await due(startsAt + 1), 'scheduled_occurrence_mismatch');
                expect(provider.calls).toHaveLength(initialCalls);

                advanceTo(startsAt + 1);
                const first = await due(startsAt);
                const result = await first.json();
                expect(first.status, JSON.stringify(result)).toBe(200);
                expect(result).toMatchObject({ ok: true, result: {
                    managedId: firstRoute.managedId, endsAt: firstRoute.lease.endsAt, hostedRunDelivery: expect.any(Object),
                } });
                expect(BrokerJobSuccessV1Schema.parse(result).result).not.toHaveProperty('sealedAnswer');
                expect(provider.state.created).toBe(initialCreated + 1);

                const callsAfterFirst = provider.calls.length;
                const replay = await due(startsAt);
                expect(replay.status).toBe(200);
                expect(await replay.json()).toEqual(result);
                expect(provider.calls).toHaveLength(callsAfterFirst);

                advanceTo(secondSlot);
                const next = await due(secondSlot, secondRoute);
                const nextResult = await next.json();
                expect(next.status, JSON.stringify(nextResult)).toBe(200);
                expect(nextResult).toMatchObject({ ok: true, result: { managedId: secondRoute.managedId, endsAt: secondRoute.lease.endsAt } });
                expect(provider.state.created).toBe(initialCreated + 2);

                scheduleClock.mockReturnValue(endsAt);
                const callsAtEnd = provider.calls.length;
                await expectRefusal(await due(thirdSlot, thirdRoute), 'broker_operation_unavailable');
                expect(provider.calls).toHaveLength(callsAtEnd);
            } finally { scheduleClock.mockRestore(); }

            if (schedule.kind === 'interval') {
                // Both immediate and staged predecessors belong to the signer that enrolled the arm.
                for (const staged of [true, false]) {
                    const foreignHeader = { ...header, permissionId: randomUUID(), replaces: ref, issuedAt: Date.now(),
                        subject: { ...header.subject, triggerRevision: 1 }, computer: { renterSigningPublicKey: stranger.publicKey },
                        ...(staged ? { withdrawsPredecessor: true as const } : {}),
                    };
                    const foreignReceiptSeed = randomBytes(32);
                    foreignHeader.receiptPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(foreignReceiptSeed), 'base64url');
                    const sealedDelegate = await sealBrokerEntrySecret(key, createBrokerPermissionDelegateContextV1(foreignHeader, key.keyId),
                        { receiptSeed: encodeBase64(foreignReceiptSeed, 'base64url') });
                    foreignReceiptSeed.fill(0);
                    const permission = { ...foreignHeader, sealedDelegateDigest: computeBrokerPermissionDelegateDigestV1(sealedDelegate) };
                    const response = await toBroker(BROKER_PERMISSIONS_PATH_V1, { permission, sealedDelegate,
                        signature: await stranger.sign(createBrokerPermissionSigningInputV1(permission)) });
                    expect.soft(response.status, staged ? 'foreign staged arm' : 'foreign automatic arm').toBe(403);
                }
            }
        }

        {
            const e2bOwner = await account(87);
            const e2bService = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
            const providerId = 'rental-e2b';
            const launch = { provider: e2bService, schemaVersion: 1, choices: { templateId: 'base', onTimeout: 'kill' } };
            const digest = digestBrokerRentalPresetLaunchV1(launch);
            const e2bEntry = await enroll(1, 'e2b_rental_test', e2bOwner, {
                ...header,
                ref: { service: { ...e2bService, localId: 'e2b-account' }, accountId: providerId },
                settings: { rental: { authority: 'operator', maxStorageMs,
                    presetLaunches: [{ size: 'small', digest }],
                    provider: { id: providerId, provider: e2bService, state: 'active', allowedSizes: ['small'] } } },
            });
            const retained = await start(e2bEntry, e2bOwner, maxStorageMs, undefined, 200, undefined, { digest, launch }, { providerId });
            const finite = await start(e2bEntry, e2bOwner, undefined, undefined, 200, undefined, undefined, { providerId });
            const sandboxId = (managedId: string) => {
                const match = [...e2b.sandboxes].find(([, sandbox]) => sandbox.metadata['happier-managed-id'] === managedId);
                if (!match) throw new Error('Expected the provider to allocate a sandbox');
                return match[0];
            };
            const retainedId = sandboxId(retained.managedId);
            const finiteId = sandboxId(finite.managedId);
            const file = 'https://49983-' + retainedId + '.e2b.app/files?path=/work/file.txt';
            expect((await e2b.request(file, { method: 'POST', body: 'work before the paid cutoff' })).ok).toBe(true);
            const forgetNativeResult = (managedId: string) =>
                storage.database.query('UPDATE broker_rental SET native_result = NULL WHERE managed_id = $1', [managedId]);
            await forgetNativeResult(retained.managedId);
            await storage.database.query('UPDATE broker_operation SET result = NULL WHERE operation_id = (SELECT start_operation_id FROM broker_rental WHERE managed_id = $1)',
                [retained.managedId]);
            expect((await sendRoutedJob(retained.payload)).json()).toMatchObject({ ok: true, result: { managedId: retained.managedId } });
            expect(sandboxId(retained.managedId)).toBe(retainedId);
            // The Broker's due path can also recover by correlation when the native result is missing.
            await forgetNativeResult(retained.managedId);
            const receivedEnd = async (id: string) => {
                const observation = await e2b.request('https://api.e2b.app/sandboxes/' + id);
                expect(observation.status).toBe(200);
                const { endAt } = z.object({ endAt: z.string() }).parse(await observation.json());
                return Date.parse(endAt);
            };
            expect(await receivedEnd(retainedId)).toBeLessThan(retained.input.lease.endsAt + 1000);
            expect(await receivedEnd(finiteId)).toBeLessThan(finite.input.lease.endsAt + 1000);
            const spentAt = Math.max(retained.input.lease.endsAt, finite.input.lease.endsAt) + 1000;
            const spent = vi.spyOn(Date, 'now').mockReturnValue(spentAt);
            try {
                const retainedAtCutoff = await e2b.request('https://api.e2b.app/sandboxes/' + retainedId);
                expect(retainedAtCutoff.status).toBe(200);
                expect(await retainedAtCutoff.json()).toMatchObject({ state: 'paused' });
                expect((await e2b.request('https://api.e2b.app/sandboxes/' + finiteId)).status).toBe(404);

                const due = await toBroker(BROKER_RENTAL_HOME_PATH_V1, { homeId, command: 'due',
                    managedIds: [retained.managedId, finite.managedId].sort() });
                expect(await due.json()).toMatchObject({ ok: true, result: { rentals: expect.arrayContaining([
                    expect.objectContaining({ managedId: retained.managedId, availability: 'present', power: 'suspended' }),
                    expect.objectContaining({ managedId: finite.managedId, availability: 'absent' }),
                ]) } });
                expect(e2b.sandboxes.has(finiteId)).toBe(false);
                const wakeEndsAt = spentAt + 180_000;
                const wakeLease = { id: retained.input.lease.id, endsAt: wakeEndsAt };
                const unfencedWake = await signed(MANAGED_POWER_SET_ACTION_ID_V1, { kind: 'rental-control', command: 'wake',
                    managedIds: [retained.managedId], lease: wakeLease }, [e2bEntry], e2bOwner);
                expect(await (await toBroker(BROKER_JOBS_PATH_V1, unfencedWake)).json()).toMatchObject({ ok: false });
                expect(await (await e2b.request('https://api.e2b.app/sandboxes/' + retainedId)).json()).toMatchObject({ state: 'paused' });
                const wake = await signed(MANAGED_POWER_SET_ACTION_ID_V1, { kind: 'rental-control', command: 'wake',
                    managedIds: [retained.managedId], lease: { ...wakeLease, fenceToken: randomUUID() } }, [e2bEntry], e2bOwner);
                const woken = await toBroker(BROKER_JOBS_PATH_V1, wake);
                expect(await woken.json()).toMatchObject({ ok: true, result: { rentals: [
                    { managedId: retained.managedId, availability: 'present', power: 'running' },
                ] } });
                expect(await receivedEnd(retainedId)).toBe(wakeEndsAt);
                expect(await (await e2b.request(file)).text()).toBe('work before the paid cutoff');
            } finally { spent.mockRestore(); }
        }

        // An older App omits the delete list. Closing and its retry must honor the original storage term.
        const leavingOwner = await account(86);
        const leavingEntry = await enroll(1, 'key-of-leaving-owner', leavingOwner);
        const leavingRental = await start(leavingEntry, leavingOwner, 86_400_000);
        const leavingLifecycle = (command: 'pause' | 'due') => toBroker(BROKER_RENTAL_HOME_PATH_V1,
            { homeId, command, managedIds: [leavingRental.managedId] });
        const paused = await leavingLifecycle('pause');
        expect(paused.status, await paused.clone().text()).toBe(200);
        const { rentals: [{ deleteAt }] } = z.object({
            rentals: z.tuple([z.object({ deleteAt: z.number(), power: z.literal('stopped') })]),
        }).parse(BrokerJobSuccessV1Schema.parse(await paused.json()).result);
        const beforeOwnerDeletion = deletionKeys.length;
        const afterPausePress = await signed(ACCOUNT_DELETE_ACTION_ID_V1,
            { kind: 'rental-control', command: 'close', managedIds: [leavingRental.managedId] }, [leavingEntry], leavingOwner, randomUUID(), deleteAt + 1);
        const overPausedDeadline = await toBroker(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1,
            { operation: 'account.close', homeId, accountId: leavingOwner.accountId, rentalPress: afterPausePress });
        expect(overPausedDeadline.status).toBe(403);
        const withNoDeleteList = () => toBroker(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1,
            { operation: 'account.close', homeId, accountId: leavingOwner.accountId });
        const expectRetainedClose = async () => {
            const response = await withNoDeleteList();
            expect(response.status, await response.clone().text()).toBe(200);
            expect(await response.json()).toMatchObject({ ok: true, rentalCleanupPending: true, rentals: {
                ok: true, result: { rentals: [{ managedId: leavingRental.managedId, deleteAt }] },
            } });
        };
        await expectRetainedClose();
        await expectRetainedClose();
        expect(await (await leavingLifecycle('due')).json()).toMatchObject({ ok: true, result: {
            rentals: [{ managedId: leavingRental.managedId, deleteAt }],
        } });
        expect([...provider.sandboxes.values()]).toContainEqual(expect.objectContaining({
            managedId: leavingRental.managedId, state: 'archived',
        }));
        expect(deletionKeys).toHaveLength(beforeOwnerDeletion);

        const wakeAfterClose = await signed(MANAGED_POWER_SET_ACTION_ID_V1, { kind: 'rental-control', command: 'wake',
            managedIds: [leavingRental.managedId], lease: { ...leavingRental.input.lease, fenceToken: randomUUID() } }, [leavingEntry], leavingOwner);
        expect(await (await toBroker(BROKER_JOBS_PATH_V1, wakeAfterClose)).json()).toMatchObject({
            ok: false, errorCode: 'broker_credential_withdrawn',
        });
        expect((await start(leavingEntry, operator, 86_400_000, undefined, 403)).response.json()).toMatchObject({
            ok: false, errorCode: 'broker_credential_withdrawn',
        });

        const afterOwnerEnd = vi.spyOn(Date, 'now').mockReturnValue(deleteAt);
        try {
            expect(await (await leavingLifecycle('due')).json()).toMatchObject({ ok: true, result: {
                rentals: [{ managedId: leavingRental.managedId, availability: 'absent' }],
            } });
            expect(await (await withNoDeleteList()).json()).toMatchObject({ ok: true, rentals: {
                ok: true, result: { rentals: [] },
            } });
        } finally { afterOwnerEnd.mockRestore(); }
        expect(deletionKeys.slice(beforeOwnerDeletion)).toEqual(['Bearer key-of-leaving-owner']);

        const enrollTeamRental = async (owner: typeof renter, member: typeof renter, keyLabel: string) => {
            const teamId = randomUUID();
            const providerId = randomUUID();
            const scope = { ...header, entryId: providerId, accountId: owner.accountId, ownerSigningPublicKey: owner.publicKey,
                ref: { ...header.ref, accountId: providerId }, settings: { rentalTeamId: teamId, rental: { ...header.settings.rental,
                    authority: 'team', provider: { ...header.settings.rental.provider, id: providerId } } } };
            const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(scope, key.keyId),
                { credentialValues: { token: keyLabel }, configurationValues: {} });
            const entry = { ...scope, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
            const signature = await owner.sign(createBrokerEntrySigningInputV1(entry));
            const entryDigest = computeBrokerEntryDigestV1(entry);
            const seed = randomBytes(32);
            const now = Date.now();
            const grant = {
                v: 1 as const, homeId, brokerId, permissionId: randomUUID(), ownerAccountId: owner.accountId,
                subject: { kind: 'person' as const, rule: 'entry_hosted_operations' as const, teamId, resourceId: providerId,
                    accountId: member.accountId, signingPublicKey: member.publicKey },
                entries: [{ entryDigest }], issuedAt: now, startsAt: now, computerStart: true as const,
                withdrawalPublicKey: operator.publicKey,
                receiptPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url'),
            };
            const sealedDelegate = await sealBrokerEntrySecret(key, createBrokerPermissionDelegateContextV1(grant, key.keyId),
                { receiptSeed: encodeBase64(seed, 'base64url') });
            seed.fill(0);
            const permission = { ...grant, sealedDelegateDigest: computeBrokerPermissionDelegateDigestV1(sealedDelegate) };
            const connected = await toBroker(BROKER_JOBS_PATH_V1, await signed(HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1, {
                kind: 'rental-entry-save', enrollment: { entry, sealedSecret, signature },
                teamStartPermissions: [{ permission, signature: await owner.sign(createBrokerPermissionSigningInputV1(permission)), sealedDelegate }],
            }, [entryDigest], owner));
            expect(connected.status, await connected.clone().text()).toBe(200);
            return {
                entryDigest, signedEntry: { entry, signature },
                launch: (storageMs?: number) => start(entryDigest, member, storageMs, undefined, 200, undefined, undefined, { teamId, providerId }),
            };
        };
        const teamKeyOwner = await account(92);
        const teamRenter = await account(93);
        const { entryDigest: sharedKey, launch } = await enrollTeamRental(teamKeyOwner, teamRenter, 'key-of-closing-provider-owner');
        const manuallyStopped = await launch(86_400_000);
        const expiredWake = await launch(86_400_000);
        const finishedRun = await launch();
        const lifecycle = (command: 'pause' | 'run-finished' | 'due', managedId: string) =>
            toBroker(BROKER_RENTAL_HOME_PATH_V1, { homeId, command, managedIds: [managedId] });
        const power = async (target: typeof manuallyStopped, endsAt: number) => toBroker(BROKER_JOBS_PATH_V1,
            await signed(MANAGED_POWER_SET_ACTION_ID_V1, { kind: 'rental-control', command: 'wake',
                managedIds: [target.managedId], lease: { id: target.input.lease.id, endsAt, fenceToken: randomUUID() } }, [sharedKey], teamRenter));
        expect((await lifecycle('pause', expiredWake.managedId)).status).toBe(200);
        const wakeEnd = Date.now() + 30_000;
        expect((await power(expiredWake, wakeEnd)).status).toBe(200);
        const closingKeyOwner = await toBroker(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1,
            { operation: 'account.close', homeId, accountId: teamKeyOwner.accountId });
        expect(closingKeyOwner.status).toBe(200);
        // Advance the clock without stopping the Broker and provider's elapsed-time checks.
        const wallClock = Date.now.bind(Date);
        const at = (time: number) => {
            const offset = time - wallClock();
            return vi.spyOn(Date, 'now').mockImplementation(() => wallClock() + offset);
        };
        const stopCases = [
            { rental: manuallyStopped, command: 'pause', reason: 'Stop' },
            { rental: finishedRun, command: 'run-finished', reason: 'Run finished' },
            { rental: expiredWake, command: 'pause', reason: 'Wake hold expired' },
        ] as const;
        const retentionEnds: { managedId: string; deleteAt: number }[] = [];
        for (const { rental, command, reason } of stopCases) {
            const clock = reason === 'Wake hold expired' ? at(wakeEnd + 1) : undefined;
            try {
                const response = await lifecycle(command, rental.managedId);
                const result = await response.json();
                expect.soft(response.status, reason).toBe(200);
                expect.soft(result, reason).toMatchObject({ ok: true, result: { rentals: [
                    { managedId: rental.managedId, power: 'stopped', deleteAt: expect.any(Number) },
                ] } });
                if (response.status === 200) {
                    const { rentals } = z.object({ rentals: z.array(z.object({ managedId: z.uuid(), deleteAt: z.int() })) })
                        .parse(BrokerJobSuccessV1Schema.parse(result).result);
                    retentionEnds.push(...rentals);
                }
            } finally { clock?.mockRestore(); }
        }
        expect(await (await power(manuallyStopped, Date.now() + 30_000)).json()).toMatchObject({
            ok: false, errorCode: 'broker_credential_withdrawn',
        });
        expect.soft(retentionEnds).toContainEqual(expect.objectContaining({
            managedId: finishedRun.managedId, deleteAt: finishedRun.input.lease.endsAt,
        }));
        for (const { managedId, deleteAt } of retentionEnds) {
            const clock = at(deleteAt);
            try {
                expect(await (await lifecycle('due', managedId)).json()).toMatchObject({ ok: true, result: {
                    rentals: [{ managedId, availability: 'absent' }],
                } });
            } finally { clock.mockRestore(); }
        }

        // Provider admission belongs to the Home. Here "draining" is a running rental whose paid time
        // has elapsed, and "paused" is a stopped rental with storage time remaining.
        const rentalStates = [
            { state: 'active', power: 'running', due: { nextAt: expect.any(Number) } },
            { state: 'draining', power: 'running', due: { power: 'stopped' } },
            { state: 'paused', power: 'stopped', due: { nextAt: expect.any(Number) } },
            { state: 'withdrawn', power: null, due: { availability: 'absent' } },
            { state: "owner's Account closed", power: null, due: { power: 'stopped' } },
        ] as const;
        for (const [index, { state, power: initialPower, due }] of rentalStates.entries()) {
            const owner = await account(100 + index);
            const tenant = await account(110 + index);
            const { entryDigest: digest, signedEntry: { entry: rentalEntry }, launch } =
                await enrollTeamRental(owner, tenant, 'key-of-matrix-provider');
            const rental = await launch(86_400_000);
            const scheduledRun = await launch();
            const pauseRental = await launch(86_400_000);
            const dueRental = await launch(86_400_000);
            const closingRental = await launch(86_400_000);
            const retainedRental = await launch(86_400_000);
            const rentals = [rental, scheduledRun, pauseRental, dueRental, closingRental, retainedRental];
            const retained = { power: 'stopped', deleteAt: expect.any(Number) };
            const stoppedOrDeleted = state === 'withdrawn' ? { availability: 'absent' } : retained;
            const result = (managedId: string, value: object) => ({ ok: true, result: { rentals: [{ managedId, ...value }] } });
            const keyRefused = { ok: false, errorCode: 'broker_credential_withdrawn' };
            if (state === 'paused') {
                for (const { managedId } of rentals) {
                    expect(await (await lifecycle('pause', managedId)).json()).toMatchObject(result(managedId, retained));
                }
            } else if (state === 'withdrawn') {
                const issuedAt = Date.now();
                const scope = { v: 1, brokerId, homeId, accountId: owner.accountId, entryId: rentalEntry.entryId, entryVersion: 1,
                    entryDigest: digest, issuedAt, expiresAt: issuedAt + proofLifetimeMs } satisfies BrokerWithdrawalV1;
                const request = { ...scope, answerKey: await signWithdrawalAnswerKey(scope) };
                expect((await toBroker(BROKER_RENTAL_PROVIDER_WITHDRAW_PATH_V1, {
                    request, signature: await owner.sign(createBrokerWithdrawalSigningInputV1(request)),
                })).status).toBe(200);
            } else if (initialPower === null) {
                expect((await toBroker(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1, {
                    operation: 'account.close', accountId: owner.accountId, homeId,
                })).status).toBe(200);
            }
            // An older rental without installation custody cannot be repaired.
            await storage.database.query('UPDATE broker_rental SET installation = NULL WHERE managed_id = $1', [rental.managedId]);
            const clock = state === 'draining' ? at(Math.max(...rentals.map(({ input }) => input.lease.endsAt)) + 1) : undefined;
            try {
                const press = async (target: typeof rental, command: string, action: BrokerPressV1['actionId'], extra: object = {}) =>
                    signed(action, { kind: 'rental-control', command, managedIds: [target.managedId], ...extra }, [digest], tenant);
                const run = async (target: typeof rental, command: string, action: BrokerPressV1['actionId'], extra?: object) =>
                    toBroker(BROKER_JOBS_PATH_V1, await press(target, command, action, extra));
                const present = initialPower === null ? keyRefused : result(rental.managedId, { availability: 'present', power: initialPower });
                const lease = { id: rental.input.lease.id, endsAt: Date.now() + 30_000, fenceToken: randomUUID() };
                const commands = [
                    ['inspect', () => run(rental, 'inspect', MANAGED_INSPECT_ACTION_ID_V1), present],
                    ['lookup', () => run(rental, 'lookup', MANAGED_INSPECT_ACTION_ID_V1), present],
                    ['repair', () => run(rental, 'repair', MACHINE_REPAIR_ACTION_IDS_V1.restart), initialPower === null ? keyRefused
                        : { ok: false, errorCode: 'broker_ssh_custody_unverified' }],
                    ['extend', () => run(rental, 'extend', MANAGED_RETENTION_UPDATE_ACTION_ID_V1, { storageMs: 90_000_000 }),
                        initialPower === null ? keyRefused : result(rental.managedId, { deleteAt: state === 'paused' ? expect.any(Number) : null })],
                    ['wake', () => run(rental, 'wake', MANAGED_POWER_SET_ACTION_ID_V1, { lease }),
                        initialPower === null ? keyRefused : result(rental.managedId, { power: 'running' })],
                    ['pause', () => lifecycle('pause', pauseRental.managedId), result(pauseRental.managedId, stoppedOrDeleted)],
                    ['run-finished', () => lifecycle('run-finished', scheduledRun.managedId), result(scheduledRun.managedId, stoppedOrDeleted)],
                    ['due', () => lifecycle('due', dueRental.managedId), result(dueRental.managedId, due)],
                    ['delete', () => run(rental, 'delete', MANAGED_DELETE_ACTION_ID_V1), result(rental.managedId, { availability: 'absent' })],
                ] as const;
                for (const [command, send, expected] of commands) {
                    const before = provider.calls.length;
                    const response = await send();
                    expect.soft(await response.json(), `${state} / ${command}`).toMatchObject(expected);
                    if (state === 'withdrawn' && command === 'due') {
                        const effects = provider.calls.slice(before);
                        const stop = effects.findIndex(call => /POST .*\/stop$/.test(call));
                        const destroy = effects.findIndex(call => call.startsWith('DELETE '));
                        expect.soft(stop, 'withdrawn / due stops compute').toBeGreaterThanOrEqual(0);
                        expect.soft(destroy, 'withdrawn / due deletes only after the stop').toBeGreaterThan(stop);
                        expect.soft(effects.slice(stop + 1, destroy).some(call => call.startsWith('GET ')),
                            'withdrawn / due confirms the stop before deleting').toBe(true);
                    }
                }
                const accountClose = await toBroker(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1, {
                    operation: 'account.close', accountId: tenant.accountId, homeId,
                });
                expect.soft(accountClose.status, `${state} / account-close`).toBe(200);
                expect.soft(await accountClose.json(), `${state} / account-close`).toMatchObject({ ok: true, rentals: {
                    ok: true, result: { rentals: expect.arrayContaining([expect.objectContaining({
                        managedId: retainedRental.managedId, ...(state === 'paused' ? { deleteAt: expect.any(Number) } : retained),
                    })]) },
                } });
                const acceptedClose = await toBroker(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1, {
                    operation: 'account.close', accountId: tenant.accountId, homeId,
                    rentalPress: await press(closingRental, 'close', ACCOUNT_DELETE_ACTION_ID_V1),
                });
                expect.soft(acceptedClose.status, `${state} / close`).toBe(200);
                expect.soft(await acceptedClose.json(), `${state} / close`).toMatchObject({
                    ok: true, rentals: result(closingRental.managedId, { availability: 'absent' }),
                });
                expect.soft([...provider.sandboxes.values()].some(sandbox => sandbox.managedId === closingRental.managedId),
                    `${state} / close deletes the named rental`).toBe(false);
            } finally { clock?.mockRestore(); }
        }

        // Exercise the existing rental rotation writer, then replay the original signed start.
        const store = await connectPrivateBrokerStore(storage.url);
        try {
            const scope = await store.readAccountEntryScope(rotatedOffer.entryDigest);
            if (!scope) throw new Error('Expected the rental credential to rotate');
            const successor = { ...scope, entryVersion: scope.entryVersion + 1 };
            const sealed = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(successor, key.keyId),
                { credentialValues: { token: 'key-of-rotated-operator' }, configurationValues: {} });
            const successorDigest = computeBrokerEntryDigestV1({
                ...successor, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealed),
            });
            expect(await store.saveRentalEntry(successor, sealed, successorDigest, rotatedOffer.entryDigest)).toBe(true);
        } finally { await store.close(); }
        const callsBeforeReplay = provider.calls.length;
        const rotatedReplay = await sendRoutedJob(crash.payload);
        expect(rotatedReplay.statusCode, rotatedReplay.body).toBe(200);
        expect(rotatedReplay.json()).toEqual(recovered.json());
        expect(provider.calls).toHaveLength(callsBeforeReplay);

        const closingRunOwner = await account(90);
        const closingRunEntry = await enroll(1, 'key-of-closing-run-owner', closingRunOwner);
        const closingRun = await start(closingRunEntry, closingRunOwner);
        const runEnd = closingRun.input.lease.endsAt;
        const runClose = await toBroker(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1,
            { operation: 'account.close', homeId, accountId: closingRunOwner.accountId });
        expect(await runClose.json()).toMatchObject({ ok: true, rentalCleanupPending: true, rentals: {
            ok: true, result: { rentals: [{ managedId: closingRun.managedId, power: 'stopped', deleteAt: runEnd }] },
        } });
        const beforeRunDeletion = deletionKeys.length;
        const atRunEnd = vi.spyOn(Date, 'now').mockReturnValue(runEnd);
        try {
            const due = await toBroker(BROKER_RENTAL_HOME_PATH_V1,
                { homeId, command: 'due', managedIds: [closingRun.managedId] });
            expect(await due.json()).toMatchObject({ ok: true, result: {
                rentals: [{ managedId: closingRun.managedId, availability: 'absent' }],
            } });
        } finally { atRunEnd.mockRestore(); }
        expect(deletionKeys.slice(beforeRunDeletion)).toEqual(['Bearer key-of-closing-run-owner']);

        const withdrawingOwner = await account(89);
        const { entryDigest: withdrawingEntry, signedEntry: { entry: withdrawingHeader } } =
            await enrollEntry(1, 'key-of-withdrawing-owner', withdrawingOwner);
        const explicitlyDeleted = await start(withdrawingEntry, withdrawingOwner, 86_400_000);
        const withdrawnByProvider = await start(withdrawingEntry, withdrawingOwner, 86_400_000);
        const issuedAt = Date.now();
        const providerWithdrawalScope = { v: 1, brokerId, homeId, accountId: withdrawingOwner.accountId,
            entryId: withdrawingHeader.entryId, entryVersion: 1, entryDigest: withdrawingEntry,
            issuedAt, expiresAt: issuedAt + proofLifetimeMs } satisfies BrokerWithdrawalV1;
        const providerWithdrawal = { ...providerWithdrawalScope, answerKey: await signWithdrawalAnswerKey(providerWithdrawalScope) };
        const withdrawalSignature = await withdrawingOwner.sign(createBrokerWithdrawalSigningInputV1(providerWithdrawal));
        const closeWithoutList = await toBroker(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1,
            { operation: 'account.close', homeId, accountId: withdrawingOwner.accountId });
        expect(await closeWithoutList.json()).toMatchObject({ ok: true, rentalCleanupPending: true, rentals: {
            ok: true, result: { rentals: expect.arrayContaining([explicitlyDeleted, withdrawnByProvider].map(({ managedId }) =>
                expect.objectContaining({ managedId, power: 'stopped', deleteAt: expect.any(Number) }))) },
        } });
        const beforeAuthorizedDeletion = deletionKeys.length;
        const deleteAfterClose = await signed(MANAGED_DELETE_ACTION_ID_V1,
            { kind: 'rental-control', command: 'delete', managedIds: [explicitlyDeleted.managedId] }, [withdrawingEntry], withdrawingOwner);
        expect(await (await toBroker(BROKER_JOBS_PATH_V1, deleteAfterClose)).json()).toMatchObject({
            ok: true, result: { rentals: [{ managedId: explicitlyDeleted.managedId, availability: 'absent' }] },
        });
        expect(deletionKeys.slice(beforeAuthorizedDeletion)).toEqual(['Bearer key-of-withdrawing-owner']);

        const signedWithdrawal = await toBroker(BROKER_WITHDRAW_ENTRY_PATH_V1,
            { request: providerWithdrawal, signature: withdrawalSignature });
        expect(signedWithdrawal.status, await signedWithdrawal.clone().text()).toBe(200);
        const afterWithdrawal = await toBroker(BROKER_RENTAL_HOME_PATH_V1,
            { homeId, command: 'due', managedIds: [withdrawnByProvider.managedId] });
        expect(await afterWithdrawal.json()).toMatchObject({ ok: true, result: {
            rentals: [{ managedId: withdrawnByProvider.managedId, availability: 'absent' }],
        } });
        expect(deletionKeys.slice(beforeAuthorizedDeletion)).toEqual(['Bearer key-of-withdrawing-owner', 'Bearer key-of-withdrawing-owner']);

        const retryOwner = await account(91);
        const retryEntry = await enroll(1, 'key-of-retry-owner', retryOwner);
        const retryRental = await start(retryEntry, retryOwner, 300_000);
        const retryPreview = AccountErasurePreviewResponseV1Schema.parse((await preview(retryOwner.bearer, true)).json());
        if (retryPreview.rentalClose?.kind !== 'sign') throw new Error('Expected the signing projection');
        const retryExpiry = retryPreview.rentalClose.expiresAt;
        const retryPress = await signed(ACCOUNT_DELETE_ACTION_ID_V1,
            { kind: 'rental-control', command: 'close', managedIds: [retryRental.managedId] },
            [retryEntry], retryOwner, randomUUID(), retryExpiry, Date.now() + 20_000);
        const attempts = deletionKeys.length;
        refuseDeletionFor = 'Bearer key-of-retry-owner';
        const retryClose = await send(ACCOUNT_ERASURE_HTTP_PATH_V1, { confirmation: 'DELETE', rentalPress: retryPress }, retryOwner.bearer);
        refuseDeletionFor = undefined;
        expect(retryClose.statusCode, retryClose.body).toBe(200);
        expect(Date.now()).toBeLessThan(retryPress.press.request.issuedAt);
        expect(retryClose.json()).toMatchObject({ status: 'deleted', unconfirmedExternalSteps: ['deployment_access'] });
        expect(deletionKeys.slice(attempts)).toEqual(['Bearer key-of-retry-owner']);
        expect([...provider.sandboxes.values()]).toContainEqual(expect.objectContaining({ managedId: retryRental.managedId, state: 'archived' }));
        const replayClose = async (rentalPress = retryPress) => {
            const response = await toBroker(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1,
                { operation: 'account.close', homeId, accountId: retryOwner.accountId, rentalPress });
            return { status: response.status, body: await response.json() };
        };
        const confirmedClose = { status: 200, body: { ok: true, rentals: { ok: true, result: {
            rentals: [{ managedId: retryRental.managedId, availability: 'absent' }],
        } } } };
        const overSigningCeiling = await signed(ACCOUNT_DELETE_ACTION_ID_V1, retryPress.input,
            [retryEntry], retryOwner, randomUUID(), retryExpiry + 1);
        expect(await replayClose(overSigningCeiling)).toMatchObject({ status: 403, body: { ok: false, errorCode: 'broker_operation_unavailable' } });
        refuseDeletionFor = 'Bearer key-of-retry-owner';
        try {
            expect.soft((await replayClose()).status).toBe(503);
            expect.soft(deletionKeys.slice(attempts)).toEqual(['Bearer key-of-retry-owner', 'Bearer key-of-retry-owner']);
        } finally { refuseDeletionFor = undefined; }
        const atRetryExpiry = vi.spyOn(Date, 'now').mockReturnValue(retryExpiry + 1);
        try {
            expect.soft(await replayClose()).toMatchObject(confirmedClose);
            expect.soft(await replayClose()).toMatchObject(confirmedClose);
        } finally { atRetryExpiry.mockRestore(); }
        expect(deletionKeys.slice(attempts)).toEqual([
            'Bearer key-of-retry-owner', 'Bearer key-of-retry-owner', 'Bearer key-of-retry-owner',
        ]);

        const verifyTeamStart = async (plain: boolean) => {
            const teamId = randomUUID();
            const teamOwner = await account(plain ? 183 : 182);
            const teamMember = await account(plain ? 184 : 88);
            const resourceId = randomUUID();
            const scope = { ...header, entryId: resourceId, accountId: teamOwner.accountId, ownerSigningPublicKey: teamOwner.publicKey,
                ref: { ...header.ref, accountId: resourceId }, settings: { rentalTeamId: teamId,
                    rental: { ...header.settings.rental, authority: 'team', provider: { ...header.settings.rental.provider, id: resourceId } } } };
            const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(scope, key.keyId),
                { credentialValues: { token: 'key-of-team-owner' }, configurationValues: {} });
            const entry = { ...scope, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
            const enrollment = { entry, sealedSecret, signature: await teamOwner.sign(createBrokerEntrySigningInputV1(entry)) };
            const teamEntry = computeBrokerEntryDigestV1(entry);
            const preparePerson = async (computerStart: boolean, {
                signer = teamOwner, recipientKey = teamMember.publicKey, recipientAccountId = teamMember.accountId, entryDigest = teamEntry, providerId = resourceId,
                replaces,
            }: { signer?: typeof teamOwner; recipientKey?: string; recipientAccountId?: string; entryDigest?: string; providerId?: string;
                replaces?: { permissionId: string; permissionDigest: string } } = {}) => {
                const permissionId = randomUUID();
                const receiptSeed = randomBytes(32);
                const now = Date.now();
                const header = {
                    v: 1 as const, homeId, brokerId, permissionId, ownerAccountId: teamOwner.accountId,
                    subject: { kind: 'person' as const, rule: 'entry_hosted_operations' as const, teamId, resourceId: providerId,
                        accountId: recipientAccountId, signingPublicKey: recipientKey },
                    entries: [{ entryDigest }], issuedAt: now, startsAt: now, ...(replaces ? { replaces } : {}),
                    withdrawalPublicKey: operator.publicKey,
                    receiptPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(receiptSeed), 'base64url'),
                    ...(computerStart ? { computerStart: true as const } : {}),
                };
                const sealedDelegate = await sealBrokerEntrySecret(key, createBrokerPermissionDelegateContextV1(header, key.keyId),
                    { receiptSeed: encodeBase64(receiptSeed, 'base64url') });
                receiptSeed.fill(0);
                const permission = { ...header, sealedDelegateDigest: computeBrokerPermissionDelegateDigestV1(sealedDelegate) };
                return { permission, signature: await signer.sign(createBrokerPermissionSigningInputV1(permission)), sealedDelegate };
            };
            const connect = (teamStartPermissions?: unknown[]) => signed(HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1,
                { kind: 'rental-entry-save', enrollment, ...(teamStartPermissions ? { teamStartPermissions } : {}) }, [teamEntry], teamOwner);
            const grant = await preparePerson(true);
            const beforeTeam = provider.state.created;
            const tryTeam = (status: number, id = teamId) =>
                start(teamEntry, teamMember, plain ? DEFAULT_MANAGED_MACHINE_DELETION_REMINDER_LEAD_TIME_MS + 24 * 60 * 60_000 : 300_000,
                    undefined, status, undefined, undefined, { teamId: id, plain, providerId: resourceId });
            let teamProvider: ReturnType<typeof TeamComputeReadV1Schema.parse> | undefined;
            const teamWrite = (action: typeof TEAM_COMPUTE_ACTION_IDS_V1.connect | typeof TEAM_COMPUTE_ACTION_IDS_V1.set, input: object) =>
                send(homeDomainActionPathForMethod(action, 'POST'), { teamId, ...input }, teamOwner.bearer);
            if (plain) {
                vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'broker');
                vi.stubEnv('HAPPIER_PLANS__CONFIG', 'cloud');
                const recipients = await Promise.all(Array.from({ length: 70 }, async () => {
                    const bytes = await deriveAccountMlDsa65PublicKey(randomBytes(32));
                    return { id: randomUUID(), encryptionMode: 'e2ee' as const, pqSigningPublicKey: Buffer.from(bytes) };
                }));
                await db.account.createMany({ data: recipients });
                await db.team.create({ data: { id: teamId, name: 'Compute Team', paidSeats: 72, memberships: { create: [
                    { accountId: teamOwner.accountId, role: 'owner' }, { accountId: teamMember.accountId, role: 'member' },
                    ...recipients.map(({ id }) => ({ accountId: id, role: 'member' as const })),
                ] } } });
                const grants = [grant, ...await Promise.all([
                    { id: teamOwner.accountId, pqSigningPublicKey: decodeBase64(teamOwner.publicKey, 'base64url') }, ...recipients,
                ].map(({ id, pqSigningPublicKey }) => preparePerson(true, {
                    recipientAccountId: id, recipientKey: encodeBase64(pqSigningPublicKey, 'base64url'),
                })))];
                const brokerJob = await connect(grants);
                expect(grants).toHaveLength(72);
                expect(Buffer.byteLength(JSON.stringify(brokerJob))).toBeGreaterThan(1024 * 1024);
                const connected = await teamWrite(TEAM_COMPUTE_ACTION_IDS_V1.connect, { expectedRevision: 0, provider: service, brokerJob });
                expect(connected.statusCode, connected.body).toBe(200);
                teamProvider = TeamComputeReadV1Schema.parse(connected.json());
            } else {
                const connected = await toBroker(BROKER_JOBS_PATH_V1, await connect());
                expect(connected.status, await connected.clone().text()).toBe(200);
                expect((await tryTeam(403)).response.json()).toMatchObject({ ok: false, errorCode: 'share_again_required' });
                const credentialGrant = await preparePerson(false);
                const submitted = await send(HOME_BROKER_PERMISSIONS_PATH_V1, { permissions: [credentialGrant] }, teamOwner.bearer);
                expect(submitted.statusCode, submitted.body).toBe(200);
                expect(submitted.json()).toEqual({ ok: true, results: [{ status: 201, body: { ok: true,
                    permissionId: credentialGrant.permission.permissionId,
                    permissionDigest: computeBrokerPermissionDigestV1(credentialGrant.permission) } }] });
                expect((await tryTeam(403)).response.json()).toMatchObject({ ok: false, errorCode: 'share_again_required' });
                const offered = await toBroker(BROKER_TEAM_COMPUTE_PERMISSIONS_PATH, { kind: 'enroll', teamId,
                    ownerAccountId: teamOwner.accountId, providerId: resourceId, entryDigest: teamEntry, permissions: [grant] });
                expect(offered.status, await offered.clone().text()).toBe(200);
                expect(await offered.json()).toEqual({ ok: true });

                const foreignId = randomUUID();
                const foreignScope = { ...scope, entryId: foreignId, ownerSigningPublicKey: stranger.publicKey,
                    ref: { ...scope.ref, accountId: foreignId }, settings: { ...scope.settings, rental: {
                        ...scope.settings.rental, provider: { ...scope.settings.rental.provider, id: foreignId },
                    } } };
                const foreignSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(foreignScope, key.keyId),
                    { credentialValues: { token: 'key-of-team-owner' }, configurationValues: {} });
                const foreignEntry = { ...foreignScope, sealedSecretDigest: computeBrokerSealedSecretDigestV1(foreignSecret) };
                const foreignDigest = computeBrokerEntryDigestV1(foreignEntry);
                const foreignSigner = { ...teamOwner, sign: stranger.sign, publicKey: stranger.publicKey };
                const foreignConnected = await toBroker(BROKER_JOBS_PATH_V1, await signed(HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1,
                    { kind: 'rental-entry-save', enrollment: { entry: foreignEntry, sealedSecret: foreignSecret,
                        signature: await foreignSigner.sign(createBrokerEntrySigningInputV1(foreignEntry)) } }, [foreignDigest], foreignSigner));
                expect(foreignConnected.status, await foreignConnected.clone().text()).toBe(200);
                const refFor = (item: typeof grant) => ({ permissionId: item.permission.permissionId,
                    permissionDigest: computeBrokerPermissionDigestV1(item.permission) });
                const originalRef = refFor(grant);
                const foreignReplacement = await preparePerson(false, { signer: foreignSigner, recipientKey: stranger.publicKey,
                    entryDigest: foreignDigest, providerId: foreignId, replaces: originalRef });
                const sharedAgain = await toBroker(BROKER_PERMISSIONS_PATH_V1, foreignReplacement);
                expect.soft(sharedAgain.status, 'Share again with both keys changed').toBe(201);
                expect.soft(await sharedAgain.json()).toMatchObject({ ok: true, ...refFor(foreignReplacement) });
                const bindings = await connectPrivateBrokerStore(storage.url);
                try {
                    const ownerRows = await bindings.pool.query<{ withdrawn: boolean }>(
                        'SELECT withdrawn FROM broker_credential_binding WHERE resource_id = $1', [`permission:${originalRef.permissionId}`]);
                    expect.soft(ownerRows.rows).toEqual([{ withdrawn: false }]);
                } finally {
                    await bindings.close();
                }
                const swapped = await toBroker(BROKER_PERMISSIONS_PATH_V1, await preparePerson(false, { recipientKey: stranger.publicKey }));
                expect.soft(swapped.status, 'owner sharing to an unconfirmed key').toBe(403);
                expect.soft(await swapped.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable',
                    details: { previousPermission: originalRef } });

                // Give the separate signer more revisions so an unscoped prepare would pick it.
                for (let revision = 0; revision < 3; revision++) {
                    const independent = await preparePerson(true, { signer: foreignSigner, recipientKey: stranger.publicKey,
                        entryDigest: foreignDigest, providerId: foreignId });
                    expect.soft((await toBroker(BROKER_TEAM_COMPUTE_PERMISSIONS_PATH, { kind: 'enroll', teamId,
                        ownerAccountId: teamOwner.accountId, providerId: foreignId, entryDigest: foreignDigest,
                        permissions: [independent] })).status).toBe(200);
                }
                const prepare = { kind: 'prepare', teamId, providerId: resourceId,
                    ownerAccountId: teamOwner.accountId, accountIds: [teamMember.accountId] };
                const pins = { ok: true, pins: [{ accountId: teamMember.accountId,
                    previousPermission: originalRef, previousSigningPublicKey: teamMember.publicKey }] };
                const existing = await toBroker(BROKER_TEAM_COMPUTE_PERMISSIONS_PATH, { ...prepare, entryDigest: teamEntry });
                expect.soft(await existing.json()).toEqual({ ok: true, pins: [{ ...pins.pins[0], current: originalRef }] });
                const connecting = await toBroker(BROKER_TEAM_COMPUTE_PERMISSIONS_PATH, {
                    ...prepare, providerId: randomUUID(), ownerSigningPublicKey: teamOwner.publicKey,
                });
                expect.soft(await connecting.json()).toEqual(pins);
            }
            expect((await tryTeam(403, randomUUID())).response.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
            const allocated = await tryTeam(200);
            expect(provider.state.created - beforeTeam).toBe(1);

            if (plain) {
                const { managedId } = allocated;
                const pause = await toBroker(BROKER_RENTAL_HOME_PATH_V1, { homeId, command: 'pause', managedIds: [managedId] });
                expect(pause.status, await pause.clone().text()).toBe(200);
                const { rentals: [{ deleteAt, pausedAt }] } = z.object({
                    rentals: z.tuple([z.object({ deleteAt: z.int(), pausedAt: z.int(), power: z.literal('stopped') })]),
                }).parse(BrokerJobSuccessV1Schema.parse(await pause.json()).result);
                const due = await toBroker(BROKER_RENTAL_HOME_PATH_V1, { homeId, command: 'due', managedIds: [managedId] });
                expect(BrokerJobSuccessV1Schema.parse(await due.json()).result).toEqual({ rentals: [
                    { managedId, availability: 'present', power: 'stopped', pausedAt, deleteAt, nextAt: expect.any(Number) },
                ] });

                // Restore the Home records left when this funded computer parked.
                const { id: machineId } = await db.machine.create({ data: {
                    id: randomUUID(), accountId: teamMember.accountId, metadata: '{}',
                } });
                await db.managedMachine.create({ data: {
                    id: managedId, homeId, custodianAccountId: teamMember.accountId, enrolledMachineId: machineId,
                    admittedActionRequestId: allocated.operationId, desired: 'stop', allocation: 'bound',
                    admittedInput: { computeInput: { homeFunding: allocated.input.funding, brokerRental: {
                        press: allocated.payload.press, input: allocated.payload.input,
                    } }, hostedLifecycle: { state: 'stopped', deleteAt } },
                    launch: {}, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
                    observation: { observedAt: Date.now(), availability: 'present', power: 'stopped', storage: 'retained' },
                } });
                await db.hostedSandboxLease.update({ where: { managedMachineId: managedId }, data: {
                    status: 'hibernated', teamId, hibernatedAt: new Date(), endedAt: new Date(),
                    reservedCredits: 0, includedReservedCredits: 0,
                } });
                const errors: unknown[] = [];
                const sweep = (now = new Date()) => sweepHomeBrokerRentalLeases({ homeId, signal: new AbortController().signal, now,
                    hearingSince: 0, retryDelayMs: 1_000, onSlotFreed: () => {}, onError: error => errors.push(error),
                    readRunEnds: async () => new Map(), scope: { runIds: [], machineIds: [machineId] },
                });
                const notices = () => db.artifact.count({ where: {
                    accountId: teamMember.accountId, kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }),
                } });
                const warnAt = deleteAt - DEFAULT_MANAGED_MACHINE_DELETION_REMINDER_LEAD_TIME_MS;
                const noticesBeforeWarning = await notices();
                expect.soft(await sweep()).toBe(warnAt);
                expect(await notices()).toBe(noticesBeforeWarning);
                const clock = vi.spyOn(Date, 'now').mockReturnValue(warnAt);
                try {
                    // Date.now controls the Broker. The Home takes its own injected time.
                    await sweep(new Date(warnAt));
                    expect.soft(await notices()).toBe(noticesBeforeWarning + 1);
                    await sweep(new Date(warnAt));
                    expect(errors).toEqual([]);
                    expect.soft(await notices()).toBe(noticesBeforeWarning + 1);
                } finally {
                    clock.mockRestore();
                }

                const setState = async (state: 'draining' | 'paused') => {
                    if (!teamProvider) throw new Error('Expected the Team provider');
                    const next = await teamWrite(TEAM_COMPUTE_ACTION_IDS_V1.set, {
                        expectedRevision: teamProvider.revision, providers: [{ id: resourceId, provider: service, state }],
                    });
                    expect(next.statusCode, next.body).toBe(200);
                    teamProvider = TeamComputeReadV1Schema.parse(next.json());
                    expect(teamProvider.providers[0]?.entry.state).toBe(state);
                };
                const wake = async () => toBroker(BROKER_JOBS_PATH_V1, await signed(MANAGED_POWER_SET_ACTION_ID_V1,
                    { kind: 'rental-control', command: 'wake', managedIds: [managedId], lease: { ...allocated.input.lease, fenceToken: randomUUID() } }, [teamEntry], teamMember));
                await setState('draining');
                expect(await (await wake()).json()).toMatchObject({ ok: true, result: { rentals: [{ power: 'running' }] } });
                const stopped = await toBroker(BROKER_RENTAL_HOME_PATH_V1, { homeId, command: 'pause', managedIds: [managedId] });
                expect(stopped.status, await stopped.clone().text()).toBe(200);
                await setState('paused');
                // Changing the provider schedules grant withdrawal after the Home transaction.
                await vi.waitFor(async () => {
                    const response = await toBroker(BROKER_TEAM_COMPUTE_PERMISSIONS_PATH, { kind: 'prepare', teamId,
                        ownerAccountId: teamOwner.accountId, providerId: resourceId, entryDigest: teamEntry, accountIds: [teamMember.accountId] });
                    expect(await response.json()).toEqual({ ok: true, pins: [{ accountId: teamMember.accountId,
                        previousSigningPublicKey: teamMember.publicKey, previousPermission: {
                            permissionId: grant.permission.permissionId, permissionDigest: computeBrokerPermissionDigestV1(grant.permission),
                        } }] });
                });
                expect(await (await wake()).json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                const renewed = await send(TEAM_COMPUTE_START_PERMISSIONS_PATH_V1, {
                    teamId, providerId: resourceId, entryDigest: teamEntry, permissions: [await preparePerson(true)],
                }, teamOwner.bearer);
                expect(renewed.statusCode, renewed.body).toBe(200);
                await setState('draining');
                expect(await (await wake()).json()).toMatchObject({ ok: true, result: { rentals: [{ power: 'running' }] } });
            }

            if (plain) {
                const next = await prepareRentalKey({ ...scope, entryVersion: 2 }, teamOwner, 'key-of-moved-team', teamEntry);
                expect((await sendRoutedJob(next.payload)).statusCode).toBe(200);
                expect.soft(await rentalBinding(allocated.managedId), '(b) Team rental moved').toMatchObject({ entry_digest: next.digest });
                const foreignId = randomUUID();
                const foreign = await prepareRentalKey({ ...scope, entryId: foreignId, ref: { ...scope.ref, accountId: foreignId },
                    settings: { ...scope.settings, rental: { ...scope.settings.rental, provider: { ...scope.settings.rental.provider, id: foreignId } } },
                }, teamOwner, 'key-of-other-team-provider');
                expect((await sendRoutedJob(foreign.payload)).statusCode).toBe(200);
                const beforeForeignPin = provider.calls.length;
                const refusedPin = await sendRoutedJob(await signed(MANAGED_INSPECT_ACTION_ID_V1, {
                    kind: 'rental-control', command: 'inspect', managedIds: [allocated.managedId],
                }, [foreign.digest], teamMember));
                expect.soft(refusedPin.statusCode, 'foreign pin from a different provider entry of the same Team is refused').toBe(403);
                expect.soft(refusedPin.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                expect.soft(provider.calls).toHaveLength(beforeForeignPin);
                revoked.add('Bearer key-of-team-owner');
                try {
                    const stopped = await toBroker(BROKER_RENTAL_HOME_PATH_V1, {
                        homeId, command: 'pause', managedIds: [allocated.managedId],
                    });
                    expect.soft(stopped.status, '(b) member can stop a moved rental').toBe(200);
                    const wake = await signed(MANAGED_POWER_SET_ACTION_ID_V1, { kind: 'rental-control', command: 'wake',
                        managedIds: [allocated.managedId], lease: { ...allocated.input.lease, fenceToken: randomUUID() } }, [teamEntry], teamMember);
                    expect.soft((await sendRoutedJob(wake)).json(), '(b) member wakes with old grant').toMatchObject({
                        ok: true, result: { rentals: [{ power: 'running' }] },
                    });
                    const refused = await tryTeam(403);
                    expect.soft(refused.response.json(), '(f) old grant cannot start after move').toMatchObject({
                        ok: false, errorCode: 'broker_credential_withdrawn',
                    });
                } finally {
                    revoked.delete('Bearer key-of-team-owner');
                }
            }
            const withdrawal = await toBroker(BROKER_TEAM_COMPUTE_PERMISSIONS_PATH, plain
                ? { kind: 'withdraw', teamId, accountIds: [teamMember.accountId] }
                : { kind: 'withdraw', teamId, entryDigests: [teamEntry] });
            expect(withdrawal.status, await withdrawal.clone().text()).toBe(200);
            const callsAfterWithdrawal = provider.calls.length;
            expect((await sendRoutedJob(allocated.payload)).json()).toEqual(allocated.response.json());
            const rejected = await tryTeam(403);
            expect(rejected.response.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
            const wake = await signed(MANAGED_POWER_SET_ACTION_ID_V1, { kind: 'rental-control', command: 'wake',
                managedIds: [allocated.managedId], lease: { ...allocated.input.lease, fenceToken: randomUUID() } }, [teamEntry], teamMember);
            expect.soft(await (await toBroker(BROKER_JOBS_PATH_V1, wake)).json(), '(b) withdrawn member grant cannot wake').toMatchObject({
                ok: false, errorCode: 'broker_credential_withdrawn',
            });
            expect(provider.calls).toHaveLength(callsAfterWithdrawal);
            const deletion = await signed(MANAGED_DELETE_ACTION_ID_V1,
                { kind: 'rental-control', command: 'delete', managedIds: [allocated.managedId] }, [teamEntry], teamMember);
            expect(await (await toBroker(BROKER_JOBS_PATH_V1, deletion)).json()).toMatchObject({ ok: true });
        };
        const rotationOwner = await account(94);
        const rotationProviderId = randomUUID();
        const rotationScope = { ...header, entryId: rotationProviderId, accountId: rotationOwner.accountId,
            ownerSigningPublicKey: rotationOwner.publicKey, ref: { ...header.ref, accountId: rotationProviderId },
            settings: { rental: { ...header.settings.rental, provider: { ...header.settings.rental.provider, id: rotationProviderId } } } };
        const firstKey = await prepareRentalKey(rotationScope, rotationOwner, 'key-of-rental-account-a');
        const connectedRotation = await sendRoutedJob(firstKey.payload);
        expect(connectedRotation.statusCode, connectedRotation.body).toBe(200);
        const startOn = (digest: string) => start(digest, rotationOwner, 86_400_000, undefined, 200, undefined, undefined,
            { providerId: rotationProviderId });
        const onA = await startOn(firstKey.digest);
        rentalKeyAccounts.set(onA.managedId, 'Bearer key-of-rental-account-a');
        const nextKey = await prepareRentalKey({ ...rotationScope, entryVersion: 2 }, rotationOwner, 'key-of-rental-account-b2', firstKey.digest);
        const unsigned = await sendRoutedJob({ input: nextKey.payload.input });
        expect(unsigned.statusCode).toBeGreaterThanOrEqual(400);
        const foreign = await signed(HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1, nextKey.payload.input, [nextKey.digest], renter);
        const unauthorized = await sendRoutedJob(foreign);
        expect(unauthorized.statusCode).toBe(403);
        expect(await rentalBinding(onA.managedId)).toEqual({ entry_digest: firstKey.digest, gone: false });
        const boatTarget = hostedMachineProvisionerTargets[`${service.pluginId}/${service.localId}`]!;
        const loadProvider = boatTarget.load.bind(boatTarget);
        // Exercise the real host with a provider contribution that does not advertise an Inspect action.
        const withoutInspect = vi.spyOn(boatTarget, 'load').mockImplementation(async () => {
            const provider = await loadProvider();
            const { manifest } = provider.PLUGIN;
            const machineProvisioners = manifest.contributes.machineProvisioners?.map(item => {
                if (item.id !== service.localId) return item;
                const actions = { ...item.actions };
                Reflect.deleteProperty(actions, 'inspect');
                return { ...item, actions };
            });
            return { ...provider, PLUGIN: { ...provider.PLUGIN, manifest: {
                ...manifest, contributes: { ...manifest.contributes, machineProvisioners },
            } } };
        });
        let savedSecond: Awaited<ReturnType<typeof sendRoutedJob>>;
        try {
            savedSecond = await sendRoutedJob(nextKey.payload);
        } finally {
            withoutInspect.mockRestore();
        }
        expect.soft(savedSecond.statusCode, 'a standing rental without Inspect leaves the replacement unanswered').toBe(503);
        expect.soft(savedSecond.json()).toMatchObject({ ok: false, errorCode: 'home_compute_provider_unavailable' });
        const afterAbsence = await sendRoutedJob(nextKey.payload);
        expect(afterAbsence.statusCode, afterAbsence.body).toBe(200);
        expect.soft(await rentalBinding(onA.managedId), 'confirmed absence under the new key keeps the rental on the old key')
            .toEqual({ entry_digest: firstKey.digest, gone: false });
        const onB = await startOn(nextKey.digest);
        const recovering = await startOn(nextKey.digest);
        const closingRental = await startOn(nextKey.digest);
        for (const rental of [onB, recovering, closingRental]) rentalKeyAccounts.set(rental.managedId, 'Bearer key-of-rental-account-b');
        const closePress = await signed(ACCOUNT_DELETE_ACTION_ID_V1, {
            kind: 'rental-control', command: 'close', managedIds: [closingRental.managedId],
        }, [nextKey.digest], rotationOwner);
        await storage.database.query('UPDATE broker_rental SET native_result = NULL, installation = NULL WHERE managed_id = $1', [recovering.managedId]);
        await storage.database.query('UPDATE broker_operation SET result = NULL WHERE operation_id = (SELECT start_operation_id FROM broker_rental WHERE managed_id = $1)',
            [recovering.managedId]);
        // The administrator paused the provider and changed its limits before replacing the key.
        const pausedScope = { ...rotationScope, settings: { rental: { ...rotationScope.settings.rental, provider: {
            ...rotationScope.settings.rental.provider, state: 'paused' as const, machinesAtOnce: 1, standardHourUsd: 2, monthlySpendUsd: 5 } } } };
        const newestKey = await prepareRentalKey({ ...pausedScope, entryVersion: 3 }, rotationOwner, 'key-of-rental-account-b3', nextKey.digest);
        failedInspectionKey = 'Bearer key-of-rental-account-b3';
        try {
            const refused = await sendRoutedJob(newestKey.payload);
            expect.soft(refused.statusCode, '(e) unanswered inspection refuses the replacement').toBe(503);
            expect.soft(refused.json(), '(e) unavailable is typed').toMatchObject({ ok: false, errorCode: 'home_compute_provider_unavailable' });
            expect.soft((await storage.database.query('SELECT 1 FROM broker_credential_binding WHERE entry_digest = $1',
                [newestKey.digest])).rowCount, '(e) no successor saved').toBe(0);
            expect.soft(await rentalBinding(onB.managedId), '(e) prior placement remains').toEqual({ entry_digest: nextKey.digest, gone: false });
        } finally {
            failedInspectionKey = undefined;
        }
        let replaced: Awaited<ReturnType<typeof sendRoutedJob>> | undefined;
        await expectIndependent('/stop', () => pause(onB.managedId), async () => { replaced = await sendRoutedJob(newestKey.payload); });
        expect(replaced?.statusCode, replaced?.body).toBe(200);
        expect.soft((await sendRoutedJob(newestKey.payload)).json(), '(e) replacement replay').toEqual(replaced?.json());
        expect.soft(await rentalBinding(onB.managedId), '(a) present account moves').toEqual({ entry_digest: newestKey.digest, gone: false });
        expect.soft(await rentalBinding(recovering.managedId), '(d) proven group carries a start missing its native ID').toEqual({
            entry_digest: newestKey.digest, gone: false,
        });
        expect.soft(await rentalBinding(onA.managedId), '(a) another account stays').toEqual({ entry_digest: firstKey.digest, gone: false });
        const bindings = (await storage.database.query('SELECT entry_digest, envelope IS NOT NULL AS has_key FROM broker_credential_binding WHERE entry_digest = ANY($1)',
            [[firstKey.digest, nextKey.digest]])).rows;
        expect.soft(bindings, '(a) retain the first key and clear the emptied one').toEqual(expect.arrayContaining([
            { entry_digest: firstKey.digest, has_key: true }, { entry_digest: nextKey.digest, has_key: false },
        ]));
        const controlRotation = async (target: typeof onA, digest: string, command: string, action: BrokerPressV1['actionId'], details = {}) =>
            (await sendRoutedJob(await signed(action, { kind: 'rental-control', command, managedIds: [target.managedId], ...details },
                [digest], rotationOwner))).json();
        revoked.add('Bearer key-of-rental-account-b2');
        expect.soft(await controlRotation(onA, firstKey.digest, 'inspect', MANAGED_INSPECT_ACTION_ID_V1), '(a) old account remains reachable')
            .toMatchObject({ ok: true, result: { rentals: [{ availability: 'present' }] } });
        const wakeLease = { ...onB.input.lease, fenceToken: onB.payload.rentalRouting.holdId };
        expect.soft(await controlRotation(onB, nextKey.digest, 'wake', MANAGED_POWER_SET_ACTION_ID_V1, { lease: wakeLease }), '(b) owner wakes with old pin')
            .toMatchObject({ ok: true, result: { rentals: [{ power: 'running' }] } });
        expect.soft(await controlRotation(onB, nextKey.digest, 'extend', MANAGED_RETENTION_UPDATE_ACTION_ID_V1, { storageMs: 90_000_000 }),
            'old pin can extend storage').toMatchObject({ ok: true });
        expect.soft((await sendRoutedJob(onB.payload)).json(), '(d) settled start replays its original answer').toEqual(onB.response.json());
        const createsBeforeRecovery = provider.calls.filter(call => call === 'POST /api/v1/sandboxes').length;
        const resumed = await sendRoutedJob(recovering.payload);
        expect.soft(provider.calls.filter(call => call === 'POST /api/v1/sandboxes')).toHaveLength(createsBeforeRecovery);
        expect.soft(resumed.statusCode, '(d) interrupted start uses the moved key').toBe(200);
        if (resumed.statusCode === 200) {
            const receipt = openBrokerAnswerV1(recovering.answerKey, recovering.operationId, 'rental-start',
                resumed.json().result.sealedAnswer, SignedBrokerRentalReceiptV1Schema);
            expect.soft(receipt?.receipt.entryDigest, '(d) receipt keeps the signed digest').toBe(nextKey.digest);
        }
        expect.soft(await controlRotation(onB, nextKey.digest, 'delete', MANAGED_DELETE_ACTION_ID_V1), 'delete with old pin and revoked key')
            .toMatchObject({ ok: true, result: { rentals: [{ availability: 'absent' }] } });
        expect.soft(deletionKeys.at(-1), 'provider receives the new key').toBe('Bearer key-of-rental-account-b3');
        const accountChange = await prepareRentalKey({ ...rotationScope, entryVersion: 4 }, rotationOwner,
            'key-of-rental-account-c', newestKey.digest);
        const accountChanged = await sendRoutedJob(accountChange.payload);
        expect(accountChanged.statusCode, accountChanged.body).toBe(200);
        expect(await rentalBinding(recovering.managedId)).toEqual({ entry_digest: newestKey.digest, gone: false });
        expect.soft(await controlRotation(recovering, nextKey.digest, 'inspect', MANAGED_INSPECT_ACTION_ID_V1),
            'the original pin still inspects a moved rental after another account replaces the key').toMatchObject({
            ok: true, result: { rentals: [{ availability: 'present' }] },
        });
        const mixedInspection = await sendRoutedJob(await signed(MANAGED_INSPECT_ACTION_ID_V1, {
            kind: 'rental-control', command: 'inspect', managedIds: [onA.managedId, recovering.managedId].sort(),
        }, [firstKey.digest, nextKey.digest], rotationOwner));
        expect.soft(mixedInspection.json(), 'one signed order inspects rentals on keys 1 and 3 with their own credentials').toMatchObject({
            ok: true,
            result: {
                rentals: expect.arrayContaining([onA, recovering].map(({ managedId }) =>
                    expect.objectContaining({ managedId, availability: 'present' }))),
            },
        });
        const laterReplay = await sendRoutedJob(recovering.payload);
        expect.soft(laterReplay.json(), 'the original start still replays its recorded answer after another account replaces the key')
            .toEqual(resumed.json());
        const deletesBeforeClose = deletionKeys.length;
        const signedClose = await toBroker(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1, {
            operation: 'account.close', accountId: rotationOwner.accountId, homeId, rentalPress: closePress,
        });
        expect.soft(await signedClose.json(), '(c) close accepts proof signed before the move').toMatchObject({
            ok: true, rentals: { ok: true, result: { rentals: [{ managedId: closingRental.managedId, availability: 'absent' }] } },
        });
        expect.soft(provider.sandboxes.size && [...provider.sandboxes.values()].some(sandbox => sandbox.managedId === closingRental.managedId),
            '(c) close deletes the moved resource').toBe(false);
        expect.soft(deletionKeys[deletesBeforeClose], 'Account close uses the key the moved rental kept')
            .toBe('Bearer key-of-rental-account-b3');

        await verifyTeamStart(false);
        try {
            await verifyTeamStart(true);
        } finally {
            vi.unstubAllEnvs();
        }
    } finally {
        for (const close of closing.reverse()) await close();
    }
}, 120_000);
