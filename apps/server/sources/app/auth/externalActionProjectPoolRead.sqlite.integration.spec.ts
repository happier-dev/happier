import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1, MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import {
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
  ExternalActionExecutionAuthorizationV1Schema,
  bindExternalActionExecutionAuthorizationHttpPathV1,
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
  type ExternalActionExecutionAuthorizationV1,
  type ExternalActionRequestEnvelopeV1,
} from '@happier-dev/protocol/actions';
import { MachineOperationProtocolCapabilitiesV1Schema } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { machinePoolActionEndpointPathV1 } from '@happier-dev/protocol/machines/pools/actionsV1';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import type { Fastify as AppFastify } from '@/app/api/types';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerMachinePoolRoutes } from '@/app/api/routes/machines/pools/registerMachinePoolRoutes';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { auth } from '@/app/auth/auth';
import type { MachineDaemonPresenceSocketServer } from '@/app/machines/machineDaemonPresence';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { plainPrivateLabel, storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';

describe('Project finite execution read-only Machine Pool lookup (SQLite)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-project-pool-read-auth-',
            initAuth: true,
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: '',
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
                HAPPIER_FEATURE_MACHINES_POOLS__ENABLED: '1',
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('admits read-only machines.pools.get under projects.compute.exec, projects.script.run, and localServices.launcher.start as requester across custodian, session-origin, and PAT hops while refusing writes, foreign pools, and projects.prepare', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const requester = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const custodian = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });

        const makeMachine = async (accountId: string, host: string) => {
            const keyPair = installationKeyPairFixture();
            const machine = await db.machine.create({
                data: {
                    id: randomUUID(),
                    accountId,
                    metadata: encodePlainMachineStoredContent({
                        host,
                        platform: 'linux',
                        happyCliVersion: 'test',
                        homeDir: `/home/${host}`,
                        happyHomeDir: `/home/${host}/.happier`,
                    }),
                    metadataVersion: 1,
                    dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
                    daemonState: null,
                    daemonStateVersion: 0,
                    active: true,
                    lastActiveAt: new Date(),
                    operationProtocolCapabilitiesRevision: 1,
                    operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({
                        requesterExecutionIsolation: { protocolVersions: [1] },
                        externalActionExecutionAuthorization: { protocolVersions: [1] },
                    }),
                    installationId: randomUUID(),
                    installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey),
                },
            });
            return { machine, keyPair };
        };

        const sourceHost = await makeMachine(requester.id, 'source-host');
        const worker = await makeMachine(custodian.id, 'shared-worker');
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: custodian.id,
            machineId: worker.machine.id,
            principal: { kind: 'account', accountId: requester.id },
            level: 'admin',
        }))).toMatchObject({ kind: 'saved' });

        const requesterPoolId = randomUUID();
        await db.machinePool.create({
            data: {
                id: requesterPoolId,
                accountId: requester.id,
                name: storedPlainPrivateLabel('Requester Workers'),
                members: {
                    create: [{ machineId: worker.machine.id, priorityTier: 0, enabled: true }],
                },
            },
        });

        const custodianPrivatePoolId = randomUUID();
        await db.machinePool.create({
            data: {
                id: custodianPrivatePoolId,
                accountId: custodian.id,
                name: storedPlainPrivateLabel('Custodian Private Workers'),
                members: {
                    create: [{ machineId: worker.machine.id, priorityTier: 0, enabled: true }],
                },
            },
        });

        const session = await db.session.create({
            data: {
                accountId: requester.id,
                tag: randomUUID(),
                encryptionMode: 'plain',
                metadata: '{}',
            },
        });
        await db.accessKey.create({
            data: {
                accountId: requester.id,
                machineId: sourceHost.machine.id,
                sessionId: session.id,
                data: 'session-origin-key',
            },
        });

        const requesterToken = await auth.createToken(requester.id, undefined, {
            signIn: { none: 'readiness' },
            kind: 'account',
            authority: 'present_user',
        });
        const restrictedPat = await auth.createApiToken({
            accountId: requester.id,
            tokenId: randomUUID(),
            label: plainPrivateLabel('Compute-only PAT'),
            grant: {
                ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: ['projects.compute.exec'] },
                targets: { sessions: [], machines: [worker.machine.id, sourceHost.machine.id] },
            },
        });

        const io: MachineDaemonPresenceSocketServer = {
            in: () => ({
                fetchSockets: async () => [{
                    data: { clientType: 'machine-scoped', userId: requester.id, machineId: worker.machine.id },
                }],
            }),
        };

        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as AppFastify;
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('resolveCurrentSessionMachine', async () => sourceHost.machine.id);
        enableAuthentication(app);
        registerExternalActionRoutes(app, {
            dispatch: async () => ({ kind: 'placement_error', code: 'target_unavailable' }),
        });
        registerMachinePoolRoutes(app, { io });
        await app.ready();

        try {
            const workspace = {
                serverId: homeId,
                machineId: sourceHost.machine.id,
                workspaceId: randomUUID(),
                rootPath: '/workspace/demo',
            };
            const poolChoice = {
                kind: 'workers' as const,
                destination: { kind: 'pool' as const, poolId: requesterPoolId, selection: 'automatic' as const },
            };
            const computeExecInput = {
                workspace,
                executable: 'yarn',
                argv: ['test'],
                cwd: workspace.rootPath,
                choice: poolChoice,
            };
            const scriptRunInput = {
                workspace,
                selection: { kind: 'named' as const, name: 'test' },
                choice: poolChoice,
            };
            const launcherStartInput = {
                machineId: worker.machine.id,
                targetId: 'service-web',
                workspace,
                choice: poolChoice,
            };
            const prepareInput = { workspace, phase: 'setup' as const };

            const mint = async (
                actionId: 'projects.compute.exec' | 'projects.script.run' | 'localServices.launcher.start' | 'projects.prepare',
                input: ExternalActionRequestEnvelopeV1['input'],
                options?: Readonly<{ bearer?: string; withSessionOrigin?: boolean }>,
            ): Promise<ExternalActionExecutionAuthorizationV1> => {
                const requestId = randomUUID();
                const envelope: ExternalActionRequestEnvelopeV1 = {
                    v: 1,
                    requestId,
                    target: { kind: 'machine', machineId: worker.machine.id },
                    input,
                };
                const origin = options?.withSessionOrigin
                    ? SessionActionRpcOriginV1Schema.parse({
                        v: 1,
                        caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
                        sourceTurnId: 'turn-pool-read',
                        callerPermissionMode: 'default',
                        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
                        requestId,
                    })
                    : undefined;
                const source = { machineId: sourceHost.machine.id, installationId: sourceHost.machine.installationId! };
                const installationProof = origin
                    ? signMachineInstallationProof({
                        privateKey: sourceHost.keyPair.secretKey,
                        payload: {
                            version: 1,
                            accountId: requester.id,
                            ...source,
                            externalActionOrigin: {
                                homeId,
                                actionId,
                                requestId,
                                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                                origin,
                            },
                        },
                    })
                    : undefined;
                const response = await app.inject({
                    method: 'POST',
                    url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                    headers: { authorization: `Bearer ${options?.bearer ?? requesterToken}` },
                    payload: {
                        v: 1,
                        machineId: worker.machine.id,
                        envelope,
                        ...(origin ? { sessionActionOrigin: origin, sessionActionSource: source, installationProof } : {}),
                    },
                });
                expect(response.statusCode, `mint ${actionId}: ${response.body}`).toBe(200);
                return ExternalActionExecutionAuthorizationV1Schema.parse(response.json());
            };

            const callPoolRoute = async (
                authorization: ExternalActionExecutionAuthorizationV1,
                effectActionId: string,
                path: string,
                body: Record<string, unknown>,
            ) => await app.inject({
                method: 'POST',
                url: path,
                payload: body,
                headers: {
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(authorization.binding.target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                        authorizationToken: authorization.token,
                        effectActionId,
                        target: authorization.binding.target,
                        installationId: worker.machine.installationId!,
                        requestId: authorization.binding.requestId,
                        method: 'POST',
                        path,
                        body,
                        privateKey: worker.keyPair.secretKey,
                    }),
                },
            });

            // (a) Cross-custodian projects.compute.exec reads requester's own pool.
            const computeAuth = await mint('projects.compute.exec', computeExecInput);
            expect(computeAuth.binding).toMatchObject({
                accountId: requester.id,
                custodianAccountId: custodian.id,
                machineId: worker.machine.id,
                actionId: 'projects.compute.exec',
            });
            const computePoolGet = await callPoolRoute(
                computeAuth,
                'machines.pools.get',
                machinePoolActionEndpointPathV1('machines.pools.get'),
                { poolId: requesterPoolId },
            );
            expect(computePoolGet.statusCode, computePoolGet.body).toBe(200);
            expect(computePoolGet.json()).toMatchObject({
                pool: {
                    id: requesterPoolId,
                    members: [{ machineId: worker.machine.id, enabled: true, state: 'connected' }],
                },
                access: { canManage: true, canResolve: true, canViewMembers: true },
            });

            // (b) projects.script.run reads requester's own pool.
            const scriptAuth = await mint('projects.script.run', scriptRunInput);
            const scriptPoolGet = await callPoolRoute(
                scriptAuth,
                'machines.pools.get',
                machinePoolActionEndpointPathV1('machines.pools.get'),
                { poolId: requesterPoolId },
            );
            expect(scriptPoolGet.statusCode, scriptPoolGet.body).toBe(200);
            expect(scriptPoolGet.json()).toMatchObject({
                pool: { id: requesterPoolId },
                access: { canManage: true, canResolve: true, canViewMembers: true },
            });

            // (b2) localServices.launcher.start reads requester's own pool while refusing foreign pools and list/delete.
            const launcherStartAuth = await mint('localServices.launcher.start', launcherStartInput);
            const launcherPoolGet = await callPoolRoute(
                launcherStartAuth,
                'machines.pools.get',
                machinePoolActionEndpointPathV1('machines.pools.get'),
                { poolId: requesterPoolId },
            );
            expect(launcherPoolGet.statusCode, launcherPoolGet.body).toBe(200);
            expect(launcherPoolGet.json()).toMatchObject({
                pool: { id: requesterPoolId },
                access: { canManage: true, canResolve: true, canViewMembers: true },
            });

            const launcherForeignPoolGet = await callPoolRoute(
                launcherStartAuth,
                'machines.pools.get',
                machinePoolActionEndpointPathV1('machines.pools.get'),
                { poolId: custodianPrivatePoolId },
            );
            expect(launcherForeignPoolGet.statusCode, launcherForeignPoolGet.body).toBe(404);
            expect(launcherForeignPoolGet.json()).toEqual({ code: 'pool_not_found' });

            const launcherListDenied = await callPoolRoute(
                launcherStartAuth,
                'machines.pools.list',
                machinePoolActionEndpointPathV1('machines.pools.list'),
                {},
            );
            expect(launcherListDenied.statusCode, launcherListDenied.body).toBe(401);
            expect(launcherListDenied.json()).toMatchObject({ authorizationRefusal: 'effect_family' });

            const launcherDeleteDenied = await callPoolRoute(
                launcherStartAuth,
                'machines.pools.delete',
                machinePoolActionEndpointPathV1('machines.pools.delete'),
                { poolId: requesterPoolId, expectedRevision: 0 },
            );
            expect(launcherDeleteDenied.statusCode, launcherDeleteDenied.body).toBe(401);
            expect(launcherDeleteDenied.json()).toMatchObject({ authorizationRefusal: 'effect_family' });

            // (c1) Agent Session-originated projects.compute.exec reads requester's pool.
            const sessionOriginAuth = await mint('projects.compute.exec', computeExecInput, { withSessionOrigin: true });
            expect(sessionOriginAuth.binding).toMatchObject({
                accountId: requester.id,
                custodianAccountId: custodian.id,
                sessionActionOrigin: { caller: { kind: 'session', sessionId: session.id } },
            });
            const sessionOriginPoolGet = await callPoolRoute(
                sessionOriginAuth,
                'machines.pools.get',
                machinePoolActionEndpointPathV1('machines.pools.get'),
                { poolId: requesterPoolId },
            );
            expect(sessionOriginPoolGet.statusCode, sessionOriginPoolGet.body).toBe(200);
            expect(sessionOriginPoolGet.json()).toMatchObject({ pool: { id: requesterPoolId } });

            const finiteResolvePath = machinePoolActionEndpointPathV1('machines.pools.resolve');
            const finiteResolve = { poolId: requesterPoolId, requestKey: 'agent-job', purpose: 'finite',
                workspace: { serverId: homeId, refId: 'checkout' } };
            const ownFiniteResolve = await callPoolRoute(sessionOriginAuth, 'machines.pools.resolve', finiteResolvePath, finiteResolve);
            expect(ownFiniteResolve.statusCode, ownFiniteResolve.body).toBe(200);
            const otherPoolResolve = await callPoolRoute(sessionOriginAuth, 'machines.pools.resolve', finiteResolvePath,
                { ...finiteResolve, poolId: custodianPrivatePoolId });
            expect(otherPoolResolve.statusCode, otherPoolResolve.body).toBe(404);
            expect(otherPoolResolve.json()).toEqual({ code: 'pool_not_found' });
            const otherHomeResolve = await callPoolRoute(sessionOriginAuth, 'machines.pools.resolve', finiteResolvePath,
                { ...finiteResolve, workspace: { ...finiteResolve.workspace, serverId: randomUUID() } });
            expect(otherHomeResolve.statusCode, otherHomeResolve.body).toBe(401);

            // (c2) Restricted API token granted only projects.compute.exec reads requester's pool,
            // and stops working if its root grant is withdrawn.
            const patAuth = await mint('projects.compute.exec', computeExecInput, { bearer: restrictedPat.token });
            const patPoolGet = await callPoolRoute(
                patAuth,
                'machines.pools.get',
                machinePoolActionEndpointPathV1('machines.pools.get'),
                { poolId: requesterPoolId },
            );
            expect(patPoolGet.statusCode, patPoolGet.body).toBe(200);
            expect(patPoolGet.json()).toMatchObject({ pool: { id: requesterPoolId } });

            await db.accountApiToken.update({
                where: { id: restrictedPat.tokenId },
                data: {
                    accessGrant: {
                        ...API_TOKEN_FULL_GRANT_V1,
                        actions: { families: [], ids: ['machines.list'] },
                        targets: { sessions: [], machines: [worker.machine.id, sourceHost.machine.id] },
                    },
                },
            });
            const patRevokedPoolGet = await callPoolRoute(
                patAuth,
                'machines.pools.get',
                machinePoolActionEndpointPathV1('machines.pools.get'),
                { poolId: requesterPoolId },
            );
            expect(patRevokedPoolGet.statusCode, patRevokedPoolGet.body).toBe(401);
            expect(patRevokedPoolGet.json()).toMatchObject({ authorizationRefusal: 'principal' });

            // (d) Cross-person refusal: requester on custodian's machine CANNOT read custodian's private pool.
            const crossPersonGet = await callPoolRoute(
                computeAuth,
                'machines.pools.get',
                machinePoolActionEndpointPathV1('machines.pools.get'),
                { poolId: custodianPrivatePoolId },
            );
            expect(crossPersonGet.statusCode, crossPersonGet.body).toBe(404);
            expect(crossPersonGet.json()).toEqual({ code: 'pool_not_found' });

            // (e) Fail-closed negatives: other pool actions, query/body tampering, and projects.prepare must be refused.
            const listDenied = await callPoolRoute(
                computeAuth,
                'machines.pools.list',
                machinePoolActionEndpointPathV1('machines.pools.list'),
                {},
            );
            expect(listDenied.statusCode, listDenied.body).toBe(401);
            expect(listDenied.json()).toMatchObject({ authorizationRefusal: 'effect_family' });

            const createDenied = await callPoolRoute(
                computeAuth,
                'machines.pools.create',
                machinePoolActionEndpointPathV1('machines.pools.create'),
                { poolId: randomUUID(), name: plainPrivateLabel('Injected'), members: [] },
            );
            expect(createDenied.statusCode, createDenied.body).toBe(401);
            expect(createDenied.json()).toMatchObject({ authorizationRefusal: 'effect_family' });

            const updateDenied = await callPoolRoute(
                computeAuth,
                'machines.pools.update',
                machinePoolActionEndpointPathV1('machines.pools.update'),
                { poolId: requesterPoolId, expectedRevision: 0, name: plainPrivateLabel('Tampered'), members: [] },
            );
            expect(updateDenied.statusCode, updateDenied.body).toBe(401);
            expect(updateDenied.json()).toMatchObject({ authorizationRefusal: 'effect_family' });

            const deleteDenied = await callPoolRoute(
                computeAuth,
                'machines.pools.delete',
                machinePoolActionEndpointPathV1('machines.pools.delete'),
                { poolId: requesterPoolId, expectedRevision: 0 },
            );
            expect(deleteDenied.statusCode, deleteDenied.body).toBe(401);
            expect(deleteDenied.json()).toMatchObject({ authorizationRefusal: 'effect_family' });

            const resolveDenied = await callPoolRoute(
                computeAuth,
                'machines.pools.resolve',
                machinePoolActionEndpointPathV1('machines.pools.resolve'),
                { poolId: requesterPoolId, requestKey: 'req-1' },
            );
            expect(resolveDenied.statusCode, resolveDenied.body).toBe(401);
            expect(resolveDenied.json()).toMatchObject({ authorizationRefusal: 'effect_family' });

            const queryTampered = await callPoolRoute(
                computeAuth,
                'machines.pools.get',
                `${machinePoolActionEndpointPathV1('machines.pools.get')}?extra=1`,
                { poolId: requesterPoolId },
            );
            expect(queryTampered.statusCode, queryTampered.body).toBe(401);
            expect(queryTampered.json()).toMatchObject({ authorizationRefusal: 'effect_family' });

            const bodyTampered = await callPoolRoute(
                computeAuth,
                'machines.pools.get',
                machinePoolActionEndpointPathV1('machines.pools.get'),
                { poolId: requesterPoolId, extra: true },
            );
            expect(bodyTampered.statusCode, bodyTampered.body).toBe(401);
            expect(bodyTampered.json()).toMatchObject({ authorizationRefusal: 'effect_family' });

            const prepareAuth = await mint('projects.prepare', prepareInput);
            const prepareDenied = await callPoolRoute(
                prepareAuth,
                'machines.pools.get',
                machinePoolActionEndpointPathV1('machines.pools.get'),
                { poolId: requesterPoolId },
            );
            expect(prepareDenied.statusCode, prepareDenied.body).toBe(401);
            expect(prepareDenied.json()).toMatchObject({ authorizationRefusal: 'effect_family' });
        } finally {
            await app.close();
        }
    });
});
