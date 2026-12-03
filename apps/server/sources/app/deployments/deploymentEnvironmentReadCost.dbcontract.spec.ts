import { randomUUID } from 'node:crypto';
import nacl from 'tweetnacl';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, signMachineInstallationProof } from '@happier-dev/protocol';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { computeEnvironmentSecretLaunchAdmissionDigestV1 } from '@happier-dev/protocol/deployments/environmentSecretLaunchAdmissionV1';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, expect, it } from 'vitest';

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
    const keys = nacl.sign.keyPair();
    const machine = await db.machine.create({ data: {
        id: randomUUID(), accountId: owner.id, metadata: '{}',
        installationId: randomUUID(), installationPublicKey: new Uint8Array(keys.publicKey),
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

        const statementsFrom = (table: string) => selects.filter(sql => new RegExp(
            '\\bFROM\\s+(?:["\\x60]\\w+["\\x60]\\.)?["\\x60]' + table + '["\\x60]', 'i').test(sql)).length;
        const costs: Record<string, [actual: number, max: number]> = {};

        selects.length = 0;
        const cleanup = await read(owner.id, true);
        if (!cleanup.ok) throw new Error(cleanup.error);
        expect([...cleanup.retainedTargetLinkCleanupCompleteIds!].sort()).toEqual(
            retained.filter((_, index) => index !== 1).map(row => row.id).sort());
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
            { machineId: machine.id, installationId: machine.installationId, publicKey: Buffer.from(keys.publicKey).toString('base64url') },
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
    const keys = nacl.sign.keyPair();
    const originalInstallationId = randomUUID();
    const machine = await db.machine.create({ data: {
        id: randomUUID(), accountId: owner.id, metadata: '{}',
        installationId: originalInstallationId, installationPublicKey: new Uint8Array(keys.publicKey),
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
    const statementsFrom = (table: string) => selects.filter(sql => new RegExp(
        '\\bFROM\\s+(?:["\\x60]\\w+["\\x60]\\.)?["\\x60]' + table + '["\\x60]', 'i').test(sql)).length;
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
