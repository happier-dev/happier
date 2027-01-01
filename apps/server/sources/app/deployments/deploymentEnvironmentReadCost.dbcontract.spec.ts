import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { randomUUID } from 'node:crypto';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { computeEnvironmentSecretLaunchAdmissionDigestV1 } from '@happier-dev/protocol/deployments/environmentSecretLaunchAdmissionV1';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { DeploymentEnvironmentHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';

import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db, getDbProviderFromEnv } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { recordDriverStatements } from '@/testkit/driverStatements';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';

import { listDeploymentDataPageInTx } from './deploymentAccountPageReadService';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { readEnvironmentSecretLaunchAdmissionInTx } from './environmentSecretLaunchAdmission';
import { listDeploymentEnvironmentsInTx, readDeploymentApprovalEnvironmentInTx,
    readDeploymentEnvironmentInTx, readDeploymentMachineReferencesInTx } from './deploymentReadService';

/** An opaque X-Wing recipient public key: the server stores and projects it, never opens to it. */
const installationXWingPublicKey = () => new Uint8Array(1216).fill(53);

/** Whether a statement reads this table itself. PostgreSQL joins relations into it, so there only the root "t0" counts. */
const readsFrom = (sql: string, table: string) => new RegExp('\\bFROM\\s+(?:["\\x60]\\w+["\\x60]\\.)?["\\x60]' + table + '["\\x60]'
    + (sql.includes('AS "t0"') ? ' AS "t0"' : ''), 'i').test(sql);

const serverId = `srv_${'c'.repeat(32)}`;
let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: 'deployment-environment-read-cost-', initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: serverId },
    });
});
afterAll(async () => { await harness?.close(); });

it('reads target placement once after admitting the Environment and checks current Machine installations', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const member = await db.account.create({ data: { encryptionMode: 'plain' } });
    const team = await db.team.create({ data: { name: 'Environment read cost' } });
    await db.teamMembership.createMany({ data: [
        { teamId: team.id, accountId: owner.id, role: 'owner' },
        { teamId: team.id, accountId: member.id, role: 'member' },
    ] });
    const source = await inTx(tx => createProjectSourceInTx(tx, owner.id,
        { serverId, requestKey: randomUUID(), name: 'Private Source', audience: [] }));
    if (!source.ok) throw new Error(source.error);

    const writeArtifact = (kind: 'deployment-environment.v1' | 'deployment-target-link.v1') =>
        db.artifact.create({ data: {
            id: randomUUID(), accountId: owner.id, kind: `v1:other:${kind}`, headerVersion: 1, bodyVersion: 1,
            header: decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Environment read cost' })),
            body: decodeBase64(encodePlainArtifactStoredContent({})),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        } });
    const [environmentArtifact, linkArtifact] = await Promise.all([
        writeArtifact('deployment-environment.v1'), writeArtifact('deployment-target-link.v1'),
    ]);
    const keys = installationKeyPairFixture();
    const machine = await db.machine.create({ data: {
        id: randomUUID(), accountId: owner.id, metadata: '{}',
        installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
        installationXWingPublicKey: installationXWingPublicKey(),
    } });
    const environment = await db.deploymentEnvironment.create({ data: {
        projectSourceId: source.source.id, createdByAccountId: owner.id, controllerMachineId: machine.id,
        protection: 'nonProduction', purpose: 'standard', deployerMode: 'members',
        contentArtifactId: environmentArtifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
    } });
    const link = await db.deploymentTargetLink.create({ data: {
        environmentId: environment.id, createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host',
        hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured',
        contentArtifactId: linkArtifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
        machines: { create: [{ machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' }] },
    } });
    await db.deploymentEnvironment.update({ where: { id: environment.id }, data: {
        runtimeTargetLinkId: link.id,
        referencedSavedSecretRevisions: [{ resourceId: randomUUID(), revision: 1,
            requiredBindings: [{ purpose: 'registry', targetLinkId: link.id, access: 'pull' }] }],
    } });

    const retained = await Promise.all(Array.from({ length: 4 }, () => db.deploymentTargetLink.create({ data: {
        environmentId: environment.id, createdByAccountId: owner.id, role: 'data', sourceKind: 'plugin',
        pluginId: 'happier.deploy.supabase', contributionLocalId: 'database', targetKind: 'postgres', state: 'configured',
        revision: 3, deletedAt: new Date(), contentArtifactId: linkArtifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
    } })));
    const settledAt = new Date();
    const attempt = {
        environmentId: environment.id, targetLinkId: retained[0]!.id, actionOperationId: randomUUID(),
        contentHeaderVersion: 1, contentBodyVersion: 1, requestedAt: settledAt,
    };
    await db.deployment.createMany({ data: [{
        ...attempt, requestKey: randomUUID(), operation: 'teardown', state: 'succeeded', settledAt,
        acceptedControllerMachineId: machine.id, acceptedControllerInstallationId: machine.installationId,
        teardownProof: { targetLinkRevision: 1, machines: [{ machineId: machine.id, installationId: machine.installationId! }],
            workloadAbsent: true, retainedProviderResource: false,
            steps: ['admit', 'settleDeploy', 'removeTarget', 'removeDomain', 'removeRelease', 'withdrawBindings', 'verify'] },
    }, {
        ...attempt, targetLinkId: retained[1]!.id, actionOperationId: randomUUID(), requestKey: randomUUID(),
        operation: 'deploy', state: 'failed', requestedAt: new Date(settledAt.getTime() + 1),
    }] });
    const managed = await db.deploymentTargetLink.create({ data: {
        environmentId: environment.id, createdByAccountId: owner.id, role: 'data', sourceKind: 'plugin',
        pluginId: 'happier.deploy.supabase', contributionLocalId: 'database', targetKind: 'postgres', state: 'configured',
        contentArtifactId: linkArtifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
    } });
    const siblingIds: string[] = [];
    for (let index = 0; index < 3; index++) {
        const siblingSource = await inTx(tx => createProjectSourceInTx(tx, owner.id,
            { serverId, requestKey: randomUUID(), name: 'Another Source', audience: [] }));
        if (!siblingSource.ok) throw new Error(siblingSource.error);
        const artifact = await writeArtifact('deployment-environment.v1');
        const sibling = await db.deploymentEnvironment.create({ data: {
            projectSourceId: siblingSource.source.id, createdByAccountId: owner.id, controllerMachineId: machine.id,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'members',
            contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
        } });
        siblingIds.push(sibling.id);
    }

    const provider = getDbProviderFromEnv(process.env, 'sqlite');
    const selects: string[] = [];
    const record = ({ query }: { query: string }) => {
        if (/^SELECT\b/i.test(query.trimStart())) selects.push(query);
    };
    const client = await createDbMaintenanceClient(provider, undefined, provider === 'postgres'
        ? { onDriverStatement: recordDriverStatements(record) }
        : { log: [{ emit: 'event', level: 'query' }] });
    if (provider !== 'postgres') onDbClientQuery(client, record);
    const run = <T>(action: (tx: Parameters<Parameters<typeof inTx>[0]>[0]) => Promise<T>) =>
        client.$transaction(action, provider === 'postgres' ? { isolationLevel: 'RepeatableRead' } : undefined);
    const read = (accountId: string, includeRetainedTargetLinkCleanup = false) =>
        run(tx => readDeploymentEnvironmentInTx(tx, accountId, { serverId, environmentId: environment.id,
            ...(includeRetainedTargetLinkCleanup ? { includeRetainedTargetLinkCleanup: true } : {}) }));
    const targets = /\bFROM\s+(?:["\x60]\w+["\x60]\.)?["\x60]DeploymentTargetLink["\x60]/i;
    const members = /\bFROM\s+(?:["\x60]\w+["\x60]\.)?["\x60]DeploymentTargetLinkMachine["\x60]/i;
    const machines = /\bFROM\s+(?:["\x60]\w+["\x60]\.)?["\x60]Machine["\x60]/i;
    try {
        expect(await read(owner.id)).toMatchObject({
            ok: true, targetLinks: expect.arrayContaining([expect.objectContaining({ id: link.id, machines: [machine.id] })]),
            secretScope: { reason: 'secret_scope_resource_unavailable', requiredGrantCount: 1 },
        });
        const counts = {
            selects: selects.length,
            targetLinks: selects.filter(sql => targets.test(sql)).length,
            targetMembers: selects.filter(sql => members.test(sql)).length,
            currentMachines: selects.filter(sql => machines.test(sql) && sql.includes('replacedByMachineId')).length,
        };
        console.info('ENVIRONMENT_READ_SQL', provider, counts);

        const statementsFrom = (table: string) => selects.filter(sql => readsFrom(sql, table)).length;
        const costs: Record<string, [actual: number, max: number]> = {};

        selects.length = 0;
        const cleanup = await read(owner.id, true);
        if (!cleanup.ok) throw new Error(cleanup.error);
        expect([...cleanup.retainedTargetLinkCleanupCompleteIds!].sort()).toEqual(
            [link, managed, ...retained.filter((_, index) => index !== 1)].map(row => row.id).sort());
        costs.cleanupReceipts = [statementsFrom('Deployment'), 1];

        selects.length = 0;
        expect(await run(tx => readDeploymentApprovalEnvironmentInTx(tx, owner.id,
            { serverId, environmentId: environment.id }, {}))).toMatchObject({ ok: true, environment: { id: environment.id } });
        costs.approvalEnvironment = [statementsFrom('DeploymentEnvironment'), 1];

        selects.length = 0;
        expect(await run(tx => readDeploymentMachineReferencesInTx(tx, owner.id, { homeId: serverId, machineId: machine.id })))
            .toMatchObject({ coverage: 'complete', references: expect.arrayContaining([environment.id, ...siblingIds].map(id =>
                expect.objectContaining({ id, deploymentRoles: expect.arrayContaining(['controller']) }))) });
        costs.referenceSourceReads = [statementsFrom('ProjectSource'), 1];

        selects.length = 0;
        expect(await run(tx => listDeploymentEnvironmentsInTx(tx, owner.id, { serverId, includeTotal: true })))
            .toMatchObject({ ok: true, totalCount: 4 });
        costs.totalArtifactReads = [statementsFrom('Artifact'), 1];
        costs.exhaustedFirstPageEnvironmentReads = [statementsFrom('DeploymentEnvironment'), 1];

        const firstPage = await run(tx => listDeploymentEnvironmentsInTx(tx, owner.id, { serverId, limit: 2, includeTotal: true }));
        expect(firstPage).toMatchObject({ ok: true, totalCount: 4, nextCursor: expect.any(String) });
        if (!firstPage.ok || !firstPage.nextCursor) throw new Error('Expected an Environment continuation');
        const { nextCursor } = firstPage;
        expect(await run(tx => listDeploymentEnvironmentsInTx(tx, owner.id,
            { serverId, limit: 2, cursor: nextCursor, includeTotal: true })))
            .toMatchObject({ ok: true, totalCount: 4, nextCursor: null });

        const activityRowCounts: number[] = [];
        const stopObserving = observePrismaRequests(db, { after(request, result) {
            const query = request.args && typeof request.args === 'object' && 'query' in request.args ? request.args.query : undefined;
            if (request.action === 'queryRaw' && typeof query === 'string' && /AS ["\x60]environmentCount["\x60]/.test(query)) {
                activityRowCounts.push(Array.isArray(result) ? result.length : -1);
            }
        } });
        try {
            expect(await run(tx => listDeploymentEnvironmentsInTx(tx, member.id, { serverId, projection: 'activity' })))
                .toMatchObject({ ok: true, items: [], activity: { attentionCount: 0, running: false, failed: false } });
            expect(activityRowCounts).toEqual([0]);
        } finally { stopObserving(); }

        if (provider === 'sqlite' || provider === 'mysql') {
            selects.length = 0;
            expect(await run(tx => listDeploymentDataPageInTx(tx, owner.id, { serverId })))
                .toMatchObject({ ok: true, items: expect.arrayContaining(siblingIds.map(id =>
                    expect.objectContaining({ environment: expect.objectContaining({ id }) }))) });
            costs.portablePageArtifactReads = [statementsFrom('Artifact'), 1];
        }

        selects.length = 0;
        expect(await run(tx => readEnvironmentSecretLaunchAdmissionInTx(tx, owner.id, {
            kind: 'clientBindings', serverId, environmentId: environment.id, expectedRevision: environment.revision,
        }))).toMatchObject({ ok: true, bindingPreparation: { runtimeInstallations: [
            { machineId: machine.id, installationId: machine.installationId, mlDsa65PublicKey: Buffer.from(keys.publicKey).toString('base64url'),
                xWingPublicKey: Buffer.from(installationXWingPublicKey()).toString('base64url') },
        ] } });
        costs.bindingKeyReads = [statementsFrom('Machine'), 2];

        const action = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
        if (!action) throw new Error('Expected a qualified database Action');
        const admission = projectDeploymentReadAdmissionV1('action.invoke', { action, input: {
            operation: 'statement.run', mode: 'read', statement: { sql: 'SELECT 1', parameters: [] },
            target: { kind: 'managed_deployment', environment: { serverId, projectSourceId: source.source.id, environmentId: environment.id },
                targetLinkId: managed.id, contribution: { pluginId: managed.pluginId!, contributionId: 'database' },
                platformProjectId: 'project', branchId: 'branch', database: 'managed' },
        } });
        if (!admission || !('databaseTarget' in admission)) throw new Error('Expected an admitted managed database target');
        const body = { serverId, environmentId: environment.id, targetLinkId: managed.id,
            machineId: machine.id, installationId: machine.installationId!,
            materialization: { kind: 'dataRole' as const, expectedRevision: environment.revision, targetLinkId: managed.id } };
        const proof = signMachineInstallationProof({ payload: { version: 1, accountId: owner.id,
            machineId: body.machineId, installationId: body.installationId,
            deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(body) },
        }, privateKey: keys.secretKey });
        selects.length = 0;
        expect(await run(tx => readEnvironmentSecretLaunchAdmissionInTx(tx, owner.id, { ...body, proof }, {}, undefined, undefined, admission)))
            .toEqual({ ok: true, grants: [] });
        costs.dataRoleEnvironmentReads = [statementsFrom('DeploymentEnvironment'), 1];
        costs.dataRoleLinkReads = [statementsFrom('DeploymentTargetLink'), 1];

        selects.length = 0;
        const denied = await read(member.id);
        expect(denied).toMatchObject({ ok: false, error: 'deployment_unavailable' });
        expect(denied).not.toHaveProperty('targetLinks');
        expect(denied).not.toHaveProperty('secretScope');
        // Denied Source access can still resolve a standalone Link View grant.
        // That admission uses Link facts and must never load placement members.
        expect(selects.some(sql => members.test(sql) || targets.test(sql) && sql.includes('hostTargetId'))).toBe(false);

        const newInstallationId = randomUUID();
        await db.machine.update({ where: { id: machine.id }, data: { installationId: newInstallationId } });
        expect(await read(owner.id)).toMatchObject({
            ok: true, secretScope: { reason: 'secret_scope_requirements_unavailable', requiredGrantCount: 0 },
            runtimeReinstall: { machines: [{
                machineId: machine.id, retiredInstallationId: machine.installationId, currentInstallationId: newInstallationId,
            }] },
        });

        await db.machine.update({ where: { id: machine.id }, data: { revokedAt: new Date() } });
        const revoked = await read(owner.id);
        expect(revoked).toMatchObject({
            ok: true, secretScope: { reason: 'secret_scope_requirements_unavailable', requiredGrantCount: 0 },
        });
        expect(revoked).not.toHaveProperty('runtimeReinstall');
        expect(counts).toMatchObject({ targetLinks: 1, targetMembers: 1, currentMachines: 1 });
        console.info('DEPLOYMENT_B3_B4_SQL', provider, costs);
        for (const [name, [actual, budget]] of Object.entries(costs)) {
            expect.soft(actual, name).toBeLessThanOrEqual(budget);
        }
    } finally {
        await client.$disconnect();
    }
});

it('narrows accepted and registry Environment reads without dropping saved secret revisions or readiness facts', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const source = await inTx(tx => createProjectSourceInTx(tx, owner.id,
        { serverId, requestKey: randomUUID(), name: 'Accepted read projection', audience: [] }));
    if (!source.ok) throw new Error(source.error);

    const writeArtifact = (kind: 'deployment-environment.v1' | 'deployment-target-link.v1') =>
        db.artifact.create({ data: {
            id: randomUUID(), accountId: owner.id, kind: `v1:other:${kind}`, headerVersion: 1, bodyVersion: 1,
            header: decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Accepted read projection' })),
            body: decodeBase64(encodePlainArtifactStoredContent({})),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        } });
    const [environmentArtifact, linkArtifact] = await Promise.all([
        writeArtifact('deployment-environment.v1'), writeArtifact('deployment-target-link.v1'),
    ]);
    const keys = installationKeyPairFixture();
    const originalInstallationId = randomUUID();
    const machine = await db.machine.create({ data: {
        id: randomUUID(), accountId: owner.id, metadata: '{}',
        installationId: originalInstallationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
        installationXWingPublicKey: installationXWingPublicKey(),
    } });
    const secretId = randomUUID();
    await db.savedSecretResource.create({ data: {
        id: secretId, ownerAccountId: owner.id, revision: 2, displayName: 'Database Credential',
        kind: 'token', encryptionMode: 'plain',
        storedContent: encodeSensitiveContentForAtRestStorage({
            contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', secretId, 'v1'],
            contentSchema: SavedSecretResourceStoredContentV1Schema,
            content: { t: 'plain', v: { v: 1, name: 'Database Credential', kind: 'token', value: 'secret-value' } },
        }),
    } });
    const environment = await db.deploymentEnvironment.create({ data: {
        projectSourceId: source.source.id, createdByAccountId: owner.id, controllerMachineId: machine.id,
        protection: 'nonProduction', purpose: 'standard', deployerMode: 'members',
        contentArtifactId: environmentArtifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
    } });
    const link = await db.deploymentTargetLink.create({ data: {
        environmentId: environment.id, createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host',
        hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured',
        contentArtifactId: linkArtifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
        machines: { create: [{ machineId: machine.id, installationId: originalInstallationId, position: 0, state: 'active' }] },
    } });
    await db.deploymentEnvironment.update({ where: { id: environment.id }, data: {
        runtimeTargetLinkId: link.id,
        referencedSavedSecretRevisions: [{ resourceId: secretId, revision: 1,
            requiredBindings: [{ purpose: 'registry', targetLinkId: link.id, access: 'pull' }] }],
    } });
    // Replace installation so a full read would compute runtimeReinstall as well as controller and secretScope.
    await db.machine.update({ where: { id: machine.id }, data: { installationId: randomUUID() } });

    const provider = getDbProviderFromEnv(process.env, 'sqlite');
    const selects: string[] = [];
    const record = ({ query }: { query: string }) => {
        if (/^SELECT\b/i.test(query.trimStart())) selects.push(query);
    };
    const client = await createDbMaintenanceClient(provider, undefined, provider === 'postgres'
        ? { onDriverStatement: recordDriverStatements(record) }
        : { log: [{ emit: 'event', level: 'query' }] });
    if (provider !== 'postgres') onDbClientQuery(client, record);
    const run = <T>(action: (tx: Parameters<Parameters<typeof inTx>[0]>[0]) => Promise<T>) =>
        client.$transaction(action, provider === 'postgres' ? { isolationLevel: 'RepeatableRead' } : undefined);
    const statementsFrom = (table: string) => selects.filter(sql => readsFrom(sql, table)).length;
    try {
        selects.length = 0;
        const full = await run(tx => readDeploymentEnvironmentInTx(
            tx, owner.id, { serverId, environmentId: environment.id, includeRetainedTargetLinkCleanup: true }, {},
        ));
        expect(full).toMatchObject({
            ok: true,
            environment: { id: environment.id, runtimeTargetLinkId: link.id },
            targetLinks: [expect.objectContaining({ id: link.id, machines: [machine.id] })],
            savedSecretRevisions: [{ resourceId: secretId, revision: 2 }],
            controller: { machineId: machine.id },
            secretScope: { status: 'unavailable', reason: 'secret_scope_requirements_unavailable' },
            runtimeReinstall: { machines: [expect.objectContaining({ machineId: machine.id })] },
        });
        expect(statementsFrom('Machine')).toBeGreaterThan(0);

        selects.length = 0;
        const accepted = await run(tx => readDeploymentEnvironmentInTx(
            tx, owner.id, { serverId, environmentId: environment.id, includeRetainedTargetLinkCleanup: true }, {},
            { environmentId: environment.id, contentCustody: true },
        ));
        expect(accepted).toMatchObject({
            ok: true,
            environment: { id: environment.id, runtimeTargetLinkId: link.id },
            targetLinks: [expect.objectContaining({ id: link.id, machines: [machine.id] })],
            savedSecretRevisions: [{ resourceId: secretId, revision: 2 }],
        });
        expect(accepted).not.toHaveProperty('controller');
        expect(accepted).not.toHaveProperty('secretScope');
        expect(accepted).not.toHaveProperty('runtimeReinstall');
        expect(statementsFrom('Machine')).toBe(0);
        expect(statementsFrom('MachineSecretGrant')).toBe(0);

        selects.length = 0;
        const registry = await run(tx => readDeploymentEnvironmentInTx(
            tx, owner.id, { serverId, environmentId: environment.id }, {},
            undefined, { environmentId: environment.id },
        ));
        expect(registry).toMatchObject({
            ok: true,
            environment: { id: environment.id, runtimeTargetLinkId: link.id },
            targetLinks: [expect.objectContaining({ id: link.id })],
            savedSecretRevisions: [{ resourceId: secretId, revision: 2 }],
        });
        expect(registry).not.toHaveProperty('controller');
        expect(registry).not.toHaveProperty('secretScope');
        expect(registry).not.toHaveProperty('runtimeReinstall');
        expect(statementsFrom('Machine')).toBe(0);
        expect(statementsFrom('MachineSecretGrant')).toBe(0);

        selects.length = 0;
        const readiness = await run(tx => readDeploymentEnvironmentInTx(
            tx, owner.id, { serverId, environmentId: environment.id }, {},
            { environmentId: environment.id, contentCustody: true, readinessFacts: true },
        ));
        expect(readiness).toMatchObject({
            ok: true,
            environment: { id: environment.id },
            targetLinks: [expect.objectContaining({ id: link.id })],
            savedSecretRevisions: [{ resourceId: secretId, revision: 2 }],
            controller: { machineId: machine.id },
            secretScope: { status: 'unavailable', reason: 'secret_scope_requirements_unavailable' },
        });
        expect(readiness).not.toHaveProperty('runtimeReinstall');
    } finally {
        await client.$disconnect();
    }
});

it('counts paginated includeTotal without Zod-parsing the full inventory and skips redundant receipt link-grant queries', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
    const team = await db.team.create({ data: { name: 'List cost team' } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
    const guestMembership = await db.teamMembership.create({ data: { teamId: team.id, accountId: reader.id, role: 'guest' } });
    const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Read-only guests' } });
    await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id,
        teamMembershipId: guestMembership.id, nativeContribution: true } });
    const personalSource = await inTx(tx => createProjectSourceInTx(tx, owner.id,
        { serverId, requestKey: randomUUID(), name: 'Owner Personal Source', audience: [] }));
    if (!personalSource.ok) throw new Error(personalSource.error);

    const sharedSource = await inTx(tx => createProjectSourceInTx(tx, owner.id,
        { serverId, requestKey: randomUUID(), name: 'Shared Viewer Source',
            audience: [{ principal: { kind: 'group', teamId: team.id, groupId: group.id }, level: 'view' }] }));
    if (!sharedSource.ok) throw new Error(sharedSource.error);

    const writeArtifact = (kind: string) => db.artifact.create({ data: {
        id: randomUUID(), accountId: owner.id, kind, headerVersion: 1, bodyVersion: 1,
        header: decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'List cost' })),
        body: decodeBase64(encodePlainArtifactStoredContent({})),
        dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
    } });
    const machine = await db.machine.create({ data: {
        id: randomUUID(), accountId: owner.id, metadata: '{}', installationId: randomUUID(),
    } });

    // Create 15 environments in owner's personal source so limit=3 requires pagination.
    for (let index = 0; index < 15; index++) {
        const artifact = await writeArtifact('v1:other:deployment-environment.v1');
        await db.deploymentEnvironment.create({ data: {
            projectSourceId: personalSource.source.id, createdByAccountId: owner.id, controllerMachineId: machine.id,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'members',
            contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
        } });
    }

    // Create 1 shared environment (reader has view-only Source audience -> canDeployMember=false) with a deployment receipt and no Link grant.
    const teamEnvArtifact = await writeArtifact('v1:other:deployment-environment.v1');
    const teamLinkArtifact = await writeArtifact('v1:other:deployment-target-link.v1');
    const teamReceiptArtifact = await writeArtifact('v1:other:deployment-receipt.v1');
    await db.artifactGrant.create({ data: {
        principalKind: 'account', accountId: reader.id, accessLevel: 'view',
        createdByAccountId: owner.id, artifactId: teamEnvArtifact.id,
    } });
    const teamEnv = await db.deploymentEnvironment.create({ data: {
        projectSourceId: sharedSource.source.id, createdByAccountId: owner.id, controllerMachineId: machine.id,
        protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
        contentArtifactId: teamEnvArtifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
    } });
    const teamLink = await db.deploymentTargetLink.create({ data: {
        environmentId: teamEnv.id, createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host',
        hostTargetId: 'own-server', targetKind: 'ownServer', state: 'deployed',
        contentArtifactId: teamLinkArtifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
        machines: { create: [{ machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' }] },
    } });
    const teamReceipt = await db.deployment.create({ data: {
        environmentId: teamEnv.id, targetLinkId: teamLink.id, requestedByAccountId: owner.id,
        operation: 'deploy', state: 'succeeded', requestKey: randomUUID(), actionOperationId: randomUUID(),
        contentArtifactId: teamReceiptArtifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
    } });
    await db.deploymentEnvironment.update({ where: { id: teamEnv.id }, data: { runtimeTargetLinkId: teamLink.id } });
    await db.deploymentTargetLink.update({ where: { id: teamLink.id }, data: { activeDeploymentId: teamReceipt.id } });

    const provider = getDbProviderFromEnv(process.env, 'sqlite');
    const selects: string[] = [];
    const record = ({ query }: { query: string }) => {
        if (/^SELECT\b/i.test(query.trimStart())) selects.push(query);
    };
    const client = await createDbMaintenanceClient(provider, undefined, provider === 'postgres'
        ? { onDriverStatement: recordDriverStatements(record) }
        : { log: [{ emit: 'event', level: 'query' }] });
    if (provider !== 'postgres') onDbClientQuery(client, record);
    const run = <T>(action: (tx: Parameters<Parameters<typeof inTx>[0]>[0]) => Promise<T>) =>
        client.$transaction(action, provider === 'postgres' ? { isolationLevel: 'RepeatableRead' } : undefined);
    const statementsFrom = (table: string) => selects.filter(sql => readsFrom(sql, table)).length;

    const parseSpy = vi.spyOn(DeploymentEnvironmentHeaderV1Schema, 'parse');
    try {
        // 1. Paginated includeTotal=true on 15 owner environments with limit=3:
        selects.length = 0;
        parseSpy.mockClear();
        const page = await run(tx => listDeploymentEnvironmentsInTx(tx, owner.id, {
            serverId, projectSourceId: personalSource.source.id, limit: 3, includeTotal: true,
        }));
        expect(page).toMatchObject({ ok: true, totalCount: 15, nextCursor: expect.any(String) });
        if (!page.ok) throw new Error(page.error);
        expect(page.items).toHaveLength(3);
        const totalZodParses = parseSpy.mock.calls.length;
        const totalArtifactSelects = statementsFrom('Artifact');
        const totalDeployerJoins = selects.filter(sql => /DeploymentEnvironmentDeployer/i.test(sql)).length;
        console.info('SERVER_LIST_TOTAL_COST', provider, {
            totalZodParses,
            totalArtifactSelects,
            totalDeployerJoins,
            totalSelects: selects.length,
        });
        expect(totalZodParses, 'totalCount must NOT Zod-parse rows beyond the returned page (limit=3)').toBe(3);
        expect(totalArtifactSelects, 'totalCount on owner personal source must NOT issue extra Artifact queries').toBe(1);
        expect(totalDeployerJoins, 'totalCount must NOT join DeploymentEnvironmentDeployer for the full inventory').toBe(1);

        // 2. Source-reader (canDeployMember=false) without Link grants listing environments:
        selects.length = 0;
        const readerList = await run(tx => listDeploymentEnvironmentsInTx(tx, reader.id, { serverId }));
        expect(readerList).toMatchObject({ ok: true, items: [{ id: teamEnv.id }], currentDeployments: [], servingDeployments: [] });
        const redundantLinkGrantReads = selects.filter(sql =>
            readsFrom(sql, 'DeploymentTargetLink')
            && !/activeDeployment/i.test(sql)
            && /contentArtifactId|predecessorLinkId/i.test(sql)).length;
        console.info('SERVER_READER_LINK_GRANT_COST', provider, {
            redundantLinkGrantReads,
            totalSelects: selects.length,
        });
        expect(redundantLinkGrantReads, 'must carry link-grant map instead of running redundant receipt link-grant query').toBe(0);
    } finally {
        parseSpy.mockRestore();
        await client.$disconnect();
    }
});
