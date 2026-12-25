import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { isRecord } from '@happier-dev/protocol/common/records';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { deleteDeploymentEnvironmentInTx, removeAdmittedDeploymentEnvironmentInTx } from './deploymentDispositionService';
import { deleteAutomation } from '@/app/automations/automationCrudService';
import { deleteProjectSourceInTx, sourceFromRow } from '@/app/projects/sources/projectSourceService';
import { readDeploymentTargetInTx } from './deploymentTargetLinkService';
import { purgeRetiredAccountDeploymentGraphInTx } from './deploymentAccountPurge';
import * as blobFiles from '@/storage/blob/files';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createDeploymentAcceptedExecution, deploymentAcceptedExecutionColumns } from './deploymentAcceptedExecution';
import { projectDeploymentReceiptHeader } from './deploymentService';
import { listDeploymentReceiptsInTx, readDeploymentReceiptInTx } from './deploymentReadService';
import { DeploymentTeardownProofV1Schema } from '@happier-dev/protocol';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';

function teardownProof(machine: { id: string; installationId: string | null }, retainedProviderResource: boolean) {
    return DeploymentTeardownProofV1Schema.parse({ targetLinkRevision: 1,
        machines: [{ machineId: machine.id, installationId: machine.installationId! }], workloadAbsent: true,
        retainedProviderResource,
        steps: ['admit', 'settleDeploy', 'removeTarget', 'removeDomain', 'removeRelease', 'withdrawBindings', 'verify'] });
}

/** What the person is told stays outside, from the same read-only decision the preview and the deletion use. */
async function readRemaining(accountId: string) {
    const decision = await inTx(tx => purgeRetiredAccountDeploymentGraphInTx(tx, { accountId, preflight: true }));
    if (decision.status !== 'ok') throw new Error(`Expected admitted erasure ${JSON.stringify(decision)}`);
    return decision.remainingDeployments.map(({ environmentId, place }) => ({ environmentId, place }));
}

/** Real retained graph: the public disposition leaves these Restrict references behind. */
async function fixture(retired: boolean, encryptionMode: 'plain' | 'e2ee' = 'plain', sharedSourceId?: string) {
    const account = await db.account.create({ data: {
        encryptionMode, ...(encryptionMode === 'e2ee' ? createSignedAccountContentBinding() : {}),
    } });
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}', installationId: randomUUID() } });
    const source = sharedSourceId
        ? await db.projectSource.findUniqueOrThrow({ where: { id: sharedSourceId } })
        : await db.projectSource.create({ data: {
            createdByAccountId: account.id,
            owner: { kind: 'account', accountId: account.id },
            name: 'Purge',
            audience: [],
            attachments: [],
        } });
    const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: account.id,
        header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
    const content = { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
    const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.id,
        createdByAccountId: account.id, controllerMachineId: machine.id, protection: 'nonProduction',
        purpose: 'standard', deployerMode: 'managers', deletedAt: retired ? new Date() : null, ...content } });
    const link = await db.deploymentTargetLink.create({ data: { environmentId: environment.id,
        createdByAccountId: account.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer',
        state: 'configured', revision: retired ? 3 : 1, deletedAt: retired ? new Date() : null,
        machines: { create: [{ machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' }] }, ...content } });
    const receipt = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: link.id,
        operation: 'teardown', state: retired ? 'succeeded' : 'running', requestKey: randomUUID(),
        requestedByAccountId: account.id, actionOperationId: randomUUID(), settledAt: retired ? new Date() : null, ...content,
        ...deploymentAcceptedExecutionColumns(createDeploymentAcceptedExecution({ controller: {
            machineId: machine.id, installationId: machine.installationId! } })),
        ...(retired ? { teardownProof: teardownProof(machine, false) } : {}) } });
    if (!sharedSourceId) await db.projectDeploymentDefaults.create({ data: { projectSourceId: source.id, ...content } });
    await db.deploymentEnvironmentDeployer.create({ data: { environmentId: environment.id, purpose: 'deploy',
        principalKind: 'account', principalId: account.id, createdByAccountId: account.id } });
    if (retired) await db.deploymentDomain.create({ data: { environmentId: environment.id, targetLinkId: link.id,
        createdByAccountId: account.id, state: 'removing', deletedAt: new Date(), ...content } });
    return { account, machine, source, artifact, environment, link, receipt };
}

async function sharedTeamFixture() {
    const owner = await fixture(true);
    const admin = await fixture(true, 'plain', owner.source.id);
    const team = await db.team.create({ data: { name: 'Retired Team', archivedAt: new Date(), memberships: { create: [
        { accountId: owner.account.id, role: 'owner' },
        { accountId: admin.account.id, role: 'admin' },
    ] } } });
    await db.projectSource.update({ where: { id: owner.source.id }, data: {
        owner: { kind: 'team', teamId: team.id }, deletedAt: new Date(),
    } });
    return { owner, admin, team };
}

export function deploymentAccountPurgeCases() {
    it.each(['deleted', 'live'] as const)('names the live Team Source and allows erasure after Source deletion (%s)', async sourceState => {
        const f = await fixture(true);
        const maintainer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Active Team', memberships: { create: [
            { accountId: maintainer.id, role: 'owner' },
            { accountId: f.account.id, role: 'admin' },
        ] } } });
        const owner = { kind: 'team' as const, teamId: team.id };
        await db.projectSource.update({ where: { id: f.source.id }, data: { owner, createdByAccountId: maintainer.id } });
        const source = () => db.projectSource.findUnique({ where: { id: f.source.id }, select: {
            owner: true, createdByAccountId: true, deletedAt: true,
        } });
        if (sourceState === 'deleted') {
            await expect(inTx(tx => deleteProjectSourceInTx(tx, maintainer.id, {
                serverId: 'home', sourceId: f.source.id, expectedRevision: f.source.revision,
            }))).resolves.toMatchObject({ ok: true, sourceId: f.source.id });
            await expect(deleteAccountForErasure({ accountId: f.account.id })).resolves.toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
            await expect(db.account.findUnique({ where: { id: f.account.id } })).resolves.toBeNull();
            await expect(db.deploymentEnvironment.findUnique({ where: { id: f.environment.id } })).resolves.toBeNull();
            await expect(db.deployment.findUnique({ where: { id: f.receipt.id } })).resolves.toBeNull();
            await expect(source()).resolves.toEqual({ owner, createdByAccountId: maintainer.id, deletedAt: expect.any(Date) });
        } else {
            await expect(deleteAccountForErasure({ accountId: f.account.id })).resolves.toEqual({
                status: 'failed', code: 'account_erasure_deployment_cleanup_required',
                blocker: { reason: 'source_sharing', projectSourceId: f.source.id },
            });
            await expect(db.account.findUnique({ where: { id: f.account.id }, select: { status: true } }))
                .resolves.toEqual({ status: 'active' });
            await expect(db.deploymentEnvironment.findUnique({ where: { id: f.environment.id } })).resolves.toEqual(f.environment);
            await expect(source()).resolves.toEqual({ owner, createdByAccountId: maintainer.id, deletedAt: null });
        }
        await expect(db.team.findUnique({ where: { id: team.id }, select: { archivedAt: true } }))
            .resolves.toEqual({ archivedAt: null });
        await expect(db.teamMembership.findFirst({ where: { teamId: team.id, accountId: maintainer.id }, select: { role: true } }))
            .resolves.toEqual({ role: 'owner' });
    });

    it.each(['owner', 'admin'] as const)('erases both authors of a retired Team graph with the %s first', async first => {
        const graph = await sharedTeamFixture();
        const eraser = graph[first];
        const other = first === 'owner' ? graph.admin : graph.owner;

        expect(await deleteAccountForErasure({ accountId: eraser.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: eraser.account.id } })).toBeNull();
        expect(await db.account.findUnique({ where: { id: other.account.id }, select: { status: true } })).toEqual({ status: 'active' });
        expect(await db.artifact.findUnique({ where: { id: other.artifact.id } })).toEqual(other.artifact);
        expect(await db.machine.findUnique({ where: { id: other.machine.id } })).toEqual(other.machine);
        expect(await db.deploymentEnvironment.count({ where: { projectSourceId: graph.owner.source.id } })).toBe(0);
        expect(await db.deployment.count({ where: { id: { in: [eraser.receipt.id, other.receipt.id] } } })).toBe(0);
        expect(await db.projectSource.findUnique({ where: { id: graph.owner.source.id }, select: {
            owner: true, createdByAccountId: true, deletedAt: true,
        } })).toEqual({
            owner: { kind: 'team', teamId: graph.team.id },
            createdByAccountId: first === 'owner' ? null : other.account.id,
            deletedAt: expect.any(Date),
        });

        if (first === 'admin') {
            await expect(db.projectDeploymentDefaults.findUnique({ where: { projectSourceId: graph.owner.source.id } }))
                .resolves.toMatchObject({ contentArtifactId: other.artifact.id });
        }
        expect(await deleteAccountForErasure({ accountId: other.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: other.account.id } })).toBeNull();
        expect(await db.projectSource.findUnique({ where: { id: graph.owner.source.id }, select: {
            owner: true, createdByAccountId: true, deletedAt: true,
        } })).toEqual({ owner: { kind: 'team', teamId: graph.team.id }, createdByAccountId: null, deletedAt: expect.any(Date) });
        // Nobody could open a Team without members again (3da81828191).
        expect(await db.team.findUnique({ where: { id: graph.team.id } })).toBeNull();
    });

    it.each(['live Source', 'live Environment', 'active direct reader', 'active Team'] as const)('preserves a Team graph with a %s', async blocker => {
        const { owner, admin, team } = await sharedTeamFixture();
        if (blocker === 'live Source') {
            await db.team.update({ where: { id: team.id }, data: { archivedAt: null } });
            await db.teamMembership.updateMany({ where: { teamId: team.id, accountId: owner.account.id }, data: { role: 'member' } });
            await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: admin.account.id } });
            await db.projectSource.update({ where: { id: owner.source.id }, data: { deletedAt: null } });
        } else if (blocker === 'live Environment') {
            await db.deploymentEnvironment.update({ where: { id: admin.environment.id }, data: { deletedAt: null } });
        } else if (blocker === 'active direct reader') {
            await db.projectSource.update({ where: { id: owner.source.id }, data: { audience: [
                { principal: { kind: 'account', accountId: owner.account.id }, level: 'view' },
            ] } });
        } else {
            // The Source creator has left. The former admin is the active Team's only reader and owner.
            await db.teamMembership.updateMany({ where: { teamId: team.id, accountId: admin.account.id }, data: { role: 'owner' } });
            await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: owner.account.id } });
            await db.team.update({ where: { id: team.id }, data: { archivedAt: null } });
        }

        const eraser = blocker === 'live Environment' || blocker === 'live Source' ? owner : admin;
        expect(await deleteAccountForErasure({ accountId: eraser.account.id })).toEqual({
            status: 'failed', code: 'account_erasure_deployment_cleanup_required',
            blocker: { reason: 'source_sharing', projectSourceId: owner.source.id },
        });
        expect(await db.account.findUnique({ where: { id: eraser.account.id }, select: { status: true } })).toEqual({ status: 'active' });
        expect(await db.deploymentEnvironment.count({ where: { projectSourceId: owner.source.id } })).toBe(2);
    });

    it('names the live Team Source to the author of its deployment defaults without disclosing other content', async () => {
        const sourceAuthor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const defaultsAuthor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Deployment defaults Team', memberships: { create: [
            { accountId: sourceAuthor.id, role: 'owner' },
            { accountId: defaultsAuthor.id, role: 'admin' },
        ] } } });
        const source = await db.projectSource.create({ data: {
            createdByAccountId: sourceAuthor.id, owner: { kind: 'team', teamId: team.id },
            name: 'Shared defaults', audience: [], attachments: [],
        } });
        const defaults = await db.artifact.create({ data: { id: randomUUID(), accountId: defaultsAuthor.id,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
        await db.projectDeploymentDefaults.create({ data: { projectSourceId: source.id,
            contentArtifactId: defaults.id, contentHeaderVersion: 1, contentBodyVersion: 1 } });

        await expect(deleteAccountForErasure({ accountId: defaultsAuthor.id })).resolves.toEqual({
            status: 'failed', code: 'account_erasure_deployment_cleanup_required',
            blocker: { reason: 'source_sharing', projectSourceId: source.id },
        });
        await expect(db.account.findUnique({ where: { id: defaultsAuthor.id }, select: { status: true } }))
            .resolves.toEqual({ status: 'active' });
        await expect(db.projectDeploymentDefaults.findUnique({ where: { projectSourceId: source.id } }))
            .resolves.toMatchObject({ contentArtifactId: defaults.id });
    });

    it.each(['deleted Source', 'archived Team', 'archived Team with direct reader'] as const)(
        'isolates a defaults-only erasure from another author’s retired Environment (%s)', async (state) => {
            const other = await fixture(true);
            const eraser = await db.account.create({ data: { encryptionMode: 'plain' } });
            const archived = state !== 'deleted Source';
            const directReader = state === 'archived Team with direct reader';
            const team = await db.team.create({ data: { name: 'Team with a foreign Environment',
                archivedAt: archived ? new Date() : null, memberships: { create: [
                    { accountId: other.account.id, role: 'owner' }, { accountId: eraser.id, role: 'admin' },
                ] } } });
            const source = await db.projectSource.update({ where: { id: other.source.id }, data: {
                owner: { kind: 'team', teamId: team.id }, deletedAt: archived ? null : new Date(),
                audience: directReader ? [{ principal: { kind: 'account', accountId: other.account.id }, level: 'view' }] : [],
            } });
            const defaultsContent = await db.artifact.create({ data: { id: randomUUID(), accountId: eraser.id,
                header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
            await db.projectDeploymentDefaults.update({ where: { projectSourceId: source.id }, data: { contentArtifactId: defaultsContent.id } });
            const preview = await db.deploymentEnvironment.create({ data: {
                projectSourceId: source.id, createdByAccountId: other.account.id,
                controllerMachineId: other.machine.id, protection: 'nonProduction', deployerMode: 'managers',
                contentArtifactId: other.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
                purpose: 'preview', previewTemplateEnvironmentId: other.environment.id,
                previewRepositoryId: source.id, previewPullRequestId: '4', previewTargetLinkId: other.link.id,
                deletedAt: new Date(),
            } });

            const result = await deleteAccountForErasure({ accountId: eraser.id });
            if (directReader) {
                expect(result).toEqual({ status: 'failed', code: 'account_erasure_deployment_cleanup_required',
                    blocker: { reason: 'source_sharing', projectSourceId: source.id } });
                await expect(db.projectDeploymentDefaults.findUnique({ where: { projectSourceId: source.id } }))
                    .resolves.toMatchObject({ contentArtifactId: defaultsContent.id });
            } else {
                expect(result).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
                await expect(db.account.findUnique({ where: { id: eraser.id } })).resolves.toBeNull();
                await expect(db.projectDeploymentDefaults.findUnique({ where: { projectSourceId: source.id } })).resolves.toBeNull();
            }
            await expect(db.projectSource.findUnique({ where: { id: source.id } })).resolves.toEqual(source);
            await expect(db.deploymentEnvironment.findUnique({ where: { id: other.environment.id } })).resolves.toEqual(other.environment);
            await expect(db.deploymentEnvironment.findUnique({ where: { id: preview.id } })).resolves.toEqual(preview);
            await expect(db.deploymentTargetLink.findUnique({ where: { id: other.link.id } })).resolves.toEqual(other.link);
            await expect(db.deployment.findUnique({ where: { id: other.receipt.id } })).resolves.toEqual(other.receipt);
        },
    );

    it('retains a Team-owned Source after erasing its creator once all retiring Environments are deleted', async () => {
        const f = await fixture(true);
        const team = await db.team.create({ data: {
            name: 'Archived Team With Undeleted Source',
            archivedAt: new Date(),
            memberships: { create: [{ accountId: f.account.id, role: 'owner' }] },
        } });
        await db.projectSource.update({ where: { id: f.source.id }, data: {
            owner: { kind: 'team', teamId: team.id },
            deletedAt: null,
        } });
        await db.projectDeploymentDefaults.update({ where: { projectSourceId: f.source.id }, data: {
            contentArtifactId: null, contentHeaderVersion: null, contentBodyVersion: null,
        } });
        await db.projectSourceSessionDefaults.create({ data: {
            sourceId: f.source.id,
            defaults: { engine: 'fixture' },
        } });

        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: f.account.id } })).toBeNull();
        expect(await db.projectSource.findUnique({ where: { id: f.source.id }, select: {
            owner: true, createdByAccountId: true, deletedAt: true,
        } })).toEqual({ owner: { kind: 'team', teamId: team.id }, createdByAccountId: null, deletedAt: null });
        expect(await db.projectSourceSessionDefaults.count({ where: { sourceId: f.source.id } })).toBe(1);
        expect(await db.projectDeploymentDefaults.findUnique({ where: { projectSourceId: f.source.id } }))
            .toMatchObject({ projectSourceId: f.source.id, contentArtifactId: null });
        expect(await db.deploymentEnvironment.findUnique({ where: { id: f.environment.id } })).toBeNull();
        expect(await db.team.findUnique({ where: { id: team.id } })).toBeNull();
    });

    it('erases a personal Source by persisted owner rather than creator attribution', async () => {
        const f = await fixture(true);
        const creator = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.projectSource.update({ where: { id: f.source.id }, data: { createdByAccountId: creator.id } });

        const receiptFieldCounts: number[] = [];
        const stopObserving = observePrismaRequests(db, { after({ model, action }, result) {
            if (model !== 'ProjectSource' || action !== 'findMany' || !Array.isArray(result)) return;
            const source = result.find(row => isRecord(row) && row.id === f.source.id);
            if (!isRecord(source) || !Array.isArray(source.deploymentEnvironments)) return;
            const environment = source.deploymentEnvironments.find(row => isRecord(row) && row.id === f.environment.id);
            if (!isRecord(environment) || !Array.isArray(environment.deployments)) return;
            const receipt = environment.deployments.find(row => isRecord(row) && row.id === f.receipt.id);
            if (isRecord(receipt)) receiptFieldCounts.push(Object.keys(receipt).length);
        } });
        const erased = await deleteAccountForErasure({ accountId: f.account.id }).finally(stopObserving);
        expect(erased).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.projectSource.findUnique({ where: { id: f.source.id } })).toBeNull();
        expect(await db.account.findUnique({ where: { id: creator.id } })).not.toBeNull();
        // Observe what the database actually returned through Prisma for both phases of erasure.
        expect(receiptFieldCounts).toEqual([13, 13]);
    });

    it.each([
        { archived: false, environmentDeleted: true, label: 'active Team with undeleted Source' },
        { archived: true, environmentDeleted: false, label: 'archived Team with live Environment' },
    ] as const)('still refuses erasure for an $label', async ({ archived, environmentDeleted }) => {
        const f = await fixture(true);
        const team = await db.team.create({ data: {
            name: archived ? 'Archived Team Live Env' : 'Active Team Undeleted Source',
            archivedAt: archived ? new Date() : null,
            memberships: { create: [{ accountId: f.account.id, role: archived ? 'owner' : 'member' }] },
        } });
        await db.projectSource.update({ where: { id: f.source.id }, data: {
            owner: { kind: 'team', teamId: team.id },
            deletedAt: null,
        } });
        if (!environmentDeleted) {
            await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: { deletedAt: null } });
        }

        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({
            status: 'failed',
            code: 'account_erasure_deployment_cleanup_required',
            blocker: { reason: 'source_sharing', projectSourceId: f.source.id },
        });
        expect(await db.account.findUnique({ where: { id: f.account.id }, select: { status: true } })).toEqual({ status: 'active' });
        expect(await db.deploymentEnvironment.findUnique({ where: { id: f.environment.id } })).not.toBeNull();
    });

    it('preserves a live foreign-authored Environment on an Account Source', async () => {
        const owner = await fixture(true);
        const foreign = await fixture(true, 'plain', owner.source.id);
        const environment = await db.deploymentEnvironment.update({ where: { id: foreign.environment.id }, data: { deletedAt: null } });

        expect(await deleteAccountForErasure({ accountId: owner.account.id })).toEqual({
            status: 'failed', code: 'account_erasure_deployment_cleanup_required',
            blocker: { reason: 'graph_dependencies', projectSourceId: owner.source.id },
        });
        expect(await db.account.findUnique({ where: { id: owner.account.id }, select: { status: true } })).toEqual({ status: 'active' });
        expect(await db.deploymentEnvironment.findUnique({ where: { id: environment.id } })).toEqual(environment);
    });

    it('preserves the retired graph when an unrelated Account erases a referenced Machine', async () => {
        const { admin } = await sharedTeamFixture();
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: outsider.id, metadata: '{}' } });
        await db.deploymentEnvironment.update({ where: { id: admin.environment.id }, data: { controllerMachineId: machine.id } });

        expect(await deleteAccountForErasure({ accountId: outsider.id })).toEqual({
            status: 'failed', code: 'account_erasure_deployment_cleanup_required', blocker: { reason: 'source_sharing' },
        });
        expect(await db.machine.findUnique({ where: { id: machine.id } })).toEqual(machine);
        expect(await db.deploymentEnvironment.count({ where: { projectSourceId: admin.source.id } })).toBe(2);
    });

    it('preserves a retained provider resource without disclosing a foreign Environment or target', async () => {
        const { owner, admin } = await sharedTeamFixture();
        await db.deploymentTargetLink.update({ where: { id: owner.link.id }, data: { state: 'provisioned' } });

        expect(await deleteAccountForErasure({ accountId: admin.account.id })).toEqual({
            status: 'failed', code: 'account_erasure_deployment_cleanup_required', blocker: { reason: 'provider_resource' },
        });
        expect(await db.account.findUnique({ where: { id: admin.account.id }, select: { status: true } })).toEqual({ status: 'active' });
        expect(await db.deploymentTargetLink.findUnique({ where: { id: owner.link.id }, select: { state: true } })).toEqual({ state: 'provisioned' });
    });

    it('erases native-removed and Action-removed Environments, a deployed PR preview and an unknown Deploy', async () => {
        const f = await fixture(true);
        const removedAt = new Date();
        const content = { contentArtifactId: f.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const environment = { projectSourceId: f.source.id, createdByAccountId: f.account.id,
            controllerMachineId: f.machine.id, protection: 'nonProduction', deployerMode: 'managers', ...content };
        const preview = await db.deploymentEnvironment.create({ data: {
            ...environment, purpose: 'preview', previewTemplateEnvironmentId: f.environment.id,
            previewRepositoryId: f.source.id, previewPullRequestId: '4', previewTargetLinkId: f.link.id,
        } });
        const companion = await db.deploymentEnvironment.create({ data: {
            ...environment, purpose: 'standard', previewCompanionOfEnvironmentId: preview.id,
        } });
        const previewLink = await db.deploymentTargetLink.create({ data: {
            environmentId: preview.id, createdByAccountId: f.account.id, role: 'runtime', sourceKind: 'host',
            hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured', revision: 2,
            machines: { create: [{ machineId: f.machine.id, installationId: f.machine.installationId!,
                position: 0, state: 'active' }] }, ...content,
        } });
        const release = await db.deployment.create({ data: {
            environmentId: preview.id, targetLinkId: previewLink.id, operation: 'deploy', state: 'succeeded',
            requestKey: randomUUID(), actionOperationId: randomUUID(), requestedByAccountId: f.account.id,
            requestedAt: new Date(1), settledAt: new Date(2), ...content,
        } });
        // Persist native teardown settlement before applying the Action's Environment removal.
        const teardown = await db.deployment.create({ data: {
            environmentId: preview.id, targetLinkId: previewLink.id, operation: 'teardown', state: 'succeeded',
            requestKey: randomUUID(), actionOperationId: randomUUID(), requestedByAccountId: f.account.id,
            predecessorDeploymentId: release.id, requestedAt: new Date(3), settledAt: removedAt,
            teardownProof: teardownProof(f.machine, false),
            ...deploymentAcceptedExecutionColumns(createDeploymentAcceptedExecution({ controller: {
                machineId: f.machine.id, installationId: f.machine.installationId! } })),
            ...content,
        } });
        const source = sourceFromRow(f.source);
        if (!source.success) throw source.error;
        await inTx(async tx => {
            await removeAdmittedDeploymentEnvironmentInTx(tx, { environment: preview, source: source.data, now: removedAt });
            await removeAdmittedDeploymentEnvironmentInTx(tx, { environment: companion, source: source.data, now: removedAt });
        });
        const unknown = await db.deployment.create({ data: { environmentId: f.environment.id, targetLinkId: f.link.id,
            state: 'outcome_unknown', operation: 'deploy', requestKey: randomUUID(), actionOperationId: randomUUID(),
            requestedAt: new Date(1), startedAt: new Date(2), settledAt: removedAt,
            requestedByAccountId: f.account.id, ...content } });
        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: f.account.id } })).toBeNull();
        expect(await db.deploymentEnvironment.count({ where: { projectSourceId: f.source.id } })).toBe(0);
        expect(await db.deploymentTargetLink.count({ where: { id: { in: [f.link.id, previewLink.id] } } })).toBe(0);
        expect(await db.deployment.count({ where: { id: { in: [f.receipt.id, release.id, teardown.id, unknown.id] } } })).toBe(0);
        expect(await db.artifact.findUnique({ where: { id: f.artifact.id } })).toBeNull();
    });

    it.each([
        { first: 'grantee', separateReceiptArtifact: false, platformState: null },
        { first: 'owner', separateReceiptArtifact: false, platformState: null },
        { first: 'owner', separateReceiptArtifact: true, platformState: null },
        { first: 'grantee', separateReceiptArtifact: true, platformState: 'current' },
        { first: 'grantee', separateReceiptArtifact: true, platformState: 'legacy' },
    ] as const)('erases $first first after Rollback and teardown (grantee owns Artifact: $separateReceiptArtifact, detach: $platformState)', async ({ first, separateReceiptArtifact, platformState }) => {
        const f = await fixture(false);
        const grantee = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.projectSource.update({ where: { id: f.source.id }, data: { audience: [
            { principal: { kind: 'account', accountId: grantee.id }, level: 'view' },
        ] } });
        await db.deploymentEnvironmentDeployer.create({ data: { environmentId: f.environment.id,
            purpose: 'deploy', principalKind: 'account', principalId: grantee.id, createdByAccountId: f.account.id } });
        await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: { deployerMode: 'chosen' } });
        await db.deployment.update({ where: { id: f.receipt.id }, data: {
            operation: 'deploy', state: 'succeeded', requestedAt: new Date(0), settledAt: new Date(0),
        } });
        const settledAt = new Date();
        const rollbackRequestedAt = new Date(settledAt.getTime() - 1_000);
        const content = { contentArtifactId: f.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const deployed = await db.deployment.create({ data: { environmentId: f.environment.id, targetLinkId: f.link.id,
            operation: 'deploy', state: 'succeeded', requestKey: randomUUID(), requestedByAccountId: f.account.id,
            actionOperationId: randomUUID(), requestedAt: new Date(settledAt.getTime() - 2_000), settledAt, ...content } });
        const privateNote = 'Private grantee Rollback note that must be erased';
        const receiptArtifact = separateReceiptArtifact ? await db.artifact.create({ data: { id: randomUUID(), accountId: grantee.id,
            header: new Uint8Array(), body: new TextEncoder().encode(privateNote), dataEncryptionKey: new Uint8Array(),
            grants: { create: { principalKind: 'account', accountId: f.account.id, accessLevel: 'admin', createdByAccountId: grantee.id } } },
        }) : f.artifact;
        const rollback = await db.deployment.create({ data: { environmentId: f.environment.id, targetLinkId: f.link.id,
            operation: 'rollback', state: 'succeeded', requestKey: randomUUID(), requestedByAccountId: grantee.id,
            actionOperationId: randomUUID(), predecessorDeploymentId: deployed.id, rollbackOfDeploymentId: deployed.id,
            requestedAt: rollbackRequestedAt, settledAt, ...content, contentArtifactId: receiptArtifact.id } });
        const source = sourceFromRow(f.source);
        if (!source.success) throw source.error;
        const sourceData = source.data;
        async function retireOwnServer() {
            // Native settlement records absence; Environment deletion spends that proof.
            const now = new Date(Math.max(Date.now(), settledAt.getTime() + 1));
            await db.deployment.update({ where: { id: f.receipt.id }, data: {
                operation: 'teardown', state: 'succeeded', requestedAt: now, settledAt: now, predecessorDeploymentId: rollback.id,
                teardownProof: teardownProof(f.machine, false),
            } });
            await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { activeDeploymentId: null, revision: 2 } });
            await inTx(tx => removeAdmittedDeploymentEnvironmentInTx(tx, {
                environment: f.environment, source: sourceData, now,
            }));
            await db.projectSource.update({ where: { id: f.source.id }, data: { audience: [], deletedAt: now } });
        }
        // The sweep withdrew the Deploy grant before either Account erased.
        await db.deploymentEnvironmentDeployer.deleteMany({ where: { environmentId: f.environment.id,
            purpose: 'deploy', principalKind: 'account', principalId: grantee.id } });
        await db.projectSource.update({ where: { id: f.source.id }, data: { audience: [] } });
        if (first === 'owner') await retireOwnServer();

        const platform = platformState ? await (async () => {
            const environment = await db.deploymentEnvironment.create({ data: {
                projectSourceId: f.source.id, createdByAccountId: f.account.id, controllerMachineId: f.machine.id,
                protection: 'production', purpose: 'standard', deployerMode: 'managers', ...content,
            } });
            const link = await db.deploymentTargetLink.create({ data: {
                environmentId: environment.id, createdByAccountId: f.account.id, role: 'runtime', sourceKind: 'plugin',
                pluginId: 'happier.deploy.vercel', contributionLocalId: 'runtime', targetKind: 'vercel', state: 'deployed', ...content,
            } });
            const release = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: link.id,
                operation: 'rollback', state: 'succeeded', requestKey: randomUUID(), requestedByAccountId: f.account.id,
                actionOperationId: randomUUID(), settledAt, ...content } });
            await db.deploymentTargetLink.update({ where: { id: link.id }, data: { activeDeploymentId: release.id } });
            await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
            await inTx(tx => removeAdmittedDeploymentEnvironmentInTx(tx, {
                environment, source: source.data, now: new Date(), detachKeepRunning: true,
            }));
            if (platformState === 'legacy') {
                // Existing rows recorded the same disposition timestamp but retained their old state.
                await db.deploymentTargetLink.update({ where: { id: link.id }, data: { state: 'deployed' } });
            }
            return { environment, link, release };
        })() : null;

        if (first === 'grantee' && separateReceiptArtifact) {
            // The incumbent erasure owner must keep custody and report pending
            // if the private object store cannot delete the Receipt's bytes.
            const blobId = randomUUID();
            const storageKey = `artifacts/${receiptArtifact.id}/${blobId}`;
            await db.artifactBlob.create({ data: { id: blobId, artifactId: receiptArtifact.id, storageKey,
                encryptionMode: 'plain', storedSizeBytes: 1n } });
            const removePrivate = vi.spyOn(blobFiles, 'deletePrivateFile')
                .mockRejectedValueOnce(new Error('private store unavailable')).mockResolvedValueOnce(undefined);
            try {
                expect(await deleteAccountForErasure({ accountId: grantee.id })).toEqual({ status: 'disabled_pending_completion' });
                expect(await db.artifactBlob.findUnique({ where: { id: blobId } })).not.toBeNull();
                expect(await db.deployment.findUnique({ where: { id: rollback.id } })).toEqual(rollback);
                expect(await deleteAccountForErasure({ accountId: grantee.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
                expect(removePrivate.mock.calls).toEqual([[storageKey], [storageKey]]);
                expect(await db.artifactBlob.findUnique({ where: { id: blobId } })).toBeNull();
            } finally {
                removePrivate.mockRestore();
            }
        }
        const accountOrder = first === 'grantee' ? [grantee.id, f.account.id] : [f.account.id, grantee.id];
        if (!(first === 'grantee' && separateReceiptArtifact)) {
            expect(await deleteAccountForErasure({ accountId: accountOrder[0] })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        }
        expect(await db.account.findUnique({ where: { id: accountOrder[0] } })).toBeNull();
        const detached = platform && await readDeploymentTargetInTx(db, platform.environment.id, platform.link.id);
        if (first === 'grantee') {
            const retained = await db.deployment.findUniqueOrThrow({ where: { id: rollback.id } });
            const contentArtifactId = separateReceiptArtifact ? null : receiptArtifact.id;
            expect(retained).toEqual({ ...rollback, requestedByAccountId: null, contentArtifactId });
            expect(projectDeploymentReceiptHeader(retained)).toMatchObject({
                id: rollback.id, operation: 'rollback', state: 'succeeded', settledAtMs: settledAt.getTime(),
                requestedByAccountId: null, contentArtifactId,
            });
            expect(await db.account.findUnique({ where: { id: f.account.id }, select: { status: true } })).toEqual({ status: 'active' });
            if (separateReceiptArtifact) {
                expect(await db.artifact.findUnique({ where: { id: receiptArtifact.id } })).toBeNull();
                const serverId = await getOrCreateServerIdentityId();
                const input = { serverId, environmentId: f.environment.id };
                const expected = { ...projectDeploymentReceiptHeader(rollback), requestedByAccountId: null, contentArtifactId: null };
                expect(await readDeploymentReceiptInTx(db, f.account.id, { ...input, deploymentId: rollback.id }))
                    .toEqual({ ok: true, deployment: expected, cancellable: false });
                const history = await listDeploymentReceiptsInTx(db, f.account.id, input);
                expect(history).toMatchObject({ ok: true, items: expect.arrayContaining([expected]) });
                expect(JSON.stringify(history)).not.toContain(grantee.id);
                expect(JSON.stringify(history)).not.toContain(privateNote);
                expect(JSON.stringify(history)).not.toContain(receiptArtifact.id);
            }
            expect(await db.artifact.findUnique({ where: { id: f.artifact.id } })).toEqual(f.artifact);
            await retireOwnServer();
            expect(await deleteAccountForErasure({ accountId: accountOrder[1] })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
            if (platform) {
                expect(detached).toMatchObject({ state: 'detached', detachedAtMs: expect.any(Number) });
                expect(detached?.activeDeploymentId).toBe(platform.release.id);
                expect(await db.deploymentTargetLink.findUnique({ where: { id: platform.link.id } })).toBeNull();
                expect(await db.deployment.findUnique({ where: { id: platform.release.id } })).toBeNull();
            }
        } else {
            expect(await db.deployment.findUnique({ where: { id: rollback.id } })).toBeNull();
            expect(await db.account.findUnique({ where: { id: grantee.id }, select: { status: true } })).toEqual({ status: 'active' });
            if (separateReceiptArtifact) expect(await db.artifact.findUnique({ where: { id: receiptArtifact.id } })).toEqual(receiptArtifact);
        }
        if (first === 'owner') expect(await deleteAccountForErasure({ accountId: accountOrder[1] })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: accountOrder[1] } })).toBeNull();
        expect(await db.deployment.count({ where: { environmentId: f.environment.id } })).toBe(0);
        expect(await db.artifact.findUnique({ where: { id: f.artifact.id } })).toBeNull();
        if (separateReceiptArtifact) expect(await db.artifact.findUnique({ where: { id: receiptArtifact.id } })).toBeNull();
    });

    it.each(['queued', 'running'] as const)('refuses a %s deployment before retirement or partial graph deletion', async (state) => {
        const f = await fixture(false);
        await db.deployment.update({ where: { id: f.receipt.id }, data: { state } });
        expect(await deleteAccountForErasure({ accountId: f.account.id })).toMatchObject({ status: 'failed', code: 'account_erasure_deployment_cleanup_required', blocker: { reason: 'running_work', deploymentId: f.receipt.id } });
        expect(await db.account.findUnique({ where: { id: f.account.id }, select: { status: true } })).toEqual({ status: 'active' });
        expect(await db.deployment.count({ where: { id: f.receipt.id } })).toBe(1);
    });

    it('refuses a grantee erasure while their Rollback is still running', async () => {
        const f = await fixture(false);
        const grantee = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.deployment.update({ where: { id: f.receipt.id }, data: { operation: 'rollback', requestedByAccountId: grantee.id } });
        expect(await deleteAccountForErasure({ accountId: grantee.id })).toMatchObject({ status: 'failed', code: 'account_erasure_deployment_cleanup_required', blocker: { reason: 'running_work', deploymentId: f.receipt.id } });
        expect(await db.account.findUnique({ where: { id: grantee.id }, select: { status: true } })).toEqual({ status: 'active' });
    });

    it('refuses erasure while the grantee’s private Receipt Artifact is used by running work on another Account', async () => {
        const f = await fixture(false);
        const grantee = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: grantee.id,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
        await db.deployment.update({ where: { id: f.receipt.id }, data: { contentArtifactId: artifact.id } });
        expect(await deleteAccountForErasure({ accountId: grantee.id }))
            .toMatchObject({ status: 'failed', code: 'account_erasure_deployment_cleanup_required', blocker: { reason: 'running_work', artifactId: artifact.id } });
        expect(await db.artifact.findUnique({ where: { id: artifact.id } })).toEqual(artifact);
    });

    it('erases a disposed Own-server Link after its proved installation was replaced', async () => {
        const f = await fixture(true);
        await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { revision: 4 } });
        await db.deployment.update({ where: { id: f.receipt.id }, data: {
            teardownProof: { ...teardownProof(f.machine, false), targetLinkRevision: 2 },
        } });
        await db.machine.update({ where: { id: f.machine.id }, data: { installationId: randomUUID() } });
        const remaining = [{ environmentId: f.environment.id, place: 'computer' }];
        const domain = await db.deploymentDomain.findFirstOrThrow({ where: { targetLinkId: f.link.id } });
        await db.deploymentDomain.update({ where: { id: domain.id }, data: { deletedAt: null, state: 'active' } });
        expect(await readRemaining(f.account.id)).toEqual(remaining);
        await db.deploymentDomain.update({ where: { id: domain.id }, data: { deletedAt: new Date() } });

        // A tombstone is insufficient without exact proof for its own placement.
        await db.deployment.update({ where: { id: f.receipt.id }, data: {
            teardownProof: { ...teardownProof(f.machine, false), targetLinkRevision: 1 },
        } });
        expect(await readRemaining(f.account.id)).toEqual(remaining);
        await db.deployment.update({ where: { id: f.receipt.id }, data: {
            teardownProof: { ...teardownProof(f.machine, false), targetLinkRevision: 2 },
        } });
        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.deploymentTargetLink.findUnique({ where: { id: f.link.id } })).toBeNull();
    });

    it('erases an undeleted Link after completed provider-absent teardown even when its controller installation changed', async () => {
        const f = await fixture(false);
        await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: {
            sourceKind: 'plugin', hostTargetId: null, pluginId: 'happier.deploy.vercel', contributionLocalId: 'vercel',
            targetKind: 'vercel', state: 'configured', revision: 2, deletedAt: null, detachedAt: null,
            machineId: f.machine.id, installationId: f.machine.installationId!,
            machines: { deleteMany: {} },
        } });
        await db.deployment.update({ where: { id: f.receipt.id }, data: {
            operation: 'teardown', state: 'succeeded', settledAt: new Date(),
            teardownProof: teardownProof(f.machine, false),
        } });
        await db.machine.update({ where: { id: f.machine.id }, data: { installationId: randomUUID() } });

        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: f.account.id } })).toBeNull();
        expect(await db.deploymentTargetLink.findUnique({ where: { id: f.link.id } })).toBeNull();
    });

    it('erases a retired graph and reports the platform resource its teardown retained', async () => {
        const f = await fixture(true);
        await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: {
            sourceKind: 'plugin', hostTargetId: null,
            pluginId: 'example.platform', contributionLocalId: 'runtime', targetKind: 'platform', state: 'provisioned',
            machineId: f.machine.id, installationId: f.machine.installationId!,
            machines: { deleteMany: {} },
        } });
        await db.deployment.update({ where: { id: f.receipt.id }, data: { teardownProof: teardownProof(f.machine, true) } });
        expect(await readRemaining(f.account.id)).toEqual([{ environmentId: f.environment.id, place: 'platform' }]);
        expect(await deleteAccountForErasure({ accountId: f.account.id }))
            .toEqual({ status: 'deleted', unconfirmedExternalSteps: [], deploymentsMayRemain: true });
        expect(await db.account.findUnique({ where: { id: f.account.id } })).toBeNull();
    });

    it.each([
        { sourceDeleted: false, environmentDeleted: true },
        { sourceDeleted: true, environmentDeleted: false },
    ])('preserves Team deployment history (Source deleted: $sourceDeleted, Environment deleted: $environmentDeleted)', async ({ sourceDeleted, environmentDeleted }) => {
        const f = await fixture(true);
        const team = await db.team.create({ data: { name: 'Retained Team' } });
        await db.projectSource.update({ where: { id: f.source.id }, data: {
            owner: { kind: 'team', teamId: team.id }, deletedAt: sourceDeleted ? new Date() : null,
        } });
        const environment = await db.deploymentEnvironment.update({ where: { id: f.environment.id },
            data: { deletedAt: environmentDeleted ? f.environment.deletedAt : null } });
        expect(await deleteAccountForErasure({ accountId: f.account.id })).toMatchObject({ status: 'failed', code: 'account_erasure_deployment_cleanup_required', blocker: { reason: 'source_sharing' } });
        expect(await db.deploymentEnvironment.findUnique({ where: { id: environment.id } })).toEqual(environment);
        expect(await db.deployment.findUnique({ where: { id: f.receipt.id } })).toEqual(f.receipt);
    });

    it('erases an E2EE Account after its Team Source and Environment were retired', async () => {
        const f = await fixture(true, 'e2ee');
        const team = await db.team.create({ data: { name: 'Retiring Team' } });
        const member = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'owner' } });
        await db.projectSource.update({ where: { id: f.source.id }, data: {
            owner: { kind: 'team', teamId: team.id }, deletedAt: new Date(),
        } });

        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.account.findUnique({ where: { id: f.account.id } })).toBeNull();
        expect(await db.projectSource.findUnique({ where: { id: f.source.id }, select: {
            owner: true, createdByAccountId: true, deletedAt: true,
        } })).toEqual({ owner: { kind: 'team', teamId: team.id }, createdByAccountId: null, deletedAt: expect.any(Date) });
        expect(await db.projectDeploymentDefaults.count({ where: { projectSourceId: f.source.id } })).toBe(0);
        expect(await db.deploymentEnvironment.findUnique({ where: { id: f.environment.id } })).toBeNull();
        expect(await db.deploymentTargetLink.findUnique({ where: { id: f.link.id } })).toBeNull();
        expect(await db.deployment.count({ where: { environmentId: f.environment.id } })).toBe(0);
        expect(await db.deploymentDomain.count({ where: { environmentId: f.environment.id } })).toBe(0);
        expect(await db.team.findUnique({ where: { id: team.id } })).toEqual(team);
        expect(await db.teamMembership.findUnique({ where: { id: membership.id } })).toEqual(membership);
    });

    it('erases an Own-server Environment after successful teardown, with a revoked Machine and the erased grantee’s grant', async () => {
        const f = await fixture(true);
        const grantee = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.deploymentEnvironmentDeployer.create({ data: {
            environmentId: f.environment.id, purpose: 'deploy', principalKind: 'account',
            principalId: grantee.id, createdByAccountId: f.account.id,
        } });
        expect(await deleteAccountForErasure({ accountId: grantee.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        await db.machine.update({ where: { id: f.machine.id }, data: { revokedAt: new Date() } });
        await db.projectSource.update({ where: { id: f.source.id }, data: { deletedAt: new Date() } });
        await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: {
            buildMachineId: f.machine.id, deployerMode: 'chosen',
        } });
        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.deploymentEnvironment.findUnique({ where: { id: f.environment.id } })).toBeNull();
        expect(await db.machine.findUnique({ where: { id: f.machine.id } })).toBeNull();
    });

    it('reports the managed Worker until Detach and erases when its provider credential is absent', async () => {
        const f = await fixture(false);
        await db.machine.update({ where: { id: f.machine.id }, data: {
            metadata: encodePlainMachineStoredContent({ host: 'Purge', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        } });
        await db.deployment.update({ where: { id: f.receipt.id }, data: { operation: 'deploy', state: 'succeeded', settledAt: new Date() } });
        // Persist the Worker as provisioned without a connected Account, as after credential withdrawal.
        await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: {
            sourceKind: 'plugin', hostTargetId: null, pluginId: 'cloudflare', contributionLocalId: 'workers',
            targetKind: 'cloudflare-workers', state: 'provisioned',
            machineId: f.machine.id, installationId: f.machine.installationId!,
            machines: { deleteMany: {} },
        } });
        await db.deploymentDomain.create({ data: {
            targetLinkId: f.link.id, environmentId: f.environment.id, createdByAccountId: f.account.id,
            state: 'active', contentArtifactId: f.artifact.id, contentBodyVersion: 1, contentHeaderVersion: 1,
        } });
        await db.automation.create({ data: {
            accountId: f.account.id, name: 'Worker cleanup', enabled: true, deploymentEnvironmentId: f.environment.id, templateCiphertext: '{}',
        } });
        expect(await readRemaining(f.account.id)).toEqual([{ environmentId: f.environment.id, place: 'platform' }]);
        const serverId = await getOrCreateServerIdentityId();
        expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.account.id, {
            serverId, environmentId: f.environment.id, expectedRevision: f.environment.revision,
            requestKey: randomUUID(), detachKeepRunning: true,
        }))).toMatchObject({ ok: true, detached: true });
        expect(await db.deploymentTargetLink.findUnique({ where: { id: f.link.id } })).toMatchObject({ state: 'detached' });
        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.deploymentDomain.count({ where: { targetLinkId: f.link.id } })).toBe(0);
    });

    it.each(['offline', 'revoked', 'offline with a waiting deploy', 'offline after a failed removal'] as const)(
        'erases an Account whose app runs on a computer Happier cannot reach (%s)', async state => {
            const f = await fixture(false);
            const other = await fixture(false);
            await db.deployment.updateMany({ where: { id: { in: [f.receipt.id, other.receipt.id] } }, data: {
                operation: 'deploy', state: 'succeeded', requestedAt: new Date(1), settledAt: new Date(1),
            } });
            for (const { link, receipt, environment } of [f, other]) {
                await db.deploymentTargetLink.update({ where: { id: link.id }, data: { state: 'deployed', activeDeploymentId: receipt.id } });
                await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
            }
            await db.machine.update({ where: { id: f.machine.id }, data: { active: false,
                revokedAt: state === 'revoked' ? new Date() : null } });
            if (state === 'offline with a waiting deploy') {
                await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: {
                    pendingDeployContent: { pendingDeploy: { t: 'encrypted', c: 'waiting' } },
                } });
            }
            if (state === 'offline after a failed removal') {
                await db.deployment.create({ data: {
                    environmentId: f.environment.id, targetLinkId: f.link.id, operation: 'teardown', state: 'outcome_unknown',
                    requestKey: randomUUID(), actionOperationId: randomUUID(), requestedByAccountId: f.account.id,
                    requestedAt: new Date(2), startedAt: new Date(3), settledAt: new Date(4),
                    contentArtifactId: f.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
                } });
            }
            const otherGraph = () => Promise.all([
                db.deploymentEnvironment.findUnique({ where: { id: other.environment.id } }),
                db.deploymentTargetLink.findUnique({ where: { id: other.link.id }, include: { machines: true } }),
                db.deployment.findUnique({ where: { id: other.receipt.id } }),
                db.machine.findUnique({ where: { id: other.machine.id } }),
            ]);
            const untouched = await otherGraph();

            expect(await readRemaining(f.account.id)).toEqual([{ environmentId: f.environment.id, place: 'computer' }]);
            expect(await deleteAccountForErasure({ accountId: f.account.id }))
                .toEqual({ status: 'deleted', unconfirmedExternalSteps: [], deploymentsMayRemain: true });
            expect(await db.account.findUnique({ where: { id: f.account.id } })).toBeNull();
            expect(await db.deploymentEnvironment.findUnique({ where: { id: f.environment.id } })).toBeNull();
            expect(await db.machine.findUnique({ where: { id: f.machine.id } })).toBeNull();
            expect(await db.artifact.findUnique({ where: { id: f.artifact.id } })).toBeNull();
            expect(await otherGraph()).toEqual(untouched);
        });

    it('reports every target on its own, with what tells same-named apps apart', async () => {
        const f = await fixture(false);
        await db.deployment.update({ where: { id: f.receipt.id }, data: { operation: 'deploy', state: 'succeeded', settledAt: new Date() } });
        await db.projectSource.update({ where: { id: f.source.id }, data: { name: 'Shop' } });
        await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: { state: 'deployed' } });
        const content = { contentArtifactId: f.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const blog = await db.projectSource.create({ data: { createdByAccountId: f.account.id,
            owner: { kind: 'account', accountId: f.account.id }, name: 'Blog', audience: [], attachments: [] } });
        const blogEnvironment = await db.deploymentEnvironment.create({ data: { projectSourceId: blog.id,
            createdByAccountId: f.account.id, controllerMachineId: f.machine.id, protection: 'nonProduction',
            purpose: 'standard', deployerMode: 'managers', ...content } });
        const platform = (targetKind: string, role: string) => db.deploymentTargetLink.create({ data: { environmentId: blogEnvironment.id,
            createdByAccountId: f.account.id, role, sourceKind: 'plugin', pluginId: `happier.${targetKind}`, contributionLocalId: role,
            targetKind, state: 'provisioned', ...content } });
        const [vercel, neon] = [await platform('vercel', 'runtime'), await platform('neon', 'data')];
        const decision = await inTx(tx => purgeRetiredAccountDeploymentGraphInTx(tx, { accountId: f.account.id, preflight: true }));
        if (decision.status !== 'ok') throw new Error(JSON.stringify(decision));
        const shared = { environmentContent: content, targetContent: content };
        expect(decision.remainingDeployments).toHaveLength(3);
        expect(decision.remainingDeployments).toEqual(expect.arrayContaining([
            { environmentId: f.environment.id, targetLinkId: f.link.id, targetKind: 'ownServer', place: 'computer',
                machineIds: [f.machine.id], projectName: 'Shop', ...shared },
            { environmentId: blogEnvironment.id, targetLinkId: vercel.id, targetKind: 'vercel', place: 'platform', projectName: 'Blog', ...shared },
            { environmentId: blogEnvironment.id, targetLinkId: neon.id, targetKind: 'neon', place: 'platform', projectName: 'Blog', ...shared },
        ]));
    });

    it.each([false, true])('reports a managed deployment until explicit detach after failed teardown (revoked Machine: %s)', async revoked => {
        const f = await fixture(false);
        await db.machine.update({ where: { id: f.machine.id }, data: {
            metadata: encodePlainMachineStoredContent({ host: 'Purge', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        } });
        await db.deployment.update({ where: { id: f.receipt.id }, data: {
            operation: 'deploy', state: 'succeeded', requestedAt: new Date(1), settledAt: new Date(1),
        } });
        await db.deploymentTargetLink.update({ where: { id: f.link.id }, data: {
            state: 'deployed', activeDeploymentId: f.receipt.id,
        } });
        await db.deploymentEnvironment.update({ where: { id: f.environment.id }, data: { runtimeTargetLinkId: f.link.id } });
        const remaining = [{ environmentId: f.environment.id, place: 'computer' }];
        expect(await readRemaining(f.account.id)).toEqual(remaining);
        await db.deployment.create({ data: {
            environmentId: f.environment.id, targetLinkId: f.link.id, operation: 'teardown', state: 'failed',
            requestKey: randomUUID(), actionOperationId: randomUUID(), requestedByAccountId: f.account.id,
            predecessorDeploymentId: f.receipt.id, requestedAt: new Date(2), startedAt: new Date(3), settledAt: new Date(4),
            contentArtifactId: f.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
        } });
        if (revoked) await db.machine.update({ where: { id: f.machine.id }, data: { revokedAt: new Date(), active: false } });
        expect(await readRemaining(f.account.id)).toEqual(remaining);
        const serverId = await getOrCreateServerIdentityId();
        const disposition = await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.account.id, {
            serverId, environmentId: f.environment.id, expectedRevision: f.environment.revision,
            requestKey: randomUUID(), detachKeepRunning: true,
        }));
        expect(disposition.ok, JSON.stringify(disposition)).toBe(true);
        expect(disposition).toMatchObject({ detached: true });
        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.deploymentEnvironment.findUnique({ where: { id: f.environment.id } })).toBeNull();
    });

    it('refuses incoming foreign receipt lineage and preserves both graphs', async () => {
        const own = await fixture(true);
        const foreign = await fixture(true);
        await db.deployment.update({ where: { id: foreign.receipt.id }, data: { predecessorDeploymentId: own.receipt.id } });
        expect(await deleteAccountForErasure({ accountId: own.account.id })).toMatchObject({ status: 'failed', code: 'account_erasure_deployment_cleanup_required', blocker: { reason: 'graph_dependencies', deploymentId: own.receipt.id } });
        expect(await db.deployment.count({ where: { id: { in: [own.receipt.id, foreign.receipt.id] } } })).toBe(2);
    });

    it('erases a retired graph with its disabled retained Automation', async () => {
        const f = await fixture(true);
        await db.automation.create({ data: { accountId: f.account.id, name: 'Retired deployment', enabled: false,
            deploymentEnvironmentId: f.environment.id, templateCiphertext: '{}' } });
        expect(await deleteAccountForErasure({ accountId: f.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
    });

    it('names a foreign Automation and allows erasure after its owner deletes it', async () => {
        const own = await fixture(true);
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const automation = await db.automation.create({ data: { accountId: other.id, name: 'Shared Environment',
            enabled: false, deploymentEnvironmentId: own.environment.id, templateCiphertext: '{}' } });
        expect(await deleteAccountForErasure({ accountId: own.account.id })).toMatchObject({
            status: 'failed', code: 'account_erasure_deployment_cleanup_required',
            blocker: { reason: 'foreign_automation', environmentId: own.environment.id },
        });
        expect(await deleteAutomation({ accountId: other.id, automationId: automation.id })).toBeTruthy();
        expect(await deleteAccountForErasure({ accountId: own.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.automation.findUnique({ where: { id: automation.id } })).toMatchObject({
            accountId: other.id, deploymentEnvironmentId: null, name: automation.name, deletedAt: expect.any(Date),
        });
    });

    it('scrubs erased Environment IDs from surviving Account change hints while preserving coarse invalidation', async () => {
        const own = await fixture(true);
        const retained = await fixture(false);
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const erasedAutomation = await db.automation.create({ data: { accountId: other.id, name: 'Erased Environment',
            enabled: false, deploymentEnvironmentId: own.environment.id, templateCiphertext: '{}' } });
        const retainedAutomation = await db.automation.create({ data: { accountId: other.id, name: 'Retained Environment',
            enabled: false, deploymentEnvironmentId: retained.environment.id, templateCiphertext: '{}' } });

        expect(await deleteAutomation({ accountId: other.id, automationId: erasedAutomation.id })).toBeTruthy();
        expect(await deleteAutomation({ accountId: other.id, automationId: retainedAutomation.id })).toBeTruthy();

        const beforeErasedChange = await db.accountChange.findUniqueOrThrow({
            where: { accountId_kind_entityId: { accountId: other.id, kind: 'automation', entityId: erasedAutomation.id } },
            select: { cursor: true, hint: true },
        });
        expect(beforeErasedChange.hint).toEqual({ deploymentSavedCheckEnvironmentId: own.environment.id });

        expect(await deleteAccountForErasure({ accountId: own.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });

        const afterErasedChange = await db.accountChange.findUnique({
            where: { accountId_kind_entityId: { accountId: other.id, kind: 'automation', entityId: erasedAutomation.id } },
            select: { cursor: true, hint: true },
        });
        expect(afterErasedChange).toEqual({ cursor: beforeErasedChange.cursor, hint: null });

        const afterRetainedChange = await db.accountChange.findUnique({
            where: { accountId_kind_entityId: { accountId: other.id, kind: 'automation', entityId: retainedAutomation.id } },
            select: { hint: true },
        });
        expect(afterRetainedChange?.hint).toEqual({ deploymentSavedCheckEnvironmentId: retained.environment.id });
    });

    it.each(['machine', 'target lineage', 'definition Artifact'] as const)('erases owned history with an outgoing foreign %s reference', async (dependency) => {
        const own = await fixture(true);
        const foreign = await fixture(true);
        if (dependency === 'machine') {
            await db.deploymentEnvironment.update({ where: { id: own.environment.id }, data: { buildMachineId: foreign.machine.id } });
        } else if (dependency === 'target lineage') {
            await db.deploymentTargetLink.update({ where: { id: own.link.id }, data: { predecessorTargetLinkId: foreign.link.id } });
        } else {
            await db.deploymentEnvironment.update({ where: { id: own.environment.id }, data: { contentArtifactId: foreign.artifact.id } });
        }
        expect(await deleteAccountForErasure({ accountId: own.account.id })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.deployment.findUnique({ where: { id: own.receipt.id } })).toBeNull();
        expect(await db.deployment.findUnique({ where: { id: foreign.receipt.id } })).toEqual(foreign.receipt);
        expect(await db.machine.findUnique({ where: { id: foreign.machine.id } })).toEqual(foreign.machine);
        expect(await db.artifact.findUnique({ where: { id: foreign.artifact.id } })).toEqual(foreign.artifact);
    });
}
