import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MachineOperationProtocolCapabilitiesV1Schema } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createSignedDiscussionHttpFixture } from '@/app/api/routes/actions/discussionExecutionAuthorization.testkit';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { verifyExternalActionMachineRpcExecution } from './externalActionExecutionAuthorization';

describe('workspace.sync.conflict.resolve external-action authorization and RPC verification', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-ws-conflict-resolve-auth-',
            initAuth: true,
            initEncrypt: true,
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: '',
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            },
        });
    }, 120_000);
    afterAll(async () => {
        await harness?.close();
    });

    it('authorizes POST /v1/account/action-executions/authorize and verifies DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE only for its exact controller machine and action', async () => {
        const f = await createSignedDiscussionHttpFixture();
        try {
            const otherKeys = installationKeyPairFixture();
            const otherMachine = await db.machine.create({
                data: {
                    id: randomUUID(),
                    accountId: f.account.id,
                    metadata: f.machine.metadata,
                    dataEncryptionKey: f.machine.dataEncryptionKey,
                    metadataVersion: 1,
                    installationId: randomUUID(),
                    installationMlDsa65PublicKey: new Uint8Array(otherKeys.publicKey),
                },
            });
            for (const machineId of [f.machine.id, otherMachine.id]) {
                await db.machine.update({
                    where: { id: machineId },
                    data: {
                        active: true,
                        lastActiveAt: new Date(),
                        operationProtocolCapabilitiesRevision: 1,
                        operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({
                            requesterExecutionIsolation: { protocolVersions: [1] },
                            externalActionExecutionAuthorization: { protocolVersions: [1] },
                        }),
                    },
                });
            }

            const conflictInput = {
                controllerMachineId: f.machine.id,
                hubWorkspaceRefId: 'ws-alpha',
                path: 'notes.txt',
                source: {
                    workspaceRefId: 'ws-alpha',
                    expected: { kind: 'file' as const, digest: 'a'.repeat(64), executable: false, size: 12 },
                },
                targets: [{
                    workspaceRefId: 'ws-beta',
                    expected: { kind: 'file' as const, digest: 'b'.repeat(64), executable: false, size: 14 },
                }],
                relationshipIds: ['rel-1'],
                strategy: 'use_source' as const,
            };

            const authorization = await f.mint('workspace.sync.conflict.resolve', conflictInput, true);
            expect(authorization.binding).toMatchObject({
                accountId: f.account.id,
                machineId: f.machine.id,
                actionId: 'workspace.sync.conflict.resolve',
                target: { kind: 'machine', machineId: f.machine.id },
            });

            const signExecution = (input: Readonly<{
                auth: typeof authorization;
                effectActionId: string;
                method: string;
                installationId: string;
                privateKey: Uint8Array;
            }>) => {
                const requestId = randomUUID();
                const params = { actionReceiptId: 'receipt-1', actionInput: conflictInput };
                const signed = {
                    authorizationToken: input.auth.token,
                    effectActionId: input.effectActionId,
                    target: input.auth.binding.target,
                    installationId: input.installationId,
                    method: input.method,
                    requestId,
                    params,
                };
                return {
                    request: { method: input.method, requestId, params },
                    execution: {
                        v: 1 as const,
                        authorization: input.auth,
                        effectActionId: input.effectActionId,
                        target: input.auth.binding.target,
                        installationId: input.installationId,
                        machineSignature: signExternalActionMachineRpcRequestV1({ ...signed, privateKey: input.privateKey }),
                    },
                };
            };

            // 1. Positive match: exact controllerMachineId + DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE succeeds.
            const valid = signExecution({
                auth: authorization,
                effectActionId: 'workspace.sync.conflict.resolve',
                method: `${f.machine.id}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE}`,
                installationId: f.machine.installationId!,
                privateKey: f.keyPair.secretKey,
            });
            const validRefusals: string[] = [];
            const verified = await verifyExternalActionMachineRpcExecution(valid.execution, {
                ...valid.request,
                onRefusal: phase => { validRefusals.push(phase); },
            });
            expect(verified, JSON.stringify(validRefusals)).toMatchObject({
                binding: {
                    machineId: f.machine.id,
                    actionId: 'workspace.sync.conflict.resolve',
                },
                principal: { accountId: f.account.id },
            });

            // 2. Negative: targeting a different machineId MUST fail closed with effect_family.
            const wrongMachine = signExecution({
                auth: authorization,
                effectActionId: 'workspace.sync.conflict.resolve',
                method: `${otherMachine.id}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE}`,
                installationId: f.machine.installationId!,
                privateKey: f.keyPair.secretKey,
            });
            const wrongMachineRefusals: string[] = [];
            expect(await verifyExternalActionMachineRpcExecution(wrongMachine.execution, {
                ...wrongMachine.request,
                onRefusal: phase => { wrongMachineRefusals.push(phase); },
            })).toBeNull();
            expect(wrongMachineRefusals).toContain('effect_family');

            // 3. Negative: reusing an authorization minted for another action (workspace.sync.relationship.flush) MUST fail closed.
            const flushAuth = await f.mint('workspace.sync.relationship.flush', {
                controllerMachineId: f.machine.id,
                relationshipId: 'rel-1',
            }, true);
            const wrongActionAuth = signExecution({
                auth: flushAuth,
                effectActionId: 'workspace.sync.conflict.resolve',
                method: `${f.machine.id}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE}`,
                installationId: f.machine.installationId!,
                privateKey: f.keyPair.secretKey,
            });
            const wrongActionRefusals: string[] = [];
            expect(await verifyExternalActionMachineRpcExecution(wrongActionAuth.execution, {
                ...wrongActionAuth.request,
                onRefusal: phase => { wrongActionRefusals.push(phase); },
            })).toBeNull();
            expect(wrongActionRefusals).toContain('effect_family');

            // 4. Negative: reusing workspace.sync.conflict.resolve authorization to call a different RPC method MUST fail closed.
            const wrongMethod = signExecution({
                auth: authorization,
                effectActionId: 'workspace.sync.conflict.resolve',
                method: `${f.machine.id}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATE}`,
                installationId: f.machine.installationId!,
                privateKey: f.keyPair.secretKey,
            });
            const wrongMethodRefusals: string[] = [];
            expect(await verifyExternalActionMachineRpcExecution(wrongMethod.execution, {
                ...wrongMethod.request,
                onRefusal: phase => { wrongMethodRefusals.push(phase); },
            })).toBeNull();
            expect(wrongMethodRefusals).toContain('effect_family');

            // 5. Negative: mismatched installationId MUST fail closed with machine_identity.
            const wrongInstallation = signExecution({
                auth: authorization,
                effectActionId: 'workspace.sync.conflict.resolve',
                method: `${f.machine.id}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE}`,
                installationId: otherMachine.installationId!,
                privateKey: otherKeys.secretKey,
            });
            const wrongInstallationRefusals: string[] = [];
            expect(await verifyExternalActionMachineRpcExecution(wrongInstallation.execution, {
                ...wrongInstallation.request,
                onRefusal: phase => { wrongInstallationRefusals.push(phase); },
            })).toBeNull();
            expect(wrongInstallationRefusals).toContain('machine_identity');
        } finally {
            await f.app.close();
        }
    });
});
