import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { teamResourceGrantFixture } from '@/testkit/resourceGrant.testkit';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import * as blobFiles from '@/storage/blob/files';
import * as privacyKit from 'privacy-kit';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  encodePlainArtifactStoredContent,
  computeDeploymentTransitionRequestDigestV1,
  DeploymentPendingDeployV1Schema,
  buildDeploymentAccountChangeV1,
  DeploymentEnvironmentDeleteResultV1Schema,
  DeploymentReceiptResultV1Schema,
  DeploymentTargetLinkResultV1Schema,
  DeploymentTargetUnlinkResultV1Schema,
  type DeploymentTransitionInputV1,
} from '@happier-dev/protocol';
import { createDeploymentEnvironmentV1 } from '@happier-dev/deployments/testing/v1';
import { AutomationDefinitionCreateRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { ExternalActionExecutionAuthorizationBindingV1Schema, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1,
    encodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { purgeRetiredAccountDeploymentGraphInTx } from './deploymentAccountPurge';
import { createArtifact, deleteArtifact } from '@/app/artifacts/artifactWriteService';
import { createProjectSourceInTx, updateProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import type { ProjectSourceRepositorySelectorV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { unlinkDeploymentTargetInTx, deleteDeploymentEnvironmentInTx, hasCompleteTeardownInTx } from './deploymentDispositionService';
import { createDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { setArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { createDeploymentInTx, requestCancelDeploymentInTx, transitionDeploymentInTx } from './deploymentService';
import { linkDeploymentTargetInTx } from './deploymentTargetLinkService';
import { createDeploymentAcceptedExecution, deploymentAcceptedExecutionColumns, readAcceptedDeploymentReceiptInTx } from './deploymentAcceptedExecution';
import { syncEnvironmentSecretGrantsInTx } from './environmentSecretGrantRepository';
import { createAutomation, listAutomationDefinitionsPage } from '@/app/automations/automationCrudService';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { setHomeMonitor } from '@/app/workers/homeMonitorPlacement';
import { startHomeMonitorWorker } from '@/app/workers/homeMonitorWorker';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { readDeploymentEnvironmentInTx, readDeploymentMachineReferencesInTx, readDeploymentReceiptInTx } from './deploymentReadService';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { encodeEnvironmentMachineSecretGrantEnvelope, MachineSecretGrantV1Schema } from '@happier-dev/protocol/deployments/machineSecretGrantV1';

const publishedMachine = { metadata: encodePlainMachineStoredContent({ host: 'Disposition', platform: 'linux',
    happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
    dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) };

const serverId = `srv_${'e'.repeat(32)}`;
let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({
    tempDirPrefix: 'happier-deployment-disposition-', initEncrypt: true, initAuth: true,
    env: { HAPPIER_SERVER_IDENTITY_ID: serverId, AUTH_REQUIRED_LOGIN_PROVIDERS: '' },
}); }, 180_000);
afterAll(async () => { await harness?.close(); });

async function fixture(teamOwned = false) {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
    const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
    await db.userRelationship.create({ data: { fromUserId: owner.id, toUserId: reader.id, status: 'friend' } });
    const team = teamOwned ? await db.team.create({ data: { name: 'Disposition managers' } }) : null;
    if (team) await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
    const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId,
        requestKey: crypto.randomUUID(), name: 'Disposition source',
        ...(team ? { owner: { kind: 'team' as const, teamId: team.id } } : {}),
        audience: [{ principal: { kind: 'account', accountId: reader.id }, level: 'view' }],
    }));
    if (!source.ok) throw new Error(source.error);
    const keys = installationKeyPairFixture();
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
        ...publishedMachine, installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey) } });
    if (team) await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id }), accessLevel: 'view', machineId: machine.id } });
    const content = async (kind: string) => {
        const created = await createArtifact({ actorUserId: owner.id, artifactId: crypto.randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Disposition' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!created.ok) throw new Error(created.error);
        return { contentArtifactId: created.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
    };
    const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
        createdByAccountId: owner.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
        controllerMachineId: machine.id, ...await content('deployment-environment.v1') } });
    const link = await db.deploymentTargetLink.create({ data: { environmentId: environment.id,
        createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
        targetKind: 'ownServer', state: 'configured', ...await content('deployment-target-link.v1'),
        machines: { create: [{ machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'joining' }] } } });
    await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
    const base = { serverId, environmentId: environment.id, expectedRevision: environment.revision, requestKey: crypto.randomUUID() };
    const input = { ...base, targetLinkId: link.id, expectedTargetLinkRevision: link.revision };
    let receiptOrdinal = 0;
    const receipt = async (state: string, operation = 'deploy', placement?: { targetLinkId: string; requestedAt: Date }) => db.deployment.create({ data: {
        environmentId: environment.id, targetLinkId: link.id, state, operation, requestKey: crypto.randomUUID(),
        requestedAt: new Date(Date.now() + receiptOrdinal++ * 1_000),
        actionOperationId: crypto.randomUUID(), requestedByAccountId: owner.id, ...await content('deployment-receipt.v1'), ...placement,
    } });
    return { owner, reader, foreign, team, source: source.source, environment, link, input, base, receipt, content, machine, keys };
}

async function seedVersionRows(environmentId: string, actorAccountId: string) {
    const version = await db.deploymentVersion.create({ data: {
        environmentId, key: 'checkout', createdByAccountId: actorAccountId,
        history: { create: { revision: 1, actorAccountId, kind: 'save' } },
    } });
    await db.deploymentVersionAudienceGroup.create({ data: { environmentId, id: 'members', name: 'Members' } });
    return version.id;
}

async function remainingVersionRows(environmentId: string, versionId: string) {
    const [versions, history, groups] = await Promise.all([
        db.deploymentVersion.count({ where: { environmentId } }),
        db.deploymentVersionHistory.count({ where: { versionId } }),
        db.deploymentVersionAudienceGroup.count({ where: { environmentId } }),
    ]);
    return { versions, history, groups };
}

it.each([false, true])('allows the current %s Source manager to unlink a resource-free association with quiet replay', async team => {
    const f = await fixture(team);
    const result = await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, f.input));
    expect(result).toMatchObject({ ok: true, environmentId: f.environment.id, revision: 2,
        targetLinkId: f.link.id, targetLinkRevision: 2, detached: false });
    expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } })).toMatchObject({ deletedAt: expect.any(Date) });
    expect(await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } })).toMatchObject({ runtimeTargetLinkId: null });
    let writes = 0;
    const stop = observeSqliteRequests({ before: request => {
        if (['create', 'update', 'updateMany', 'delete', 'deleteMany', 'upsert'].includes(request.action)) writes++;
    } });
    const replay = await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, f.input)).finally(stop);
    expect(replay).toEqual(result);
    expect(writes).toBe(0);
});

it('refuses foreign, reader, revoked manager, stale revision, and forged teardown without writing', async () => {
    const f = await fixture(true);
    expect(await inTx(tx => unlinkDeploymentTargetInTx(tx, f.foreign.id, f.input))).toMatchObject({ ok: false });
    expect(await inTx(tx => unlinkDeploymentTargetInTx(tx, f.reader.id, f.input))).toMatchObject({ ok: false });
    expect(await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, { ...f.input, expectedRevision: 99 }))).toMatchObject({ error: 'deployment_conflict' });
    await db.teamMembership.delete({ where: { teamId_accountId: { teamId: f.team!.id, accountId: f.owner.id } } });
    expect(await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, f.input))).toMatchObject({ ok: false });
    const own = await fixture();
    await own.receipt('succeeded');
    expect(await inTx(tx => unlinkDeploymentTargetInTx(tx, own.owner.id, { ...own.input,
        teardownDeploymentId: crypto.randomUUID() }))).toMatchObject({ error: 'deployment_teardown_required' });
    expect((await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: own.link.id } })).deletedAt).toBeNull();
});

it.each([
    ['unlink', 'withdrawn Team grant'],
    ['delete', 'withdrawn Team grant'],
    ['unlink', 'revoked Machine'],
    ['delete', 'revoked Machine'],
] as const)('allows ordinary %s of a never-deployed Environment with a %s', async (action, access) => {
    const f = await fixture(true);
    await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: { buildMachineId: f.machine.id } });
    if (access === 'withdrawn Team grant') {
        await db.machineGrant.deleteMany({ where: { machineId: f.machine.id, teamId: f.team!.id } });
    } else {
        await db.machine.update({ where: { id: f.machine.id }, data: { revokedAt: new Date(), active: false } });
    }
    await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
        const path = `/v1/deployments/environments/${f.environment.id}`;
        const url = action === 'unlink' ? `${path}/targets/${f.link.id}/unlink` : `${path}/delete`;
        const payload = action === 'unlink' ? f.input : f.base;
        const request = (accountId: string) => app.inject({ method: 'POST', url, payload, headers: { 'x-test-user-id': accountId } });
        expect((await request(f.reader.id)).json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });
        const response = await request(f.owner.id);
        expect(response.statusCode, response.body).toBe(200);
        const schema = action === 'unlink' ? DeploymentTargetUnlinkResultV1Schema : DeploymentEnvironmentDeleteResultV1Schema;
        expect(schema.parse(response.json())).toMatchObject({ ok: true, detached: false });
    });
    expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } }))
        .toMatchObject({ deletedAt: expect.any(Date), detachedAt: null });
    expect(await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } }))
        .toMatchObject({ deletedAt: action === 'delete' ? expect.any(Date) : null, runtimeTargetLinkId: null });
});

it.each(['unlink', 'delete'] as const)('allows explicit detach (%s) when a shared Machine owned by another Account is revoked', async action => {
    const f = await fixture();
    await db.machine.update({ where: { id: f.machine.id }, data: { accountId: f.foreign.id } });
    await db.userRelationship.create({ data: { fromUserId: f.foreign.id, toUserId: f.owner.id, status: 'friend' } });
    await db.machineGrant.create({ data: { principalKind: 'account', accountId: f.owner.id, machineId: f.machine.id,
        accessLevel: 'admin', createdByAccountId: f.foreign.id } });
    const active = await f.receipt('succeeded');
    await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { state: 'deployed', activeDeploymentId: active.id } });
    const dispose = (actorAccountId: string, detachKeepRunning: boolean) => inTx(tx => action === 'unlink'
        ? unlinkDeploymentTargetInTx(tx, actorAccountId, { ...f.input, detachKeepRunning })
        : deleteDeploymentEnvironmentInTx(tx, actorAccountId, { ...f.base, detachKeepRunning }));
    expect(await dispose(f.owner.id, false)).toMatchObject({ error: 'deployment_teardown_required' });
    await db.machine.update({ where: { id: f.machine.id }, data: { revokedAt: new Date(), active: false } });
    expect(await dispose(f.reader.id, true)).toMatchObject({ error: 'deployment_access_denied' });
    expect(await dispose(f.owner.id, false)).toMatchObject({ error: 'deployment_access_denied' });
    expect(await dispose(f.owner.id, true)).toMatchObject({ ok: true, detached: true });
    expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } }))
        .toMatchObject({ state: 'detached', detachedAt: expect.any(Date) });
});

it.each(['unlink', 'delete'] as const)('allows explicit detach (%s) on a Team-owned Source when a bound Machine is revoked or its MachineGrant is withdrawn', async action => {
    const f = await fixture(true);
    const sharedKeys = installationKeyPairFixture();
    const sharedMachine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.foreign.id,
        ...publishedMachine, installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(sharedKeys.publicKey) } });
    await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: { buildMachineId: sharedMachine.id } });
    const running = await f.receipt('succeeded');
    await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { state: 'deployed', activeDeploymentId: running.id } });
    await db.machine.update({ where: { id: f.machine.id }, data: { revokedAt: new Date(), active: false } });
    const dispose = (actorAccountId: string, detachKeepRunning: boolean) => inTx(tx => action === 'unlink'
        ? unlinkDeploymentTargetInTx(tx, actorAccountId, { ...f.input, detachKeepRunning })
        : deleteDeploymentEnvironmentInTx(tx, actorAccountId, { ...f.base, detachKeepRunning }));
    // Non-manager is still refused.
    expect(await dispose(f.reader.id, true)).toMatchObject({ error: 'deployment_access_denied' });
    // Normal (non-detach) disposition still refuses missing/revoked Machine authority.
    expect(await dispose(f.owner.id, false)).toMatchObject({ error: 'machine_unavailable' });
    // Explicit detach succeeds for the Environment manager even with a revoked Machine and a non-revoked Machine whose grant was withdrawn.
    expect(await dispose(f.owner.id, true)).toMatchObject({ ok: true, detached: true });
    expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } }))
        .toMatchObject({ state: 'detached', detachedAt: expect.any(Date) });
});

it.each(['unlink', 'delete'] as const)('allows explicit detach (%s) when a non-revoked shared Machine has its MachineGrant withdrawn', async action => {
    const f = await fixture();
    await db.machine.update({ where: { id: f.machine.id }, data: { accountId: f.foreign.id } });
    // Machine is NOT revoked (revokedAt === null), but the owner has zero MachineGrant on it (access withdrawn).
    const running = await f.receipt('succeeded');
    await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { state: 'deployed', activeDeploymentId: running.id } });
    const dispose = (actorAccountId: string, detachKeepRunning: boolean) => inTx(tx => action === 'unlink'
        ? unlinkDeploymentTargetInTx(tx, actorAccountId, { ...f.input, detachKeepRunning })
        : deleteDeploymentEnvironmentInTx(tx, actorAccountId, { ...f.base, detachKeepRunning }));
    expect(await dispose(f.reader.id, true)).toMatchObject({ error: 'deployment_access_denied' });
    expect(await dispose(f.owner.id, false)).toMatchObject({ ok: false });
    expect(await dispose(f.owner.id, true)).toMatchObject({ ok: true, detached: true });
    expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } }))
        .toMatchObject({ state: 'detached', detachedAt: expect.any(Date) });
});

it.each(['queued', 'running'])('refuses %s dependent receipt even for explicit detach', async state => {
    const f = await fixture();
    const receipt = await f.receipt(state);
    expect(await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, { ...f.input, detachKeepRunning: true })))
        .toMatchObject({ ok: false, error: 'deployment_in_progress', deploymentId: receipt.id,
            href: `/deployments/${f.environment.projectSourceId}?serverId=${f.base.serverId}&deploymentEnvironment=${f.environment.id}&deployment=${receipt.id}` });
    expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, { ...f.base, detachKeepRunning: true })))
        .toMatchObject({ error: 'deployment_in_progress', deploymentId: receipt.id });
    expect((await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } })).deletedAt).toBeNull();
});

it.each(['delete', 'unlink'] as const)('allows %s with explicit detach after Stop leaves the rollout outcome unknown', async action => {
    const f = await fixture();
    await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: { buildMachineId: f.machine.id } });
    // The HTTP authentication boundary supplies a schema-admitted binding;
    // reservation, controller capture, signed start and Stop remain real owners.
    const binding = ExternalActionExecutionAuthorizationBindingV1Schema.parse({
        accountId: f.owner.id, authentication: { kind: 'account', tokenEpoch: 0 },
        serverIdentityId: serverId, machineId: f.machine.id, custodianAccountId: f.owner.id,
        installationId: f.machine.installationId!, actionId: 'deployments.deploy',
        requestId: crypto.randomUUID(), requestEnvelopeDigest: 'A'.repeat(43),
        environmentId: f.environment.id, target: { kind: 'machine', machineId: f.machine.id },
    });
    const receiptContent = await f.content('deployment-receipt.v1');
    const admitted = await inTx(tx => createDeploymentInTx(tx, f.owner.id, { ...f.input,
        actionOperationId: crypto.randomUUID(), ...receiptContent,
    }, 'deploy', {}, binding));
    expect(admitted).toMatchObject({ ok: true, state: 'queued' });
    if (!admitted.ok || !('deploymentId' in admitted)) throw new Error('Expected rollout reservation');
    const receipt = await db.deployment.findUniqueOrThrow({ where: { id: admitted.deploymentId } });
    const start: Omit<DeploymentTransitionInputV1, 'proof'> = { serverId, environmentId: f.environment.id,
        deploymentId: receipt.id, expectedRevision: receipt.revision, actionOperationId: receipt.actionOperationId,
        machineId: f.machine.id, installationId: f.machine.installationId!, kind: 'stage', state: 'running' };
    const proof = signMachineInstallationProof({ payload: { version: 1, machineId: f.machine.id,
        installationId: f.machine.installationId!, accountId: f.owner.id, deploymentTransition: {
            serverId, environmentId: f.environment.id, deploymentId: receipt.id, actionOperationId: receipt.actionOperationId,
            expectedRevision: receipt.revision, requestBodyDigest: computeDeploymentTransitionRequestDigestV1(start),
        } }, privateKey: f.keys.secretKey });
    const running = await inTx(tx => transitionDeploymentInTx(tx, f.owner.id, { ...start, proof }));
    expect(running).toMatchObject({ ok: true, state: 'running' });
    if (!running.ok || !('deploymentRevision' in running)) throw new Error('Expected running rollout');
    const dispose = () => inTx(tx => action === 'delete'
        ? deleteDeploymentEnvironmentInTx(tx, f.owner.id, { ...f.base, expectedRevision: admitted.revision, detachKeepRunning: true })
        : unlinkDeploymentTargetInTx(tx, f.owner.id, { ...f.input, expectedRevision: admitted.revision, detachKeepRunning: true }));
    expect(await dispose()).toMatchObject({ ok: false, error: 'deployment_in_progress', deploymentId: receipt.id });
    const stopped = await inTx(tx => requestCancelDeploymentInTx(tx, f.owner.id, { serverId,
        environmentId: f.environment.id, deploymentId: receipt.id, expectedReceiptRevision: running.deploymentRevision }));
    expect(stopped).toMatchObject({ ok: true, state: 'outcome_unknown' });
    expect(await db.deployment.findUniqueOrThrow({ where: { id: receipt.id } }))
        .toMatchObject({ state: 'outcome_unknown', cancelRequestedAt: expect.any(Date), settledAt: null });
    // P40-R13: an unknown outcome is retained/disclosed, not an effecting slot.
    const result = await dispose();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, detached: true });
    expect(await inTx(tx => readDeploymentReceiptInTx(tx, f.owner.id, { serverId,
        environmentId: f.environment.id, deploymentId: receipt.id })))
        .toMatchObject({ ok: true, deployment: { id: receipt.id, state: 'outcome_unknown', cancelRequestedAtMs: expect.any(Number) } });
});

it.each([false, true])('publishes selective cancellation changes with pending deploy=%s', async hasPending => {
    const f = await fixture();
    const receipt = await f.receipt('running');
    if (hasPending) {
        const pending = DeploymentPendingDeployV1Schema.parse({ t: 'plain', v: {
            sourceIntent: { kind: 'repository', projectSourceId: f.source.id, sourceRevision: f.source.revision,
                sha: 'a'.repeat(40), compose: { path: 'compose.yaml', profiles: [], services: [] } },
            targetLinkId: f.link.id, requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(),
        } });
        await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: { pendingDeployContent: { pendingDeploy: pending } } });
    }
    const artifactId = receipt.contentArtifactId;
    if (!artifactId) throw new Error('Expected the running Receipt to have private content');
    const input = { serverId, environmentId: f.environment.id, deploymentId: receipt.id };
    const read = (actor = f.owner.id) => inTx(tx => readDeploymentReceiptInTx(tx, actor, input));
    expect(await read()).toMatchObject({ ok: true, cancellable: true });
    await db.artifactGrant.create({ data: { principalKind: 'account', artifactId, accountId: f.reader.id,
        accessLevel: 'view', createdByAccountId: f.owner.id } });
    expect(await read(f.reader.id)).toMatchObject({ ok: true, cancellable: false });
    expect(await read(f.foreign.id)).toMatchObject({ ok: false });
    const contentBefore = await db.artifact.findUniqueOrThrow({ where: { id: artifactId } });
    const before = await db.account.findUniqueOrThrow({ where: { id: f.owner.id }, select: { seq: true } });
    let receiptReads = 0;
    const stop = observeSqliteRequests({ before: ({ model, action }) => {
        if (model === 'Deployment' && action.startsWith('find')) receiptReads++;
    } });
    expect(await inTx(tx => requestCancelDeploymentInTx(tx, f.owner.id,
        { ...input, expectedReceiptRevision: receipt.revision })).finally(stop)).toMatchObject({
        ok: true, state: 'outcome_unknown', deploymentRevision: receipt.revision + 1,
    });
    console.info('DEPLOYMENT_CANCEL_COST', { receiptReads });
    expect.soft(receiptReads).toBe(1);
    expect(await read()).toMatchObject({ ok: true, cancellable: false,
        deployment: { cancelRequestedAtMs: expect.any(Number) } });
    expect(await db.artifact.findUniqueOrThrow({ where: { id: artifactId } })).toEqual(contentBefore);
    const publications = await db.accountChange.findMany({ where: {
        accountId: f.owner.id, kind: 'account', cursor: { gt: before.seq },
    }, select: { entityId: true, hint: true } });
    const environment = { projectSourceId: f.source.id, environmentId: f.environment.id };
    const environmentChange = buildDeploymentAccountChangeV1({ ...environment, revision: f.environment.revision });
    const receiptChange = buildDeploymentAccountChangeV1({ ...environment,
        deploymentId: receipt.id, revision: receipt.revision + 1 });
    expect(publications).toContainEqual({ entityId: receiptChange.entityId, hint: receiptChange.hint });
    expect(publications.some(change => change.entityId === environmentChange.entityId)).toBe(hasPending);

    const settled = await f.receipt('succeeded');
    expect(await inTx(tx => readDeploymentReceiptInTx(tx, f.owner.id, { ...input, deploymentId: settled.id })))
        .toMatchObject({ ok: true, cancellable: false });
});

it('lets the admitted deployer stop a running Receipt after an ordinary Artifact deletion', async () => {
    const f = await fixture();
    const receipt = await f.receipt('running');
    if (!receipt.contentArtifactId) throw new Error('Expected the running Receipt to have private content');
    expect(await deleteArtifact({ actorUserId: f.owner.id, artifactId: receipt.contentArtifactId })).toMatchObject({ ok: true });
    const input = { serverId, environmentId: f.environment.id, deploymentId: receipt.id };
    const read = (accountId: string) => inTx(tx => readDeploymentReceiptInTx(tx, accountId, input));
    expect(await read(f.owner.id)).toMatchObject({ ok: true, cancellable: true,
        deployment: { state: 'running', contentArtifactId: null } });
    expect(await read(f.reader.id)).toMatchObject({ ok: true, cancellable: false });
    expect(await read(f.foreign.id)).toMatchObject({ ok: false });
    expect(await inTx(tx => requestCancelDeploymentInTx(tx, f.owner.id, { ...input, expectedReceiptRevision: receipt.revision })))
        .toMatchObject({ ok: true, state: 'outcome_unknown' });
    expect(await read(f.owner.id)).toMatchObject({ ok: true, cancellable: false,
        deployment: { state: 'outcome_unknown', cancelRequestedAtMs: expect.any(Number) } });
    expect(await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, { ...f.input, detachKeepRunning: true })))
        .toMatchObject({ ok: true, detached: true });
});

it('releases former builder grants and Machine references after Stop leaves the rollout outcome unknown', async () => {
    const f = await fixture();
    const formerBuilder = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.owner.id,
        ...publishedMachine, installationId: crypto.randomUUID() } });
    // The current Environment routes the same subject to a different builder.
    const receipt = await f.receipt('running');
    await db.deployment.update({ where: { id: receipt.id }, data: deploymentAcceptedExecutionColumns(
        createDeploymentAcceptedExecution({ controller: { machineId: f.machine.id, installationId: f.machine.installationId! },
            builder: { machineId: formerBuilder.id, installationId: formerBuilder.installationId! } })) });
    const issuer = { homeId: serverId, accountId: f.owner.id };
    const grant = MachineSecretGrantV1Schema.parse({
        v: 1, kind: 'environmentValues', environmentId: f.environment.id, machineId: formerBuilder.id,
        installationId: formerBuilder.installationId!, binding: { purpose: 'variable', phase: 'build', grantRef: crypto.randomUUID() },
        sealedContent: encodeEnvironmentMachineSecretGrantEnvelope({ issuer, ciphertext: 'sealed-build-input' }),
    });
    await inTx(tx => syncEnvironmentSecretGrantsInTx(tx, { environmentId: f.environment.id, issuer, grants: [grant] }));
    const recipient = { machineId: f.machine.id, installationId: f.machine.installationId! };
    const save = () => inTx(tx => syncEnvironmentSecretGrantsInTx(tx, {
        environmentId: f.environment.id, issuer,
        grants: [{ ...grant, ...recipient,
            sealedContent: encodeEnvironmentMachineSecretGrantEnvelope({ issuer, ciphertext: 'sealed-for-new-builder' }) }],
        build: { recipient, savedSecrets: new Set() },
    }));
    const oldGrants = () => db.machineSecretGrant.count({ where: { environmentId: f.environment.id, machineId: formerBuilder.id } });
    await save();
    expect(await oldGrants()).toBe(1);
    const references = () => inTx(tx => readDeploymentMachineReferencesInTx(tx, f.owner.id, { homeId: serverId, machineId: formerBuilder.id }));
    expect(await references()).toMatchObject({ references: [{ id: f.environment.id, deploymentRoles: ['build'] }] });
    expect(await inTx(tx => requestCancelDeploymentInTx(tx, f.owner.id, { serverId,
        environmentId: f.environment.id, deploymentId: receipt.id, expectedReceiptRevision: receipt.revision })))
        .toMatchObject({ ok: true, state: 'outcome_unknown' });
    await save();
    expect.soft(await oldGrants()).toBe(0);
    expect.soft(await references()).toMatchObject({ references: [] });
});

it('withdraws a deleted Environment’s Home check from the worker and the saved check list', async () => {
    const f = await fixture();
    const triggerId = AutomationTriggerIdSchema.parse(crypto.randomUUID());
    const endpoint = 'https://93.184.215.14/deleted-environment';
    const controlEndpoint = 'https://93.184.215.14/private-account-check';
    const subject = { kind: 'environment' as const, environmentId: f.environment.id };
    const place = (accountId: string, id: typeof triggerId, endpoint: string) =>
        setHomeMonitor({ accountId, input: {
            placement: 'server', automationId: crypto.randomUUID(), triggerId: id, expectedRevision: null, startsNothing: true,
            definition: { kind: 'http', target: { endpoint, expectStatus: 200 },
                intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 2 },
            subject,
        } });
    const foreign = AutomationTriggerIdSchema.parse(crypto.randomUUID());
    expect(await place(f.owner.id, triggerId, endpoint)).toMatchObject({ ok: true });
    expect(await place(f.foreign.id, foreign, controlEndpoint)).toMatchObject({ ok: true });
    const listed = async (accountId: string) => (await listAutomationDefinitionsPage({ accountId, limit: 10, details: true,
        healthCheckSources: { environmentId: f.environment.id } })).automations.flatMap(row => row.triggers.map(trigger => trigger.id));
    expect(await listed(f.owner.id)).toEqual([triggerId]);

    expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, f.base))).toMatchObject({ ok: true });
    const http = vi.fn(async (_url: string) => 200);
    const worker = startHomeMonitorWorker({ http, arm: () => () => {} });
    try {
        await worker.settled();
        expect.soft(http).toHaveBeenCalledWith(controlEndpoint, expect.anything());
        expect.soft(http.mock.calls.map(([url]) => url)).not.toContain(endpoint);
        expect.soft(await listed(f.owner.id)).toEqual([]);
        expect.soft(await listed(f.foreign.id)).toEqual([foreign]);
    } finally {
        await worker.stop();
        await db.automationTrigger.updateMany({ where: { id: { in: [triggerId, foreign] } }, data: { enabled: false, scheduledAt: null } });
    }
});

it('admits explicit detach without changing workload custody, and deletes all links atomically', async () => {
    const f = await fixture();
    const active = await f.receipt('succeeded');
    await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { state: 'deployed', activeDeploymentId: active.id } });
    const second = await db.deploymentTargetLink.create({ data: { environmentId: f.environment.id,
        createdByAccountId: f.owner.id, role: 'data', sourceKind: 'plugin', pluginId: 'example.deploy',
        contributionLocalId: 'db', targetKind: 'database', state: 'provisioned', ...await f.content('deployment-target-link.v1') } });
    expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, f.base)))
        .toMatchObject({ error: 'deployment_teardown_required' });
    expect((await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } })).deletedAt).toBeNull();
    expect((await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: second.id } })).deletedAt).toBeNull();
    expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, { ...f.base, detachKeepRunning: true })))
        .toMatchObject({ ok: true, environmentId: f.environment.id, revision: 2, detached: true });
    expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } }))
        .toMatchObject({ state: 'detached', activeDeploymentId: active.id, detachedAt: expect.any(Date) });
    expect((await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } })).deletedAt).toBeInstanceOf(Date);
});

it.each([false, true])('requires complete signed teardown including retained-provider=%s and refuses stale or foreign cleanup receipts', async retainedProviderResource => {
    const f = await fixture();
    const peer = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.owner.id,
        ...publishedMachine, installationId: crypto.randomUUID() } });
    await db.deploymentTargetLinkMachine.create({ data: { targetLinkId: f.link.id, machineId: peer.id,
        installationId: peer.installationId!, position: 1, state: 'active' } });
    await f.receipt('failed');
    const members = [f.machine, peer].map(machine => ({ machineId: machine.id, installationId: machine.installationId! }));
    const settle = async (selected: typeof members) => {
        const receipt = await f.receipt('running', 'teardown');
        // Fixture captures are built by the real admission producer; only the
        // signed transition below can establish native removal authority.
        await db.deployment.update({ where: { id: receipt.id }, data: deploymentAcceptedExecutionColumns(
            createDeploymentAcceptedExecution({ controller: members[0] })) });
        const link = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } });
        const body: Omit<DeploymentTransitionInputV1, 'proof'> = { serverId, environmentId: f.environment.id,
            deploymentId: receipt.id, expectedRevision: receipt.revision, actionOperationId: receipt.actionOperationId,
            machineId: f.machine.id, installationId: f.machine.installationId!, kind: 'settle', state: 'succeeded',
            teardownProof: { targetLinkRevision: link.revision, machines: selected, workloadAbsent: true,
                retainedProviderResource,
                steps: ['admit', 'settleDeploy', 'removeTarget', 'removeDomain', 'removeRelease', 'withdrawBindings', 'verify'] } };
        const proof = signMachineInstallationProof({ payload: { version: 1, machineId: f.machine.id,
            installationId: f.machine.installationId!, accountId: f.owner.id, deploymentTransition: {
                serverId, environmentId: f.environment.id, deploymentId: receipt.id, actionOperationId: receipt.actionOperationId,
                expectedRevision: receipt.revision, requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body),
            } }, privateKey: f.keys.secretKey });
        expect(await inTx(tx => transitionDeploymentInTx(tx, f.owner.id, { ...body, proof }))).toMatchObject({ ok: true });
        return receipt.id;
    };
    const subset = await settle([members[0]]);
    expect(await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, { ...f.input, teardownDeploymentId: subset })))
        .toMatchObject({ error: 'deployment_teardown_required' });
    const complete = await settle(members);
    const currentLink = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } });
    const input = { ...f.input, expectedTargetLinkRevision: currentLink.revision, teardownDeploymentId: complete };
    const other = await fixture();
    const foreign = await other.receipt('succeeded', 'teardown');
    expect(await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, { ...input, teardownDeploymentId: foreign.id })))
        .toMatchObject({ error: 'deployment_teardown_required' });
    const later = await f.receipt('failed');
    expect(await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, input)))
        .toMatchObject({ error: 'deployment_teardown_required' });
    // A later receipt is retained history, never silently deleted to make the
    // old proof current. A fresh signed complete teardown establishes it again.
    expect(await db.deployment.findUnique({ where: { id: later.id } })).not.toBeNull();
    const fresh = await settle(members);
    const freshLink = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } });
    const detach = !retainedProviderResource;
    expect(await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, { ...input, expectedTargetLinkRevision: freshLink.revision,
        ...(detach ? { detachKeepRunning: true, teardownDeploymentId: undefined } : { teardownDeploymentId: fresh }) })))
        .toMatchObject({ ok: true, detached: detach });
    const retiredLink = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id }, include: { machines: true } });
    expect(await inTx(tx => hasCompleteTeardownInTx(tx, retiredLink, undefined, null)),
        'a real signed cleanup remains complete after canonical unlink').toBe(true);
    expect(await inTx(tx => hasCompleteTeardownInTx(tx, retiredLink, [fresh], null)),
        'explicit disposition receipt admission cannot reuse an already disposed revision').toBe(false);
    const unproven = await Promise.all(['deleted', 'detached'].map(async retained => db.deploymentTargetLink.create({ data: {
        environmentId: f.environment.id, createdByAccountId: f.owner.id, role: 'runtime', sourceKind: 'host',
        hostTargetId: 'own-server', targetKind: 'ownServer', state: 'deployed',
        ...(retained === 'deleted' ? { deletedAt: new Date() } : { detachedAt: new Date() }),
        ...await f.content('deployment-target-link.v1'), machines: { create: { machineId: f.machine.id,
            installationId: f.machine.installationId!, position: 0, state: 'active' } },
    } })));
    await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
        const base = `/v1/deployments/environments/${f.environment.id}?serverId=${serverId}`;
        const read = (url: string, actor = f.owner.id) => app.inject({ method: 'GET', url,
            headers: { 'x-test-user-id': actor } });
        const queries: { model?: string; action: string }[] = [];
        const stop = observeSqliteRequests({ before: request => { queries.push(request); } });
        const ordinary = await read(base).finally(stop);
        expect(ordinary.statusCode, ordinary.body).toBe(200);
        expect(ordinary.json()).not.toHaveProperty('retainedTargetLinkCleanupCompleteIds');
        expect(queries.filter(query => query.model === 'Deployment' && query.action === 'findFirst')).toEqual([]);
        const projected = await read(`${base}&includeRetainedTargetLinkCleanup=true`);
        expect(projected.statusCode, projected.body).toBe(200);
        expect(projected.json().retainedTargetLinkCleanupCompleteIds).toEqual([f.link.id]);
        expect(projected.json().targetLinks.map((link: { id: string }) => link.id).sort())
            .toEqual([f.link.id, ...unproven.map(link => link.id)].sort());
        expect(projected.body).not.toContain('teardownProof');
        const hidden = await read(`${base}&includeRetainedTargetLinkCleanup=true`, f.foreign.id);
        expect(hidden.statusCode).toBe(404);
        expect(hidden.body).not.toContain(f.link.id);
    });
    const changedLink = await db.deploymentTargetLink.update({ where: { id: f.link.id },
        data: { revision: { increment: 1 } }, include: { machines: true } });
    expect(await inTx(tx => hasCompleteTeardownInTx(tx, changedLink, undefined, null)),
        'another revision after canonical unlink cannot inherit the old cleanup fact').toBe(false);
});

it.each(['unlink', 'delete'] as const)('checks live Domains for normal %s and skips Domain reads for Keep Running', async action => {
    const f = await fixture();
    await db.deploymentDomain.create({ data: { environmentId: f.environment.id, targetLinkId: f.link.id,
        createdByAccountId: f.owner.id, state: 'removing', ...await f.content('deployment-domain.v1') } });
    const dispose = (detachKeepRunning: boolean) => inTx(tx => action === 'unlink'
        ? unlinkDeploymentTargetInTx(tx, f.owner.id, { ...f.input, detachKeepRunning })
        : deleteDeploymentEnvironmentInTx(tx, f.owner.id, { ...f.base, detachKeepRunning }));
    expect(await dispose(false)).toMatchObject({ error: 'deployment_teardown_required' });
    expect(await inTx(tx => readDeploymentEnvironmentInTx(tx, f.owner.id, { serverId, environmentId: f.environment.id,
        includeRetainedTargetLinkCleanup: true }))).toMatchObject({ ok: true, retainedTargetLinkCleanupCompleteIds: [] });
    await db.machine.update({ where: { id: f.machine.id }, data: { revokedAt: new Date(), active: false } });
    expect(await dispose(false)).toMatchObject({ error: 'machine_unavailable' });
    const domainReads: string[] = [];
    const stop = observeSqliteRequests({ before: ({ model, action }) => {
        if (model === 'DeploymentDomain' && action.startsWith('find')) domainReads.push(action);
    } });
    expect(await dispose(true).finally(stop)).toMatchObject({ ok: true, detached: true });
    expect(domainReads).toEqual([]);
    expect(await db.deploymentDomain.count({ where: { environmentId: f.environment.id, deletedAt: null } })).toBe(1);
    expect(await inTx(tx => readDeploymentMachineReferencesInTx(tx, f.owner.id, { homeId: serverId, machineId: f.machine.id })))
        .toMatchObject({ references: [expect.objectContaining({ id: f.environment.id, deploymentRoles: expect.arrayContaining(['detached']) })] });
    expect(await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, { ...f.input, requestKey: crypto.randomUUID() })))
        .toMatchObject({ ok: false });
});

it('deletes a resource-free Environment once and replays without writes or publication', async () => {
    const f = await fixture();
    const versionId = await seedVersionRows(f.environment.id, f.owner.id);
    let audienceReads = 0;
    const stopAudience = observeSqliteRequests({ before: request => {
        const args = request.args as { where?: { status?: string } } | undefined;
        if (request.model === 'Account' && request.action === 'findMany' && args?.where?.status === 'active') audienceReads++;
    } });
    const result = await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, f.base)).finally(stopAudience);
    console.info('DEPLOYMENT_DELETE_COST', { audienceReads });
    expect.soft(audienceReads).toBe(1);
    expect(result).toMatchObject({ ok: true, revision: 2, detached: false });
    expect(await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } }))
        .toMatchObject({ deletedAt: expect.any(Date) });
    expect(await remainingVersionRows(f.environment.id, versionId)).toEqual({ versions: 0, history: 0, groups: 0 });
    const seq = (await db.account.findUniqueOrThrow({ where: { id: f.owner.id } })).seq;
    let writes = 0;
    const stop = observeSqliteRequests({ before: request => {
        if (['create', 'update', 'updateMany', 'delete', 'deleteMany', 'upsert'].includes(request.action)) writes++;
    } });
    expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, f.base)).finally(stop)).toEqual(result);
    expect(writes).toBe(0);
    expect((await db.account.findUniqueOrThrow({ where: { id: f.owner.id } })).seq).toBe(seq);
    expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, { ...f.base, requestKey: crypto.randomUUID() })))
        .toMatchObject({ error: 'deployment_unavailable' });
});

it('preserves a pending Action and requires its canonical cancellation before disposition', async () => {
    const f = await fixture();
    const pending = DeploymentPendingDeployV1Schema.parse({ t: 'plain', v: {
        sourceIntent: { kind: 'repository', projectSourceId: f.source.id, sourceRevision: f.source.revision,
            sha: 'a'.repeat(40), compose: { path: 'compose.yaml', profiles: [], services: [] } },
        requestKey: crypto.randomUUID(), targetLinkId: f.link.id,
        actionOperationId: crypto.randomUUID(),
    } });
    // Stored pending intent is the retained `{ pendingDeploy }` record (9871b103b09), not the bare envelope.
    await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: { pendingDeployContent: { pendingDeploy: pending } } });
    expect(await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, { ...f.input, detachKeepRunning: true })))
        .toMatchObject({ error: 'deployment_conflict' });
    expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, { ...f.base, detachKeepRunning: true })))
        .toMatchObject({ error: 'deployment_conflict' });
    expect((await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } })).pendingDeployContent).toEqual({ pendingDeploy: pending });
});

it('retires Automation and exact grant authority only when its surviving runtime is removed', async () => {
    const f = await fixture();
    const builder = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.owner.id,
        ...publishedMachine, installationId: crypto.randomUUID() } });
    await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: { buildMachineId: builder.id } });
    const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/workspace/app', prompt: 'Disposition task' });
    const job = await createAutomation({ accountId: f.owner.id, input: AutomationDefinitionCreateRequestSchema.parse({
        automationId: crypto.randomUUID(), name: 'Environment work', enabled: true, triggers: [],
        assignments: [{ machineId: f.machine.id }], executionRecipe: { ...recipe, deploymentEnvironment: {
            serverId, projectSourceId: f.source.id, environmentId: f.environment.id,
        } },
    }) });
    await inTx(tx => syncEnvironmentSecretGrantsInTx(tx, { environmentId: f.environment.id,
        issuer: { homeId: serverId, accountId: f.owner.id }, grants: [MachineSecretGrantV1Schema.parse({
        v: 1, kind: 'environmentValues', environmentId: f.environment.id, machineId: f.machine.id,
        installationId: f.machine.installationId!, binding: { purpose: 'variable', phase: 'runtime', grantRef: crypto.randomUUID() },
        sealedContent: encodeEnvironmentMachineSecretGrantEnvelope({ issuer: { homeId: serverId, accountId: f.owner.id }, ciphertext: 'sealed-environment-values' }),
    }), MachineSecretGrantV1Schema.parse({ v: 1, kind: 'environmentValues', environmentId: f.environment.id, machineId: builder.id,
        installationId: builder.installationId!, binding: { purpose: 'variable', phase: 'build', grantRef: crypto.randomUUID() },
        sealedContent: encodeEnvironmentMachineSecretGrantEnvelope({ issuer: { homeId: serverId, accountId: f.owner.id }, ciphertext: 'sealed-build-values' }) })] }));
    const predecessor = await db.deploymentTargetLink.create({ data: { environmentId: f.environment.id,
        createdByAccountId: f.owner.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer',
        state: 'configured', ...await f.content('deployment-target-link.v1'), machines: { create: [{
            machineId: f.machine.id, installationId: f.machine.installationId!, position: 0, state: 'joining',
        }] } } });
    expect(await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, { ...f.input, targetLinkId: predecessor.id,
        expectedTargetLinkRevision: predecessor.revision, detachKeepRunning: true }))).toMatchObject({ ok: true });
    expect((await db.automation.findUniqueOrThrow({ where: { id: job.id } })).enabled).toBe(true);
    expect(await db.machineSecretGrant.count({ where: { environmentId: f.environment.id } })).toBe(2);
    const current = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } });
    expect(await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, { ...f.input, expectedRevision: current.revision,
        requestKey: crypto.randomUUID(), detachKeepRunning: true }))).toMatchObject({ ok: true });
    expect((await db.automation.findUniqueOrThrow({ where: { id: job.id } })).enabled).toBe(false);
    expect(await db.machineSecretGrant.count({ where: { environmentId: f.environment.id } })).toBe(0);
});

it.each([false, true])('composes both disposition HTTP routes through current Source authority (Team=%s)', async team => {
    for (const action of ['unlink', 'delete'] as const) {
        const f = await fixture(team);
        const path = `/v1/deployments/environments/${f.environment.id}`
            + (action === 'unlink' ? `/targets/${f.link.id}/unlink` : '/delete');
        const payload = action === 'unlink' ? f.input : f.base;
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const send = (accountId: string, body = payload) => app.inject({ method: 'POST', url: path,
                headers: { 'x-test-user-id': accountId }, payload: body });
            expect((await send(f.reader.id)).statusCode).toBe(403);
            expect((await send(f.foreign.id)).statusCode).toBe(404);
            const invalidPath = await app.inject({ method: 'POST', url: path,
                headers: { 'x-test-user-id': f.owner.id }, payload: { ...payload, environmentId: crypto.randomUUID() } });
            expect(invalidPath.statusCode).toBe(400);
            const response = await send(f.owner.id);
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ ok: true, detached: false, environmentId: f.environment.id });
            expect((await send(f.owner.id)).json()).toEqual(response.json());
        });
    }
});

it('settles one data target teardown while retaining another runtime target Domain', async () => {
    const f = await fixture();
    const domain = await db.deploymentDomain.create({ data: { environmentId: f.environment.id,
        targetLinkId: f.link.id, state: 'active', createdByAccountId: f.owner.id,
        ...await f.content('deployment-domain.v1') } });
    const linkContent = await f.content('deployment-target-link.v1');
    const linked = await inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, { ...f.base,
        targetId: 'database', role: 'data', machines: [], targetKind: 'database',
        source: { kind: 'plugin', contribution: { pluginId: 'example.deploy', localId: 'database' } },
        ...linkContent,
    }));
    if (!linked.ok) throw new Error('Expected data association');
    const receiptContent = await f.content('deployment-receipt.v1');
    const admitted = await inTx(tx => createDeploymentInTx(tx, f.owner.id, { ...f.base,
        expectedRevision: linked.revision, targetLinkId: linked.targetLinkId,
        expectedTargetLinkRevision: linked.targetLinkRevision, reason: 'manual', actionOperationId: crypto.randomUUID(),
        ...receiptContent,
    }, 'teardown'));
    expect(admitted, JSON.stringify(admitted)).toMatchObject({ ok: true });
    if (!admitted.ok || !('deploymentId' in admitted)) throw new Error('Expected data teardown reservation');
    expect(await db.deploymentDomain.findUniqueOrThrow({ where: { id: domain.id } }))
        .toMatchObject({ state: 'active', revision: 1, deletedAt: null });
    await db.deployment.update({ where: { id: admitted.deploymentId }, data: deploymentAcceptedExecutionColumns(
        createDeploymentAcceptedExecution({ controller: { machineId: f.machine.id, installationId: f.machine.installationId! } })) });
    for (const state of ['running', 'succeeded'] as const) {
        const receipt = await db.deployment.findUniqueOrThrow({ where: { id: admitted.deploymentId } });
        const body: Omit<DeploymentTransitionInputV1, 'proof'> = { serverId, environmentId: f.environment.id,
            deploymentId: receipt.id, expectedRevision: receipt.revision, actionOperationId: receipt.actionOperationId,
            machineId: f.machine.id, installationId: f.machine.installationId!, kind: state === 'running' ? 'stage' : 'settle', state,
            ...(state === 'succeeded' ? { teardownProof: { targetLinkRevision: linked.targetLinkRevision,
                machines: [{ machineId: f.machine.id, installationId: f.machine.installationId! }], workloadAbsent: true as const,
                retainedProviderResource: false,
                steps: ['admit', 'settleDeploy', 'removeTarget', 'removeDomain', 'removeRelease', 'withdrawBindings', 'verify'] } } : {}) };
        const proof = signMachineInstallationProof({ payload: { version: 1, machineId: f.machine.id,
            installationId: f.machine.installationId!, accountId: f.owner.id, deploymentTransition: {
                serverId, environmentId: f.environment.id, deploymentId: receipt.id, actionOperationId: receipt.actionOperationId,
                expectedRevision: receipt.revision, requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body),
            } }, privateKey: f.keys.secretKey });
        expect(await inTx(tx => transitionDeploymentInTx(tx, f.owner.id, { ...body, proof }))).toMatchObject({ ok: true });
    }
    expect(await db.deploymentDomain.findUniqueOrThrow({ where: { id: domain.id } }))
        .toMatchObject({ state: 'active', revision: 1, deletedAt: null });
});

it.each([false, true].flatMap(scalar => (['unlink', 'delete'] as const).map(action => [scalar, action] as const)))(
    'accepts signed plugin teardown using its exact %s scalar/controller custody through %s', async (scalarPlacement, action) => {
    const f = await fixture();
    const subject = scalarPlacement ? await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.owner.id,
        ...publishedMachine, installationId: crypto.randomUUID() } }) : f.machine;
    const linkContent = await f.content('deployment-target-link.v1');
    const linked = await inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, { ...f.base,
        targetId: 'plugin-data', role: 'data', machines: [], targetKind: 'database',
        source: { kind: 'plugin', contribution: { pluginId: 'example.deploy', localId: 'database' } },
        ...(scalarPlacement ? { machineId: subject.id, installationId: subject.installationId! } : {}),
        ...linkContent,
    }));
    expect(linked).toMatchObject({ ok: true });
    if (!linked.ok) throw new Error('Expected plugin association');
    // Provider-resource state is a persisted boundary fixture; only the signed
    // transition below may establish its complete cleanup proof.
    await db.deploymentTargetLink.update({ where: { id: linked.targetLinkId }, data: { state: 'provisioned' } });
    const receiptContent = await f.content('deployment-receipt.v1');
    const admitted = await inTx(tx => createDeploymentInTx(tx, f.owner.id, { ...f.base,
        expectedRevision: linked.revision, targetLinkId: linked.targetLinkId,
        expectedTargetLinkRevision: linked.targetLinkRevision, reason: 'manual', requestKey: crypto.randomUUID(),
        actionOperationId: crypto.randomUUID(), ...receiptContent,
    }, 'teardown'));
    expect(admitted).toMatchObject({ ok: true });
    if (!admitted.ok || !('deploymentId' in admitted)) throw new Error('Expected teardown reservation');
    await db.deployment.update({ where: { id: admitted.deploymentId }, data: deploymentAcceptedExecutionColumns(
        createDeploymentAcceptedExecution({ controller: { machineId: f.machine.id, installationId: f.machine.installationId! } })) });
    for (const state of ['running', 'succeeded'] as const) {
        const receipt = await db.deployment.findUniqueOrThrow({ where: { id: admitted.deploymentId } });
        const body: Omit<DeploymentTransitionInputV1, 'proof'> = { serverId, environmentId: f.environment.id,
            deploymentId: receipt.id, expectedRevision: receipt.revision, actionOperationId: receipt.actionOperationId,
            machineId: f.machine.id, installationId: f.machine.installationId!, kind: state === 'running' ? 'stage' : 'settle', state,
            ...(state === 'succeeded' ? { teardownProof: { targetLinkRevision: linked.targetLinkRevision,
                machines: [{ machineId: subject.id, installationId: subject.installationId! }], workloadAbsent: true as const,
                retainedProviderResource: false,
                steps: ['admit', 'settleDeploy', 'removeTarget', 'removeDomain', 'removeRelease', 'withdrawBindings', 'verify'] } } : {}) };
        const proof = signMachineInstallationProof({ payload: { version: 1, machineId: f.machine.id,
            installationId: f.machine.installationId!, accountId: f.owner.id, deploymentTransition: {
                serverId, environmentId: f.environment.id, deploymentId: receipt.id, actionOperationId: receipt.actionOperationId,
                expectedRevision: receipt.revision, requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body),
            } }, privateKey: f.keys.secretKey });
        const transitioned = await inTx(tx => transitionDeploymentInTx(tx, f.owner.id, { ...body, proof }));
        expect(transitioned, `${state}: ${transitioned.ok ? 'accepted' : transitioned.error}`).toMatchObject({ ok: true });
    }
    const receipt = await db.deployment.findUniqueOrThrow({ where: { id: admitted.deploymentId } });
    const link = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: linked.targetLinkId } });
    const result = action === 'unlink'
        ? await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, { ...f.input,
            expectedRevision: admitted.revision, targetLinkId: link.id, expectedTargetLinkRevision: link.revision,
            requestKey: crypto.randomUUID(), teardownDeploymentId: receipt.id }))
        : await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, { ...f.base,
            expectedRevision: admitted.revision, requestKey: crypto.randomUUID(), teardownDeploymentIds: [receipt.id] }));
    expect(result).toMatchObject({ ok: true, detached: false });
    const disposed = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: link.id }, include: { machines: true } });
    expect(await inTx(tx => hasCompleteTeardownInTx(tx, disposed, undefined, null))).toBe(true);
    expect(await inTx(tx => hasCompleteTeardownInTx(tx, disposed, [receipt.id], null))).toBe(false);
});

it.each([false, true])('recognizes inherited own-server custody but never same-installation plugin placement (plugin=%s)', async plugin => {
    const f = await fixture();
    const serving = await f.receipt('succeeded');
    await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { state: 'deployed', activeDeploymentId: serving.id } });
    const linkContent = await f.content('deployment-target-link.v1');
    const successor = await inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, { ...f.base,
        targetId: plugin ? 'plugin-runtime' : 'own-server', role: 'runtime',
        machines: plugin ? [] : [{ machineId: f.machine.id, installationId: f.machine.installationId! }],
        ...(plugin ? { source: { kind: 'plugin' as const, contribution: { pluginId: 'example.deploy', localId: 'runtime' } },
            targetKind: 'platform', machineId: f.machine.id, installationId: f.machine.installationId! } : {}),
        replacesLinkId: f.link.id, expectedTargetLinkRevision: f.link.revision,
        ...linkContent,
    }));
    expect(successor).toMatchObject({ ok: true });
    if (!successor.ok) throw new Error('Expected selected successor');
    const result = await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, { ...f.input,
        expectedRevision: successor.revision, requestKey: crypto.randomUUID() }));
    expect(result).toMatchObject(plugin ? { error: 'deployment_teardown_required' } : { ok: true, detached: false });
    expect(await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } }))
        .toMatchObject({ runtimeTargetLinkId: successor.targetLinkId });
    expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: successor.targetLinkId } }))
        .toMatchObject({ detachedAt: null, ...(plugin ? { state: 'configured', activeDeploymentId: null }
            : { state: 'deployed', activeDeploymentId: serving.id }) });
});


it.each([false, true])('erases after the joined target is removed and reports a distinct provider resource that remains (%s)', async leavesPlatform => {
    const { f, serving } = await joinAndRemove();
    expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } }))
        .toMatchObject({ state: 'none', deletedAt: expect.any(Date), activeDeploymentId: null });
    expect(await db.deployment.findUnique({ where: { id: serving.id } })).toMatchObject({ state: 'succeeded' });
    expect(await inTx(tx => readDeploymentEnvironmentInTx(tx, f.owner.id, {
        serverId, environmentId: f.environment.id, includeRetainedTargetLinkCleanup: true,
    }))).toMatchObject({ ok: true, retainedTargetLinkCleanupCompleteIds: expect.arrayContaining([f.link.id]) });
    const platformEnvironment = leavesPlatform ? await db.deploymentEnvironment.create({ data: {
        projectSourceId: f.source.id, createdByAccountId: f.owner.id, protection: 'nonProduction', purpose: 'standard',
        deployerMode: 'managers', controllerMachineId: f.machine.id, ...await f.content('deployment-environment.v1'),
    } }) : null;
    const retainedPlatform = platformEnvironment ? await db.deploymentTargetLink.create({ data: {
        environmentId: platformEnvironment.id, createdByAccountId: f.owner.id, role: 'data', sourceKind: 'plugin',
        pluginId: 'example.deploy', contributionLocalId: 'db', targetKind: 'database', state: 'provisioned',
        machineId: f.machine.id, installationId: f.machine.installationId!, ...await f.content('deployment-target-link.v1'),
    } }) : null;
    if (!platformEnvironment || !retainedPlatform) {
        expect(await deleteAccountForErasure({ accountId: f.owner.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        return;
    }
    const ownedVersionId = await seedVersionRows(platformEnvironment.id, f.owner.id);
    const retained = await fixture(true);
    const retainedVersionId = await seedVersionRows(retained.environment.id, f.owner.id);
    await db.deploymentEnvironment.update({ where: { id: platformEnvironment.id }, data: { telemetryEventsEnabled: true } });
    await db.uploadedFile.create({ data: { accountId: f.owner.id, path: 'deployment-erasure-file' } });
    const removeFile = vi.spyOn(blobFiles, 'deletePublicFile').mockRejectedValue(new Error('Storage unavailable'));
    try {
        expect(await deleteAccountForErasure({ accountId: f.owner.id }))
            .toEqual({ status: 'disabled_pending_completion', deploymentsMayRemain: true });
        expect(await db.deploymentEnvironment.findUnique({ where: { id: platformEnvironment.id } })).toBeNull();
        expect(await remainingVersionRows(platformEnvironment.id, ownedVersionId)).toEqual({ versions: 0, history: 0, groups: 0 });
        expect(await remainingVersionRows(retained.environment.id, retainedVersionId)).toEqual({ versions: 1, history: 1, groups: 1 });
        expect(await db.deploymentVersion.findUniqueOrThrow({
            where: { id: retainedVersionId }, include: { history: true },
        })).toMatchObject({ createdByAccountId: null, history: [expect.objectContaining({ actorAccountId: null })] });
        expect(await deleteAccountForErasure({ accountId: f.owner.id }))
            .toEqual({ status: 'disabled_pending_completion', deploymentsMayRemain: true });
        removeFile.mockResolvedValue(undefined);
        expect(await deleteAccountForErasure({ accountId: f.owner.id }))
            .toEqual({ status: 'deleted', deploymentsMayRemain: true, unconfirmedExternalSteps: ['hosted_analytics'] });
        expect(await db.account.findUnique({ where: { id: f.owner.id }, select: { id: true } })).toBeNull();
    } finally {
        removeFile.mockRestore();
    }
});

it.each(['unaccepted', 'accepted-before-start', 'started', 'serving', 'earlier-attempt'] as const)(
    'deletes a failed-only own-server Environment only when the attempt never acquired native custody (%s)', async variant => {
        const f = await fixture();
        if (variant === 'earlier-attempt') await f.receipt('failed');
        const receipt = await f.receipt('failed');
        const accepted = deploymentAcceptedExecutionColumns(createDeploymentAcceptedExecution({
            controller: { machineId: f.machine.id, installationId: f.machine.installationId! },
        }));
        const needsNoTeardown = variant === 'unaccepted' || variant === 'accepted-before-start';
        await db.deployment.update({ where: { id: receipt.id }, data: { settledAt: new Date(),
            ...(variant === 'accepted-before-start' || variant === 'started' ? accepted : {}),
            ...(variant === 'started' ? { startedAt: new Date() } : {}) } });
        if (variant === 'serving') {
            const serving = await f.receipt('succeeded');
            await db.deploymentTargetLink.update({ where: { id: f.link.id },
                data: { activeDeploymentId: serving.id, state: 'deployed' } });
        }
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const response = await app.inject({ method: 'POST',
                url: `/v1/deployments/environments/${f.environment.id}/delete`,
                headers: { 'x-test-user-id': f.owner.id }, payload: { ...f.base, teardownDeploymentIds: [receipt.id] } });
            expect(response.statusCode, response.body).toBe(needsNoTeardown ? 200 : 409);
            expect(response.json()).toMatchObject(needsNoTeardown ? { ok: true, detached: false }
                : { ok: false, error: 'deployment_teardown_required' });
        });
        const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } });
        expect(environment.deletedAt !== null).toBe(needsNoTeardown);

        if (variant === 'started') {
            const cleanup = await f.receipt('running', 'teardown');
            await db.deployment.update({ where: { id: cleanup.id }, data: accepted });
            const machineId = f.machine.id;
            const installationId = f.machine.installationId!;
            const body: Omit<DeploymentTransitionInputV1, 'proof'> = { serverId, environmentId: f.environment.id,
                deploymentId: cleanup.id, expectedRevision: cleanup.revision, actionOperationId: cleanup.actionOperationId,
                machineId, installationId, kind: 'settle', state: 'succeeded',
                teardownProof: { targetLinkRevision: f.link.revision, machines: [{ machineId, installationId }], workloadAbsent: true,
                    retainedProviderResource: false,
                    steps: ['admit', 'settleDeploy', 'removeTarget', 'removeDomain', 'removeRelease', 'withdrawBindings', 'verify'] } };
            const proof = signMachineInstallationProof({ payload: { version: 1, machineId, installationId, accountId: f.owner.id,
                deploymentTransition: { serverId, environmentId: f.environment.id, deploymentId: cleanup.id, actionOperationId: cleanup.actionOperationId,
                    expectedRevision: cleanup.revision, requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body) },
            }, privateKey: f.keys.secretKey });
            expect(await inTx(tx => transitionDeploymentInTx(tx, f.owner.id, { ...body, proof }))).toMatchObject({ ok: true });
            expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, { ...f.base, requestKey: crypto.randomUUID(),
                teardownDeploymentIds: [cleanup.id] }))).toMatchObject({ ok: true, detached: false });
        }
    },
);

it.each([false, true])('removes a never-deployed Environment through teardown without a receipt, and refuses other-target work (deployed=%s)', async deployed => {
    const f = await fixture();
    if (deployed) {
        const receipt = await f.receipt('succeeded');
        const other = await db.deploymentTargetLink.create({ data: { ...f.link,
            id: crypto.randomUUID(), state: 'deployed', activeDeploymentId: receipt.id,
            machines: { create: [{ machineId: f.machine.id, installationId: f.machine.installationId!, position: 0, state: 'active' }] } } });
        await db.deployment.update({ where: { id: receipt.id }, data: { targetLinkId: other.id } });
    }
    const payload = { ...f.input, reason: 'manual', removeEnvironment: true, nothingDeployed: true, volumes: [] };
    await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
        const send = (accountId: string) => app.inject({ method: 'POST',
            url: `/v1/deployments/environments/${f.environment.id}/teardown`,
            headers: { 'x-test-user-id': accountId }, payload });
        expect((await send(f.reader.id)).statusCode).toBe(403);
        expect((await send(f.foreign.id)).statusCode).toBe(404);
        const response = await send(f.owner.id);
        expect(response.statusCode, response.body).toBe(deployed ? 409 : 200);
        expect(response.json()).toMatchObject(deployed ? { ok: false, error: 'deployment_teardown_required' }
            : { ok: true, nothingDeployed: true, environmentRemoved: true });
        if (!deployed) expect((await send(f.owner.id)).json()).toEqual(response.json());
    });
    const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } });
    if (deployed) expect(environment.deletedAt).toBeNull();
    else expect(environment.deletedAt).not.toBeNull();
    expect(await db.deployment.count({ where: { environmentId: f.environment.id } })).toBe(deployed ? 1 : 0);
});

it('teardown plain detach keeps manager-only removal and retained failed receipt', async () => {
    const f = await fixture();
    const receipt = await f.receipt('failed');
    const deployer = await db.account.create({ data: { encryptionMode: 'plain' } });
    await db.userRelationship.create({ data: { fromUserId: f.owner.id, toUserId: deployer.id, status: 'friend' } });
    await db.projectSource.update({ where: { id: f.source.id }, data: { audience: [
        { principal: { kind: 'account', accountId: f.reader.id }, level: 'view' },
        { principal: { kind: 'account', accountId: deployer.id }, level: 'view' },
    ] } });
    await db.deploymentEnvironmentDeployer.create({ data: { environmentId: f.environment.id,
        purpose: 'deploy', principalKind: 'account', principalId: deployer.id, createdByAccountId: f.owner.id } });
    await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: { deployerMode: 'chosen' } });
    await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { sourceKind: 'plugin',
        hostTargetId: null, pluginId: 'example.platform', contributionLocalId: 'runtime', targetKind: 'platform',
        machineId: f.machine.id, installationId: f.machine.installationId } });
    await db.deploymentTargetLinkMachine.deleteMany({ where: { targetLinkId: f.link.id } });
    const payload = { ...f.input, reason: 'manual', detachKeepRunning: true };
    await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
        const send = (accountId: string) => app.inject({ method: 'POST',
            url: `/v1/deployments/environments/${f.environment.id}/teardown`,
            headers: { 'x-test-user-id': accountId }, payload });
        expect((await send(f.reader.id)).statusCode).toBe(403);
        const readable = await app.inject({ method: 'POST', url: '/v1/deployments/environments/access',
            headers: { 'x-test-user-id': deployer.id }, payload: { serverId, environmentIds: [f.environment.id] } });
        expect(readable.json(), readable.body).toMatchObject({ ok: true,
            items: [{ environmentId: f.environment.id, read: true, deploy: true }] });
        expect((await send(deployer.id)).statusCode).toBe(403);
        expect((await send(f.foreign.id)).statusCode).toBe(404);
        const response = await send(f.owner.id);
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ ok: true, environmentId: f.environment.id,
            targetLinkId: f.link.id, targetLinkRevision: f.link.revision + 1, detached: true });
        expect((await send(f.owner.id)).json()).toEqual(response.json());
    });
    expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } }))
        .toMatchObject({ detachedAt: expect.any(Date), deletedAt: expect.any(Date) });
    expect(await db.deployment.findUniqueOrThrow({ where: { id: receipt.id } })).toMatchObject({ state: 'failed' });
    expect(await db.deployment.count({ where: { environmentId: f.environment.id } })).toBe(1);
});

async function settleSignedTeardown(f: Awaited<ReturnType<typeof fixture>>, {
    deploymentId, targetLinkRevision, members, retainedProviderResource = false,
}: {
    deploymentId: string;
    targetLinkRevision: number;
    members: [{ machineId: string; installationId: string }, ...{ machineId: string; installationId: string }[]];
    retainedProviderResource?: boolean;
}) {
    const [controller] = members;
    await db.deployment.update({ where: { id: deploymentId }, data: deploymentAcceptedExecutionColumns(
        createDeploymentAcceptedExecution({ controller })) });
    for (const state of ['running', 'succeeded'] as const) {
        const receipt = await db.deployment.findUniqueOrThrow({ where: { id: deploymentId } });
        const body: Omit<DeploymentTransitionInputV1, 'proof'> = { serverId, environmentId: f.environment.id,
            deploymentId: receipt.id, expectedRevision: receipt.revision, actionOperationId: receipt.actionOperationId,
            ...controller, kind: state === 'running' ? 'stage' : 'settle', state,
            ...(state === 'succeeded' ? { teardownProof: { targetLinkRevision, machines: members, workloadAbsent: true as const,
                retainedProviderResource,
                steps: ['admit', 'settleDeploy', 'removeTarget', 'removeDomain', 'removeRelease', 'withdrawBindings', 'verify'] } } : {}) };
        const proof = signMachineInstallationProof({ payload: { version: 1, ...controller, accountId: f.owner.id, deploymentTransition: {
            serverId, environmentId: f.environment.id, deploymentId: receipt.id, actionOperationId: receipt.actionOperationId,
            expectedRevision: receipt.revision, requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body),
        } }, privateKey: f.keys.secretKey });
        const transitioned = await inTx(tx => transitionDeploymentInTx(tx, f.owner.id, { ...body, proof }));
        if (!transitioned.ok) throw new Error(`Expected ${state} ${JSON.stringify(transitioned)}`);
    }
}

it.each([false, true])('deletes after confirmed teardown without a Machine grant only if the provider retained no resource (retained=%s)', async retainedProviderResource => {
    const f = await fixture();
    const serving = await f.receipt('succeeded');
    await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { state: 'deployed', activeDeploymentId: serving.id } });
    const teardown = await f.receipt('queued', 'teardown');
    await settleSignedTeardown(f, { deploymentId: teardown.id, targetLinkRevision: f.link.revision,
        members: [{ machineId: f.machine.id, installationId: f.machine.installationId! }], retainedProviderResource });
    await db.machine.update({ where: { id: f.machine.id }, data: { revokedAt: new Date(), active: false } });
    const result = await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, {
        ...f.base, teardownDeploymentIds: [teardown.id],
    }));
    const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } });
    if (retainedProviderResource) {
        expect(result).toMatchObject({ ok: false, error: 'machine_unavailable' });
        expect(environment.deletedAt).toBeNull();
    } else {
        expect(result).toMatchObject({ ok: true, detached: false });
        expect(environment.deletedAt).toBeInstanceOf(Date);
    }
});

it('admits a fresh signed preview close Run on the original receipt and removes the environment', async () => {
    const f = await fixture();
    const linkContent = await f.content('deployment-target-link.v1');
    const linked = await inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, { ...f.base,
        targetId: 'preview-branch', role: 'data', machines: [], targetKind: 'database',
        source: { kind: 'plugin', contribution: { pluginId: 'example.deploy', localId: 'database' } }, ...linkContent,
    }));
    if (!linked.ok) throw new Error(JSON.stringify(linked));
    await db.deploymentTargetLink.update({ where: { id: linked.targetLinkId }, data: { state: 'provisioned' } });
    const startClose = () => db.automationRun.create({ data: { accountId: f.owner.id, linkedAccountId: f.owner.id,
        originKind: 'direct', causeKind: null,
        state: 'running', scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'pending',
        workflowAcceptedSnapshotEnvelope: '{}' } });
    const first = await startClose();
    const firstRequestId = crypto.randomUUID();
    const controller = { machineId: f.machine.id, installationId: f.machine.installationId! };
    const binding = ExternalActionExecutionAuthorizationBindingV1Schema.parse({
        accountId: f.owner.id, authentication: { kind: 'account', tokenEpoch: 0 },
        serverIdentityId: serverId, custodianAccountId: f.owner.id, ...controller,
        actionId: 'deployments.teardown', requestId: firstRequestId, requestEnvelopeDigest: 'A'.repeat(43),
        environmentId: f.environment.id, target: { kind: 'machine', machineId: f.machine.id },
        workflowActionOrigin: { runId: first.id, requestId: firstRequestId },
    });
    const input = { ...f.input, expectedRevision: linked.revision, targetLinkId: linked.targetLinkId,
        expectedTargetLinkRevision: linked.targetLinkRevision, actionOperationId: crypto.randomUUID(),
        reason: 'previewClosed' as const, ...await f.content('deployment-receipt.v1') };
    const admitted = await inTx(tx => createDeploymentInTx(tx, f.owner.id, input, 'teardown', {}, binding));
    if (!admitted.ok || !('deploymentId' in admitted)) throw new Error(JSON.stringify(admitted));
    const continuation = { deploymentId: admitted.deploymentId, environmentId: f.environment.id,
        actionOperationId: input.actionOperationId, installationId: controller.installationId };
    await db.deployment.update({ where: { id: admitted.deploymentId }, data: { state: 'failed', settledAt: new Date() } });
    const fresh = await startClose();
    const retryRequestId = crypto.randomUUID();
    const retry = { ...binding, requestId: retryRequestId, requestEnvelopeDigest: 'B'.repeat(43),
        workflowActionOrigin: { runId: fresh.id, requestId: retryRequestId } };
    const next = { ...input, actionOperationId: crypto.randomUUID() };
    expect(await inTx(tx => createDeploymentInTx(tx, f.reader.id, next, 'teardown', {}, { ...retry, accountId: f.reader.id })))
        .toMatchObject({ ok: false, error: 'deployment_access_denied' });
    expect(await inTx(tx => createDeploymentInTx(tx, f.owner.id, next, 'teardown', {}, retry)))
        .toMatchObject({ ok: true, deploymentId: admitted.deploymentId, state: 'failed' });
    expect(await inTx(tx => readAcceptedDeploymentReceiptInTx(tx, retry, continuation)))
        .toMatchObject({ id: admitted.deploymentId });
    expect(await inTx(tx => readAcceptedDeploymentReceiptInTx(tx, binding, continuation))).toBeNull();
    await settleSignedTeardown(f, { deploymentId: admitted.deploymentId, targetLinkRevision: linked.targetLinkRevision,
        members: [controller], retainedProviderResource: true });
    expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, { ...f.base,
        expectedRevision: admitted.revision, requestKey: crypto.randomUUID(), teardownDeploymentIds: [admitted.deploymentId],
    }))).toMatchObject({ ok: true, detached: false });
    expect(await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } }))
        .toMatchObject({ deletedAt: expect.any(Date) });
});

type FleetMember = { machineId: string; installationId: string };

async function withFleetDisposition(run: (fleet: {
    f: Awaited<ReturnType<typeof fixture>>;
    a: FleetMember;
    b: FleetMember;
    addMachine: () => Promise<FleetMember>;
    select: (machines: FleetMember[], drainedDeploymentId?: string) => Promise<string>;
    detach: () => Promise<void>;
    stopAndUnlink: () => Promise<void>;
    deleteUnlinked: () => Promise<void>;
    deploy: () => Promise<string>;
    drain: (member: FleetMember) => Promise<string>;
    failTeardown: (targetLinkId: string, member: FleetMember) => Promise<string>;
    remove: (mode: 'delete' | 'combined', expected: 'removed' | 'refused') => Promise<void>;
}) => Promise<void>) {
    const f = await fixture();
    await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: { buildMachineId: f.machine.id } });
    const addMachine = async () => {
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.owner.id,
            ...publishedMachine, installationId: crypto.randomUUID() } });
        return { machineId: machine.id, installationId: machine.installationId! };
    };
    const a = { machineId: f.machine.id, installationId: f.machine.installationId! };
    const b = await addMachine();
    const target = { kind: 'machine', machineId: a.machineId } as const;
    const url = `/v1/deployments/environments/${f.environment.id}`;
    const headers = { 'x-test-user-id': f.owner.id };
    const environment = () => db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } });
    const current = async () => {
        const row = await environment();
        const link = row.runtimeTargetLinkId ? await db.deploymentTargetLink.findUniqueOrThrow({
            where: { id: row.runtimeTargetLinkId }, include: { machines: { orderBy: { position: 'asc' } } },
        }) : null;
        return { input: { ...f.base, expectedRevision: row.revision, requestKey: crypto.randomUUID() }, link };
    };

    await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
        await withAuthenticatedTestApp(registerDeploymentRoutes, async real => {
            const post = (path: string, payload: object) => app.inject({ method: 'POST', url: url + path, headers, payload });
            const select = async (machines: FleetMember[], drainedDeploymentId?: string) => {
                const { input, link } = await current();
                const linked = await post('/targets', { ...input, targetId: 'own-server', role: 'runtime', machines,
                    ...link && { replacesLinkId: link.id, expectedTargetLinkRevision: link.revision },
                    ...drainedDeploymentId && { drainedDeploymentId }, ...await f.content('deployment-target-link.v1') });
                expect(linked.statusCode, linked.body).toBe(200);
                const result = DeploymentTargetLinkResultV1Schema.parse(linked.json());
                if (!result.ok) throw new Error(linked.body);
                return result.targetLinkId;
            };
            const detach = async () => {
                const { input, link } = await current();
                if (!link) throw new Error('Expected selected fleet');
                const result = await post(`/targets/${link.id}/unlink`, { ...input, targetLinkId: link.id,
                    expectedTargetLinkRevision: link.revision, detachKeepRunning: true });
                expect(result.statusCode, result.body).toBe(200);
                expect(result.json()).toMatchObject({ ok: true, detached: true });
            };
            const operate = async (operation: 'deploy' | 'teardown', options: {
                member?: FleetMember; combined?: true; failedTargetLinkId?: string; refused?: true;
            } = {}) => {
                const { input, link: selected } = await current();
                const link = options.failedTargetLinkId ? await db.deploymentTargetLink.findUniqueOrThrow({
                    where: { id: options.failedTargetLinkId }, include: { machines: { orderBy: { position: 'asc' } } },
                }) : selected;
                if (!link) throw new Error('Expected selected fleet');
                const intent = { ...input, targetLinkId: link.id, expectedTargetLinkRevision: link.revision,
                    ...operation === 'teardown' && { reason: 'manual' as const },
                    ...options.member && { machines: [options.member.machineId] },
                    ...options.combined && { removeEnvironment: true }, ...await f.content('deployment-receipt.v1') };
                const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: intent };
                const actionId = operation === 'deploy' ? 'deployments.deploy' : 'deployments.teardown';
                const authorization = await auth.mintExternalActionExecutionAuthorization({
                    serverIdentityId: serverId, accountId: f.owner.id, authentication: { kind: 'account', tokenEpoch: f.owner.tokenEpoch },
                    actionId, machineId: a.machineId, target, requestId: envelope.requestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                }, { input: intent });
                const actionOperationId = crypto.randomUUID();
                const payload = { ...intent, actionOperationId };
                const path = `${url}/${operation}`;
                const response = await real.inject({ method: 'POST', url: path, payload, headers: {
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                        authorizationToken: authorization.token, effectActionId: actionId, target, installationId: a.installationId,
                        requestId: envelope.requestId, method: 'POST', path, body: payload, privateKey: f.keys.secretKey }),
                } });
                expect(response.statusCode, response.body).toBe(options.refused ? 409 : 200);
                if (options.refused) {
                    expect(response.json()).toMatchObject({ ok: false, error: 'deployment_teardown_required' });
                    return '';
                }
                const receipt = DeploymentReceiptResultV1Schema.parse(response.json());
                if (!receipt.ok || !('deploymentId' in receipt)) throw new Error(response.body);
                const { deploymentId } = receipt;
                const transition = async (body: Omit<DeploymentTransitionInputV1, 'proof'>) => {
                    const transitioned = await post(`/deployments/${deploymentId}/transitions`, { ...body, proof: signMachineInstallationProof({
                        privateKey: f.keys.secretKey, payload: { version: 1, ...a, accountId: f.owner.id, deploymentTransition: {
                            serverId, environmentId: f.environment.id, deploymentId, actionOperationId,
                            expectedRevision: body.expectedRevision, requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body),
                        } },
                    }) });
                    expect(transitioned.statusCode, transitioned.body).toBe(200);
                    return transitioned.json();
                };
                const stage = { serverId, environmentId: f.environment.id, deploymentId, actionOperationId,
                    ...a, expectedRevision: receipt.deploymentRevision, kind: 'stage', state: 'running' } as const;
                const running = DeploymentReceiptResultV1Schema.parse(await transition(stage));
                if (!running.ok || !('deploymentRevision' in running)) throw new Error('Expected running receipt');
                const state = options.failedTargetLinkId ? 'failed' : 'succeeded';
                const machines = options.member ? [options.member] : link.machines.map(({ machineId, installationId }) => ({ machineId, installationId }));
                const [first, ...rest] = machines;
                if (!first) throw new Error('Expected at least one fleet member');
                const settled = await transition({ ...stage, kind: 'settle', state, expectedRevision: running.deploymentRevision,
                    ...state === 'succeeded' && (operation === 'deploy' ? { expectedTargetLinkRevision: link.revision } : {
                        teardownProof: { targetLinkRevision: link.revision, machines: [first, ...rest], workloadAbsent: true,
                            retainedProviderResource: false, steps: ['admit', 'settleDeploy', 'removeTarget', 'removeDomain',
                                'removeRelease', 'withdrawBindings', 'verify'] },
                    }),
                });
                expect(settled).toMatchObject({ ok: true, state, ...options.combined && { environmentRemoved: true } });
                return deploymentId;
            };
            const remove = async (mode: 'delete' | 'combined', expected: 'removed' | 'refused') => {
                const refused = expected === 'refused';
                if (mode === 'combined') {
                    await operate('teardown', { combined: true, ...refused && { refused: true } });
                } else {
                    const deploymentId = await operate('teardown');
                    const stopped = await current();
                    expect(stopped.link).toMatchObject({ state: 'configured', activeDeploymentId: null });
                    // The read a person's Delete review consumes answers as the deletion itself decides.
                    const review = await app.inject({ method: 'GET', url: `${url}?serverId=${serverId}&includeRetainedTargetLinkCleanup=true`, headers });
                    expect(review.statusCode, review.body).toBe(200);
                    const complete: string[] = review.json().retainedTargetLinkCleanupCompleteIds;
                    const live = await db.deploymentTargetLink.findMany({ where: { environmentId: f.environment.id,
                        deletedAt: null, detachedAt: null }, select: { id: true } });
                    expect(live.every(link => complete.includes(link.id))).toBe(!refused);
                    const result = await post('/delete', { ...stopped.input, teardownDeploymentIds: [deploymentId] });
                    expect(result.statusCode, result.body).toBe(refused ? 409 : 200);
                    expect(result.json()).toMatchObject(refused ? { ok: false, error: 'deployment_teardown_required' } : { ok: true });
                }
                expect((await environment()).deletedAt).toEqual(refused ? null : expect.any(Date));
                const list = await app.inject({ method: 'GET', url: `/v1/deployments/environments?serverId=${serverId}&environmentIds=${f.environment.id}`, headers });
                expect(list.statusCode, list.body).toBe(200);
                expect(list.json()).toMatchObject({ items: refused ? [expect.objectContaining({ id: f.environment.id })] : [] });
            };
            const stopAndUnlink = async () => {
                const teardownDeploymentId = await operate('teardown');
                const { input, link } = await current();
                if (!link) throw new Error('Expected selected fleet');
                const result = await post(`/targets/${link.id}/unlink`, { ...input, targetLinkId: link.id,
                    expectedTargetLinkRevision: link.revision, teardownDeploymentId });
                expect(result.statusCode, result.body).toBe(200);
                expect((await environment()).runtimeTargetLinkId).toBeNull();
            };
            const deleteUnlinked = async () => {
                const { input } = await current();
                const result = await post('/delete', input);
                expect(result.statusCode, result.body).toBe(200);
                expect(DeploymentEnvironmentDeleteResultV1Schema.parse(result.json())).toMatchObject({ ok: true });
                expect((await environment()).deletedAt).toEqual(expect.any(Date));
            };
            await run({ f, a, b, addMachine, select, detach, stopAndUnlink, deleteUnlinked, deploy: () => operate('deploy'),
                drain: member => operate('teardown', { member }),
                failTeardown: (failedTargetLinkId, member) => operate('teardown', { failedTargetLinkId, member }), remove });
        }, { authentication: 'real' });
    });
}

it.each(['delete', 'combined'] as const)('removes a stopped app via %s after four signed fleet reductions', async mode => {
    await withFleetDisposition(async fleet => {
        await fleet.deploy();
        for (let resize = 0; resize < 4; resize++) {
            await fleet.select([fleet.a, fleet.b]);
            if (resize === 0 || resize === 3) await fleet.deploy();
            await fleet.select([fleet.a], await fleet.drain(fleet.b));
        }
        const links = await db.deploymentTargetLink.findMany({ where: { environmentId: fleet.f.environment.id },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
        expect(links).toHaveLength(9);
        expect(links.map(link => link.predecessorTargetLinkId)).toEqual([null, ...links.slice(0, -1).map(link => link.id)]);
        expect(links.every(link => link.state === 'deployed' && link.deletedAt === null)).toBe(true);
        await fleet.remove(mode, 'removed');
        expect(await db.deploymentTargetLink.count({ where: { environmentId: fleet.f.environment.id, deletedAt: null } })).toBe(0);
    });
});

it('carries a member drain across an earlier fleet link without its own teardown receipt', async () => {
    await withFleetDisposition(async fleet => {
        await fleet.deploy();
        await fleet.select([fleet.a, fleet.b]);
        await fleet.deploy();
        await fleet.select([fleet.b, fleet.a]);
        await fleet.select([fleet.a], await fleet.drain(fleet.b));
        await fleet.remove('delete', 'removed');
    });
});

it.each(['kept running', 'failed drain', 'separate server'] as const)('refuses Environment removal when a historical workload is unresolved (%s)', async cause => {
    await withFleetDisposition(async fleet => {
        await fleet.deploy();
        const predecessor = await fleet.select([fleet.a, fleet.b]);
        await fleet.deploy();
        if (cause === 'kept running') {
            await fleet.select([fleet.a, fleet.b, await fleet.addMachine()]);
            await fleet.detach();
            await fleet.select([fleet.a]);
        } else if (cause === 'failed drain') {
            const drain = await fleet.drain(fleet.b);
            await fleet.select([fleet.a], drain);
            await fleet.failTeardown(predecessor, fleet.b);
        } else {
            await fleet.select([await fleet.addMachine()]);
        }
        await fleet.deploy();
        await fleet.remove('combined', 'refused');
        await fleet.remove('delete', 'refused');
    });
});

it.each(['delete', 'combined'] as const)('independent review: refuses %s after a newer failed teardown on an inherited predecessor', async mode => {
    await withFleetDisposition(async fleet => {
        await fleet.deploy();
        const predecessor = await fleet.select([fleet.a, fleet.b]);
        await fleet.deploy();
        await fleet.select([fleet.b, fleet.a]);
        await fleet.select([fleet.a], await fleet.drain(fleet.b));
        await fleet.failTeardown(predecessor, fleet.b);
        await fleet.remove(mode, 'refused');
    });
});

it('independent review: deletes after repeated drains, stop and unlink', async () => {
    await withFleetDisposition(async fleet => {
        await fleet.deploy();
        for (let cycle = 0; cycle < 2; cycle++) {
            await fleet.select([fleet.a, fleet.b]);
            await fleet.deploy();
            await fleet.select([fleet.a], await fleet.drain(fleet.b));
        }
        await fleet.stopAndUnlink();
        await fleet.deleteUnlinked();
    });
});

it('independent review: refuses removal after redeploying a drained member and moving away', async () => {
    await withFleetDisposition(async fleet => {
        await fleet.deploy();
        await fleet.select([fleet.a, fleet.b]);
        await fleet.deploy();
        await fleet.select([fleet.a], await fleet.drain(fleet.b));
        await fleet.select([fleet.a, fleet.b]);
        await fleet.deploy();
        await fleet.select([await fleet.addMachine()]);
        await fleet.deploy();
        await fleet.remove('delete', 'refused');
    });
});

async function joinAndRemove(options: {
    unlinkPredecessorFirst?: boolean;
    retainedProviderResource?: boolean;
    uncoveredPredecessor?: boolean;
} = {}) {
    const f = await fixture();
    await db.projectSource.update({ where: { id: f.source.id }, data: { audience: [] } });
    const serving = await f.receipt('succeeded');
    await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { state: 'deployed', activeDeploymentId: serving.id } });
    const joinedMachine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.owner.id,
        ...publishedMachine, installationId: crypto.randomUUID() } });
    const controller = { machineId: f.machine.id, installationId: f.machine.installationId! };
    const members: [typeof controller, typeof controller] = [
        controller, { machineId: joinedMachine.id, installationId: joinedMachine.installationId! },
    ];
    const joinedContent = await f.content('deployment-target-link.v1');
    const joined = await inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, { ...f.base, targetId: 'own-server',
        role: 'runtime', replacesLinkId: f.link.id, expectedTargetLinkRevision: f.link.revision, machines: members, ...joinedContent }));
    if (!joined.ok) throw new Error(`Expected Fleet Join ${JSON.stringify(joined)}`);
    let environmentRevision = joined.revision;
    if (options.unlinkPredecessorFirst) {
        const predecessor = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } });
        const unlinked = await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, { ...f.input,
            expectedRevision: environmentRevision, expectedTargetLinkRevision: predecessor.revision, requestKey: crypto.randomUUID() }));
        if (!unlinked.ok) throw new Error(`Expected inherited unlink ${JSON.stringify(unlinked)}`);
        environmentRevision = unlinked.revision;
    }
    const successorLink = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: joined.targetLinkId } });
    const teardownContent = await f.content('deployment-receipt.v1');
    if (options.uncoveredPredecessor) {
        const extra = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.owner.id,
            ...publishedMachine, installationId: crypto.randomUUID() } });
        await db.deploymentTargetLinkMachine.create({ data: { targetLinkId: f.link.id, machineId: extra.id,
            installationId: extra.installationId!, position: 1, state: 'active' } });
    }
    const removal = { ...f.base, expectedRevision: environmentRevision, targetLinkId: joined.targetLinkId,
        expectedTargetLinkRevision: successorLink.revision, requestKey: crypto.randomUUID(),
        actionOperationId: crypto.randomUUID(), reason: 'manual' as const, ...teardownContent };
    if (options.uncoveredPredecessor) {
        expect(await inTx(tx => createDeploymentInTx(tx, f.owner.id, { ...removal, removeEnvironment: true }, 'teardown')))
            .toMatchObject({ ok: false, error: 'deployment_teardown_required' });
    }
    const admitted = await inTx(tx => createDeploymentInTx(tx, f.owner.id, {
        ...removal, ...(options.uncoveredPredecessor ? {} : { removeEnvironment: true as const }),
    }, 'teardown'));
    if (!admitted.ok || !('deploymentId' in admitted)) throw new Error(`Expected selected teardown admission ${JSON.stringify(admitted)}`);
    await settleSignedTeardown(f, { deploymentId: admitted.deploymentId, targetLinkRevision: successorLink.revision,
        members, retainedProviderResource: options.retainedProviderResource === true });
    const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } });
    expect(environment.deletedAt).toEqual(options.uncoveredPredecessor ? null : expect.any(Date));
    return { f, serving, removalId: admitted.deploymentId, successorId: joined.targetLinkId };
}

it('SEC: reports what may remain when the predecessor holds an installation the removed successor never covered', async () => {
    const { f } = await joinAndRemove({ uncoveredPredecessor: true });
    expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } }))
        .toMatchObject({ deletedAt: null, state: 'deployed' });
    const result = await deleteAccountForErasure({ accountId: f.owner.id });
    expect(result, JSON.stringify(result)).toEqual({ status: 'deleted', unconfirmedExternalSteps: [], deploymentsMayRemain: true });
});

it.each(['failed', 'stale'] as const)('SEC: reports what may remain when the removal receipt is %s', async variant => {
    const { f, removalId, successorId } = await joinAndRemove();
    if (variant === 'failed') {
        await db.deployment.update({ where: { id: removalId }, data: { state: 'failed' } });
    } else {
        await db.deploymentTargetLink.update({ where: { id: successorId }, data: { revision: { increment: 1 } } });
    }
    const result = await deleteAccountForErasure({ accountId: f.owner.id });
    expect(result, JSON.stringify(result)).toEqual({ status: 'deleted', unconfirmedExternalSteps: [], deploymentsMayRemain: true });
});

it('SEC: reports what may remain when the removed successor retained its provider resource', async () => {
    const { f } = await joinAndRemove({ retainedProviderResource: true });
    const result = await deleteAccountForErasure({ accountId: f.owner.id });
    expect(result, JSON.stringify(result)).toEqual({ status: 'deleted', unconfirmedExternalSteps: [], deploymentsMayRemain: true });
});

async function readRemaining(accountId: string) {
    const decision = await inTx(tx => purgeRetiredAccountDeploymentGraphInTx(tx, { accountId, preflight: true }));
    if (decision.status !== 'ok') throw new Error(`Expected admitted erasure ${JSON.stringify(decision)}`);
    return decision.remainingDeployments;
}

async function relinkOriginalMachineAfterDetach() {
    const f = await fixture();
    await db.projectSource.update({ where: { id: f.source.id }, data: { audience: [] } });
    const serving = await f.receipt('succeeded');
    await db.deploymentTargetLink.update({ where: { id: f.link.id },
        data: { state: 'deployed', activeDeploymentId: serving.id } });
    const otherMachine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.owner.id,
        ...publishedMachine, installationId: crypto.randomUUID() } });
    const replacementContent = await f.content('deployment-target-link.v1');
    const replacement = await inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, { ...f.base,
        targetId: 'own-server', role: 'runtime', replacesLinkId: f.link.id, expectedTargetLinkRevision: f.link.revision,
        machines: [{ machineId: otherMachine.id, installationId: otherMachine.installationId! }],
        ...replacementContent }));
    if (!replacement.ok) throw new Error(JSON.stringify(replacement));
    const detached = await inTx(tx => unlinkDeploymentTargetInTx(tx, f.owner.id, { ...f.base,
        expectedRevision: replacement.revision, targetLinkId: replacement.targetLinkId,
        expectedTargetLinkRevision: replacement.targetLinkRevision, requestKey: crypto.randomUUID(), detachKeepRunning: true }));
    if (!detached.ok) throw new Error(JSON.stringify(detached));
    expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: replacement.targetLinkId } }))
        .toMatchObject({ deletedAt: expect.any(Date), detachedAt: expect.any(Date) });
    const freshContent = await f.content('deployment-target-link.v1');
    const member = { machineId: f.machine.id, installationId: f.machine.installationId! };
    const fresh = await inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, { ...f.base,
        expectedRevision: detached.revision, requestKey: crypto.randomUUID(), targetId: 'own-server', role: 'runtime',
        machines: [member], ...freshContent }));
    if (!fresh.ok) throw new Error(JSON.stringify(fresh));
    return { f, fresh, member };
}

it('discloses a running predecessor after the replacement is detached and the original Machine is linked again', async () => {
    const { f } = await relinkOriginalMachineAfterDetach();
    expect(await readRemaining(f.owner.id)).toEqual([expect.objectContaining({
        environmentId: f.environment.id, targetLinkId: f.link.id, place: 'computer', machineIds: [f.machine.id],
    })]);
    expect(await deleteAccountForErasure({ accountId: f.owner.id })).toEqual({
        status: 'deleted', unconfirmedExternalSteps: [], deploymentsMayRemain: true,
    });
});

it.each(['delete after teardown', 'remove with teardown'] as const)(
    'allows Environment %s when a fresh Link deploys on the original Machine after detach',
    async mode => {
        const { f, fresh, member } = await relinkOriginalMachineAfterDetach();
        const active = await f.receipt('succeeded', 'deploy', { targetLinkId: fresh.targetLinkId, requestedAt: new Date() });
        await db.deploymentTargetLink.update({ where: { id: fresh.targetLinkId },
            data: { state: 'deployed', activeDeploymentId: active.id, machines: { updateMany: { where: member, data: { state: 'active' } } } } });
        expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } }))
            .toMatchObject({ deletedAt: null, detachedAt: null, state: 'deployed' });

        const teardownContent = await f.content('deployment-receipt.v1');
        const admitted = await inTx(tx => createDeploymentInTx(tx, f.owner.id, {
            ...f.base, expectedRevision: fresh.revision, targetLinkId: fresh.targetLinkId,
            expectedTargetLinkRevision: fresh.targetLinkRevision, requestKey: crypto.randomUUID(),
            actionOperationId: crypto.randomUUID(), reason: 'manual', ...teardownContent,
            ...(mode === 'remove with teardown' ? { removeEnvironment: true } : {}),
        }, 'teardown'));
        if (!admitted.ok || !('deploymentId' in admitted)) throw new Error(`Expected teardown admission ${JSON.stringify(admitted)}`);
        await settleSignedTeardown(f, { deploymentId: admitted.deploymentId, targetLinkRevision: fresh.targetLinkRevision, members: [member] });
        if (mode === 'delete after teardown') {
            const current = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } });
            const deleted = await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, { ...f.base,
                expectedRevision: current.revision, requestKey: crypto.randomUUID(), teardownDeploymentIds: [admitted.deploymentId] }));
            expect(deleted, JSON.stringify(deleted)).toMatchObject({ ok: true, detached: false });
        }
        expect(await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } }))
            .toMatchObject({ deletedAt: expect.any(Date) });
        expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } }))
            .toMatchObject({ deletedAt: expect.any(Date), state: 'none', activeDeploymentId: null });
    },
);

it('erases after unlinking the inherited predecessor and signing successor removal', async () => {
    const { f } = await joinAndRemove({ unlinkPredecessorFirst: true });
    expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } }))
        .toMatchObject({ state: 'none', deletedAt: expect.any(Date), activeDeploymentId: null });
    const result = await deleteAccountForErasure({ accountId: f.owner.id });
    expect(result, JSON.stringify(result)).toMatchObject({ status: 'deleted' });
});

it.each(['delete-environment', 'account-cleanup'] as const)(
    'allows %s after tearing down a resized successor while its superseded predecessor remains deployed, and refuses non-transferred links',
    async mode => {
        const f = await fixture();
        await db.projectSource.update({ where: { id: f.source.id }, data: { audience: [] } });
        const serving = await f.receipt('succeeded');
        await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { state: 'deployed', activeDeploymentId: serving.id } });
        const joinedMachine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.owner.id,
            ...publishedMachine, installationId: crypto.randomUUID() } });
        const members = [f.machine, joinedMachine].map(machine => ({ machineId: machine.id, installationId: machine.installationId! }));
        const joinedContent = await f.content('deployment-target-link.v1');
        const joined = await inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, { ...f.base, targetId: 'own-server',
            role: 'runtime', replacesLinkId: f.link.id, expectedTargetLinkRevision: f.link.revision, machines: members, ...joinedContent }));
        if (!joined.ok) throw new Error(`Expected Fleet Join ${JSON.stringify(joined)}`);
        const successorLink = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: joined.targetLinkId } });

        // Negative control: while successor link2 is still deployed, environment delete refuses and account erasure reports what may remain.
        expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, { ...f.base,
            expectedRevision: joined.revision, requestKey: crypto.randomUUID() }))).toMatchObject({ ok: false, error: 'deployment_teardown_required' });
        expect(await readRemaining(f.owner.id)).toMatchObject([{ environmentId: f.environment.id, place: 'computer' }]);

        // Tear down link2 cleanly WITHOUT removeEnvironment so link1 stays deletedAt: null, state: 'deployed'.
        const teardownContent = await f.content('deployment-receipt.v1');
        const admitted = await inTx(tx => createDeploymentInTx(tx, f.owner.id, {
            ...f.base, expectedRevision: joined.revision, targetLinkId: joined.targetLinkId,
            expectedTargetLinkRevision: successorLink.revision, requestKey: crypto.randomUUID(),
            actionOperationId: crypto.randomUUID(), reason: 'manual', ...teardownContent,
        }, 'teardown'));
        if (!admitted.ok || !('deploymentId' in admitted)) throw new Error(`Expected teardown admission ${JSON.stringify(admitted)}`);
        await db.deployment.update({ where: { id: admitted.deploymentId }, data: deploymentAcceptedExecutionColumns(
            createDeploymentAcceptedExecution({ controller: members[0] })) });
        for (const state of ['running', 'succeeded'] as const) {
            const receipt = await db.deployment.findUniqueOrThrow({ where: { id: admitted.deploymentId } });
            const body: Omit<DeploymentTransitionInputV1, 'proof'> = { serverId, environmentId: f.environment.id,
                deploymentId: receipt.id, expectedRevision: receipt.revision, actionOperationId: receipt.actionOperationId,
                ...members[0], kind: state === 'running' ? 'stage' : 'settle', state,
                ...(state === 'succeeded' ? { teardownProof: { targetLinkRevision: successorLink.revision,
                    machines: members, workloadAbsent: true as const, retainedProviderResource: false,
                    steps: ['admit', 'settleDeploy', 'removeTarget', 'removeDomain', 'removeRelease', 'withdrawBindings', 'verify'] } } : {}) };
            const proof = signMachineInstallationProof({ payload: { version: 1, ...members[0], accountId: f.owner.id, deploymentTransition: {
                serverId, environmentId: f.environment.id, deploymentId: receipt.id, actionOperationId: receipt.actionOperationId,
                expectedRevision: receipt.revision, requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body),
            } }, privateKey: f.keys.secretKey });
            const transitioned = await inTx(tx => transitionDeploymentInTx(tx, f.owner.id, { ...body, proof }));
            if (!transitioned.ok) throw new Error(`Expected ${state} ${JSON.stringify(transitioned)}`);
        }
        // Predecessor link1 is still undeleted & deployed; successor link2 is cleanly torn down (configured, activeDeploymentId: null).
        expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } }))
            .toMatchObject({ deletedAt: null, state: 'deployed' });
        expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: joined.targetLinkId } }))
            .toMatchObject({ deletedAt: null, state: 'configured', activeDeploymentId: null });

        // Negative control: a non-transferred deployed link (no predecessor lineage to link2) still counts on both paths.
        const unrelatedMachine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.owner.id,
            ...publishedMachine, installationId: crypto.randomUUID() } });
        const unrelatedLink = await db.deploymentTargetLink.create({ data: { environmentId: f.environment.id,
            createdByAccountId: f.owner.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
            targetKind: 'ownServer', state: 'deployed', ...await f.content('deployment-target-link.v1'),
            machines: { create: [{ machineId: unrelatedMachine.id, installationId: unrelatedMachine.installationId!, position: 0, state: 'active' }] } } });
        const currentEnv = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environment.id } });
        expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, { ...f.base,
            expectedRevision: currentEnv.revision, requestKey: crypto.randomUUID(), teardownDeploymentIds: [admitted.deploymentId] })))
            .toMatchObject({ ok: false, error: 'deployment_teardown_required' });
        expect(await readRemaining(f.owner.id)).toMatchObject([{ environmentId: f.environment.id, place: 'computer' }]);
        await db.deploymentTargetLinkMachine.deleteMany({ where: { targetLinkId: unrelatedLink.id } });
        await db.deploymentTargetLink.delete({ where: { id: unrelatedLink.id } });

        if (mode === 'delete-environment') {
            const deleted = await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, { ...f.base,
                expectedRevision: currentEnv.revision, requestKey: crypto.randomUUID(), teardownDeploymentIds: [admitted.deploymentId] }));
            expect(deleted, JSON.stringify(deleted)).toMatchObject({ ok: true, detached: false });
            expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: f.link.id } }))
                .toMatchObject({ state: 'none', deletedAt: expect.any(Date), activeDeploymentId: null });
            expect(await deleteAccountForErasure({ accountId: f.owner.id })).toMatchObject({ status: 'deleted' });
        } else {
            const erased = await deleteAccountForErasure({ accountId: f.owner.id });
            expect(erased, JSON.stringify(erased)).toMatchObject({ status: 'deleted' });
        }
    },
);

it('publishes a machine change for telemetryMachineId when unlinking a selected link clears a pending telemetry assignment, and omits it when none was pending', async () => {
    const withPending = await fixture();
    const pendingTelemetryMachine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: withPending.owner.id,
        ...publishedMachine, installationId: crypto.randomUUID() } });
    await db.deploymentEnvironment.update({ where: { id: withPending.environment.id }, data: {
        telemetryMachineId: pendingTelemetryMachine.id,
        telemetryPendingTokenHash: 'b'.repeat(64),
        telemetryPendingTargetLinkId: withPending.link.id,
        telemetryPendingTargetLinkRevision: withPending.link.revision,
    } });
    const unlinkedWithPending = await inTx(tx => unlinkDeploymentTargetInTx(tx, withPending.owner.id, withPending.input));
    expect(unlinkedWithPending).toMatchObject({ ok: true, environmentId: withPending.environment.id, targetLinkId: withPending.link.id });
    expect(await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: withPending.environment.id } })).toMatchObject({
        runtimeTargetLinkId: null,
        telemetryPendingTokenHash: null,
        telemetryPendingTargetLinkId: null,
        telemetryPendingTargetLinkRevision: null,
    });
    expect(await db.accountChange.findFirst({ where: {
        accountId: withPending.owner.id, kind: 'machine', entityId: pendingTelemetryMachine.id,
    } })).not.toBeNull();

    const withoutPending = await fixture();
    const idleTelemetryMachine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: withoutPending.owner.id,
        ...publishedMachine, installationId: crypto.randomUUID() } });
    await db.deploymentEnvironment.update({ where: { id: withoutPending.environment.id }, data: {
        telemetryMachineId: idleTelemetryMachine.id,
        telemetryPendingTokenHash: null,
        telemetryPendingTargetLinkId: null,
        telemetryPendingTargetLinkRevision: null,
    } });
    const unlinkedWithoutPending = await inTx(tx => unlinkDeploymentTargetInTx(tx, withoutPending.owner.id, withoutPending.input));
    expect(unlinkedWithoutPending).toMatchObject({ ok: true, environmentId: withoutPending.environment.id, targetLinkId: withoutPending.link.id });
    expect(await db.accountChange.findFirst({ where: {
        accountId: withoutPending.owner.id, kind: 'machine', entityId: idleTelemetryMachine.id,
    } })).toBeNull();
});

it('removes an empty Project through deleteEnvironment only when this Environment create minted it, preserving pre-existing, non-empty, and default deletes (R4-6, G1)', async () => {
    const repository = { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        repository: { nameWithOwner: 'acme/ops-tools', defaultBranch: 'main' }, protocol: 'https' } as const;
    const createMinted = async (
        isTeam: boolean,
        options?: { existingProjectRequestKey?: string; attachExistingProject?: boolean; withRepository?: boolean },
    ) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.userRelationship.create({ data: { fromUserId: owner.id, toUserId: reader.id, status: 'friend' } });
        const team = isTeam ? await db.team.create({ data: { name: 'Minted disposition team' } }) : null;
        if (team) await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const keys = installationKeyPairFixture();
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            ...publishedMachine, installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey) } });
        if (team) await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id }), accessLevel: 'view', machineId: machine.id } });
        const content = async (kind: string) => {
            const environmentContent = createDeploymentEnvironmentV1().content;
            if (environmentContent.t !== 'plain') throw new Error('Expected plain deployment fixture');
            const created = await createArtifact({ actorUserId: owner.id, artifactId: crypto.randomUUID(),
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Minted disposition' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(environmentContent.v) })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!created.ok) throw new Error(created.error);
            if (team) {
                const grant = await inTx(tx => setArtifactAccessGrantInTx(tx, {
                    actorAccountId: owner.id, artifactId: created.artifact.id,
                    principal: { kind: 'team', teamId: team.id }, accessLevel: 'admin',
                }));
                if (!grant.ok) throw new Error(grant.error);
            }
            return { contentArtifactId: created.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        const projectRequestKey = options?.existingProjectRequestKey ?? crypto.randomUUID();
        const newProject = {
            requestKey: projectRequestKey,
            name: 'Minted project',
            ...(options?.withRepository ? { repository } : {}),
            ...(team ? { owner: { kind: 'team' as const, teamId: team.id } } : { owner: { kind: 'account' as const, accountId: owner.id } }),
            audience: [{ principal: { kind: 'account' as const, accountId: reader.id }, level: 'view' as const }],
        };
        let existingProjectId: string | undefined;
        if (options?.existingProjectRequestKey || options?.attachExistingProject) {
            const preExisting = await inTx(tx => createProjectSourceInTx(tx, owner.id, { ...newProject, serverId }));
            if (!preExisting.ok) throw new Error(preExisting.error);
            if (options?.attachExistingProject) existingProjectId = preExisting.source.id;
        }
        const envContent = await content('deployment-environment.v1');
        const createInput: Parameters<typeof createDeploymentEnvironmentInTx>[2] = {
            serverId,
            requestKey: crypto.randomUUID(),
            ...(existingProjectId ? { projectSourceId: existingProjectId } : { newProject }),
            protection: 'nonProduction',
            purpose: 'standard',
            deployerMode: 'managers',
            controllerMachineId: machine.id,
            ...envContent,
        };
        const createdEnv = await inTx(tx => createDeploymentEnvironmentInTx(tx, owner.id, createInput));
        if (!createdEnv.ok) throw new Error(createdEnv.error);
        const base = { serverId, environmentId: createdEnv.environmentId, expectedRevision: createdEnv.revision, requestKey: crypto.randomUUID() };
        return { owner, reader, foreign, team, machine, content, sourceId: createdEnv.projectSourceId, environmentId: createdEnv.environmentId, base, createInput };
    };

    const pasted = await createMinted(false, { withRepository: true });
    expect(await db.projectSource.findUniqueOrThrow({ where: { id: pasted.sourceId } })).toMatchObject({ repository });
    // The first acknowledgement was lost. Home replays the same Create and can still discard what that Create minted.
    expect(await inTx(tx => createDeploymentEnvironmentInTx(tx, pasted.owner.id, pasted.createInput))).toMatchObject({
        ok: true, replayed: true, projectSourceId: pasted.sourceId, environmentId: pasted.environmentId,
    });
    expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, pasted.owner.id, { ...pasted.base, removeEmptyProject: true })))
        .toMatchObject({ ok: true, environmentId: pasted.environmentId });
    expect((await db.projectSource.findUniqueOrThrow({ where: { id: pasted.sourceId } })).deletedAt).toBeInstanceOf(Date);

    const opening = await createMinted(false, { attachExistingProject: true });
    const reviewed = await db.projectSource.findUniqueOrThrow({ where: { id: opening.sourceId } });
    const otherRepository = { ...repository, repository: { ...repository.repository, nameWithOwner: 'acme/invoices' } };
    const attach = (selector: ProjectSourceRepositorySelectorV1) => inTx(tx => updateProjectSourceInTx(tx, opening.owner.id, {
        serverId, sourceId: opening.sourceId, expectedRevision: reviewed.revision, patch: { repository: selector },
    }));
    expect(await attach(otherRepository)).toMatchObject({ ok: true, source: { repository: otherRepository } });
    expect(await attach(repository)).toMatchObject({ ok: false, error: 'source_conflict', current: { repository: otherRepository } });
    expect(await db.projectSource.findUniqueOrThrow({ where: { id: opening.sourceId } })).toMatchObject({ repository: otherRepository });

    // 1. Single-environment Project minted by createDeploymentEnvironmentInTx removes both Environment and Project Source (personal and team).
    for (const isTeam of [false, true]) {
        const f = await createMinted(isTeam);
        // Foreign actor (no existence oracle) and non-manager reader are refused with typed codes and leave both Environment and Project intact.
        expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.foreign.id, {
            ...f.base, removeEmptyProject: true,
        }))).toMatchObject({ ok: false, error: 'deployment_unavailable' });
        expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.reader.id, {
            ...f.base, removeEmptyProject: true,
        }))).toMatchObject({ ok: false, error: 'deployment_access_denied' });
        expect((await db.projectSource.findUniqueOrThrow({ where: { id: f.sourceId } })).deletedAt).toBeNull();

        const beforeCursor = (await db.account.findUniqueOrThrow({ where: { id: f.owner.id }, select: { seq: true } })).seq;
        vi.stubEnv('HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL', 'https://analytics.invalid');
        const deleted = await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, {
            ...f.base, removeEmptyProject: true,
        })).finally(() => vi.unstubAllEnvs());
        expect(deleted).toMatchObject({ ok: true, environmentId: f.environmentId, detached: false });
        expect(await db.simpleCache.findUnique({ where: {
            key: `hosted-analytics.environment-erasure.v1:${f.environmentId}`,
        } })).toMatchObject({ value: `hosted:source:${f.sourceId}:${f.environmentId}` });
        expect((await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environmentId } })).deletedAt).toBeInstanceOf(Date);
        expect((await db.projectSource.findUniqueOrThrow({ where: { id: f.sourceId } })).deletedAt).toBeInstanceOf(Date);
        expect(await db.accountChange.findFirst({ where: {
            accountId: f.owner.id, entityId: PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1, cursor: { gt: beforeCursor },
        } })).not.toBeNull();
    }

    // 2. Pre-existing Project (personal and team, created through real createDeploymentEnvironmentInTx({ projectSourceId }),
    // even with no other active Environment) is NEVER deleted by removeEmptyProject: true (G1, H1).
    for (const isTeam of [false, true]) {
        const preExisting = await createMinted(isTeam, { attachExistingProject: true });
        const deleted = await inTx(tx => deleteDeploymentEnvironmentInTx(tx, preExisting.owner.id, {
            ...preExisting.base, removeEmptyProject: true,
        }));
        expect(deleted).toMatchObject({ ok: true, environmentId: preExisting.environmentId, detached: false });
        expect((await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: preExisting.environmentId } })).deletedAt).toBeInstanceOf(Date);
        expect((await db.projectSource.findUniqueOrThrow({ where: { id: preExisting.sourceId } })).deletedAt).toBeNull();
    }

    // 2b. Replayed newProject.requestKey belonging to an already-existing Project is NOT treated as minted by this Environment create.
    const replayedProject = await createMinted(false, { existingProjectRequestKey: crypto.randomUUID() });
    const replayedDeleted = await inTx(tx => deleteDeploymentEnvironmentInTx(tx, replayedProject.owner.id, {
        ...replayedProject.base, removeEmptyProject: true,
    }));
    expect(replayedDeleted).toMatchObject({ ok: true, environmentId: replayedProject.environmentId, detached: false });
    expect((await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: replayedProject.environmentId } })).deletedAt).toBeInstanceOf(Date);
    expect((await db.projectSource.findUniqueOrThrow({ where: { id: replayedProject.sourceId } })).deletedAt).toBeNull();

    // 3. Minted Project with another active Environment keeps the Project Source alive even when removeEmptyProject is true.
    const shared = await createMinted(false);
    await db.deploymentEnvironment.create({ data: {
        projectSourceId: shared.sourceId,
        createdByAccountId: shared.owner.id,
        protection: 'nonProduction',
        purpose: 'standard',
        deployerMode: 'managers',
        controllerMachineId: shared.machine.id,
        ...await shared.content('deployment-environment.v1'),
    } });
    const sharedDeleted = await inTx(tx => deleteDeploymentEnvironmentInTx(tx, shared.owner.id, {
        ...shared.base, removeEmptyProject: true,
    }));
    expect(sharedDeleted).toMatchObject({ ok: true, environmentId: shared.environmentId });
    expect((await db.projectSource.findUniqueOrThrow({ where: { id: shared.sourceId } })).deletedAt).toBeNull();

    // 4. Default delete (without removeEmptyProject) keeps an empty minted Project Source alive.
    const defaultDelete = await createMinted(false);
    expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, defaultDelete.owner.id, defaultDelete.base)))
        .toMatchObject({ ok: true, environmentId: defaultDelete.environmentId });
    expect((await db.projectSource.findUniqueOrThrow({ where: { id: defaultDelete.sourceId } })).deletedAt).toBeNull();
});
