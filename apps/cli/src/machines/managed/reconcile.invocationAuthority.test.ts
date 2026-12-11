import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { DoctorSnapshotDaemonStatusSchema } from '@happier-dev/protocol/diagnostics/doctorSnapshot';
import { AuthStatusEnvelopeSchema, SessionControlEnvelopeErrorSchema } from '@happier-dev/protocol/sessions/control/contract';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedResourceV1Schema } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { getLiveSystemTasksRunnerAdapter } from '@/capabilities/systemTasks/liveSystemTasksRunner';
import { requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { fixture as managedFixture } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { configuration } from '@/configuration';
import { createManagedMachineControllerClient, type ManagedMachineAcquisitionDriverInput } from './acquire';
import { createEnrollmentJourneyProviderAuthority } from './enrollmentJourney.testkit';
import { reconcileManagedMachine } from './reconcile';

describe('reconcileManagedMachine same-Account invocationAuthority threading', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it.each(['present_user', 'account_automation'] as const)(
        'threads host-stamped %s authority into same-Account managed guest pairing approval',
        async authority => {
            const root = await mkdtemp(join(tmpdir(), 'happier-reconcile-authority-'));
            const homeId = `srv_${'a'.repeat(32)}`;
            const accountId = 'same-account-1';
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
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
            const pairingRequest = {
                kind: 'remote_home_enrollment_pairing_request',
                protocolVersion: 1,
                publicKey,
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
                    let stdout = '';
                    if (command.includes('command -v loginctl')) stdout = 'linger_not_applicable\n';
                    else if (command.includes('uname -s')) stdout = `Linux\nx86_64\n${root}\n`;
                    else if (command.includes('managed_guest_cli_absent')) stdout = 'managed_guest_cli_absent\n';
                    else if (command.includes('mktemp')) stdout = '/tmp/happier-reconcile-transfer\n';
                    else if (command.includes('version_path')) stdout = 'current=\nprevious=\n';
                    else if (/\bauth\b/u.test(command) && /\brequest\b/u.test(command)) stdout = `${JSON.stringify(pairingRequest)}\n`;
                    else if (/\bauth\b/u.test(command) && /\bwait\b/u.test(command)) {
                        stdout = `${JSON.stringify({
                            kind: 'remote_home_enrollment_result',
                            protocolVersion: 1,
                            success: authenticated,
                            homeServerIdentityId: homeId,
                            machineId: enrolledMachineId,
                            encryptionType: 'tokenOnly',
                            pairingAuthentication: 'v3',
                            remoteProfileId: 'managed-home',
                        })}\n`;
                    } else if (/\bauth\b/u.test(command) && /\bstatus\b/u.test(command)) {
                        const reply = authenticated
                            ? AuthStatusEnvelopeSchema.parse({
                                v: 1,
                                ok: true,
                                kind: 'auth_status',
                                data: {
                                    serverId: 'managed-home',
                                    authenticated: true,
                                    accountId,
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
                        stdout = `${JSON.stringify(reply)}\n`;
                    } else if ((/\bdaemon\b/u.test(command) && /\bstart\b/u.test(command)) || /\bservice\b/u.test(command)) {
                        running = true;
                        stdout = `${JSON.stringify({ ok: true })}\n`;
                    } else if (/\bdaemon\b/u.test(command) && /\bstatus\b/u.test(command)) {
                        stdout = `${JSON.stringify(DoctorSnapshotDaemonStatusSchema.parse({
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
                                accountId: authenticated ? accountId : null,
                            },
                        }))}\n`;
                    } else {
                        stdout = `${JSON.stringify({ ok: true, data: {} })}\n`;
                    }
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
                custodianAccountId: accountId,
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
            const readMachine = () => authenticated
                ? { ...baseMachine, enrolledMachineId }
                : baseMachine;

            const baseAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
                v: 1,
                token: 'admitted-acquire-root',
                binding: {
                    accountId,
                    custodianAccountId: accountId,
                    authentication: { kind: 'account', tokenEpoch: 0 },
                    accountEncryptionMode: 'plain',
                    serverIdentityId: homeId,
                    machineId: controller.machineId,
                    installationId: controller.installationId,
                    actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
                    requestId: 'acquire-request-1',
                    requestEnvelopeDigest: 'a'.repeat(43),
                    target: { kind: 'machine', machineId: controller.machineId },
                },
            });
            const authorization = {
                ...baseAuthorization,
                requesterAccountProjection: {
                    accountId,
                    serverId: homeId,
                    accountEncryptionMode: 'plain' as const,
                    projectAccountRowCipher: createProjectAccountRowCipherV1({
                        mode: 'plain', material: null, randomBytes: size => new Uint8Array(size),
                    }),
                    isCurrent: async () => true,
                    readArtifact: async () => null,
                    [requesterActionContext]: {
                        authorization: baseAuthorization,
                        credentials: { token, encryption: null },
                        savedSecretOperationContext: undefined,
                        serverHttpBaseUrl: target.applicationUrl,
                        isCurrent: async () => true,
                        resolveEncryption: async () => ({ mode: 'plain' as const }),
                    },
                },
            };

            const headersSeen: Array<string | undefined> = [];
            try {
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
                vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown, options) => {
                    switch (url) {
                        case target.applicationUrl + '/v1/machines/managed/controller/current':
                            return { status: 200, data: { machine: readMachine() } };
                        case target.applicationUrl + '/v1/machines/managed/controller/enrollment-context':
                            return { status: 200, data: isRecord(body) && 'restrictedEnrollment' in body
                                ? { kind: 'full' }
                                : { machine: readMachine() } };
                        case target.applicationUrl + '/v1/machines/managed/controller/report':
                            return { status: 200, data: isRecord(body) && 'signInOccurrence' in body
                                ? { observed: true }
                                : { machine: readMachine() } };
                    }
                    expect(url).toBe(`${target.applicationUrl}/v1/auth/response`);
                    const ceiling = options?.headers?.[AUTHORITY_CEILING_HEADER_V1];
                    headersSeen.push(typeof ceiling === 'string' ? ceiling : undefined);
                    if (ceiling === 'account_automation') {
                        throw { response: { status: 403, data: { error: 'present_user_required' } } };
                    }
                    authenticated = true;
                    return { status: 200, data: {} };
                });

                const requestId = 'acquire-request-1';
                const input: ManagedMachineAcquisitionDriverInput = {
                    credentials: { token, encryption: null },
                    token,
                    homeId,
                    serverUrl: target.applicationUrl,
                    homeTarget: target,
                    controller,
                    managedProviderOperationAuthority: createEnrollmentJourneyProviderAuthority(root),
                    runtimeRegistry: native.runtimeRegistry,
                };
                const currentTaskRef: { taskId?: string } = {};
                const run = reconcileManagedMachine({
                    input,
                    options: {
                        requestId,
                        context: {
                            surface: authority === 'present_user' ? 'ui' : 'agent',
                            authority,
                            externalActionExecutionAuthorization: authorization,
                            operationAcceptance: {
                                operationId: 'op-same-account-1',
                                actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
                                accept() {},
                            },
                            operationOwnerUpdate: {
                                update(patch) {
                                    const ref = patch.domainRef;
                                    if (ref?.kind === 'managedMachine' && ref.bootstrapTask) {
                                        currentTaskRef.taskId = ref.bootstrapTask.id;
                                        if (ref.bootstrapTask.prompt?.kind === 'auth.approveRemoteProvisioning') {
                                            const promptTaskId = ref.bootstrapTask.id;
                                            queueMicrotask(() => {
                                                void getLiveSystemTasksRunnerAdapter().respond({
                                                    taskId: promptTaskId,
                                                    answer: { approved: true },
                                                });
                                            });
                                        }
                                    }
                                },
                            },
                        },
                    },
                    client: createManagedMachineControllerClient(input, { requestId }, MANAGED_ACQUIRE_ACTION_ID_V1),
                    machine: baseMachine,
                    action: MANAGED_ACQUIRE_ACTION_ID_V1,
                });

                if (authority === 'present_user') {
                    await expect(run).resolves.toBeNull();
                    expect(headersSeen).toEqual([undefined]);
                } else {
                    await expect(run).rejects.toMatchObject({ code: 'system_task_failed' });
                    expect(headersSeen).toEqual(['account_automation']);
                }
            } finally {
                native.retire();
                await rm(root, { recursive: true, force: true });
            }
        },
    );
});
