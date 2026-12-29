import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { createCanonicalJsonSigningInput, openTerminalProvisioningV3Response } from '@happier-dev/protocol';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { PresentUserApprovalRequiredError } from '@happier-dev/cli-common/homeEnrollment';
import { DoctorSnapshotDaemonStatusSchema } from '@happier-dev/protocol/diagnostics/doctorSnapshot';
import { AuthStatusEnvelopeSchema, SessionControlEnvelopeErrorSchema } from '@happier-dev/protocol/sessions/control/contract';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { createProjectAccountRowReaderV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1, MANAGED_REBUILD_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedResourceV1Schema } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { getLiveSystemTasksRunnerAdapter } from '@/capabilities/systemTasks/liveSystemTasksRunner';
import { requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { fixture as managedFixture } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { configuration } from '@/configuration';
import { createEnrollmentJourneyProviderAuthority } from './enrollmentJourney.testkit';
import { runManagedMachineEnrollment } from './enrollment';
import { reconcileManagedMachine } from './reconcile';
import type { ManagedMachineControllerClient } from './acquire';

type HarnessOptions = Readonly<{
    custodianAccountId?: string;
    requesterAccountId?: string;
    enrollmentAccountId?: string;
    sessionCaller?: Readonly<{ sessionId: string }>;
    omitPairingIdentity?: boolean;
    actionId?: typeof MANAGED_ACQUIRE_ACTION_ID_V1 | typeof MANAGED_REBUILD_ACTION_ID_V1;
}>;

async function createReconcileAuthorityHarness(options: HarnessOptions = {}) {
    const root = await mkdtemp(join(tmpdir(), 'happier-reconcile-authority-'));
    const homeId = `srv_${'a'.repeat(32)}`;
    const custodianAccountId = options.custodianAccountId ?? 'same-account-1';
    const requesterAccountId = options.requesterAccountId ?? custodianAccountId;
    const makeToken = (sub: string) => `header.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`;
    const custodianToken = makeToken(custodianAccountId);
    const requesterToken = requesterAccountId === custodianAccountId ? custodianToken : makeToken(requesterAccountId);
    const target = resolveHomeTargetFromDescriptor({
        descriptor: {
            v: 1,
            homeServerIdentityId: homeId,
            canonicalServerUrl: 'https://home.example.test',
            revision: 1,
            endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
        },
        authority: 'trusted_enrollment',
    });
    const terminalKeys = tweetnacl.box.keyPair();
    const publicKey = Buffer.from(terminalKeys.publicKey).toString('base64');
    const pairingRequest = {
        kind: 'remote_home_enrollment_pairing_request',
        protocolVersion: 1,
        publicKey,
        ...(options.omitPairingIdentity ? {} : { machineId: 'guest-machine-exact', installationId: 'guest-installation-exact' }),
        homeServerIdentityId: homeId,
        pairing: {
            secretB64Url: Buffer.alloc(32, 9).toString('base64url'),
            createdAtMs: Date.now(),
            expiresAtMs: Date.now() + 240_000,
        },
        supportsTokenOnly: true,
        pairingRequirement: 'v3',
        remoteProfileId: 'managed-home',
    };
    const enrolledMachineId = 'enrolled-guest-1';
    let authenticated = false;
    let running = false;
    const nativeResults: Record<string, unknown> = {};
    const execGuestCommand = (command: string): string => {
        if (command.includes('command -v loginctl')) return 'linger_not_applicable\n';
        if (command.includes('uname -s')) return `Linux\nx86_64\n${root}\n`;
        if (command.includes('managed_guest_cli_absent')) return 'managed_guest_cli_absent\n';
        if (command.includes('mktemp')) return '/tmp/happier-reconcile-transfer\n';
        if (command.includes('version_path')) return 'current=\nprevious=\n';
        if (/\bauth\b/u.test(command) && /\brequest\b/u.test(command)) return `${JSON.stringify(pairingRequest)}\n`;
        if (/\bauth\b/u.test(command) && /\bwait\b/u.test(command)) {
            return `${JSON.stringify({
                kind: 'remote_home_enrollment_result',
                protocolVersion: 1,
                success: authenticated,
                homeServerIdentityId: homeId,
                machineId: enrolledMachineId,
                encryptionType: 'tokenOnly',
                pairingAuthentication: 'v3',
                remoteProfileId: 'managed-home',
            })}\n`;
        }
        if (/\bauth\b/u.test(command) && /\bstatus\b/u.test(command)) {
            const reply = authenticated
                ? AuthStatusEnvelopeSchema.parse({
                    v: 1,
                    ok: true,
                    kind: 'auth_status',
                    data: {
                        serverId: 'managed-home',
                        authenticated: true,
                        accountId: options.enrollmentAccountId ?? requesterAccountId,
                        credentialState: 'valid',
                        encryption: { type: 'none' },
                        machineRegistered: true,
                        machineRegistrationState: 'server-confirmed',
                        accountLabel: null,
                        machineId: enrolledMachineId,
                        host: 'same-account-guest',
                        happyHomeDir: `${root}/.happier`,
                        daemonRunning: running,
                    },
                })
                : SessionControlEnvelopeErrorSchema.parse({
                    v: 1,
                    ok: false,
                    kind: 'auth_status',
                    error: { code: 'not_authenticated', credentialState: 'missing' },
                });
            return `${JSON.stringify(reply)}\n`;
        }
        if ((/\bdaemon\b/u.test(command) && /\bstart\b/u.test(command)) || /\bservice\b/u.test(command)) {
            running = true;
            return `${JSON.stringify({ ok: true })}\n`;
        }
        if (/\bdaemon\b/u.test(command) && /\bstatus\b/u.test(command)) {
            return `${JSON.stringify(DoctorSnapshotDaemonStatusSchema.parse({
                server: {
                    activeServerId: 'managed-home',
                    serverUrl: target.applicationUrl,
                    localServerUrl: null,
                    publicServerUrl: target.canonicalAuthUrl,
                    webappUrl: target.webappUrl,
                    comparableKey: null,
                },
                daemon: { running, healthy: running, pid: running ? 42 : null, httpPort: running ? 53288 : null },
                service: { installed: true, running, autostart: null },
                auth: {
                    authenticated,
                    credentialState: authenticated ? 'valid' : 'missing',
                    machineRegistered: authenticated,
                    machineRegistrationState: authenticated ? 'server-confirmed' : 'no-local-id',
                    needsAuth: !authenticated,
                    machineId: authenticated ? enrolledMachineId : null,
                    accountId: authenticated ? (options.enrollmentAccountId ?? requesterAccountId) : null,
                },
            }))}\n`;
        }
        return `${JSON.stringify({ ok: true, data: {} })}\n`;
    };

    const native = managedFixture({
        privateNative: true,
        nativeTransport: true,
        credentialPurposes: [],
        supportedIntents: ['start', 'stop', 'delete'],
        nativeRoleResults: nativeResults,
        onNativeRole: async (role, body) => {
            if (role !== 'exec') return;
            const argv = isRecord(body) && Array.isArray(body.argv) ? body.argv : [];
            const command = typeof argv[2] === 'string' ? argv[2] : '';
            const stdout = execGuestCommand(command);
            nativeResults.exec = {
                termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
                stdoutBase64: Buffer.from(stdout).toString('base64'),
                stderrBase64: '',
                stdoutTruncated: false,
                stderrTruncated: false,
            };
        },
    });

    const provider = { pluginId: native.manifest.id, localId: native.manifest.contributes.machineProvisioners[0]!.id };
    const resource = ManagedResourceV1Schema.parse({
        contributionRef: provider,
        schemaVersion: 1,
        origin: 'created',
        value: {},
    });
    const controller = { machineId: 'controller-1', installationId: 'installation-1' };
    const baseMachine = ManagedMachineFullV1Schema.parse({
        id: 'managed-same-account-1',
        homeId,
        custodianAccountId,
        ...(options.enrollmentAccountId ? { enrollmentAccountId: options.enrollmentAccountId } : {}),
        launch: { provider, schemaVersion: 1, name: 'Same Account Guest', choices: {} },
        controller,
        allocation: 'bound',
        creationState: 'active',
        resource,
        desired: 'start',
        desiredWhen: 'now',
        intentRevision: 1,
        retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: false,
        enrollmentIdentity: { kind: 'existingUser', role: 'personal' },
    });
    const readMachine = () => (authenticated ? { ...baseMachine, enrolledMachineId } : baseMachine);

    const actionCaller = options.sessionCaller
        ? ({ kind: 'session', sessionId: options.sessionCaller.sessionId, starterDepth: 0, turnDepth: 0 } as const)
        : undefined;
    const baseAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1,
        token: 'admitted-acquire-root',
        binding: {
            accountId: requesterAccountId,
            custodianAccountId,
            authentication: { kind: 'account', tokenEpoch: 0 },
            accountEncryptionMode: 'plain',
            serverIdentityId: homeId,
            machineId: controller.machineId,
            installationId: controller.installationId,
            actionId: options.actionId ?? MANAGED_ACQUIRE_ACTION_ID_V1,
            requestId: 'acquire-request-1',
            requestEnvelopeDigest: 'a'.repeat(43),
            target: { kind: 'machine', machineId: controller.machineId },
            ...(actionCaller
                ? {
                    sessionActionOrigin: {
                        v: 1,
                        caller: actionCaller,
                        requestId: 'acquire-request-1',
                        sourceTurnId: 'source-turn-1',
                        callerPermissionMode: null,
                    },
                    sessionActionSource: {
                        machineId: controller.machineId,
                        installationId: controller.installationId,
                    },
                }
                : {}),
        },
    });
    const isCurrent = async () => true;
    const requesterAccountProjection = {
        accountId: requesterAccountId,
        serverId: 'managed-home',
        accountEncryptionMode: 'plain' as const,
        projectAccountRowCipher: createProjectAccountRowReaderV1({ mode: 'plain' }),
        isCurrent,
        readArtifact: async () => null,
        [requesterActionContext]: {
            authorization: baseAuthorization,
            credentials: { token: requesterToken, encryption: null },
            savedSecretOperationContext: undefined,
            serverHttpBaseUrl: target.applicationUrl,
            isCurrent,
            resolveEncryption: async () => ({ mode: 'plain' as const }),
        },
    };
    const authorization = {
        ...baseAuthorization,
        requesterAccountProjection,
    } satisfies ExternalActionExecutionAuthorizationV1;

    const pairingApprovals: unknown[] = [];
    const authPosts: Array<Readonly<{ ceiling: string | undefined; authorization: string | undefined }>> = [];
    await writeFile(join(root, 'happier'), '#!/bin/sh\nexit 0\n');
    vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', root);
    vi.spyOn(configuration, 'isDaemonProcess', 'get').mockReturnValue(true);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({
        features: {},
        capabilities: {
            serverIdentity: { serverIdentityId: homeId },
            guestCli: { source: 'home-payload', line: '0.3', channel: 'stable' },
        },
        homeConnectionDescriptor: target.descriptor,
    }));
    vi.spyOn(axios, 'get').mockImplementation(async url => ({
        status: 200,
        data: String(url).endsWith('/v1/account/encryption/currentness')
            ? createAccountEncryptionCurrentnessFixture({ mode: 'plain', version: 1, contentKeyFingerprint: null })
            : { mode: 'plain', updatedAt: 1 },
    }));
    vi.spyOn(axios, 'post').mockImplementation(async (url, _body, axiosOptions) => {
        expect(url).toBe(`${target.applicationUrl}/v1/auth/response`);
        const ceiling = axiosOptions?.headers?.[AUTHORITY_CEILING_HEADER_V1];
        const authHeader = axiosOptions?.headers?.Authorization;
        authPosts.push({
            ceiling: typeof ceiling === 'string' ? ceiling : undefined,
            authorization: typeof authHeader === 'string' ? authHeader : undefined,
        });
        if (ceiling === 'account_automation') {
            throw { response: { status: 403, data: { error: 'present_user_required' } } };
        }
        authenticated = true;
        return { status: 200, data: {} };
    });

    const unexpectedClientOperation = async (): Promise<never> => {
        throw new Error('Unexpected controller operation');
    };
    const createClient = (onReportPost?: (path: string) => unknown): ManagedMachineControllerClient => ({
        assertConnection() {},
        setHomeOperationRetry() {},
        correlation: row => ({
            homeId: baseMachine.homeId,
            managedId: row.id,
            requestId: 'acquire-request-1',
            expectedIntentRevision: row.intentRevision,
            controller: baseMachine.controller!,
        }),
        projectEnrollmentCorrelation: (row: typeof baseMachine) => ({
            homeId: row.homeId,
            managedId: row.id,
            requestId: 'acquire-request-1',
            expectedIntentRevision: row.intentRevision,
            controller: row.controller!,
        }),
        row: async () => readMachine(),
        post: async (path, body, schema) => {
            if (path === '/v1/machines/managed/controller/enrollment-context') {
                if (isRecord(body) && body.pairingApproval) {
                    pairingApprovals.push(body); authenticated = true;
                    return schema.parse({ success: true });
                }
                return schema.parse({ kind: 'full' });
            }
            if (onReportPost) return schema.parse(onReportPost(path));
            throw new Error(`Unexpected controller post: ${path}`);
        },
        readCurrent: unexpectedClientOperation,
        isCurrent: unexpectedClientOperation,
        isOriginCurrent: unexpectedClientOperation,
        reportBoundSessionSetup: unexpectedClientOperation,
        reportScheduledCreationRefusal: unexpectedClientOperation,
        submit: unexpectedClientOperation,
        submitIntent: unexpectedClientOperation,
        preparePendingAcquireBoundReport: unexpectedClientOperation,
        reportIssuedAcquireFact: unexpectedClientOperation,
        reportIssuedRebuildBound: unexpectedClientOperation,
    });

    const createInput = () => ({
        credentials: { token: custodianToken, encryption: null },
        token: custodianToken,
        homeId,
        serverUrl: target.applicationUrl,
        homeTarget: target,
        controller,
        managedProviderOperationAuthority: createEnrollmentJourneyProviderAuthority(root),
        runtimeRegistry: native.runtimeRegistry,
        isPluginOccurrenceCurrent: () => true,
    }) as Parameters<typeof reconcileManagedMachine>[0]['input'];

    return {
        root,
        terminalKeys, pairingRequest, pairingApprovals,
        homeId,
        custodianAccountId,
        requesterAccountId,
        custodianToken,
        requesterToken,
        target,
        provider,
        resource,
        controller,
        baseMachine,
        enrolledMachineId,
        authorization,
        actionCaller,
        authPosts,
        readMachine,
        execGuestCommand,
        setAuthenticated(value: boolean) {
            authenticated = value;
        },
        isAuthenticated: () => authenticated,
        createClient,
        createInput,
        async dispose() {
            native.retire();
            await rm(root, { recursive: true, force: true });
        },
    };
}

function autoApprovePromptUpdate(onPrompt: () => void = () => {}): NonNullable<ActionExecutorContext['operationOwnerUpdate']> {
    return {
        update(patch) {
            const ref = patch.domainRef;
            if (ref?.kind === 'managedMachine' && ref.bootstrapTask?.prompt?.kind === 'auth.approveRemoteProvisioning') {
                onPrompt();
                const promptTaskId = ref.bootstrapTask.id;
                queueMicrotask(() => {
                    void getLiveSystemTasksRunnerAdapter().respond({
                        taskId: promptTaskId,
                        answer: { approved: true },
                    });
                });
            }
        },
    };
}

describe('managed pairing approval admission', () => {
    afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
    it.each([MANAGED_ACQUIRE_ACTION_ID_V1, MANAGED_REBUILD_ACTION_ID_V1] as const)
    ('submits v3 pairing through the admitted controller for %s without a prompt answer', async actionId => {
        const h = await createReconcileAuthorityHarness({ actionId });
        let pairingPrompts = 0;
        try {
            await expect(reconcileManagedMachine({ input: h.createInput(), options: {
                requestId: 'acquire-request-1', context: { surface: 'agent', authority: 'account_automation',
                    externalActionExecutionAuthorization: h.authorization,
                    operationAcceptance: { operationId: 'op-managed-pairing', actionId, accept() {} },
                    operationOwnerUpdate: autoApprovePromptUpdate(() => { pairingPrompts++; }),
                } }, client: h.createClient(), machine: h.baseMachine, action: actionId,
            })).resolves.toBeNull();
            expect(pairingPrompts).toBe(0);
            expect(h.authPosts).toEqual([]);
            expect(h.pairingApprovals).toHaveLength(1);
            const posted = h.pairingApprovals[0];
            expect(posted).toMatchObject({ controller: h.controller, homeId: h.homeId,
                managedId: h.baseMachine.id, requestId: 'acquire-request-1', pairingApproval: {
                    publicKey: h.pairingRequest.publicKey, machineId: 'guest-machine-exact',
                    installationId: 'guest-installation-exact', responseKind: 'tokenOnly', response: expect.any(String),
                } });
            if (!isRecord(posted) || !isRecord(posted.pairingApproval) || typeof posted.pairingApproval.response !== 'string') throw new Error('Missing sealed response');
            expect(openTerminalProvisioningV3Response({ payload: new Uint8Array(Buffer.from(posted.pairingApproval.response, 'base64')),
                recipientSecretKey: h.terminalKeys.secretKey, terminalEphemeralPublicKey: h.terminalKeys.publicKey,
                pairingSecret: new Uint8Array(Buffer.from(h.pairingRequest.pairing.secretB64Url, 'base64url')),
                createdAtMs: h.pairingRequest.pairing.createdAtMs, expiresAtMs: h.pairingRequest.pairing.expiresAtMs, nowMs: Date.now(),
            })).toEqual({ type: 'tokenOnly' });
        } finally { await h.dispose(); }
    });
    it('keeps present_user direct approval on auth response', async () => {
        const h = await createReconcileAuthorityHarness();
        try {
            const { approveTerminalAuthRequest } = await import('@/auth/terminalAuthApproval');
            await approveTerminalAuthRequest({
                publicKey: h.pairingRequest.publicKey, pairing: h.pairingRequest.pairing, supportsTokenOnly: h.pairingRequest.supportsTokenOnly,
                target: h.target,
                accountCredentials: { token: h.requesterToken, encryption: null }, invocationAuthority: 'present_user' });
            expect(h.authPosts).toHaveLength(1);
            expect(h.pairingApprovals).toEqual([]);
        } finally { await h.dispose(); }
    });
    it('omits undefined machineId and installationId so canonical JSON signing succeeds for fresh guests', async () => {
        const h = await createReconcileAuthorityHarness({ omitPairingIdentity: true });
        try {
            await expect(reconcileManagedMachine({ input: h.createInput(), options: {
                requestId: 'acquire-request-fresh-1', context: { surface: 'agent', authority: 'account_automation',
                    externalActionExecutionAuthorization: h.authorization,
                    operationAcceptance: { operationId: 'op-managed-pairing-fresh', actionId: MANAGED_ACQUIRE_ACTION_ID_V1, accept() {} },
                    operationOwnerUpdate: autoApprovePromptUpdate(),
                } }, client: h.createClient(), machine: h.baseMachine, action: MANAGED_ACQUIRE_ACTION_ID_V1,
            })).resolves.toBeNull();
            expect(h.pairingApprovals).toHaveLength(1);
            const posted = h.pairingApprovals[0];
            expect(() => createCanonicalJsonSigningInput(posted)).not.toThrow();
            if (!isRecord(posted) || !isRecord(posted.pairingApproval)) throw new Error('Missing pairingApproval');
            expect('machineId' in posted.pairingApproval).toBe(false);
            expect('installationId' in posted.pairingApproval).toBe(false);
        } finally { await h.dispose(); }
    });
});
