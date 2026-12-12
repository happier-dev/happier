import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { PresentUserApprovalRequiredError } from '@happier-dev/cli-common/homeEnrollment';
import { DoctorSnapshotDaemonStatusSchema } from '@happier-dev/protocol/diagnostics/doctorSnapshot';
import { AuthStatusEnvelopeSchema, SessionControlEnvelopeErrorSchema } from '@happier-dev/protocol/sessions/control/contract';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { createProjectAccountRowReaderV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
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
    pairingApprovalRefusal?: 'present_user_required';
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
    const publicKey = Buffer.alloc(32, 7).toString('base64');
    const enrolledMachineId = 'enrolled-guest-1';
    const pairingRequest = {
        kind: 'remote_home_enrollment_pairing_request',
        protocolVersion: 1,
        publicKey,
        machineId: enrolledMachineId,
        installationId: 'guest-installation-1',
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
            actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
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

    const authPosts: Array<Readonly<{ ceiling: string | undefined; authorization: string | undefined }>> = [];
    const pairingApprovals: unknown[] = [];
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
        correlation: (row: typeof baseMachine) => ({
            homeId: row.homeId,
            managedId: row.id,
            requestId: 'acquire-request-1',
            expectedIntentRevision: row.intentRevision,
            controller: row.controller!,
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
                expect(body).toMatchObject({
                    homeId,
                    managedId: baseMachine.id,
                    requestId: 'acquire-request-1',
                    expectedIntentRevision: baseMachine.intentRevision,
                    controller,
                });
                if (isRecord(body) && 'pairingApproval' in body) {
                    expect(requesterAccountId).toBe(custodianAccountId);
                    expect(body).not.toHaveProperty('restrictedEnrollment');
                    expect(body.pairingApproval).toEqual({
                        publicKey,
                        machineId: enrolledMachineId,
                        installationId: pairingRequest.installationId,
                        response: expect.any(String),
                        responseKind: 'tokenOnly',
                    });
                    pairingApprovals.push(body.pairingApproval);
                    // Controller admission owns authority; model its refusal at this transport boundary.
                    if (options.pairingApprovalRefusal) {
                        throw { response: { status: 403, data: { error: options.pairingApprovalRefusal } } };
                    }
                    authenticated = true;
                    return schema.parse({ success: true });
                }
                expect(body).toHaveProperty('restrictedEnrollment', { kind: 'prepare' });
                return schema.parse({ kind: 'full' });
            }
            if (onReportPost) return schema.parse(onReportPost(path));
            throw new Error(`Unexpected controller post: ${path}`);
        },
        readCurrent: unexpectedClientOperation,
        isCurrent: unexpectedClientOperation,
        isOriginCurrent: unexpectedClientOperation,
        reportBoundSessionSetup: unexpectedClientOperation,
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
        pairingApprovals,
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

function autoApprovePromptUpdate(): NonNullable<ActionExecutorContext['operationOwnerUpdate']> {
    return {
        update(patch) {
            const ref = patch.domainRef;
            if (ref?.kind === 'managedMachine' && ref.bootstrapTask?.prompt?.kind === 'auth.approveRemoteProvisioning') {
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

async function expectPresentUserApprovalFailure(run: Promise<unknown>): Promise<void> {
    const error = await run.then(() => null, caught => caught);
    expect(error).toMatchObject({ code: 'system_task_failed' });
    expect((error as Error).message).toBe(new PresentUserApprovalRequiredError().message);
}

describe('reconcileManagedMachine same-Account invocationAuthority threading', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it.each(['present_user', 'account_automation'] as const)(
        'handles controller pairing approval for host-stamped %s authority',
        async authority => {
            const harness = await createReconcileAuthorityHarness({
                ...(authority === 'account_automation' ? { pairingApprovalRefusal: 'present_user_required' } : {}),
            });
            try {
                const run = reconcileManagedMachine({
                    input: harness.createInput(),
                    options: {
                        requestId: 'acquire-request-1',
                        context: {
                            surface: authority === 'present_user' ? 'ui' : 'agent',
                            authority,
                            externalActionExecutionAuthorization: harness.authorization,
                            operationAcceptance: {
                                operationId: 'op-same-account-1',
                                actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
                                accept() {},
                            },
                            operationOwnerUpdate: autoApprovePromptUpdate(),
                        },
                    },
                    client: harness.createClient(),
                    machine: harness.baseMachine,
                    action: MANAGED_ACQUIRE_ACTION_ID_V1,
                });

                if (authority === 'present_user') {
                    await expect(run).resolves.toBeNull();
                    expect(harness.isAuthenticated()).toBe(true);
                } else {
                    await expectPresentUserApprovalFailure(run);
                    expect(harness.isAuthenticated()).toBe(false);
                }
                expect(harness.pairingApprovals).toHaveLength(1);
                expect(harness.authPosts).toEqual([]);
            } finally {
                await harness.dispose();
            }
        },
    );

    it('fails closed on controller present-user refusal when context omits authority', async () => {
        const harness = await createReconcileAuthorityHarness({ pairingApprovalRefusal: 'present_user_required' });
        try {
            const run = reconcileManagedMachine({
                input: harness.createInput(),
                options: {
                    requestId: 'acquire-request-1',
                    context: {
                        surface: 'ui',
                        externalActionExecutionAuthorization: harness.authorization,
                        operationAcceptance: {
                            operationId: 'op-missing-authority-1',
                            actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
                            accept() {},
                        },
                        operationOwnerUpdate: autoApprovePromptUpdate(),
                    },
                },
                client: harness.createClient(),
                machine: harness.baseMachine,
                action: MANAGED_ACQUIRE_ACTION_ID_V1,
            });

            await expectPresentUserApprovalFailure(run);
            expect(harness.pairingApprovals).toHaveLength(1);
            expect(harness.authPosts).toEqual([]);
            expect(harness.isAuthenticated()).toBe(false);
        } finally {
            await harness.dispose();
        }
    });

    it('fails closed when context is completely omitted on reconcileManagedMachine and when invocationAuthority is omitted on runManagedMachineEnrollment', async () => {
        const harness = await createReconcileAuthorityHarness();
        try {
            await expect(reconcileManagedMachine({
                input: harness.createInput(),
                options: { requestId: 'acquire-request-1' },
                client: harness.createClient(),
                machine: harness.baseMachine,
                action: MANAGED_ACQUIRE_ACTION_ID_V1,
            })).rejects.toMatchObject({ code: 'admission_unavailable' });
            expect(harness.authPosts).toEqual([]);
            expect(harness.pairingApprovals).toEqual([]);

            const correlation = {
                homeId: harness.homeId,
                managedId: harness.baseMachine.id,
                requestId: 'acquire-request-1',
                expectedIntentRevision: harness.baseMachine.intentRevision,
                controller: harness.controller,
                resource: harness.resource,
            };
            let enrollmentTaskId: string | undefined;
            await expectPresentUserApprovalFailure(runManagedMachineEnrollment({
                correlation,
                homeCorrelation: {
                    homeId: harness.homeId,
                    managedId: harness.baseMachine.id,
                    requestId: 'acquire-request-1',
                    expectedIntentRevision: harness.baseMachine.intentRevision,
                    controller: harness.controller,
                },
                target: harness.target,
                carrier: {
                    kind: 'native',
                    transport: { contributionRef: harness.provider, schemaVersion: 1 },
                },
                accountCredentials: { token: harness.requesterToken, encryption: null },
                onTask: task => { enrollmentTaskId = task.taskId; },
                onPrompt: prompt => {
                    if (prompt?.kind === 'auth.approveRemoteProvisioning' && enrollmentTaskId) {
                        const taskId = enrollmentTaskId;
                        queueMicrotask(() => {
                            void getLiveSystemTasksRunnerAdapter().respond({
                                taskId,
                                answer: { approved: true },
                            });
                        });
                    }
                },
            }, {
                readCurrentManagedRow: async () => harness.readMachine(),
                native: {
                    exec: async request => ({
                        status: 0,
                        stdout: harness.execGuestCommand(request.command),
                        stderr: '',
                    }),
                    putFile: async () => {},
                },
            }));
            expect(harness.authPosts.map(post => post.ceiling)).toEqual(['account_automation']);
            expect(harness.pairingApprovals).toEqual([]);
            expect(harness.isAuthenticated()).toBe(false);
        } finally {
            await harness.dispose();
        }
    });

    it('fails closed on controller present-user refusal for an Agent Session requester', async () => {
        const harness = await createReconcileAuthorityHarness({
            sessionCaller: { sessionId: 'agent-session-1' },
            pairingApprovalRefusal: 'present_user_required',
        });
        try {
            const run = reconcileManagedMachine({
                input: harness.createInput(),
                options: {
                    requestId: 'acquire-request-1',
                    context: {
                        surface: 'agent',
                        authority: 'account_automation',
                        actionCaller: harness.actionCaller,
                        externalActionExecutionAuthorization: harness.authorization,
                        operationAcceptance: {
                            operationId: 'op-agent-session-1',
                            actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
                            accept() {},
                        },
                        operationOwnerUpdate: autoApprovePromptUpdate(),
                    },
                },
                client: harness.createClient(),
                machine: harness.baseMachine,
                action: MANAGED_ACQUIRE_ACTION_ID_V1,
            });

            await expectPresentUserApprovalFailure(run);
            expect(harness.pairingApprovals).toHaveLength(1);
            expect(harness.authPosts).toEqual([]);
            expect(harness.isAuthenticated()).toBe(false);
        } finally {
            await harness.dispose();
        }
    });

    it('routes requester differing from installed custodian Account through requester pairing delivery and never approves with custodian token', async () => {
        const harness = await createReconcileAuthorityHarness({
            custodianAccountId: 'custodian-account-1',
            requesterAccountId: 'requester-account-2',
            enrollmentAccountId: 'requester-account-2',
        });
        const operationId = 'op-separate-requester-1';
        let deliveredPairing: unknown;
        try {
            const run = reconcileManagedMachine({
                input: harness.createInput(),
                options: {
                    requestId: 'acquire-request-1',
                    context: {
                        surface: 'ui',
                        authority: 'present_user',
                        externalActionExecutionAuthorization: harness.authorization,
                        operationAcceptance: {
                            operationId,
                            actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
                            accept() {},
                        },
                        operationOwnerUpdate: {
                            update(patch) {
                                const ref = patch.domainRef;
                                if (ref?.kind !== 'managedMachine' || ref.bootstrapTask?.prompt?.kind !== 'auth.approveRemoteProvisioning') return;
                                const promptTaskId = ref.bootstrapTask.id;
                                const basePurpose = {
                                    homeId: harness.homeId,
                                    managedId: harness.baseMachine.id,
                                    requestId: 'acquire-request-1',
                                    expectedIntentRevision: harness.baseMachine.intentRevision,
                                    controller: harness.controller,
                                    operationId,
                                    taskId: promptTaskId,
                                    expectedPromptKind: 'auth.approveRemoteProvisioning',
                                };
                                queueMicrotask(() => {
                                    void (async () => {
                                        deliveredPairing = await getLiveSystemTasksRunnerAdapter().respond({
                                            taskId: promptTaskId,
                                            answer: undefined,
                                            delivery: {
                                                request: { kind: 'terminalPairing' },
                                                authorization: {
                                                    kind: 'machine.managedInstallation.serverOrigin',
                                                    actorAccountId: 'requester-account-2',
                                                    custodianAccountId: 'custodian-account-1',
                                                    purpose: { ...basePurpose, phase: 'delivery' },
                                                },
                                            },
                                        });
                                        // The requester's own device approves pairing directly; custodian never calls /v1/auth/response.
                                        harness.setAuthenticated(true);
                                        await getLiveSystemTasksRunnerAdapter().respond({
                                            taskId: promptTaskId,
                                            answer: { approved: true },
                                            responseAuthorization: {
                                                kind: 'machine.managedInstallation.serverOrigin',
                                                actorAccountId: 'requester-account-2',
                                                custodianAccountId: 'custodian-account-1',
                                                purpose: { ...basePurpose, phase: 'answer' },
                                            },
                                        });
                                    })();
                                });
                            },
                        },
                    },
                },
                client: harness.createClient(path => {
                    if (path === '/v1/machines/managed/controller/report') return { observed: true };
                    throw new Error(`Unexpected controller post: ${path}`);
                }),
                machine: harness.baseMachine,
                action: MANAGED_ACQUIRE_ACTION_ID_V1,
            });

            await expect(run).resolves.toBeNull();
            expect(deliveredPairing).toMatchObject({
                homeServerIdentityId: harness.homeId,
                pairingRequirement: 'v3',
                enrollmentAccountId: 'requester-account-2',
            });
            expect(harness.authPosts).toEqual([]);
            expect(harness.pairingApprovals).toEqual([]);
        } finally {
            await harness.dispose();
        }
    });

    it('refuses custodian fallback when requester differs from installed Account and pairing delivery has no operationId', async () => {
        const harness = await createReconcileAuthorityHarness({
            custodianAccountId: 'custodian-account-1',
            requesterAccountId: 'requester-account-2',
            enrollmentAccountId: 'requester-account-2',
        });
        try {
            const run = reconcileManagedMachine({
                input: harness.createInput(),
                options: {
                    requestId: 'acquire-request-1',
                    context: {
                        surface: 'ui',
                        authority: 'present_user',
                        externalActionExecutionAuthorization: harness.authorization,
                        operationOwnerUpdate: autoApprovePromptUpdate(),
                    },
                },
                client: harness.createClient(),
                machine: harness.baseMachine,
                action: MANAGED_ACQUIRE_ACTION_ID_V1,
            });

            await expect(run).rejects.toMatchObject({ code: 'admission_unavailable' });
            expect(harness.authPosts).toEqual([]);
            expect(harness.pairingApprovals).toEqual([]);
            expect(harness.isAuthenticated()).toBe(false);
        } finally {
            await harness.dispose();
        }
    });

    it('refuses cross-person approval and enrollment from an unauthorized foreign Account', async () => {
        const harness = await createReconcileAuthorityHarness({
            custodianAccountId: 'custodian-account-1',
            requesterAccountId: 'requester-account-2',
            enrollmentAccountId: 'requester-account-2',
        });
        const operationId = 'op-cross-person-1';
        const refusals: string[] = [];
        try {
            const run = reconcileManagedMachine({
                input: harness.createInput(),
                options: {
                    requestId: 'acquire-request-1',
                    context: {
                        surface: 'ui',
                        authority: 'present_user',
                        externalActionExecutionAuthorization: harness.authorization,
                        operationAcceptance: {
                            operationId,
                            actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
                            accept() {},
                        },
                        operationOwnerUpdate: {
                            update(patch) {
                                const ref = patch.domainRef;
                                if (ref?.kind !== 'managedMachine' || ref.bootstrapTask?.prompt?.kind !== 'auth.approveRemoteProvisioning') return;
                                const promptTaskId = ref.bootstrapTask.id;
                                queueMicrotask(() => {
                                    void (async () => {
                                        // 1. Foreign Account attempting pairing delivery for another operation/machine is refused.
                                        await getLiveSystemTasksRunnerAdapter().respond({
                                            taskId: promptTaskId,
                                            answer: undefined,
                                            delivery: {
                                                request: { kind: 'terminalPairing' },
                                                authorization: {
                                                    kind: 'machine.managedInstallation.serverOrigin',
                                                    actorAccountId: 'foreign-account-9',
                                                    custodianAccountId: 'custodian-account-1',
                                                    purpose: {
                                                        homeId: harness.homeId,
                                                        managedId: 'other-managed-machine',
                                                        requestId: 'acquire-request-1',
                                                        expectedIntentRevision: harness.baseMachine.intentRevision,
                                                        controller: harness.controller,
                                                        operationId: 'foreign-operation',
                                                        taskId: promptTaskId,
                                                        expectedPromptKind: 'auth.approveRemoteProvisioning',
                                                        phase: 'delivery',
                                                    },
                                                },
                                            },
                                        }).catch(error => {
                                            refusals.push(`delivery:${(error as { code?: string }).code ?? 'unknown'}`);
                                        });
                                        // 2. Foreign Account attempting to approve without valid server-origin authorization is refused.
                                        await getLiveSystemTasksRunnerAdapter().respond({
                                            taskId: promptTaskId,
                                            answer: { approved: true },
                                        }).catch(error => {
                                            refusals.push(`answer:${(error as { code?: string }).code ?? 'unknown'}`);
                                        });
                                        // Cancel the task after proving both cross-person attempts were refused.
                                        await getLiveSystemTasksRunnerAdapter().cancel({ taskId: promptTaskId });
                                    })();
                                });
                            },
                        },
                    },
                },
                client: harness.createClient(path => {
                    if (path === '/v1/machines/managed/controller/report') return { ok: true };
                    throw new Error(`Unexpected controller post: ${path}`);
                }),
                machine: harness.baseMachine,
                action: MANAGED_ACQUIRE_ACTION_ID_V1,
            });

            await expect(run).rejects.toMatchObject({ code: 'cancelled' });
            expect(refusals).toEqual(['delivery:permission_denied', 'answer:permission_denied']);
            expect(harness.authPosts).toEqual([]);
            expect(harness.pairingApprovals).toEqual([]);
            expect(harness.isAuthenticated()).toBe(false);
        } finally {
            await harness.dispose();
        }
    });
});
