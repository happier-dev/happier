import { teamResourceGrantFixture } from '@/testkit/resourceGrant.testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import { buildMachineAutomationAssignmentResidencyChangeEntityIdV1 } from '@happier-dev/protocol/changes';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { createDeploymentEnvironmentV1, createDeploymentTargetLinkV1, createDeploymentV1 } from '@happier-dev/deployments/testing/v1';
import { db } from '@/storage/db';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { inTx } from '@/storage/inTx';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createProjectSourceInTx, deleteProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { readProjectDeploymentDefaultsInTx, setProjectDeploymentDefaultsInTx } from '@/app/projects/projectDeploymentDefaultsService';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { createDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { auth } from '@/app/auth/auth';
import { setArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { removeTeamMemberForActorInTx } from '@/app/teams/memberships/memberAdministration';
import { hasActiveDeploymentControllerAssignment } from './deploymentControllerService';
import { listAccountEnvironmentControllersInTx } from './deploymentAdmission';

const publishedMachine = { metadata: encodePlainMachineStoredContent({ host: 'Controller', platform: 'linux',
    happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
    dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) };

describe('storage-only Environment controller assignment', () => {
    const serverId = `srv_${'d'.repeat(32)}`;
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-deployment-controller-', initEncrypt: true, initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it('diagnoses a personally owned Machine missing Team placement access without retaining a new Project', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'New Environment owner' } });
        await db.teamMembership.create({ data: { accountId: owner.id, teamId: team.id, role: 'owner' } });
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            ...publishedMachine, installationId: crypto.randomUUID(), active: false } });
        const environmentContent = createDeploymentEnvironmentV1().content;
        if (environmentContent.t !== 'plain') throw new Error('Expected plain deployment fixture');
        const artifact = await createArtifact({ actorUserId: owner.id, artifactId: crypto.randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Team placement' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(environmentContent.v) })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!artifact.ok) throw new Error(artifact.error);
        expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { actorAccountId: owner.id, artifactId: artifact.artifact.id,
            principal: { kind: 'team', teamId: team.id }, accessLevel: 'admin' }))).toMatchObject({ ok: true });
        const input = { serverId, requestKey: crypto.randomUUID(),
            newProject: { requestKey: crypto.randomUUID(), name: 'New Team workload', owner: { kind: 'team', teamId: team.id } },
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'members', controllerMachineId: machine.id,
            contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const send = () => app.inject({ method: 'POST', url: '/v1/deployments/environments',
                headers: { authorization: `Bearer ${token}` }, payload: input });
            const refused = await send();
            expect(refused.statusCode, refused.body).toBe(503);
            expect(await db.projectSource.count({ where: { createdByAccountId: owner.id } })).toBe(0);
            expect(await db.deploymentEnvironment.count({ where: { createdByAccountId: owner.id } })).toBe(0);
            expect(refused.json()).toEqual({ ok: false, error: 'machine_unavailable', role: 'controller',
                machineIds: [machine.id], nextActions: ['start', 'chooseAnother'], effectAttempted: false,
                diagnostic: { reason: 'source_machine_access_missing', requiredFact: 'source_machine_use',
                    remedy: 'share_machine_with_source_owner' } });
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id,
                machineId: machine.id, principal: { kind: 'team', teamId: team.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
            const created = await send();
            expect(created.statusCode, created.body).toBe(200);
            expect(created.json()).toMatchObject({ ok: true });
            expect(await db.projectSource.count({ where: { createdByAccountId: owner.id } })).toBe(1);
            expect(await db.deploymentEnvironment.findFirstOrThrow({ where: { createdByAccountId: owner.id } }))
                .toMatchObject({ controllerMachineId: machine.id, deployerMode: 'members' });
            expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).active).toBe(false);
        }, { authentication: 'real' });
    });

    it('changes future placement while offline, preserves existing receipt records and writes nothing for equal input', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, reader.id);
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: crypto.randomUUID(), name: 'Controller placement',
            audience: [{ principal: { kind: 'account', accountId: reader.id }, level: 'view' }],
        }));
        if (!source.ok) throw new Error(source.error);
        const [first, next, foreign] = await Promise.all([owner.id, owner.id, outsider.id].map(accountId => db.machine.create({ data: {
            id: crypto.randomUUID(), accountId, ...publishedMachine, installationId: crypto.randomUUID(), active: false,
        } })));
        const artifactReference = async (kind: string, content: ReturnType<typeof createDeploymentEnvironmentV1>['content']
            | ReturnType<typeof createDeploymentTargetLinkV1>['content'] | ReturnType<typeof createDeploymentV1>['content']) => {
            if (content.t !== 'plain') throw new Error('Expected plain deployment fixture');
            const artifact = await createArtifact({ actorUserId: owner.id, artifactId: crypto.randomUUID(),
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Controller' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(content.v) })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!artifact.ok) throw new Error(artifact.error);
            return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        const content = await artifactReference('deployment-environment.v1', createDeploymentEnvironmentV1().content);
        const created = await inTx(tx => createDeploymentEnvironmentInTx(tx, owner.id, {
            ...content, serverId, projectSourceId: source.source.id, requestKey: crypto.randomUUID(),
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: first.id, buildMachineId: first.id,
        }));
        if (!created.ok) throw new Error(created.error);
        const environmentId = created.environmentId;
        // Persisted receipt is the fixture boundary; continued old-host settlement has a separate Action custody prerequisite.
        const link = await db.deploymentTargetLink.create({ data: {
            ...await artifactReference('deployment-target-link.v1', createDeploymentTargetLinkV1().content),
            environmentId, createdByAccountId: owner.id,
            role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'deployed',
            machines: { create: { machineId: first.id, installationId: first.installationId!, position: 0, state: 'active' } } } });
        const receipt = await db.deployment.create({ data: {
            ...await artifactReference('deployment-receipt.v1', createDeploymentV1().content), environmentId, targetLinkId: link.id,
            requestedByAccountId: owner.id, requestKey: crypto.randomUUID(), actionOperationId: crypto.randomUUID(),
            operation: 'deploy', state: 'running' } });
        const beforeContent = await db.artifact.findUniqueOrThrow({ where: { id: content.contentArtifactId } });
        const beforeEnvironment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
        const beforeSequence = (await db.account.findUniqueOrThrow({ where: { id: owner.id } })).seq;
        await withAuthenticatedTestApp(app => {
            registerDeploymentRoutes(app);
            registerAutomationV3Routes(app, {
                verifyPublisher: async request => {
                    if (request.accountId !== owner.id) return null;
                    const machine = [first, next].find(item => item.id === request.expectedMachineId);
                    return machine?.installationId ? { machineId: machine.id, installationId: machine.installationId,
                        requestNonce: crypto.randomUUID(), proofExpiresAt: new Date(Date.now() + 60_000) } : null;
                },
            });
        }, async app => {
            const url = `/v1/deployments/environments/${environmentId}/controller`;
            const input = { serverId, environmentId, expectedRevision: created.revision, controllerMachineId: next.id };
            const headers = { 'x-test-user-id': owner.id };
            const readResidency = async (machineId: string) => {
                const response = await app.inject({ method: 'GET', url: '/v3/automations/worker/assignments',
                    query: { machineId, includeAdditionalAssignmentResidency: 'true' }, headers });
                expect(response.statusCode).toBe(200);
                expect(response.body).not.toContain(environmentId);
                return response.json().hasAdditionalAssignmentResidency;
            };
            expect.soft(await readResidency(first.id)).toBe(true);
            const accepted = await app.inject({ method: 'POST', url, headers, payload: input });
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(accepted.json()).toEqual({ ok: true, environmentId, revision: 2 });
            const after = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
            expect(after).toEqual({ ...beforeEnvironment, controllerMachineId: next.id, revision: 2, updatedAt: after.updatedAt });
            expect(await db.deployment.findUniqueOrThrow({ where: { id: receipt.id } })).toEqual(receipt);
            expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: link.id } })).toEqual(link);
            expect(await db.artifact.findUniqueOrThrow({ where: { id: content.contentArtifactId } })).toEqual(beforeContent);
            const sequence = (await db.account.findUniqueOrThrow({ where: { id: owner.id } })).seq;
            expect(sequence).toBeGreaterThan(beforeSequence);
            expect.soft(await Promise.all([readResidency(first.id), readResidency(next.id)])).toEqual([false, true]);
            const changedMachines = await db.accountChange.findMany({ where: { accountId: owner.id, kind: 'account',
                cursor: { gt: beforeSequence }, entityId: { in: [first, next].map(machine =>
                    buildMachineAutomationAssignmentResidencyChangeEntityIdV1(machine.id)) } }, select: { entityId: true } });
            expect(changedMachines).toEqual(expect.arrayContaining([first, next].map(machine =>
                ({ entityId: buildMachineAutomationAssignmentResidencyChangeEntityIdV1(machine.id) }))));
            const read = await app.inject({ method: 'GET',
                url: `/v1/deployments/environments/${environmentId}?serverId=${serverId}`, headers });
            expect(read.json()).toMatchObject({ ok: true, environment: { controllerMachineId: next.id, revision: 2 } });
            let writes = 0;
            const stop = observeSqliteRequests({ before: request => {
                if (['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'].includes(request.action)) writes++;
            } });
            try {
                const equal = await app.inject({ method: 'POST', url, headers, payload: { ...input, expectedRevision: 2 } });
                expect(equal.json()).toEqual(accepted.json());
                expect(writes, 'equal controller input must not write or publish').toBe(0);
            } finally { stop(); }
            expect((await db.account.findUniqueOrThrow({ where: { id: owner.id } })).seq).toBe(sequence);
            expect((await app.inject({ method: 'POST', url, headers, payload: input })).statusCode).toBe(409);
            expect((await app.inject({ method: 'POST', url, headers: { 'x-test-user-id': reader.id },
                payload: { ...input, expectedRevision: 2 } })).statusCode).toBe(403);
            expect((await app.inject({ method: 'POST', url, headers: { 'x-test-user-id': outsider.id },
                payload: { ...input, expectedRevision: 2 } })).statusCode).toBe(404);
            const unavailable = await app.inject({ method: 'POST', url, headers,
                payload: { ...input, expectedRevision: 2, controllerMachineId: foreign.id } });
            expect(unavailable.statusCode).toBe(503);
            expect(unavailable.json()).toEqual({ ok: false, error: 'machine_unavailable', role: 'controller',
                machineIds: [foreign.id], nextActions: ['start', 'chooseAnother'], effectAttempted: false,
                diagnostic: { reason: 'source_machine_access_missing', requiredFact: 'source_machine_use',
                    remedy: 'share_machine_with_source_owner' } });
            expect((await app.inject({ method: 'POST', url, headers,
                payload: { ...input, environmentId: crypto.randomUUID() } })).statusCode).toBe(400);
            expect((await app.inject({ method: 'POST', url, headers,
                payload: { ...input, expectedRevision: 2, serverId: `srv_${'e'.repeat(32)}` } })).statusCode).toBe(404);
        });
    });

    it.each(['revoked', 'replaced', 'no longer shared'] as const)('replaces controller, builder and runtime on one %s Machine while requiring Manage on each destination', async retirement => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(custodian.id, owner.id);
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: crypto.randomUUID(), name: 'Repair placement', audience: [],
        }));
        if (!source.ok) throw new Error(source.error);
        const [previous, next, readOnly] = await Promise.all([retirement === 'no longer shared' ? custodian.id : owner.id, owner.id, custodian.id].map(accountId =>
            db.machine.create({ data: { id: crypto.randomUUID(), accountId, ...publishedMachine, installationId: crypto.randomUUID() } })));
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: readOnly.id,
            principal: { kind: 'account', accountId: owner.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
        const artifactReference = async (kind: string, content: ReturnType<typeof createDeploymentEnvironmentV1>['content']
            | ReturnType<typeof createDeploymentTargetLinkV1>['content']) => {
            if (content.t !== 'plain') throw new Error('Expected plain deployment fixture');
            const artifact = await createArtifact({ actorUserId: owner.id, artifactId: crypto.randomUUID(),
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Repair placement' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(content.v) })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!artifact.ok) throw new Error(artifact.error);
            return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        const content = await artifactReference('deployment-environment.v1', createDeploymentEnvironmentV1().content);
        const linkContent = await artifactReference('deployment-target-link.v1', createDeploymentTargetLinkV1().content);
        const environment = await db.deploymentEnvironment.create({ data: {
            ...content, projectSourceId: source.source.id, createdByAccountId: owner.id,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: previous.id, buildMachineId: previous.id,
        } });
        const link = await db.deploymentTargetLink.create({ data: {
            ...linkContent, environmentId: environment.id, createdByAccountId: owner.id, role: 'runtime',
            sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured',
            machines: { create: { machineId: previous.id, installationId: previous.installationId!, position: 0, state: 'active' } },
        } });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
        if (retirement !== 'no longer shared') await db.machine.update({ where: { id: previous.id }, data: retirement === 'revoked'
            ? { revokedAt: new Date() } : { replacedByMachineId: next.id } });

        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const url = `/v1/deployments/environments/${environment.id}`;
            let revision = environment.revision;
            const update = async (method: 'POST' | 'PATCH', suffix: string, placement: Record<string, unknown>) => {
                return app.inject({ method, url: url + suffix, headers: { 'x-test-user-id': owner.id },
                    payload: { serverId, environmentId: environment.id, expectedRevision: revision, ...placement } });
            };
            const replace = async (select: (machine: typeof next) => ReturnType<typeof update>) => {
                const denied = await select(readOnly);
                expect.soft(denied.json()).toMatchObject({ ok: false, error: 'deployment_access_denied' });
                const accepted = await select(next);
                expect(accepted.statusCode, accepted.body).toBe(200);
                revision = accepted.json().revision;
                return accepted.json();
            };
            await replace(machine => update('POST', '/controller', { controllerMachineId: machine.id }));
            await replace(machine => update('PATCH', '', { ...content, patch: { buildMachineId: machine.id },
                ...(retirement === 'replaced' ? { preparedBindings: { grants: [], referencedSavedSecretRevisions: [] } } : {}),
            }));
            const newLinkContent = await artifactReference('deployment-target-link.v1', createDeploymentTargetLinkV1().content);
            const runtime = await replace(machine => update('POST', '/targets', { ...newLinkContent, requestKey: crypto.randomUUID(),
                targetId: 'own-server', role: 'runtime', replacesLinkId: link.id, expectedTargetLinkRevision: link.revision,
                machines: [{ machineId: machine.id, installationId: machine.installationId! }],
            }));
            expect(await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environment.id } })).toMatchObject({
                controllerMachineId: next.id, buildMachineId: next.id, runtimeTargetLinkId: runtime.targetLinkId, revision,
            });
            expect(await db.deploymentTargetLinkMachine.findMany({ where: { targetLinkId: runtime.targetLinkId } }))
                .toMatchObject([{ machineId: next.id, installationId: next.installationId }]);
        });
    });

    it('keeps the controller of an Environment with a deleted Source until its owner loses Machine access', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: crypto.randomUUID(), name: 'Account controller', audience: [],
        }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: custodian.id,
            ...publishedMachine, installationId: crypto.randomUUID(), active: false } });
        const content = createDeploymentEnvironmentV1().content;
        if (content.t !== 'plain') throw new Error('Expected plain deployment fixture');
        const artifact = await createArtifact({ actorUserId: owner.id, artifactId: crypto.randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Account controller' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(content.v) })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!artifact.ok) throw new Error(artifact.error);
        const principal = { kind: 'account', accountId: owner.id } as const;
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
            machineId: machine.id, principal, level: 'admin' }))).toMatchObject({ kind: 'saved' });
        const created = await inTx(tx => createDeploymentEnvironmentInTx(tx, owner.id, {
            serverId, requestKey: crypto.randomUUID(), projectSourceId: source.source.id,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'members',
            controllerMachineId: machine.id, contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
        }));
        if (!created.ok) throw new Error(created.error);
        const resident = () => inTx(tx => hasActiveDeploymentControllerAssignment(tx, machine.id));
        await expect(resident()).resolves.toBe(true);
        expect(await inTx(tx => deleteProjectSourceInTx(tx, owner.id, {
            serverId, sourceId: source.source.id, expectedRevision: source.source.revision,
        }))).toMatchObject({ ok: true });
        await expect.soft(resident()).resolves.toBe(true);
        await expect.soft(inTx(tx => listAccountEnvironmentControllersInTx(tx, owner.id))).resolves.toContain(machine.id);
        await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: machine.id, principal }));
        await expect(resident()).resolves.toBe(false);
    });

    it('erases the retired Team Source defaults while its surviving Environment keeps the installed controller', async () => {
        const creator = await db.account.create({ data: { encryptionMode: 'plain' } });
        const successor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Retained Environment Team', memberships: { create: [
            { accountId: creator.id, role: 'owner' }, { accountId: successor.id, role: 'owner' },
        ] } } });
        const teamOwner = { kind: 'team', teamId: team.id } as const;
        const createSource = (actorAccountId: string, name: string, owner?: typeof teamOwner) => inTx(tx => createProjectSourceInTx(tx, actorAccountId, {
            name, serverId, requestKey: crypto.randomUUID(), audience: [], ...(owner ? { owner } : {}),
        }));
        const source = await createSource(creator.id, 'Retired Team Source', teamOwner);
        const personal = await createSource(successor.id, 'Retained personal defaults');
        if (!source.ok || !personal.ok) throw new Error('Expected Sources for both owners');
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: successor.id,
            ...publishedMachine, installationId: crypto.randomUUID(), active: false } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: successor.id,
            machineId: machine.id, principal: teamOwner, level: 'view' }))).toMatchObject({ kind: 'saved' });
        async function createReference(actorAccountId: string, kind: string, value: unknown, shareWithTeam: boolean) {
            const artifact = await createArtifact({ actorUserId: actorAccountId, artifactId: crypto.randomUUID(),
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: kind })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(value) })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!artifact.ok) throw new Error(artifact.error);
            if (shareWithTeam) {
                expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { actorAccountId, artifactId: artifact.artifact.id,
                    principal: teamOwner, accessLevel: 'admin' }))).toMatchObject({ ok: true });
            }
            return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        }
        async function saveDefaults(actorAccountId: string, project: { id: string; revision: number }, retainPreviousDeployments: number, shareWithTeam: boolean) {
            const content = await createReference(actorAccountId, PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_KIND_V1, {
                projectSourceId: project.id, deploymentDefaults: { retainPreviousDeployments },
            }, shareWithTeam);
            const result = await inTx(tx => setProjectDeploymentDefaultsInTx(tx, actorAccountId, { serverId,
                projectSourceId: project.id, expectedSourceRevision: project.revision, expectedRevision: 0, content }));
            expect(result).toMatchObject({ ok: true, revision: 1, content });
            return content;
        }
        await saveDefaults(creator.id, source.source, 1, true);
        const retainedDefaults = await saveDefaults(successor.id, personal.source, 2, false);
        const environmentContent = createDeploymentEnvironmentV1().content;
        if (environmentContent.t !== 'plain') throw new Error('Expected plain deployment fixture');
        const environment = await createReference(successor.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, environmentContent.v, true);
        const created = await inTx(tx => createDeploymentEnvironmentInTx(tx, successor.id, {
            ...environment, serverId, projectSourceId: source.source.id, requestKey: crypto.randomUUID(),
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machine.id,
        }));
        if (!created.ok) throw new Error(created.error);
        const retiringSource = await createSource(creator.id, 'Account Source to erase');
        if (!retiringSource.ok) throw new Error(retiringSource.error);
        const retiringMachine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: successor.id,
            ...publishedMachine, installationId: crypto.randomUUID(), active: false } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: successor.id,
            machineId: retiringMachine.id, principal: { kind: 'account', accountId: creator.id }, level: 'admin' })))
            .toMatchObject({ kind: 'saved' });
        const retiringContent = await createReference(creator.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, environmentContent.v, false);
        const retiring = await inTx(tx => createDeploymentEnvironmentInTx(tx, creator.id, {
            ...retiringContent, serverId, projectSourceId: retiringSource.source.id, requestKey: crypto.randomUUID(),
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: retiringMachine.id,
        }));
        if (!retiring.ok) throw new Error(retiring.error);
        await expect(inTx(tx => hasActiveDeploymentControllerAssignment(tx, retiringMachine.id))).resolves.toBe(true);
        expect(await inTx(tx => deleteProjectSourceInTx(tx, creator.id, {
            serverId, sourceId: source.source.id, expectedRevision: source.source.revision,
        }))).toMatchObject({ ok: true });
        const installedController = () => inTx(tx => hasActiveDeploymentControllerAssignment(tx, machine.id));
        await expect(installedController()).resolves.toBe(true);
        const custodianCursor = (await db.account.findUniqueOrThrow({ where: { id: successor.id }, select: { seq: true } })).seq;

        await expect(deleteAccountForErasure({ accountId: creator.id })).resolves.toEqual({
            status: 'deleted', unconfirmedExternalSteps: [],
        });
        await expect(db.account.findUnique({ where: { id: creator.id } })).resolves.toBeNull();
        await expect(db.projectSource.findUnique({ where: { id: source.source.id } })).resolves.toMatchObject({
            owner: teamOwner, createdByAccountId: null, deletedAt: expect.any(Date),
        });
        await expect(db.projectDeploymentDefaults.findUnique({ where: { projectSourceId: source.source.id } })).resolves
            .toMatchObject({ contentArtifactId: null, contentHeaderVersion: null, contentBodyVersion: null });
        await expect(inTx(tx => readProjectDeploymentDefaultsInTx(tx, successor.id, { serverId, projectSourceId: personal.source.id })))
            .resolves.toMatchObject({ ok: true, content: retainedDefaults });
        await expect(db.deploymentEnvironment.findUnique({ where: { id: created.environmentId } })).resolves.toMatchObject({
            ...environment, controllerMachineId: machine.id, createdByAccountId: successor.id, deletedAt: null,
        });
        await expect(installedController()).resolves.toBe(true);
        await expect(db.deploymentEnvironment.findUnique({ where: { id: retiring.environmentId } })).resolves.toBeNull();
        await expect(inTx(tx => hasActiveDeploymentControllerAssignment(tx, retiringMachine.id))).resolves.toBe(false);
        const changedControllerIds = [machine.id, retiringMachine.id].map(buildMachineAutomationAssignmentResidencyChangeEntityIdV1);
        const controllerWakes = await db.accountChange.findMany({
            where: { accountId: successor.id, kind: 'account', cursor: { gt: custodianCursor }, entityId: { in: changedControllerIds } },
            select: { entityId: true },
        });
        expect(controllerWakes, 'only a Machine whose controller retired wakes its custodian')
            .toEqual([{ entityId: buildMachineAutomationAssignmentResidencyChangeEntityIdV1(retiringMachine.id) }]);
    });

    it('requires the current Source Team grant rather than the manager personal Machine ownership', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Controller owner' } });
        await db.teamMembership.create({ data: { accountId: owner.id, teamId: team.id, role: 'owner' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: crypto.randomUUID(), name: 'Team controller', audience: [], owner: { kind: 'team', teamId: team.id },
        }));
        if (!source.ok) throw new Error(source.error);
        const [first, next] = await Promise.all([0, 1].map(() => db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: owner.id, ...publishedMachine, installationId: crypto.randomUUID(), active: false,
        } })));
        const artifact = await createArtifact({ actorUserId: owner.id, artifactId: crypto.randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Team' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({})),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!artifact.ok) throw new Error(artifact.error);
        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
            createdByAccountId: owner.id, protection: 'production', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: first.id, contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 } });
        await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id }), accessLevel: 'view', machineId: first.id } });
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const url = `/v1/deployments/environments/${environment.id}/controller`;
            const headers = { 'x-test-user-id': owner.id };
            const input = { serverId, environmentId: environment.id, expectedRevision: environment.revision, controllerMachineId: next.id };
            const unavailable = await app.inject({ method: 'POST', url, headers, payload: input });
            expect(unavailable.statusCode).toBe(503);
            expect(unavailable.json()).toMatchObject({ ok: false, error: 'machine_unavailable', effectAttempted: false,
                diagnostic: { reason: 'source_machine_access_missing', requiredFact: 'source_machine_use',
                    remedy: 'share_machine_with_source_owner' } });
            await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id }), accessLevel: 'view', machineId: next.id } });
            expect((await app.inject({ method: 'POST', url, headers, payload: input })).json())
                .toEqual({ ok: true, environmentId: environment.id, revision: 2 });
            const resident = () => inTx(tx => hasActiveDeploymentControllerAssignment(tx, next.id));
            await expect(resident()).resolves.toBe(true);
            await db.machineGrant.deleteMany({ where: { principalKind: 'team', machineId: next.id, teamId: team.id } });
            await expect(resident()).resolves.toBe(false);
            const retainedPlacement = await app.inject({ method: 'POST', url, headers, payload: { ...input, expectedRevision: 2 } });
            expect(retainedPlacement.statusCode).toBe(503);
            expect(retainedPlacement.json()).toMatchObject({ ok: false, error: 'machine_unavailable',
                diagnostic: { reason: 'source_machine_access_missing', requiredFact: 'source_machine_use',
                    remedy: 'share_machine_with_source_owner' } });
            expect(retainedPlacement.json()).not.toHaveProperty('effectAttempted');
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id,
                machineId: next.id, principal: { kind: 'team', teamId: team.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
            const remainingOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.teamMembership.create({ data: { accountId: remainingOwner.id, teamId: team.id, role: 'owner' } });
            const creatorMembership = await db.teamMembership.findFirstOrThrow({ where: { accountId: owner.id, teamId: team.id } });
            expect(await inTx(tx => removeTeamMemberForActorInTx(tx, { teamId: team.id, actorAccountId: owner.id,
                membershipId: creatorMembership.id, authentication: { authenticationAuthority: 'present_user' } }))).toMatchObject({ ok: true });
            await expect(resident()).resolves.toBe(true);
            await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: owner.id } });
            expect((await app.inject({ method: 'POST', url, headers, payload: { ...input, expectedRevision: 2 } })).statusCode).toBe(404);
        });
    });
});
