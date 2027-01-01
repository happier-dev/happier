import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readIndexedBundledDeclarationManifest } from '../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import nacl from 'tweetnacl';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { admitAccountWritePolicy, API_TOKEN_FULL_GRANT_V1, ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, sealAutomationTriggerDefinitionStoredEnvelopeV1, AutomationTriggerIdSchema, AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol';
import { readDeploymentSavedCheckChangeTargetsV1 } from '@happier-dev/protocol/changes';
import { createAccountWorkflowTriggerActions } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import { WorkflowDefinitionArtifactBodyV1Schema, WorkflowDefinitionArtifactHeaderV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { GITHUB_EVENT_SETUP_ACTIONS_V1, GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1, GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 } from '@happier-dev/protocol/automations/event-setup-result';
import { getWorkflowStarterExamplesV1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { readAutomationEventStoredDefinitionsV1 } from '@/app/automations/automationEventStoredDefinitionService';
import { AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS, AutomationDefinitionCreateRequestSchema, AutomationDefinitionReconcileRequestSchema, AutomationSavedHealthWatchersResponseV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { listArtifactAccessGrants, projectPlainArtifactSharingResourceV1, readArtifactForCaller } from '@/app/artifacts/artifactAccessService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { createDeploymentEnvironmentInTx, loadDeploymentEnvironmentForReadInTx, loadDeploymentEnvironmentInTx, projectDeploymentEnvironmentHeader } from '@/app/deployments/deploymentEnvironmentService';
import { deleteDeploymentEnvironmentInTx } from '@/app/deployments/deploymentDispositionService';
import { setDeploymentEnvironmentControllerInTx } from '@/app/deployments/deploymentControllerService';
import { createAutomation, createAutomationTrigger, deleteAutomation, getAutomation, updateAutomation, reconcileAutomationDefinition, runAutomationNow } from '@/app/automations/automationCrudService';
import { AutomationValidationError } from '@/app/automations/automationValidation';
import { admitAutomationDeploymentAssignmentsInTx } from '@/app/automations/automationDeploymentEnvironment';
import { AutomationRunAdmissionCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { VERCEL_DEPLOYMENT_TARGET_KEY_V1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { removeAutomationMachineAssignmentsTx } from '@/app/automations/automationMachineAssignmentRemoval';
import { ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1, HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1, DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { AutomationDefinitionDetailSchema, AutomationDefinitionDetailsResponseSchema, AutomationDefinitionListResponseSchema, AutomationTriggerEventDeclarationsResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { createReleaseLessDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { setHomeMonitor } from '@/app/workers/homeMonitorPlacement';
import { startHomeMonitorWorker } from '@/app/workers/homeMonitorWorker';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';

import { environmentArtifactBody, publishedMachine, seedSavedChecksEnvironment } from './savedHealthEnvironment.testkit';

describe('Environment-owned Automation controller assignment', () => {
    const serverId = `srv_${'d'.repeat(32)}`;
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-controller-automations-', initEncrypt: true, initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it('rejects cloud target fields in an ordinary Automation PATCH without changing its definition', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            ...publishedMachine, installationId: crypto.randomUUID(), active: false } });
        const automationId = crypto.randomUUID();
        const executionRecipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/workspace/app', prompt: 'Check' });
        await createAutomation({ accountId: owner.id, input: AutomationDefinitionCreateRequestSchema.parse({
            automationId, name: 'Ordinary Workflow', enabled: true, triggers: [],
            assignments: [{ machineId: machine.id }], executionRecipe,
        }) });
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const url = `/v3/automations/${automationId}`;
            const headers = { 'x-test-user-id': owner.id };
            const before = await app.inject({ method: 'GET', url, headers });
            expect(before.statusCode, before.body).toBe(200);
            for (const target of [
                { cloudGrowth: { siteId: 'site', jobKind: 'seo_crawl', baseUrl: 'https://example.test' } },
                { cloudDataView: { dataViewId: 'view', revision: 1 } },
            ]) {
                const patched = await app.inject({ method: 'PATCH', url, headers, payload: { expectedTemplateVersion: 1, ...target } });
                expect(patched.statusCode, patched.body).toBe(400);
            }
            const after = await app.inject({ method: 'GET', url, headers });
            expect(after.json()).toEqual(before.json());
            const reconciled = await app.inject({ method: 'PUT', url, headers, payload: {
                expectedTemplateVersion: 1, name: 'Renamed Workflow', description: null, enabled: true,
                assignments: [{ machineId: machine.id }], triggers: [], removedTriggers: [],
            } });
            expect(reconciled.statusCode, reconciled.body).toBe(200);
            expect(reconciled.json()).toMatchObject({ name: 'Renamed Workflow' });
        });
    });

    it('round-trips owner-qualified preview roles and keeps saved role and Environment immutable', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: crypto.randomUUID(), name: 'Preview template', audience: [],
        }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            ...publishedMachine, installationId: crypto.randomUUID(), active: false } });
        const artifact = await createArtifact({ actorUserId: owner.id, artifactId: crypto.randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Preview' })),
            body: environmentArtifactBody,
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!artifact.ok) throw new Error(artifact.error);
        const environment = await inTx(tx => createDeploymentEnvironmentInTx(tx, owner.id, {
            serverId, projectSourceId: source.source.id, requestKey: crypto.randomUUID(), protection: 'nonProduction',
            purpose: 'standard', deployerMode: 'managers', controllerMachineId: machine.id,
            contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
        }));
        if (!environment.ok) throw new Error(environment.error);
        const reference = { serverId, projectSourceId: source.source.id, environmentId: environment.environmentId };
        const observation = await createAutomation({ accountId: owner.id, input: {
            automationId: crypto.randomUUID(), name: 'Environment health', enabled: true, triggers: [], assignments: [],
            observationOnly: { kind: 'observationOnly', templateVersion: 1, deploymentEnvironment: reference },
        } });
        expect(observation).toMatchObject({ enabled: true, deploymentEnvironmentId: environment.environmentId });
        const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/workspace/app', prompt: 'Preview' });
        const ordinary = await createAutomation({ accountId: owner.id, input: AutomationDefinitionCreateRequestSchema.parse({
            automationId: crypto.randomUUID(), name: 'Unrelated Workflow', enabled: true, triggers: [],
            assignments: [{ machineId: machine.id }], executionRecipe: { ...recipe, deploymentEnvironment: {
                serverId, projectSourceId: source.source.id, environmentId: environment.environmentId,
            } },
        }) });
        await expect(updateAutomation({ accountId: owner.id, automationId: ordinary.id, input: {
            executionRecipe: { ...recipe, templateVersion: 2, deploymentEnvironment: {
                serverId, projectSourceId: source.source.id, environmentId: environment.environmentId, previewRole: 'preview_admission',
            } },
        } })).rejects.toBeInstanceOf(AutomationValidationError);
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            for (const previewRole of ['preview_admission', 'preview_cleanup'] as const) {
                const reference = { serverId, projectSourceId: source.source.id, environmentId: environment.environmentId, previewRole };
                const payload = { automationId: crypto.randomUUID(), name: previewRole, enabled: true, triggers: [],
                    assignments: [{ machineId: machine.id }], executionRecipe: { ...recipe, deploymentEnvironment: reference } };
                const created = await app.inject({ method: 'POST', url: '/v3/automations',
                    headers: { 'x-test-user-id': owner.id }, payload });
                expect(created.statusCode, created.body).toBe(200);
                expect(created.json()).toMatchObject({ deploymentEnvironment: reference });
                const retained = await getAutomation({ accountId: owner.id, automationId: payload.automationId });
                expect(retained).toMatchObject({ deploymentEnvironmentId: environment.environmentId, deploymentPreviewRole: previewRole });
                const read = await app.inject({ method: 'GET', url: `/v3/automations/${payload.automationId}`,
                    headers: { 'x-test-user-id': owner.id } });
                expect(read.statusCode, read.body).toBe(200);
                expect(read.json()).toMatchObject({ deploymentEnvironment: reference });
                await expect(updateAutomation({ accountId: owner.id, automationId: payload.automationId, input: {
                    executionRecipe: { ...recipe, templateVersion: 2, deploymentEnvironment: { ...reference,
                        previewRole: previewRole === 'preview_admission' ? 'preview_cleanup' : 'preview_admission' } },
                } })).rejects.toBeInstanceOf(AutomationValidationError);
                const updated = await updateAutomation({ accountId: owner.id, automationId: payload.automationId,
                    input: { executionRecipe: { ...recipe, templateVersion: 2 } } });
                expect(updated).toMatchObject({ templateVersion: 1, deploymentEnvironmentId: environment.environmentId, deploymentPreviewRole: previewRole });
                const omittedRole = await app.inject({ method: 'PATCH', url: `/v3/automations/${payload.automationId}`,
                    headers: { 'x-test-user-id': owner.id }, payload: { expectedTemplateVersion: 1, executionRecipe: { ...recipe, templateVersion: 2,
                        deploymentEnvironment: { serverId, projectSourceId: source.source.id, environmentId: environment.environmentId } } } });
                expect(omittedRole.statusCode, omittedRole.body).toBe(200);
                expect(omittedRole.json()).toMatchObject({ templateVersion: 1, deploymentEnvironment: reference });
                const removedRole = await app.inject({ method: 'PATCH', url: `/v3/automations/${payload.automationId}`,
                    headers: { 'x-test-user-id': owner.id }, payload: { expectedTemplateVersion: 1, executionRecipe: { ...recipe, templateVersion: 2,
                        deploymentEnvironment: { ...reference, previewRole: null } } } });
                expect(removedRole.statusCode).toBe(400);
                const forbidden = await app.inject({ method: 'POST', url: '/v3/automations',
                    headers: { 'x-test-user-id': stranger.id }, payload: { ...payload, automationId: crypto.randomUUID() } });
                expect(forbidden.statusCode).toBe(400);
                expect(await updateAutomation({ accountId: stranger.id, automationId: payload.automationId,
                    input: { executionRecipe: { ...recipe, templateVersion: 3, deploymentEnvironment: reference } } })).toBeNull();
                const foreignSource = await app.inject({ method: 'POST', url: '/v3/automations',
                    headers: { 'x-test-user-id': owner.id }, payload: { ...payload, automationId: crypto.randomUUID(),
                        executionRecipe: { ...recipe, deploymentEnvironment: { ...reference, projectSourceId: crypto.randomUUID() } } } });
                expect(foreignSource.statusCode).toBe(400);
            }
            const unknownRole = await app.inject({ method: 'POST', url: '/v3/automations',
                headers: { 'x-test-user-id': owner.id }, payload: {
                    automationId: crypto.randomUUID(), name: 'Unknown preview role', enabled: true, triggers: [],
                    assignments: [{ machineId: machine.id }], executionRecipe: { ...recipe, deploymentEnvironment: {
                        serverId, projectSourceId: source.source.id, environmentId: environment.environmentId, previewRole: 'other',
                    } },
                } });
            expect(unknownRole.statusCode).toBe(400);
        });

        const withdrawn = await inTx(tx => deleteDeploymentEnvironmentInTx(tx, owner.id, {
            serverId, environmentId: environment.environmentId, expectedRevision: environment.revision,
            requestKey: crypto.randomUUID(),
        }));
        expect(withdrawn).toMatchObject({ ok: true });
        expect(await getAutomation({ accountId: owner.id, automationId: observation.id }))
            .toMatchObject({ enabled: false, deploymentEnvironmentId: environment.environmentId });
        const triggerId = AutomationTriggerIdSchema.parse(crypto.randomUUID());
        await expect(setHomeMonitor({ accountId: owner.id, input: {
            placement: 'server', automationId: observation.id, triggerId, expectedRevision: null,
            definition: { kind: 'http', target: { endpoint: 'https://example.test/health', expectStatus: 200 },
                intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 1 },
        } })).resolves.toEqual({ ok: false, error: 'environment_unavailable' });
        expect(await db.automationTrigger.findUnique({ where: { id: triggerId } })).toBeNull();
    });

    async function seedTeamDomainWatcher() {
        const team = await db.team.create({ data: { name: 'Domain check managers' } });
        const f = await seedSavedChecksEnvironment(serverId, team.id, undefined, false, undefined, true);
        // Keep the accepted native placement at the writer's storage boundary.
        // Signed Domain Add establishes these rows in the deployment composition.
        const artifact = async (kind: string, value: object) => {
            const result = await createArtifact({ actorUserId: f.owner.id, artifactId: crypto.randomUUID(),
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Team Domain' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(value) })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!result.ok) throw new Error(result.error);
            return { contentArtifactId: result.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        const target = await db.deploymentTargetLink.create({ data: {
            environmentId: f.environment.environmentId, createdByAccountId: f.owner.id, role: 'runtime',
            targetKind: 'ownServer', sourceKind: 'host', hostTargetId: 'own-server', state: 'deployed',
            machines: { create: [f.alternate, f.replacement].map((machine, position) => ({
                machineId: machine.id, installationId: machine.installationId!, position, state: 'active',
            })) },
            ...await artifact('deployment-target-link.v1', { name: 'Team runtime' }),
        } });
        const domain = await db.deploymentDomain.create({ data: {
            environmentId: f.environment.environmentId, targetLinkId: target.id, createdByAccountId: f.owner.id, state: 'active',
            ...await artifact('deployment-domain.v1', { hostname: 'app.example.test', target: { service: 'api', containerPort: 8080 } }),
        } });
        await db.deploymentEnvironment.update({ where: { id: f.environment.environmentId },
            data: { runtimeTargetLinkId: target.id, edgeMachineId: f.alternate.id } });
        const bind = (watcherMachineId: string, linked = true) => {
            const payload = f.create(watcherMachineId, domain.id, linked);
            const [{ triggerId, trigger }] = payload.triggers;
            const subject = { kind: 'environment' as const, environmentId: f.environment.environmentId };
            return { ...payload, triggers: [{ triggerId, trigger: { ...trigger,
                sourceInstanceId: createHealthCheckSourceInstanceIdV1(subject),
                sourceConfig: { v: 1, subject, checks: [{ ...trigger.sourceConfig.checks[0]!, config: {},
                    binding: { kind: 'environmentHealth' as const, domainId: domain.id, targetLinkId: target.id } }] },
            } }] };
        };
        return { ...f, teamId: team.id, bind };
    }

    it('enrolls a cross-Account Team Domain with the selected non-edge controller', async () => {
        const f = await seedTeamDomainWatcher();
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.create({ data: { teamId: f.teamId, accountId: requester.id, role: 'admin' } });
        const payload = f.bind(f.controller.id);
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const save = (input: typeof payload, accountId = requester.id) => app.inject({ method: 'POST', url: '/v3/automations',
                headers: { 'x-test-user-id': accountId }, payload: input });
            const control = await save(f.bind(f.controller.id), f.owner.id);
            expect(control.statusCode, control.body).toBe(200);
            // Remove the fixture Team placement grant. The controller selection is retained.
            await db.machineGrant.deleteMany({ where: { machineId: f.controller.id, teamId: f.teamId } });
            const denied = await save(payload);
            expect(denied.statusCode, denied.body).toBe(400);
            expect(denied.json()).toEqual({ error: 'event_watcher_not_owned' });
            expect(await db.automation.findUnique({ where: { id: payload.automationId } })).toBeNull();

            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
                actorAccountId: f.owner.id, machineId: f.controller.id,
                principal: { kind: 'team', teamId: f.teamId }, level: 'view',
            }))).toMatchObject({ kind: 'saved', readiness: 'ready' });
            const unlinked = f.bind(f.controller.id, false);
            const unlinkedDenied = await save(unlinked);
            expect(unlinkedDenied.statusCode, unlinkedDenied.body).toBe(400);
            expect(unlinkedDenied.json()).toEqual({ error: 'event_watcher_not_owned' });
            expect(await db.automation.findUnique({ where: { id: unlinked.automationId } })).toBeNull();

            const allowed = await save(payload);
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect(await db.automation.findUnique({ where: { id: payload.automationId }, select: { accountId: true,
                deploymentEnvironmentId: true, triggers: { select: { watcherMachineId: true, watcherMachineInstallationId: true } } } }))
                .toEqual({ accountId: requester.id, deploymentEnvironmentId: f.environment.environmentId,
                    triggers: [{ watcherMachineId: f.controller.id, watcherMachineInstallationId: f.controller.installationId }] });
        });
    });

    it('watches a successful deploy of a shared Environment for a manager who does not own its controller', async () => {
        const f = await seedTeamDomainWatcher();
        const other = await seedTeamDomainWatcher();
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        for (const { teamId } of [f, other]) await db.teamMembership.create({ data: { teamId, accountId: requester.id, role: 'admin' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.create({ data: { teamId: f.teamId, accountId: member.id, role: 'member' } });
        const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/workspace/app', prompt: 'Check the deployment' });
        const watch = (input: Readonly<{ machineId?: string; environmentId?: string; localId?: string; linked?: boolean }> = {}) => {
            const [{ triggerId, trigger }] = f.create(input.machineId ?? f.controller.id, 'Deploys', true).triggers;
            return { automationId: crypto.randomUUID(), name: 'After each deploy', enabled: true, assignments: [{ machineId: f.controller.id }],
                executionRecipe: { ...recipe, ...(input.linked === false ? {} : { deploymentEnvironment: f.reference }) },
                triggers: [{ triggerId, trigger: { ...trigger,
                    eventRef: { ...DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded, ...(input.localId ? { localId: input.localId } : {}) },
                    sourceInstanceId: 'deployments:environment', sourceConfig: { v: 1, serverId,
                        environmentId: input.environmentId ?? f.environment.environmentId, observingSince: 1 } } }] };
        };
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const save = async (payload: ReturnType<typeof watch>, accountId = requester.id) => {
                const response = await app.inject({ method: 'POST', url: '/v3/automations',
                    headers: { 'x-test-user-id': accountId }, payload });
                return { status: response.statusCode, body: response.json(),
                    saved: await db.automation.findUnique({ where: { id: payload.automationId }, select: { accountId: true,
                        deploymentEnvironmentId: true, triggers: { select: { watcherMachineId: true } } } }) };
            };
            // Only this Environment's successful deploy, only on its controller, only through the Environment.
            for (const refused of [watch({ machineId: f.alternate.id }), watch({ environmentId: other.environment.environmentId }),
                watch({ localId: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed.localId }), watch({ linked: false })]) {
                expect(await save(refused)).toMatchObject({ status: 400, body: { error: 'event_watcher_not_owned' }, saved: null });
            }
            for (const accountId of [outsider.id, member.id]) expect(await save(watch(), accountId)).toMatchObject({ status: 400, saved: null });

            const retained = watch();
            expect(await save(retained)).toMatchObject({ status: 200, saved: { accountId: requester.id,
                deploymentEnvironmentId: f.environment.environmentId, triggers: [{ watcherMachineId: f.controller.id }] } });

            const authorHeaders = { 'x-test-user-id': requester.id };
            const detailUrl = `/v3/automations/${retained.automationId}`;
            const detail = async () => {
                const response = await app.inject({ method: 'GET', url: detailUrl, headers: authorHeaders });
                expect(response.statusCode, response.body).toBe(200);
                return AutomationDefinitionDetailSchema.parse(response.json());
            };
            expect((await detail()).triggers[0]).not.toHaveProperty('sourceSetupRequired');
            await db.machine.update({ where: { id: f.controller.id }, data: { active: false } });
            await db.machineGrant.create({ data: { machineId: f.replacement.id, principalKind: 'team',
                teamId: f.teamId, accessLevel: 'admin', createdByAccountId: f.owner.id } });
            const moved = await inTx(tx => setDeploymentEnvironmentControllerInTx(tx, f.owner.id, { serverId,
                environmentId: f.environment.environmentId, expectedRevision: f.environment.revision,
                controllerMachineId: f.replacement.id }));
            expect(moved).toMatchObject({ ok: true });

            const { triggerId } = retained.triggers[0]!;
            const movedDetail = await detail();
            expect(movedDetail.triggers).toMatchObject([{ id: triggerId, sourceSetupRequired: 'deploymentControllerChanged',
                observation: { watcher: { machineId: f.controller.id } } }]);
            const list = await app.inject({ method: 'POST', url: '/v3/automations/query', headers: authorHeaders, payload: {} });
            expect(list.statusCode, list.body).toBe(200);
            expect(AutomationDefinitionListResponseSchema.parse(list.json()).automations).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: retained.automationId, triggers: [
                    expect.objectContaining({ id: triggerId, sourceSetupRequired: 'deploymentControllerChanged' }),
                ] }),
            ]));

            const { enabled, ...replacementTrigger } = watch({ machineId: f.replacement.id }).triggers[0]!.trigger;
            const editPayload = { triggerId, expectedRevision: movedDetail.triggers[0]!.revision,
                enabled, trigger: replacementTrigger };
            const denied = await app.inject({ method: 'PATCH', url: `${detailUrl}/triggers`,
                headers: { 'x-test-user-id': f.owner.id }, payload: editPayload });
            expect(denied.statusCode, denied.body).toBe(404);
            const saved = await app.inject({ method: 'PATCH', url: `${detailUrl}/triggers`,
                headers: authorHeaders, payload: editPayload });
            expect(saved.statusCode, saved.body).toBe(200);
            const rebound = (await detail()).triggers[0];
            expect(rebound).toMatchObject({ id: triggerId, observation: { watcher: { machineId: f.replacement.id } } });
            expect(rebound).not.toHaveProperty('sourceSetupRequired');

            await db.machineGrant.deleteMany({ where: { machineId: f.replacement.id, teamId: f.teamId } });
            const noGrant = watch({ machineId: f.replacement.id });
            expect(await save({ ...noGrant, assignments: [{ machineId: f.replacement.id }] }))
                .toMatchObject({ status: 400, body: { error: 'event_watcher_not_owned' }, saved: null });
        });
    });

    it('returns the pending recipient key for an admitted Team Domain watcher without persisting an Automation', async () => {
        const f = await seedTeamDomainWatcher();
        const requester = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        await db.teamMembership.create({ data: { teamId: f.teamId, accountId: requester.id, role: 'admin' } });
        const custodianKeys = nacl.box.keyPair();
        const custodian = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(custodianKeys.publicKey) } });
        const watcher = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: custodian.id,
            installationId: crypto.randomUUID(), active: true, installationMlDsa65PublicKey: Uint8Array.from(installationKeyPairFixture().publicKey),
            metadata: 'encrypted', dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
                purpose: 'machine', suite: 'legacy', dataKey: nacl.randomBytes(32),
                recipientPublicKey: custodianKeys.publicKey, randomBytes: nacl.randomBytes,
            })) } });
        await db.deploymentEnvironment.update({ where: { id: f.environment.environmentId },
            data: { controllerMachineId: watcher.id } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: custodian.id, machineId: watcher.id,
            principal: { kind: 'account', accountId: requester.id }, level: 'view',
        }))).toMatchObject({ kind: 'saved', readiness: 'key_pending' });
        const payload = f.bind(watcher.id);
        const [{ trigger, triggerId }] = payload.triggers;
        const { kind, enabled, eventRef, sourceContractVersion, observationTransport,
            sourceInstanceId, sourceConfig, displayLabel, filter, maximumObservationAgeMs } = trigger;
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(crypto.randomUUID());
        const triggerDefinitionEnvelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: 'e2ee', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'legacy', secret: nacl.randomBytes(32) }, randomBytes: nacl.randomBytes,
            binding: { v: 1, automationId: payload.automationId, triggerId: AutomationTriggerIdSchema.parse(triggerId),
                triggerRevision: 0, triggerKind: 'pluginEvent', eventRef, sourceSelectorId },
            definition: { v: 1, sourceInstanceId, sourceConfig, displayLabel, filter, maximumObservationAgeMs },
        });
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v3/automations',
                headers: { 'x-test-user-id': requester.id }, payload: { ...payload, triggers: [{ triggerId,
                    trigger: { kind, enabled, eventRef, sourceContractVersion, observationTransport, sourceSelectorId, triggerDefinitionEnvelope },
                }] } });
            expect(response.statusCode, response.body).toBe(400);
            expect(response.json()).toEqual({ error: 'recipient_key_pending' });
            expect(await db.automation.findUnique({ where: { id: payload.automationId } })).toBeNull();
        });
    });

    it('reads preview enrollments through the Environment and withdraws their receipt watchers on removal', async () => {
        const { owner, controller, reference, environment } = await seedSavedChecksEnvironment(serverId);
        const previewEvent = { pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 };
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const headers = { 'x-test-user-id': owner.id };
            const resolveEncryption = async () => ({ kind: 'available' as const,
                witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null } });
            const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/workspace/app', prompt: 'Preview fixture' });
            if (recipe.workflow.t !== 'plain') throw new Error('Expected the plain Account fixture');
            const seeds = [];
            for (const kind of ['admission', 'receipt', 'ordinary'] as const) {
                const receipt = kind !== 'admission';
                const ordinary = kind === 'ordinary';
                const eventRef = receipt ? DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1 : previewEvent;
                const attachment = receipt ? reference : { ...reference, previewRole: 'preview_admission' };
                const saved = await createAutomation({ accountId: owner.id, input: AutomationDefinitionCreateRequestSchema.parse({
                    automationId: crypto.randomUUID(), name: kind, enabled: true,
                    assignments: [{ machineId: controller.id }], triggers: [], executionRecipe: {
                        ...recipe, managedTarget: null, deploymentEnvironment: attachment,
                        workflow: { t: 'plain', v: { ...recipe.workflow.v,
                            ...(receipt && !ordinary ? { inlineDefinition: {
                                version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'preview-status',
                                    actionId: 'deployments.environments.get', input: {
                                        serverId: { kind: 'literal', value: serverId },
                                        templateEnvironmentId: { kind: 'literal', value: reference.environmentId },
                                    } }],
                            } } : {}),
                        } },
                    },
                }) });
                const triggerId = AutomationTriggerIdSchema.parse(crypto.randomUUID());
                const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(crypto.randomUUID());
                const envelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
                    binding: { v: 1, automationId: saved.id, triggerId, triggerRevision: 0, triggerKind: 'pluginEvent', eventRef, sourceSelectorId },
                    definition: { v: 1, sourceInstanceId: kind, displayLabel: kind, filter: null,
                        maximumObservationAgeMs: null, sourceConfig: receipt ? {
                            v: 1, serverId, environmentId: reference.environmentId, observingSince: 1,
                            ...(ordinary ? {} : { previewChildren: true }),
                        } : {} },
                });
                await db.automationTrigger.create({ data: { id: triggerId, automationId: saved.id, kind: 'pluginEvent',
                    enabled: true, revision: 0, eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, sourceSelectorId,
                    sourceContractVersion: 1, observationTransport: 'checkpointedPull', watcherMachineId: controller.id,
                    watcherMachineInstallationId: controller.installationId, watcherPluginId: eventRef.pluginId,
                    watcherMaterializationId: `daemon-selected:${eventRef.pluginId}`, definitionEnvelope: JSON.stringify(envelope) } });
                if (!ordinary) seeds.push({ id: saved.id, triggerId, sourceSelectorId, attachment });
            }
            const unused = async (): Promise<never> => { throw new Error('Unexpected Automation operation'); };
            const actions = createAccountWorkflowTriggerActions({
                randomBytes, resolveEncryption, newId: crypto.randomUUID, resolveWorkflow: unused,
                automations: {
                    list: unused, get: unused, create: unused, patch: unused, delete: unused, reconcile: unused,
                    async listDetails(selection) {
                        const response = await app.inject({ method: 'POST', url: '/v3/automations/query', headers,
                            payload: { details: true, ...selection } });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailsResponseSchema.parse(response.json());
                    },
                },
            });
            const result = await actions.list({ deploymentPreviewEnrollment: { serverId, environmentId: reference.environmentId } });
            expect(result.sets).toHaveLength(2);
            for (const row of seeds) expect(result.sets).toContainEqual(expect.objectContaining({ automationId: row.id, enabled: true,
                deploymentEnvironment: row.attachment, triggers: [expect.objectContaining({ id: row.triggerId,
                    revision: 0, sourceSelectorId: row.sourceSelectorId })] }));
            const withdrawn = await inTx(tx => deleteDeploymentEnvironmentInTx(tx, owner.id, {
                serverId, environmentId: environment.environmentId, expectedRevision: environment.revision, requestKey: crypto.randomUUID(),
            }));
            expect(withdrawn).toMatchObject({ ok: true });
            for (const row of seeds) expect(await getAutomation({ accountId: owner.id, automationId: row.id }))
                .toMatchObject({ enabled: false });
        });
    });

    it('adds a moved check beside the Environment\'s source, whose alert choice stays as it is', async () => {
        const f = await seedSavedChecksEnvironment(serverId);
        const authored = AutomationDefinitionCreateRequestSchema.parse(f.create(f.controller.id, 'http', true));
        const configured = authored.triggers[0]!;
        if (configured.trigger.kind !== 'pluginEvent' || !('sourceConfig' in configured.trigger)) throw new Error('Expected Machine monitor fixture');
        // Deployment, backup and service-health notices read this same choice.
        const created = AutomationDefinitionCreateRequestSchema.parse({ ...authored, triggers: [{ ...configured, trigger: { ...configured.trigger,
            sourceConfig: { ...configured.trigger.sourceConfig as object, alerts: { channels: [], phases: ['open'] } } } }] });
        const automation = await createAutomation({ accountId: f.owner.id, input: created });
        const read = () => db.automationTrigger.findUniqueOrThrow({ where: { id: configured.triggerId } });
        const before = await read();
        expect(await setHomeMonitor({ accountId: f.owner.id, input: {
            automationId: automation.id, triggerId: AutomationTriggerIdSchema.parse(crypto.randomUUID()), placement: 'server', expectedRevision: null,
            definition: { kind: 'http', target: { endpoint: 'https://production.example.test/health', expectStatus: 200 },
                intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 1 },
        } })).toEqual({ ok: true, placement: 'server', revision: 0 });
        expect(await read()).toEqual(before);
        await db.automationTrigger.updateMany({ where: { automationId: automation.id }, data: { enabled: false, scheduledAt: null } });
    });

    it('moves a check that starts nothing to the Home, which then keeps its result without starting a Run', async () => {
        const f = await seedSavedChecksEnvironment(serverId);
        const created = AutomationDefinitionCreateRequestSchema.parse(f.create(f.controller.id, 'http', true));
        const automation = await createAutomation({ accountId: f.owner.id, input: created });
        const configured = created.triggers[0]!;
        if (configured.trigger.kind !== 'pluginEvent') throw new Error('Expected Machine monitor fixture');
        const triggerId = AutomationTriggerIdSchema.parse(crypto.randomUUID());
        const identity = { accountId: f.owner.id, automationId: automation.id, triggerId };
        const toHome = await setHomeMonitor({ accountId: identity.accountId, input: {
            automationId: identity.automationId, triggerId: identity.triggerId, placement: 'server', expectedRevision: null,
            definition: { kind: 'http', target: { endpoint: 'https://production.example.test/health', expectStatus: 200 },
                intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 1 },
        } });
        expect(toHome).toEqual({ ok: true, placement: 'server', revision: 0 });
        const timers = new Map<number, () => void>();
        let now = Date.now();
        const worker = startHomeMonitorWorker({ now: () => now, http: async () => 503, arm: (at, wake) => {
            timers.set(at, wake);
            return () => { timers.delete(at); };
        } });
        const readState = async () => JSON.parse((await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId },
            select: { definitionEnvelope: true } })).definitionEnvelope!);
        try {
            await worker.settled();
            // One failed look is not a failure yet.
            for (let look = 0; look < 2; look++) {
                now = [...timers.keys()][0]!;
                timers.get(now)!();
                await worker.settled();
            }
            const failed = await readState();
            expect(failed).toMatchObject({ previousStatus: 'down' });
            expect(failed.pending).toBeUndefined();
            expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(0);
        } finally {
            await worker.stop();
        }
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const response = await app.inject({ method: 'GET', url: `/v3/automations/${identity.automationId}`,
                headers: { 'x-test-user-id': identity.accountId } });
            expect(response.statusCode, response.body).toBe(200);
            const detail = AutomationDefinitionDetailSchema.parse(response.json());
            expect(detail).toMatchObject({ observationOnly: { kind: 'observationOnly' } });
            expect(detail.triggers.map(trigger => trigger.id).sort()).toEqual([configured.triggerId, triggerId].sort());
            // The released strict v3 projection identifies the owner by eventRef.
            const home = response.json().triggers.find((trigger: { id: string }) => trigger.id === triggerId);
            expect(home).toMatchObject({ eventRef: HOME_MONITOR_EVENT_REFS_V1.monitor });
            expect(home).not.toHaveProperty('placement');
        });

    });

    it('places a hosted Deploy on push without a controller and leaves deployment to the hosted executor', async () => {
        const f = await seedSavedChecksEnvironment(serverId, undefined, undefined, true);
        const [pluginId, targetKind] = VERCEL_DEPLOYMENT_TARGET_KEY_V1.split('/');
        const link = await db.deploymentTargetLink.create({ data: {
            environmentId: f.reference.environmentId, role: 'runtime', sourceKind: 'plugin', pluginId,
            targetKind: targetKind!, contributionLocalId: 'runtime', state: 'configured', contentHeaderVersion: 1, contentBodyVersion: 1,
        } });
        await db.deploymentEnvironment.update({ where: { id: f.reference.environmentId }, data: { runtimeTargetLinkId: link.id } });

        const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'deploy-on-push');
        if (!starter) throw new Error('Deploy on push starter unavailable');
        const triggerId = AutomationTriggerIdSchema.parse(crypto.randomUUID());
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(crypto.randomUUID());
        const eventRef = { pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 };
        const definition = {
            v: 2, templateVersion: 1, placement: 'hosted_deploy_on_push', deploymentEnvironment: f.reference,
            workflow: { t: 'plain', v: {
                executionTarget: { kind: 'detached_run' }, inlineDefinition: starter.definition,
                inputs: { serverId, environmentId: f.reference.environmentId, targetLinkId: link.id },
                deploymentTriggers: [{ triggerId, branch: 'main', brokerManaged: true }],
            } },
            triggerEvidence: null,
        } as const;
        const saved = await db.automation.create({ data: {
            accountId: f.owner.id, name: 'Hosted Deploy on push', templateVersion: 1,
            templateCiphertext: JSON.stringify(definition), deploymentEnvironmentId: f.reference.environmentId,
            triggers: { create: { id: triggerId, revision: 1, kind: 'pluginEvent', observationTransport: 'durablePush',
                eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, sourceContractVersion: 1,
                sourceSelectorId, definitionEnvelope: '{}', webhookEndpointId: 'repository-webhook',
                observationStartsAt: new Date(), } },
        } });
        const admit = (assignments: readonly { machineId: string }[] = []) => inTx(tx => admitAutomationDeploymentAssignmentsInTx(tx, {
            accountId: f.owner.id, automationId: saved.id, assignments,
        }));
        await expect(admit()).resolves.toBe(true);
        await expect(admit([{ machineId: f.controller.id }])).rejects.toBeInstanceOf(AutomationValidationError);

        const now = new Date();
        await expect(inTx(tx => admitAutomationRunTx({ tx, accountId: f.owner.id, automationId: saved.id, now,
            runTargetMachineId: f.controller.id,
            cause: AutomationRunAdmissionCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
                occurrenceKey: Buffer.alloc(32, 1).toString('base64url'), occurredAt: now.getTime(),
                evidence: { eventRef, sourceSelectorId } }),
        }))).resolves.toMatchObject({ kind: 'ineligible', reason: 'target_unavailable' });
        expect(await db.automationRun.count({ where: { automationId: saved.id } })).toBe(0);

        await db.automation.update({ where: { id: saved.id }, data: {
            templateCiphertext: JSON.stringify({ ...definition, workflow: { t: 'plain', v: {
                ...definition.workflow.v, actionAsks: [triggerId],
            } } }),
        } });
        await expect(admit()).resolves.toBe(true);

        await db.automation.update({ where: { id: saved.id }, data: {
            templateCiphertext: JSON.stringify({ ...definition, placement: undefined, workflow: { t: 'plain', v: {
                ...definition.workflow.v, workspace: { directory: '/workspace/app' },
            } } }),
        } });
        await expect(admit()).rejects.toBeInstanceOf(AutomationValidationError);
    });

    it('disables the dedicated Deploy on push after deleting its Environment', async () => {
        const f = await seedSavedChecksEnvironment(serverId);
        const manifest = PluginManifestV2Schema.parse(readIndexedBundledDeclarationManifest(
            new URL('../../../../cli/assets/bundled-plugin-manifests/scm-github.json', import.meta.url)));
        const declaration = createReleaseLessDeclarationV1(manifest);
        const eventRef = { pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 };
        const materializationId = 'daemon-selected:happier.scm.forge.github';
        async function enableGitHub(accountId: string, machineId: string) {
            await db.accountPluginIntent.create({ data: { accountId, pluginId: manifest.id, enabled: true,
                writableCollections: [], releaseLessDeclaration: declaration } });
            await db.pluginMachineMaterialization.create({ data: { accountId, serverIdentityId: serverId,
                machineId, materializationId, pluginId: manifest.id, version: manifest.version,
                sourceClass: 'bundledFirstParty', portableRelease: false, archiveDigestSha256: declaration.manifestDigestSha256,
                uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });
        }
        await enableGitHub(f.owner.id, f.controller.id);

        const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'deploy-on-push');
        if (!starter) throw new Error('Deploy on push starter unavailable');
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const machineInstallationId = f.controller.installationId;
            if (!machineInstallationId) throw new Error('Expected installed controller');
            const readWatcherDefinitions = () => readAutomationEventStoredDefinitionsV1({
                accountId: f.owner.id,
                input: { transport: { kind: 'checkpointedPull' } },
                caller: { pluginId: manifest.id, machineId: f.controller.id, machineInstallationId, materializationId,
                    sourceCustody: { kind: 'bundled_first_party', packagedRuntime: {
                        kind: 'source_declaration', packageName: '@happier-dev/plugins-scm-github',
                    } } },
            });
            const unexpected = async (): Promise<never> => { throw new Error('Unexpected Workflow mutation'); };
            const actionsFor = (accountId: string) => {
                const headers = { 'x-test-user-id': accountId };
                return createAccountWorkflowTriggerActions({
                resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
                randomBytes, newId: () => crypto.randomUUID(), resolveWorkflow: unexpected,
                automations: {
                    create: async (payload, beforeWrite) => {
                        await beforeWrite?.();
                        const response = await app.inject({ method: 'POST', url: '/v3/automations', headers, payload });
                        if (response.statusCode === 400) throw new Error(response.json().error);
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                    get: async automationId => {
                        const response = await app.inject({ method: 'GET', url: `/v3/automations/${automationId}`, headers });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                    list: async query => {
                        const response = await app.inject({ method: 'POST', url: '/v3/automations/query', headers, payload: query });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionListResponseSchema.parse(response.json());
                    },
                    listDetails: async query => {
                        const response = await app.inject({ method: 'POST', url: '/v3/automations/query', headers,
                            payload: { ...query, details: true } });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailsResponseSchema.parse(response.json());
                    },
                    readTriggerEventDeclarations: async query => {
                        const response = await app.inject({ method: 'POST', url: '/v3/automations/query', headers, payload: query });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationTriggerEventDeclarationsResponseSchema.parse(response.json());
                    },
                    reconcile: unexpected, delete: unexpected,
                },
                });
            };
            const actions = actionsFor(f.owner.id);
            const request = {
                target: { kind: 'inline', definition: starter.definition },
                project: { machineId: f.controller.id, directory: '/workspace/app' },
                executionTarget: { kind: 'detached_run' },
                inputs: { serverId, environmentId: f.environment.environmentId, targetLinkId: 'runtime' },
                trigger: { kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: 'github:repository:123',
                    sourceContractVersion: 1, sourceConfig: { v: 1,
                        credentialRef: { service: { pluginId: manifest.id, localId: 'github-account' }, accountId: 'qa-github' },
                        repository: { v: 1, owner: 'qa', name: 'app', repositoryId: '123', nameWithOwner: 'qa/app' } },
                    displayLabel: 'qa/app', filter: null, maximumObservationAgeMs: null,
                    observationTransport: { kind: 'checkpointedPull',
                        watcherMaterializationRef: { machineId: f.controller.id, pluginId: manifest.id, materializationId } } },
                deployment: { branch: 'main' }, actionApproval: 'ask',
            } as const;
            const caller = { surface: 'ui', authority: 'present_user' } as const;
            const unrelated = await actions.add(request, caller);
            const saved = await actions.add({ ...request, deploymentEnvironment: f.reference }, caller);
            expect(saved.set).toMatchObject({ enabled: true, triggers: [{ enabled: true }] });
            const before = await readWatcherDefinitions();
            expect(before).toMatchObject({ kind: 'page', definitions: expect.arrayContaining([
                expect.objectContaining({ automationId: saved.set.automationId }),
                expect.objectContaining({ automationId: unrelated.set.automationId }),
            ]) });

            const withdrawn = await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, {
                serverId, environmentId: f.environment.environmentId, expectedRevision: f.environment.revision,
                requestKey: crypto.randomUUID(),
            }));
            expect(withdrawn).toMatchObject({ ok: true });
            const listed = await actions.list({ scope: 'account_inline' }, caller);
            expect(listed.sets.find(row => row.automationId === saved.set.automationId))
                .toMatchObject({ enabled: false });
            expect(listed.sets.find(row => row.automationId === unrelated.set.automationId))
                .toMatchObject({ enabled: true });
            const after = await readWatcherDefinitions();
            expect(after).toMatchObject({ kind: 'page',
                definitions: [{ automationId: unrelated.set.automationId }] });

            // Each denied writer can save an ordinary rule with their own watcher.
            // The qualified Environment is the only operand added to the denied save.
            const [deployer, reader, stranger] = await Promise.all(Array.from({ length: 3 }, () =>
                db.account.create({ data: { encryptionMode: 'plain' } })));
            const team = await db.team.create({ data: { name: 'Push roles' } });
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: f.owner.id, role: 'owner' },
                ...[deployer, reader].map(({ id }) => ({ teamId: team.id, accountId: id, role: 'member' as const })),
            ] });
            const source = await inTx(tx => createProjectSourceInTx(tx, f.owner.id, {
                serverId, requestKey: crypto.randomUUID(), name: 'Team push roles', audience: [], owner: { kind: 'team', teamId: team.id },
            }));
            if (!source.ok) throw new Error(source.error);
            await db.machineGrant.create({ data: { principalKind: 'team', machineId: f.controller.id,
                teamId: team.id, accessLevel: 'view', createdByAccountId: f.owner.id } });
            const artifact = await createArtifact({ actorUserId: f.owner.id, artifactId: crypto.randomUUID(),
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Team push' })),
                body: environmentArtifactBody, dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!artifact.ok) throw new Error(artifact.error);
            await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.artifact.id,
                teamId: team.id, accessLevel: 'admin', createdByAccountId: f.owner.id } });
            const teamEnvironment = await inTx(tx => createDeploymentEnvironmentInTx(tx, f.owner.id, {
                serverId, projectSourceId: source.source.id, requestKey: crypto.randomUUID(), protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'chosen', deployerPrincipals: [{ kind: 'account', accountId: deployer.id }],
                controllerMachineId: f.controller.id, contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
            }));
            if (!teamEnvironment.ok) throw new Error(teamEnvironment.error);
            const teamRef = { serverId, projectSourceId: source.source.id, environmentId: teamEnvironment.environmentId };
            const foreign = await seedSavedChecksEnvironment(serverId);
            for (const [account, role, reference] of [
                [deployer, 'deployer', teamRef], [reader, 'reader', teamRef], [stranger, null, foreign.reference],
            ] as const) {
                const loaded = await inTx(tx => loadDeploymentEnvironmentInTx(tx, account.id, serverId, reference.environmentId));
                if (role) {
                    if (!loaded.ok) throw new Error(loaded.error);
                    expect(projectDeploymentEnvironmentHeader(loaded.row, serverId, loaded.admission)).toMatchObject({
                        capabilities: { role, manage: false, deploy: role === 'deployer' },
                    });
                } else {
                    expect(loaded).toMatchObject({ ok: false });
                }
                const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id,
                    ...publishedMachine, installationId: crypto.randomUUID(), pluginMaterializationRevision: 1n } });
                await enableGitHub(account.id, machine.id);
                const scopedRequest = { ...request, project: { ...request.project, machineId: machine.id },
                    inputs: { ...request.inputs, environmentId: reference.environmentId },
                    trigger: { ...request.trigger, observationTransport: { ...request.trigger.observationTransport,
                        watcherMaterializationRef: { ...request.trigger.observationTransport.watcherMaterializationRef, machineId: machine.id } } } };
                const actorActions = actionsFor(account.id);
                const control = await actorActions.add(scopedRequest, caller);
                await expect(actorActions.add({ ...scopedRequest, deploymentEnvironment: reference }, caller))
                    .rejects.toThrow('Automation Environment management is unavailable');
                const retained = await actorActions.list({ scope: 'account_inline' }, caller);
                expect(retained.sets.map(row => row.automationId)).toEqual([control.set.automationId]);
            }
        });
    });

    it('admits a saved Environment check with a current alternate watcher and keeps the selected vantage', async () => {
        const f = await seedSavedChecksEnvironment(serverId);
        const headers = { 'x-test-user-id': f.owner.id };
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const control = await app.inject({ method: 'POST', url: '/v3/automations', headers,
                payload: f.create(f.controller.id, 'controller-check', true) });
            expect(control.statusCode, control.body).toBe(200);
            const payload = f.create(f.alternate.id, 'alternate-check', true);
            const saved = await app.inject({ method: 'POST', url: '/v3/automations', headers, payload });
            expect(saved.statusCode, saved.body).toBe(200);
            const admitted = AutomationDefinitionDetailSchema.parse(saved.json());
            expect(admitted).toMatchObject({ deploymentEnvironment: f.reference, triggers: [
                { observation: { watcher: { machineId: f.alternate.id } } },
            ] });
            const invalid = await app.inject({ method: 'POST', url: '/v3/automations', headers,
                payload: f.create(crypto.randomUUID(), 'unavailable-watcher', true) });
            expect(invalid.statusCode).toBe(400);
            const moved = await inTx(tx => setDeploymentEnvironmentControllerInTx(tx, f.owner.id, {
                serverId, environmentId: f.environment.environmentId, expectedRevision: f.environment.revision,
                controllerMachineId: f.replacement.id,
            }));
            expect(moved).toMatchObject({ ok: true });
            const retained = await app.inject({ method: 'GET', url: `/v3/automations/${payload.automationId}`, headers });
            expect(retained.statusCode, retained.body).toBe(200);
            expect(AutomationDefinitionDetailSchema.parse(retained.json()).triggers).toMatchObject([
                { observation: { watcher: { machineId: f.alternate.id } } },
            ]);
        });
    });

    it('discovers the owner-saved check for a different signed Account without leaking the private trigger', async () => {
        const team = await db.team.create({ data: { name: 'Environment watch discovery' } });
        const f = await seedSavedChecksEnvironment(serverId, team.id);
        const memberEnvironment = await seedSavedChecksEnvironment(serverId);
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: memberEnvironment.owner.id, role: 'member' } });

        const saved = f.create(f.alternate.id, 'owner-private-readiness', true);
        const memberSaved = memberEnvironment.create(memberEnvironment.controller.id, 'member-private-latency', true);
        const token = (accountId: string) => auth.createToken(accountId, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const [authorToken, memberToken, outsiderToken] = await Promise.all([
            token(f.owner.id), token(memberEnvironment.owner.id), token(outsider.id),
        ]);
        const headers = (bearer: string) => ({
            authorization: `Bearer ${bearer}`, ...currentAccountStoredContentCompatibilityHeaders,
        });
        const restricted = await auth.createApiToken({
            accountId: memberEnvironment.owner.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(memberEnvironment.owner.id, 'Different Machine only'),
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [ACTION_INVOKE_ACTION_ID_V1] },
                targets: { sessions: [], machines: [memberEnvironment.controller.id] } },
        });
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            for (const [bearer, payload] of [[authorToken, saved], [memberToken, memberSaved]] as const) {
                const response = await app.inject({ method: 'POST', url: '/v3/automations', headers: headers(bearer), payload });
                expect(response.statusCode, response.body).toBe(200);
            }
            const read = (bearer: string, environmentId?: string, cursor?: string) => app.inject({
                method: 'POST', url: '/v3/automations/query', headers: headers(bearer),
                payload: { savedHealthWatchers: { serverId, ...(environmentId === undefined ? {} : { environmentId }) },
                    ...(cursor === undefined ? {} : { cursor }) },
            });
            const expected = { savedHealthWatchers: [{ triggerId: saved.triggers[0]!.triggerId,
                environmentId: f.environment.environmentId, machineId: f.alternate.id,
                installationId: f.alternate.installationId, authorAccountId: f.owner.id }], nextCursor: null };
            const visible = await read(memberToken, f.environment.environmentId);
            expect(visible.statusCode, `shared watcher query: ${visible.body}`).toBe(200);
            expect(visible.json()).toEqual(expected);
            expect((await read(memberToken)).json()).toEqual(expected);
            expect((await read(memberToken, memberEnvironment.environment.environmentId)).json())
                .toEqual({ savedHealthWatchers: [], nextCursor: null });
            expect((await read(outsiderToken)).json()).toEqual({ savedHealthWatchers: [], nextCursor: null });
            const denied = await read(outsiderToken, f.environment.environmentId);
            expect(denied.statusCode, denied.body).toBe(403);
            expect(denied.json()).toMatchObject({ errorCode: 'source_access_denied' });
            const limited = await read(restricted.token, f.environment.environmentId);
            expect(limited.statusCode, limited.body).toBe(403);
            expect(limited.json()).toMatchObject({ error: 'present_user_required' });

            const linkContent = await createArtifact({ actorUserId: f.owner.id, artifactId: crypto.randomUUID(),
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-target-link.v1', title: 'Link only' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!linkContent.ok) throw new Error(linkContent.error);
            await db.deploymentTargetLink.create({ data: {
                environmentId: f.environment.environmentId, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
                targetKind: 'ownServer', state: 'deployed', createdByAccountId: f.owner.id, contentArtifactId: linkContent.artifact.id,
                contentHeaderVersion: 1, contentBodyVersion: 1,
            } });
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: linkContent.artifact.id,
                accessLevel: 'view', accountId: outsider.id, createdByAccountId: f.owner.id } });
            const linkRead = await inTx(tx => loadDeploymentEnvironmentForReadInTx(tx, outsider.id,
                serverId, f.environment.environmentId, {}, { linkGrant: { kind: 'environment' } }));
            expect(linkRead).toMatchObject({ ok: true, linkGrantOnly: true });
            expect((await read(outsiderToken)).json()).toEqual({ savedHealthWatchers: [], nextCursor: null });
            expect((await read(outsiderToken, f.environment.environmentId)).statusCode).toBe(403);

            const additional = Array.from({ length: AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS }, (_, index) =>
                f.create(f.alternate.id, `page-check-${index}`, true).triggers[0]!);
            const created = await app.inject({ method: 'POST', url: '/v3/automations', headers: headers(authorToken),
                payload: { ...saved, automationId: crypto.randomUUID(), triggers: additional } });
            expect(created.statusCode, created.body).toBe(200);
            const first = AutomationSavedHealthWatchersResponseV1Schema.parse((await read(memberToken, f.environment.environmentId)).json());
            expect(first.savedHealthWatchers).toHaveLength(AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS);
            expect(first.nextCursor).toBe(first.savedHealthWatchers.at(-1)?.triggerId);
            const last = AutomationSavedHealthWatchersResponseV1Schema.parse(
                (await read(memberToken, f.environment.environmentId, first.nextCursor ?? undefined)).json());
            expect(last.nextCursor).toBeNull();
            expect([...first.savedHealthWatchers, ...last.savedHealthWatchers].map(row => row.triggerId))
                .toEqual([saved.triggers[0]!.triggerId, ...additional.map(trigger => trigger.triggerId)].sort());

            await db.team.update({ where: { id: team.id }, data: { archivedAt: new Date() } });
            expect((await read(memberToken)).json()).toEqual({ savedHealthWatchers: [], nextCursor: null });
            const archived = await read(memberToken, f.environment.environmentId);
            expect(archived.statusCode, archived.body).toBe(403);
            expect(archived.json()).toMatchObject({ errorCode: 'source_access_denied' });
        }, { authentication: 'real' });
    });

    it.each(['plain', 'e2ee'] as const)('admits a %s Team reader only on the saved watcher, separately from the telemetry collector', async encryptionMode => {
        const team = await db.team.create({ data: { name: 'Environment check readers' } });
        const f = await seedSavedChecksEnvironment(serverId, team.id);
        const member = await db.account.create({ data: { encryptionMode,
            ...(encryptionMode === 'e2ee' ? createSignedAccountContentBinding() : {}) } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
        await db.deploymentEnvironment.update({ where: { id: f.environment.environmentId },
            data: { telemetryMachineId: f.controller.id } });
        const installation = installationKeyPairFixture();
        await db.machine.update({ where: { id: f.alternate.id }, data: { active: true, lastActiveAt: new Date(),
            installationMlDsa65PublicKey: installation.publicKey } });
        const authored = f.create(f.alternate.id, 'receipt', true);
        const triggerId = authored.triggers[0]!.triggerId;
        const observation = await createAutomation({ accountId: f.owner.id,
            input: AutomationDefinitionCreateRequestSchema.parse(authored) });
        expect(observation).toMatchObject({ deploymentEnvironmentId: f.environment.environmentId });

        const token = (accountId: string) => auth.createToken(accountId, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const [memberToken, outsiderToken] = await Promise.all([token(member.id), token(outsider.id)]);
        await withAuthenticatedTestApp(registerExternalActionRoutes, async app => {
            const admit = (accountId: string, bearer: string, machineId: string, ids = [triggerId]) => {
                const target = { kind: 'machine' as const, machineId };
                const envelope = sealExternalActionRequestV2({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    material: { type: 'dataKey', machineKey: nacl.randomBytes(32) }, randomBytes: nacl.randomBytes,
                    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                    input: { action: ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1,
                        input: { serverId, environmentId: f.environment.environmentId, triggerIds: ids } },
                    binding: { accountId, serverIdentityId: serverId, actionId: ACTION_INVOKE_ACTION_ID_V1, target,
                        requestId: crypto.randomUUID(), authentication: { kind: 'account', tokenEpoch: 0 } },
                });
                return app.inject({ method: 'POST', url: `/v1/actions/${ACTION_INVOKE_ACTION_ID_V1}/execution-authorization`,
                    headers: { authorization: `Bearer ${bearer}` },
                    payload: { v: 1, machineId, envelope: { ...envelope, telemetryCollectorCodec: true } } });
            };
            const allowed = await admit(member.id, memberToken, f.alternate.id);
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect(ExternalActionExecutionAuthorizationV1Schema.parse(allowed.json()).binding).toMatchObject({
                accountId: member.id, custodianAccountId: f.owner.id, machineId: f.alternate.id,
                installationId: f.alternate.installationId,
            });
            const collector = await admit(member.id, memberToken, f.controller.id);
            expect(collector.statusCode, collector.body).toBe(409);
            expect(collector.json()).toMatchObject({ code: 'target_unavailable' });
            const denied = await admit(outsider.id, outsiderToken, f.alternate.id);
            expect(denied.statusCode, denied.body).toBe(403);
            expect(denied.json()).toMatchObject({ code: 'source_access_denied' });

            const other = await seedSavedChecksEnvironment(serverId);
            const unrelated = other.create(other.alternate.id, 'unrelated', true);
            await createAutomation({ accountId: other.owner.id, input: AutomationDefinitionCreateRequestSchema.parse(unrelated) });
            const mixed = await admit(member.id, memberToken, f.alternate.id, [triggerId, unrelated.triggers[0]!.triggerId]);
            expect(mixed.statusCode).toBe(403);

            await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: member.id } });
            const revoked = await admit(member.id, memberToken, f.alternate.id);
            expect(revoked.statusCode).toBe(403);
            expect(revoked.json()).toMatchObject({ code: 'source_access_denied' });
        }, { authentication: 'real' });
    });


    it('pages exact saved checks for an undeployed Environment and retains disabled rows after withdrawal', async () => {
        const f = await seedSavedChecksEnvironment(serverId);
        const headers = { 'x-test-user-id': f.owner.id };
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const linked = [f.create(f.controller.id, 'first-check', true), f.create(f.controller.id, 'second-check', true)];
            for (const payload of [...linked, f.create(f.controller.id, 'unlinked', false)]) {
                const saved = await app.inject({ method: 'POST', url: '/v3/automations', headers, payload });
                expect(saved.statusCode, saved.body).toBe(200);
                const change = await db.accountChange.findUniqueOrThrow({
                    where: { accountId_kind_entityId: { accountId: f.owner.id, kind: 'automation', entityId: payload.automationId } },
                });
                expect(readDeploymentSavedCheckChangeTargetsV1([change])).toEqual(
                    linked.includes(payload) ? [f.environment.environmentId] : [],
                );
            }
            const query = { healthCheckSources: { environmentId: f.environment.environmentId }, details: true };
            async function readPage(cursor?: string, userId = f.owner.id) {
                const response = await app.inject({ method: 'POST', url: '/v3/automations/query',
                    headers: { 'x-test-user-id': userId }, payload: { ...query, limit: 1, ...(cursor ? { cursor } : {}) } });
                expect(response.statusCode, response.body).toBe(200);
                return AutomationDefinitionDetailsResponseSchema.parse(response.json());
            }
            const first = await readPage();
            expect(first.nextCursor).toEqual(expect.any(String));
            const second = await readPage(first.nextCursor!);
            expect(second.nextCursor).toBeNull();
            expect([...first.automations, ...second.automations].map(row => row.id).sort())
                .toEqual(linked.map(row => row.automationId).sort());
            expect((await readPage(undefined, stranger.id)).automations).toEqual([]);

            const withdrawn = await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.owner.id, {
                serverId, environmentId: f.environment.environmentId, expectedRevision: f.environment.revision,
                requestKey: crypto.randomUUID(),
            }));
            expect(withdrawn).toMatchObject({ ok: true });
            const disabled = await readPage();
            expect([...disabled.automations, ...(await readPage(disabled.nextCursor!)).automations].map(row => row.enabled))
                .toEqual([false, false]);
        });
    });

    it('shows an attached Workflow schedule to an Environment member while keeping the recipe private', async () => {
        const team = await db.team.create({ data: { name: 'Environment Workflow readers' } });
        const [member, deployer, outsider] = await Promise.all(Array.from({ length: 3 }, () =>
            db.account.create({ data: { encryptionMode: 'plain' } })));
        await db.teamMembership.createMany({ data: [member, deployer].map(({ id }) =>
            ({ teamId: team.id, accountId: id, role: 'member' })) });
        const f = await seedSavedChecksEnvironment(serverId, team.id, deployer.id);
        const deployerMachine = await db.machine.create({ data: { ...publishedMachine,
            id: crypto.randomUUID(), accountId: deployer.id, installationId: crypto.randomUUID() } });
        const deployment = await inTx(tx => loadDeploymentEnvironmentInTx(tx, deployer.id, serverId, f.environment.environmentId));
        if (!deployment.ok) throw new Error(deployment.error);
        expect(projectDeploymentEnvironmentHeader(deployment.row, serverId, deployment.admission)).toMatchObject({
            capabilities: { role: 'deployer', manage: false, deploy: true },
        });
        const schedule = { kind: 'cron', scheduleExpr: '0 9 * * 1', everyMs: null, timezone: 'UTC' } as const;
        const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/workspace/app',
            prompt: 'Private Workflow recipe content' });
        if (recipe.workflow.t !== 'plain' || !recipe.workflow.v.inlineDefinition) throw new Error('Expected an inline Workflow fixture');
        const definition = recipe.workflow.v.inlineDefinition;
        const workflowId = crypto.randomUUID();
        const createWorkflow = (id: string, accountId = f.owner.id) => createArtifact({ actorUserId: accountId, artifactId: id,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(WorkflowDefinitionArtifactHeaderV1Schema.parse({
                kind: 'workflow-definition.v1', definitionId: id, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Private schedule' },
            }))),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(
                WorkflowDefinitionArtifactBodyV1Schema.parse({ kind: 'workflow-definition.v1', definition }),
            ) })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        expect(await createWorkflow(workflowId)).toMatchObject({ ok: true });
        const personalWorkflowId = crypto.randomUUID();
        expect(await createWorkflow(personalWorkflowId)).toMatchObject({ ok: true });
        const deployerWorkflowId = crypto.randomUUID();
        expect(await createWorkflow(deployerWorkflowId, deployer.id)).toMatchObject({ ok: true });
        const subject = { kind: 'environment', serverId, environmentId: f.environment.environmentId } as const;
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const unexpected = async (): Promise<never> => { throw new Error('Unexpected Workflow operation'); };
            const actionsFor = (accountId: string) => createAccountWorkflowTriggerActions({
                resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
                randomBytes, newId: () => crypto.randomUUID(),
                async resolveWorkflow(ref) {
                    const result = await readArtifactForCaller({ actorAccountId: accountId, artifactId: ref });
                    if (!result.ok) throw new Error(result.error);
                    const stored = projectPlainArtifactSharingResourceV1(result.artifact);
                    if (!stored?.body) throw new Error('Expected a Plain Workflow artifact');
                    return { definition: WorkflowDefinitionArtifactBodyV1Schema.parse(JSON.parse(stored.body)).definition,
                        revision: stored.revision, owner: { kind: 'account', accountId } };
                },
                async resolveWorkflowTeamIds(artifactId) {
                    const result = await listArtifactAccessGrants({ actorAccountId: accountId, artifactId });
                    if (!result.ok) throw new Error(result.error);
                    return result.value.grants.flatMap(grant => grant.principal.kind === 'team' ? [grant.principal.teamId] : []);
                },
                automations: {
                    create: async (payload, beforeWrite) => {
                        await beforeWrite?.();
                        const response = await app.inject({ method: 'POST', url: '/v3/automations',
                            headers: { 'x-test-user-id': accountId }, payload });
                        if (response.statusCode !== 200) throw new Error(response.json().message ?? response.json().error);
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                    get: async id => {
                        const response = await app.inject({ method: 'GET', url: `/v3/automations/${id}`,
                            headers: { 'x-test-user-id': accountId } });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                    list: async query => {
                        const response = await app.inject({ method: 'POST', url: '/v3/automations/query',
                            headers: { 'x-test-user-id': accountId }, payload: query });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionListResponseSchema.parse(response.json());
                    },
                    reconcile: async (id, payload) => {
                        const response = await app.inject({ method: 'PUT', url: `/v3/automations/${id}`,
                            headers: { 'x-test-user-id': accountId }, payload });
                        if (response.statusCode !== 200) throw new Error(response.json().message ?? response.json().error);
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                    listDetails: async query => {
                        const response = await app.inject({ method: 'POST', url: '/v3/automations/query',
                            headers: { 'x-test-user-id': accountId }, payload: { ...query, details: true } });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailsResponseSchema.parse(response.json());
                    },
                    delete: unexpected,
                },
            });
            const request = { workflow: workflowId,
                project: { machineId: f.controller.id, directory: '/workspace/app' }, executionTarget: { kind: 'detached_run' },
                trigger: { kind: 'schedule', enabled: false, schedule } } as const;
            const author = { surface: 'ui', authority: 'present_user' } as const;
            const actions = actionsFor(f.owner.id);
            const event = { ...f.create(f.controller.id, 'Current health', true).triggers[0]!.trigger, enabled: false } as const;
            const personal = await actions.add({ ...request, workflow: personalWorkflowId, trigger: event }, author);
            await expect(actions.add({ ...request, workflow: personalWorkflowId, deploymentEnvironment: f.reference }, author))
                .rejects.toMatchObject({ code: 'invalid_input', details: { code: 'workflow_schedule_sharing_conflict', scheduleSharing: 'personal' } });
            const joined = await actions.add({ ...request, workflow: personalWorkflowId }, author);
            expect(joined.set.automationId).toBe(personal.set.automationId);
            expect(joined.set.triggers).toHaveLength(2);
            expect(joined.set.deploymentEnvironment).toBeUndefined();
            expect(joined.set.triggers.map(trigger => trigger.kind)).toEqual(expect.arrayContaining(['pluginEvent', 'schedule']));
            const saved = await actions.add({ ...request, deploymentEnvironment: f.reference }, author);
            expect(saved.set.automationId).not.toBe(personal.set.automationId);
            await expect(actions.add(request, author)).rejects.toMatchObject({
                code: 'invalid_input', details: { code: 'workflow_schedule_sharing_conflict', scheduleSharing: 'already_shared' },
            });
            await expect(actions.add({ ...request, deploymentEnvironment: { ...f.reference, environmentId: 'another-environment' } }, author))
                .rejects.toMatchObject({ code: 'invalid_input', details: { code: 'workflow_schedule_sharing_conflict', scheduleSharing: 'another_environment' } });
            const triggerId = saved.triggerId;
            expect(triggerId).toBeDefined();
            const deployerActions = actionsFor(deployer.id);
            const deployerRequest = { target: { kind: 'inline', definition },
                project: { ...request.project, machineId: deployerMachine.id },
                executionTarget: request.executionTarget, trigger: request.trigger } as const;
            const deployerPersonal = await deployerActions.add(deployerRequest, author);
            await expect(deployerActions.add({ ...deployerRequest, deploymentEnvironment: f.reference }, author))
                .rejects.toThrow('Automation Environment management is unavailable');
            const deployerWorkflowRequest = { ...request, workflow: deployerWorkflowId, project: deployerRequest.project };
            const deployerUnlinked = await deployerActions.add(deployerWorkflowRequest, author);
            await expect(deployerActions.add({ ...deployerWorkflowRequest, deploymentEnvironment: f.reference }, author))
                .rejects.toMatchObject({ code: 'invalid_input', details: { code: 'workflow_schedule_sharing_conflict', scheduleSharing: 'personal' } });
            const deployerList = await app.inject({ method: 'POST', url: '/v3/automations/query',
                headers: { 'x-test-user-id': deployer.id }, payload: {} });
            expect(deployerList.statusCode, deployerList.body).toBe(200);
            expect(AutomationDefinitionListResponseSchema.parse(deployerList.json()).automations.map(row => row.id))
                .toEqual(expect.arrayContaining([deployerPersonal.set.automationId, deployerUnlinked.set.automationId]));
            expect(AutomationDefinitionListResponseSchema.parse(deployerList.json()).automations).toHaveLength(2);
            async function list(accountId: string) {
                const response = await app.inject({ method: 'POST', url: '/v3/automations/query',
                    headers: { 'x-test-user-id': accountId }, payload: { subject } });
                expect(response.statusCode, response.body).toBe(200);
                return AutomationDefinitionListResponseSchema.parse(response.json());
            }
            expect(await list(f.owner.id)).toMatchObject({ attached: [{ automationId: saved.set.automationId, triggerId, workflowDefinitionId: workflowId }] });
            const visible = await list(member.id);
            expect(visible).toMatchObject({ attached: [{ automationId: saved.set.automationId, triggerId, workflowDefinitionId: null,
                relation: 'direct', enabled: false, environmentScheduleAttachment: true, summary: { kind: 'schedule', schedule } }] });
            expect(visible.attached?.[0]?.workflowAccess).toBeUndefined();
            expect((await list(outsider.id)).attached).toEqual([]);
            const eventRef = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded;
            const deployed = { ...event, eventRef: { ...eventRef }, displayLabel: 'Production', sourceInstanceId: 'deployments:environment',
                sourceConfig: { v: 1, serverId, environmentId: f.environment.environmentId, observingSince: 1 } } as const;
            const privateCheckWorkflowId = crypto.randomUUID();
            expect(await createWorkflow(privateCheckWorkflowId)).toMatchObject({ ok: true });
            const checkWorkflowId = crypto.randomUUID();
            expect(await createWorkflow(checkWorkflowId)).toMatchObject({ ok: true });
            await actions.add({ ...request, workflow: privateCheckWorkflowId, trigger: deployed }, author);
            const check = await actions.add({ ...request, workflow: checkWorkflowId, trigger: deployed,
                deploymentEnvironment: f.reference }, author);
            expect((await list(member.id)).attached?.map(row => row.triggerId).sort()).toEqual([triggerId, check.triggerId].sort());
            expect((await list(member.id)).attached?.find(row => row.triggerId === check.triggerId))
                .toMatchObject({ workflowDefinitionId: null, relation: 'direct', environmentScheduleAttachment: true });
            const status = (rows: Awaited<ReturnType<typeof list>>) => rows.attached?.find(row => row.triggerId === check.triggerId);
            expect(status(await list(f.owner.id))).toHaveProperty('sourceStatus');
            expect(status(await list(member.id))).not.toHaveProperty('sourceStatus');
            expect(status(await list(member.id))).not.toHaveProperty('sourceCatalogStatus');
            const removed = await app.inject({ method: 'DELETE', url: `/v3/automations/${check.set.automationId}/triggers`,
                headers: { 'x-test-user-id': member.id }, payload: { triggerId: check.triggerId, expectedRevision: check.triggerRevision } });
            expect(removed.statusCode, removed.body).toBe(404);
            expect(status(await list(f.owner.id))).toBeDefined();
            const moved = await inTx(tx => setDeploymentEnvironmentControllerInTx(tx, f.owner.id, { serverId,
                environmentId: f.environment.environmentId, expectedRevision: f.environment.revision,
                controllerMachineId: f.replacement.id }));
            expect(moved).toMatchObject({ ok: true });
            const movedSummary = { kind: 'pluginEvent', sourceSetupRequired: 'deploymentControllerChanged' };
            expect(status(await list(member.id))).toMatchObject({ summary: movedSummary, setUpBy: { accountId: f.owner.id } });
            expect(status(await list(member.id))).not.toHaveProperty('sourceStatus');
            const agent = await actionsFor(member.id).list({ subject }, { surface: 'agent', authority: 'account_automation' });
            expect(agent.attached).toEqual(expect.arrayContaining([
                expect.objectContaining({ triggerId: check.triggerId, summary: expect.objectContaining(movedSummary),
                    setUpBy: expect.objectContaining({ accountId: f.owner.id }) }),
            ]));
            expect((await list(outsider.id)).attached).toEqual([]);
        });
    });

    it.each(['plain', 'e2ee'] as const)('reads a %s observation-only health definition without resolving its private Domain subject', async encryptionMode => {
        const owner = await db.account.create({ data: { encryptionMode,
            ...(encryptionMode === 'e2ee' ? createSignedAccountContentBinding() : {}) } });
        const stranger = await db.account.create({ data: { encryptionMode,
            ...(encryptionMode === 'e2ee' ? createSignedAccountContentBinding() : {}) } });
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            metadata: '{}', installationId: crypto.randomUUID() } });
        const observation = await createAutomation({ accountId: owner.id, input: {
            automationId: crypto.randomUUID(), name: 'Saved Domain health', enabled: true, triggers: [], assignments: [],
            observationOnly: { kind: 'observationOnly', templateVersion: 1 },
        } });
        const triggerId = AutomationTriggerIdSchema.parse(crypto.randomUUID());
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(crypto.randomUUID());
        const eventRef = { pluginId: 'happier.machine.services', localId: 'health-status' };
        const sealed = sealAutomationTriggerDefinitionStoredEnvelopeV1({
            ...(encryptionMode === 'plain' ? { mode: 'plain' as const } : { mode: 'e2ee' as const, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                material: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) },
                randomBytes: length => new Uint8Array(length).fill(9) }),
            binding: { v: 1, automationId: observation.id, triggerId, triggerRevision: 0,
                triggerKind: 'pluginEvent', eventRef, sourceSelectorId },
            definition: { v: 1, sourceInstanceId: 'health:saved-domain', displayLabel: null, filter: null,
                maximumObservationAgeMs: null, sourceConfig: { v: 1,
                    subject: { kind: 'environment', environmentId: 'unresolved-environment' },
                    checks: [{ checkId: 'domain-http', kind: { pluginId: eventRef.pluginId, localId: 'http' },
                        binding: { kind: 'domain', domainId: 'unresolved-domain', targetLinkId: 'unresolved-target',
                            condition: 'domain_probe_failed' }, config: {}, periodMs: 60_000,
                        consecutiveFailuresBeforeAlerting: 1 }] } },
        });
        // Seed the persisted transport boundary: public reads cannot open E2EE source content or resolve its Domain.
        await db.automationTrigger.create({ data: { id: triggerId, automationId: observation.id,
            kind: 'pluginEvent', enabled: true, revision: 0, eventPluginId: eventRef.pluginId,
            eventLocalId: eventRef.localId, sourceSelectorId, sourceContractVersion: 1,
            observationTransport: 'checkpointedPull', watcherMachineId: machine.id,
            watcherMachineInstallationId: machine.installationId, watcherPluginId: eventRef.pluginId,
            watcherMaterializationId: 'daemon-selected:happier.machine.services', definitionEnvelope: JSON.stringify(sealed) } });
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            for (const request of [
                { method: 'GET' as const, url: '/v3/automations' },
                { method: 'POST' as const, url: '/v3/automations/query', payload: { details: true } },
            ]) {
                const response = await app.inject({ ...request, headers: { 'x-test-user-id': owner.id } });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json().automations).toEqual(expect.arrayContaining([
                    expect.objectContaining({ id: observation.id, observationOnly: { kind: 'observationOnly', templateVersion: 1 } }),
                ]));
            }
            const detail = await app.inject({ method: 'GET', url: `/v3/automations/${observation.id}`,
                headers: { 'x-test-user-id': owner.id } });
            expect(detail.statusCode, detail.body).toBe(200);
            expect(detail.json()).toMatchObject({ id: observation.id,
                triggers: [{ id: triggerId, triggerDefinitionEnvelope: JSON.stringify(sealed) }] });
            const foreign = await app.inject({ method: 'GET', url: `/v3/automations/${observation.id}`,
                headers: { 'x-test-user-id': stranger.id } });
            expect(foreign.statusCode).toBe(404);
        });
    });

    it.each([true, false])('keeps schedule placement independent of the Environment controller (has controller: %s)', async hasController => {
        const f = await seedSavedChecksEnvironment(serverId, undefined, undefined, !hasController);
        const schedule = { kind: 'schedule', enabled: true,
            schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null } } as const;
        const { enabled: _enabled, ...eventDefinition } = f.create(f.controller.id, 'Current health', true).triggers[0]!.trigger;
        const event = { ...eventDefinition, enabled: false };
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
        const foreignMachine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: foreign.id,
            ...publishedMachine, installationId: crypto.randomUUID() } });
        function createRequest(machineId: string, triggers: readonly unknown[]) {
            const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/workspace/app', prompt: 'Check the deployment' });
            return AutomationDefinitionCreateRequestSchema.parse({ automationId: crypto.randomUUID(),
                name: 'Production schedule', enabled: true, assignments: [{ machineId }],
                executionRecipe: { ...recipe, deploymentEnvironment: f.reference },
                triggers: triggers.map(trigger => ({ triggerId: crypto.randomUUID(), trigger })),
            });
        }
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const create = (payload: ReturnType<typeof createRequest>) => app.inject({ method: 'POST', url: '/v3/automations',
                headers: { 'x-test-user-id': f.owner.id }, payload });
            const collectorSchedule = createRequest(f.alternate.id, [schedule]);
            const serviceSchedule = createRequest(f.replacement.id, [schedule]);
            for (const payload of [collectorSchedule, serviceSchedule]) {
                const response = await create(payload);
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ deploymentEnvironment: f.reference, assignments: payload.assignments });
            }
            const scheduleId = collectorSchedule.triggers[0]!.triggerId;
            const nextRun = () => db.automationTrigger.findUniqueOrThrow({ where: { id: scheduleId }, select: { nextRunAt: true } });
            const cursor = await nextRun();
            expect(cursor.nextRunAt).toBeInstanceOf(Date);

            const outside = createRequest(f.alternate.id, [schedule, event]);
            const invalidMixed = await create(outside);
            expect(invalidMixed.statusCode, invalidMixed.body).toBe(400);
            expect(await db.automation.findUnique({ where: { id: outside.automationId } })).toBeNull();

            const unmanagedMachine = await create(createRequest(foreignMachine.id, [schedule]));
            expect(unmanagedMachine.statusCode, unmanagedMachine.body).toBe(400);
            expect(unmanagedMachine.json().error).toContain('Unknown machine assignments');
            if (!hasController) {
                const standaloneEvent = f.create(f.alternate.id, 'Unplaced check', true);
                const denied = await app.inject({ method: 'POST', url: '/v3/automations',
                    headers: { 'x-test-user-id': f.owner.id }, payload: standaloneEvent });
                expect(denied.statusCode, denied.body).toBe(400);
                expect(denied.json().error).toBe('Automation Environment controller is unavailable');
                expect(await db.automation.findUnique({ where: { id: standaloneEvent.automationId } })).toBeNull();
            }

            const automationId = collectorSchedule.automationId;
            const addedEventId = crypto.randomUUID();
            const headers = { 'x-test-user-id': f.owner.id };
            if (hasController) {
                const onController = createRequest(f.controller.id, [schedule]);
                expect((await create(onController)).statusCode).toBe(200);
                const id = crypto.randomUUID();
                const added = await app.inject({ method: 'POST', url: `/v3/automations/${onController.automationId}/triggers`,
                    headers, payload: { triggerId: id, trigger: event } });
                expect(added.statusCode, added.body).toBe(200);
                expect(added.json().triggers).toEqual(expect.arrayContaining([expect.objectContaining({ id, kind: 'pluginEvent' })]));
            }
            const addEvent = await app.inject({ method: 'POST', url: `/v3/automations/${automationId}/triggers`,
                headers, payload: { triggerId: addedEventId, trigger: event } });
            expect(addEvent.statusCode, addEvent.body).toBe(400);
            expect(await db.automationTrigger.findUnique({ where: { id: addedEventId } })).toBeNull();
            const scheduleRevision = (await getAutomation({ accountId: f.owner.id, automationId }))?.triggers[0]?.revision;
            expect(scheduleRevision).toEqual(expect.any(Number));
            const converted = await app.inject({ method: 'PATCH', url: `/v3/automations/${automationId}/triggers`,
                headers, payload: { triggerId: scheduleId, expectedRevision: scheduleRevision, trigger: eventDefinition } });
            expect(converted.statusCode, converted.body).toBe(400);
            expect(converted.json().error).toBe('Change the Environment controller to move this Automation, or duplicate the Workflow to add the trigger separately');
            expect(await db.automationTrigger.findUnique({ where: { id: scheduleId } }))
                .toMatchObject({ kind: 'schedule', revision: scheduleRevision });

            const emptied = createRequest(f.alternate.id, [schedule]);
            expect((await create(emptied)).statusCode).toBe(200);
            const emptyPath = `/v3/automations/${emptied.automationId}/triggers`;
            const deleted = await app.inject({ method: 'DELETE', url: emptyPath, headers,
                payload: { triggerId: emptied.triggers[0]!.triggerId, expectedRevision: 0 } });
            expect(deleted.statusCode, deleted.body).toBe(200);
            expect(deleted.json().triggers).toEqual([]);
            const afterDeleteEventId = crypto.randomUUID();
            const afterDelete = await app.inject({ method: 'POST', url: emptyPath, headers,
                payload: { triggerId: afterDeleteEventId, trigger: event } });
            expect(afterDelete.statusCode, afterDelete.body).toBe(400);
            expect(afterDelete.json().error).toBe('Change the Environment controller to move this Automation, or duplicate the Workflow to add the trigger separately');
            expect(await db.automationTrigger.findUnique({ where: { id: afterDeleteEventId } })).toBeNull();

            async function reconcile(machineId: string, operation: 'add' | 'remove') {
                const retained = await getAutomation({ accountId: f.owner.id, automationId });
                if (!retained) throw new Error('Expected the authored schedule');
                const savedSchedule = retained.triggers.find(trigger => trigger.id === scheduleId)!;
                const savedEvent = retained.triggers.find(trigger => trigger.id === addedEventId);
                const payload = AutomationDefinitionReconcileRequestSchema.parse({
                    expectedTemplateVersion: retained.templateVersion, name: retained.name,
                    description: retained.description, enabled: retained.enabled, assignments: [{ machineId }],
                    triggers: [{ kind: 'existing', triggerId: scheduleId, expectedRevision: savedSchedule.revision },
                        ...(operation === 'add' ? [{ kind: 'new', triggerId: addedEventId, trigger: event }] : [])],
                    removedTriggers: savedEvent ? [{ triggerId: savedEvent.id, expectedRevision: savedEvent.revision }] : [],
                });
                return app.inject({ method: 'PUT', url: `/v3/automations/${automationId}`, headers, payload });
            }
            const rejectedSave = await reconcile(f.replacement.id, 'add');
            expect(rejectedSave.statusCode, rejectedSave.body).toBe(400);
            expect((await getAutomation({ accountId: f.owner.id, automationId }))?.assignments)
                .toMatchObject([{ machineId: f.alternate.id }]);
            expect(await db.automationTrigger.findUnique({ where: { id: addedEventId } })).toBeNull();
            if (hasController) {
                const attached = await reconcile(f.controller.id, 'add');
                expect(attached.statusCode, attached.body).toBe(200);
                expect(attached.json()).toMatchObject({ assignments: [{ machineId: f.controller.id }],
                    triggers: expect.arrayContaining([expect.objectContaining({ id: addedEventId, kind: 'pluginEvent' })]) });
                const removed = await reconcile(f.alternate.id, 'remove');
                expect(removed.statusCode, removed.body).toBe(200);
                expect(removed.json()).toMatchObject({ assignments: [{ machineId: f.alternate.id }],
                    triggers: [expect.objectContaining({ id: scheduleId, kind: 'schedule' })] });

                const mixed = createRequest(f.controller.id, [schedule, event]);
                const created = await create(mixed);
                expect(created.statusCode, created.body).toBe(200);
                const beforeReassignment = await nextRun();
                const moved = await inTx(tx => setDeploymentEnvironmentControllerInTx(tx, f.owner.id, { serverId,
                    environmentId: f.environment.environmentId, expectedRevision: f.environment.revision,
                    controllerMachineId: f.replacement.id }));
                expect(moved).toMatchObject({ ok: true });
                expect(await nextRun()).toEqual(beforeReassignment);
                expect((await getAutomation({ accountId: f.owner.id, automationId: mixed.automationId }))?.assignments)
                    .toMatchObject([{ machineId: f.replacement.id }]);
            }
            expect((await getAutomation({ accountId: f.owner.id, automationId: collectorSchedule.automationId }))?.assignments)
                .toMatchObject([{ machineId: f.alternate.id }]);
            expect((await getAutomation({ accountId: f.owner.id, automationId: serviceSchedule.automationId }))?.assignments)
                .toMatchObject([{ machineId: f.replacement.id }]);
        });
    });

    it('lets a different Environment manager withdraw one attached trigger without opening its recipe', async () => {
        const [manager, reader, unrelated] = await Promise.all(Array.from({ length: 3 }, () =>
            db.account.create({ data: { encryptionMode: 'plain' } })));
        const [team, otherTeam] = await Promise.all(['Schedule managers', 'Unrelated managers'].map(name => db.team.create({ data: { name } })));
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: manager.id, role: 'admin' },
            { teamId: team.id, accountId: reader.id, role: 'member' },
            { teamId: otherTeam.id, accountId: unrelated.id, role: 'admin' },
        ] });
        const f = await seedSavedChecksEnvironment(serverId, team.id, undefined, false, undefined, true);
        const { reference } = f;
        const managerEnvironment = await inTx(tx => loadDeploymentEnvironmentInTx(tx, manager.id, serverId, reference.environmentId));
        if (!managerEnvironment.ok) throw new Error(managerEnvironment.error);
        expect(projectDeploymentEnvironmentHeader(managerEnvironment.row, serverId, managerEnvironment.admission))
            .toMatchObject({ capabilities: { manage: true } });
        const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/workspace/app',
            prompt: 'Private schedule contents' });
        const automationId = crypto.randomUUID();
        const triggerIds = [crypto.randomUUID(), crypto.randomUUID()];
        // Register the parent's normal V3 recipe and two live triggers before exercising the shared mutation.
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const headers = (id: string) => ({ 'x-test-user-id': id });
            const trigger = (hour: number) => ({ kind: 'schedule', enabled: true,
                schedule: { kind: 'cron', scheduleExpr: `0 ${hour} * * 1`, everyMs: null, timezone: 'UTC' } });
            const save = await app.inject({ method: 'POST', url: '/v3/automations', headers: headers(f.owner.id),
                payload: { automationId, name: 'Schedules', enabled: true, executionRecipe: { ...recipe, deploymentEnvironment: reference },
                    assignments: [{ machineId: f.controller.id }], triggers: triggerIds.map((triggerId, index) => ({ triggerId, trigger: trigger(index + 8) })) } });
            expect(save.statusCode, save.body).toBe(200);
            const [selected, other] = AutomationDefinitionDetailSchema.parse(save.json()).triggers;
            const url = `/v3/automations/${automationId}/triggers`;
            const pause = (actor: string) => app.inject({ method: 'PATCH', url, headers: headers(actor),
                payload: { triggerId: selected!.id, expectedRevision: selected!.revision, enabled: false } });
            for (const actor of [reader, unrelated]) {
                const refused = await pause(actor.id);
                expect(refused.statusCode, refused.body).toBe(404);
                expect(refused.json()).toMatchObject({ error: 'automation_not_found' });
            }
            const paused = await pause(manager.id);
            expect(paused.statusCode, paused.body).toBe(200);
            expect(paused.body).not.toContain('Private schedule contents');
            expect(paused.json()).not.toHaveProperty('executionRecipe');
            const authorView = () => app.inject({ method: 'GET', url: `/v3/automations/${automationId}`, headers: headers(f.owner.id) });
            const pausedTriggers = AutomationDefinitionDetailSchema.parse((await authorView()).json()).triggers;
            const pausedTrigger = pausedTriggers.find(row => row.id === selected!.id)!;
            expect(pausedTrigger.enabled).toBe(false);
            expect(pausedTriggers.find(row => row.id === other!.id)).toMatchObject({ enabled: true, revision: other!.revision });
            const enable = await app.inject({ method: 'PATCH', url, headers: headers(manager.id),
                payload: { triggerId: pausedTrigger.id, expectedRevision: pausedTrigger.revision, enabled: true } });
            expect(enable.statusCode).toBe(404);
            const remove = (actor: string) => app.inject({ method: 'DELETE', url, headers: headers(actor),
                payload: { triggerId: pausedTrigger.id, expectedRevision: pausedTrigger.revision } });
            for (const actor of [reader, unrelated]) expect((await remove(actor.id)).statusCode).toBe(404);
            const removed = await remove(manager.id);
            expect(removed.statusCode, removed.body).toBe(200);
            expect(removed.json()).not.toHaveProperty('executionRecipe');
            expect(AutomationDefinitionDetailSchema.parse((await authorView()).json()).triggers)
                .toEqual([expect.objectContaining({ id: other!.id, enabled: true, revision: other!.revision })]);

            const privateEvent = f.create(f.controller.id, 'Private check configuration', true);
            const [privateTrigger] = privateEvent.triggers;
            const registered = await app.inject({ method: 'POST', url: '/v3/automations', headers: headers(f.owner.id),
                payload: { ...privateEvent, observationOnly: { ...privateEvent.observationOnly, deploymentEnvironment: reference },
                    triggers: [{ ...privateTrigger!, trigger: { ...privateTrigger!.trigger, sourceConfig: {
                        ...privateTrigger!.trigger.sourceConfig, subject: { kind: 'environment', environmentId: reference.environmentId },
                    } } }] } });
            expect(registered.statusCode, registered.body).toBe(200);
            const [event] = AutomationDefinitionDetailSchema.parse(registered.json()).triggers;
            const eventUrl = `/v3/automations/${privateEvent.automationId}/triggers`;
            const eventMutation = (method: 'PATCH' | 'DELETE') => app.inject({ method, url: eventUrl, headers: headers(manager.id),
                payload: { triggerId: event!.id, expectedRevision: event!.revision, ...(method === 'PATCH' ? { enabled: false } : {}) } });
            const eventPause = await eventMutation('PATCH');
            expect(eventPause.statusCode, eventPause.body).toBe(404);
            const eventRemove = await eventMutation('DELETE');
            expect(eventRemove.statusCode, eventRemove.body).toBe(200);
            expect(eventRemove.body).not.toContain('production.example.test');
            expect(eventRemove.json()).not.toHaveProperty('observationOnly');
        });
    });

    it('refuses generic moves and provenance removal, but changes only linked definitions through controller.set', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: crypto.randomUUID(), name: 'Environment controller jobs', audience: [],
        }));
        if (!source.ok) throw new Error(source.error);
        const [first, next] = await Promise.all([0, 1].map(() => db.machine.create({ data: { id: crypto.randomUUID(),
            accountId: owner.id, ...publishedMachine, installationId: crypto.randomUUID(), active: false } })));
        const artifact = await createArtifact({ actorUserId: owner.id, artifactId: crypto.randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Controller' })),
            body: environmentArtifactBody,
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!artifact.ok) throw new Error(artifact.error);
        const environment = await inTx(tx => createDeploymentEnvironmentInTx(tx, owner.id, {
            serverId, projectSourceId: source.source.id, requestKey: crypto.randomUUID(), protection: 'nonProduction',
            purpose: 'standard', deployerMode: 'managers', controllerMachineId: first.id,
            contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
        }));
        if (!environment.ok) throw new Error(environment.error);
        const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/workspace/app', prompt: 'Deploy' });
        const observation = await createAutomation({ accountId: owner.id, input: {
            automationId: crypto.randomUUID(), name: 'Production source', enabled: false, triggers: [], assignments: [],
            observationOnly: { kind: 'observationOnly', templateVersion: 1, deploymentEnvironment: {
                serverId, projectSourceId: source.source.id, environmentId: environment.environmentId,
            } },
        } });
        expect(observation).toMatchObject({ deploymentEnvironmentId: environment.environmentId, assignments: [] });
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            for (const request of [
                { method: 'GET' as const, url: '/v3/automations' },
                { method: 'POST' as const, url: '/v3/automations/query', payload: { details: true } },
            ]) {
                const listed = await app.inject({ ...request, headers: { 'x-test-user-id': owner.id } });
                expect(listed.statusCode, listed.body).toBe(200);
                expect(listed.json().automations).toEqual(expect.arrayContaining([
                    expect.objectContaining({ id: observation.id, observationOnly: expect.objectContaining({ kind: 'observationOnly' }) }),
                ]));
            }
        });
        const createInput = AutomationDefinitionCreateRequestSchema.parse({ automationId: crypto.randomUUID(),
            name: 'Environment deployment', enabled: true, triggers: [], assignments: [{ machineId: first.id }],
            executionRecipe: { ...recipe, deploymentEnvironment: { serverId, projectSourceId: source.source.id,
                environmentId: environment.environmentId } } });
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v3/automations',
                headers: { 'x-test-user-id': owner.id }, payload: createInput });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ id: createInput.automationId,
                deploymentEnvironment: { serverId, projectSourceId: source.source.id, environmentId: environment.environmentId } });
        });
        const linked = await getAutomation({ accountId: owner.id, automationId: createInput.automationId });
        if (!linked) throw new Error('Expected the HTTP-created Environment Automation');
        const ordinary = await createAutomation({ accountId: owner.id, input: AutomationDefinitionCreateRequestSchema.parse({
            automationId: crypto.randomUUID(), name: 'Independent job', enabled: true, triggers: [],
            assignments: [{ machineId: first.id }], executionRecipe: recipe,
        }) });
        const before = await getAutomation({ accountId: owner.id, automationId: linked.id });
        expect(before?.assignments.map(row => row.machineId)).toEqual([first.id]);
        const running = await runAutomationNow({ accountId: owner.id, automationId: linked.id,
            });
        if (!running) throw new Error('Expected admitted Workflow Run');
        const frozen = await db.automationRun.findUniqueOrThrow({ where: { id: running.id } });
        const frozenAssignments = await db.automationRunAssignment.findMany({ where: { runId: running.id } });
        await expect(updateAutomation({ accountId: owner.id, automationId: linked.id,
            input: { assignments: [{ machineId: next.id }] } })).rejects.toBeInstanceOf(AutomationValidationError);
        const reconcile = AutomationDefinitionReconcileRequestSchema.parse({ expectedTemplateVersion: linked.templateVersion,
            name: linked.name, description: null, enabled: true, triggers: [], removedTriggers: [],
            assignments: [{ machineId: next.id }],
        });
        await expect(reconcileAutomationDefinition({ accountId: owner.id, automationId: linked.id, input: reconcile }))
            .rejects.toBeInstanceOf(AutomationValidationError);
        await expect(updateAutomation({ accountId: owner.id, automationId: linked.id, input: {
            observationOnly: { kind: 'observationOnly', templateVersion: linked.templateVersion + 1 },
            assignments: [], enabled: false,
        } })).rejects.toBeInstanceOf(AutomationValidationError);
        await expect(updateAutomation({ accountId: owner.id, automationId: linked.id, input: {
            executionRecipe: { ...recipe, templateVersion: linked.templateVersion + 1,
                deploymentEnvironment: { serverId, projectSourceId: source.source.id, environmentId: crypto.randomUUID() } },
        } })).rejects.toBeInstanceOf(AutomationValidationError);
        const edited = await updateAutomation({ accountId: owner.id, automationId: linked.id, input: {
            executionRecipe: { ...recipe, templateVersion: linked.templateVersion + 1 },
        } });
        expect(edited?.deploymentEnvironmentId).toBe(environment.environmentId);
        const moved = await inTx(tx => setDeploymentEnvironmentControllerInTx(tx, owner.id, { serverId,
            environmentId: environment.environmentId, expectedRevision: environment.revision, controllerMachineId: next.id }));
        expect(moved).toEqual({ ok: true, environmentId: environment.environmentId, revision: environment.revision + 1 });
        expect((await getAutomation({ accountId: owner.id, automationId: linked.id }))?.assignments.map(row => row.machineId)).toEqual([next.id]);
        expect(await getAutomation({ accountId: owner.id, automationId: observation.id }))
            .toMatchObject({ deploymentEnvironmentId: environment.environmentId, assignments: [] });
        expect((await getAutomation({ accountId: owner.id, automationId: ordinary.id }))?.assignments.map(row => row.machineId)).toEqual([first.id]);
        let writes = 0;
        const stop = observeSqliteRequests({ before: request => {
            if (['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'].includes(request.action)) writes++;
        } });
        try {
            expect(await inTx(tx => setDeploymentEnvironmentControllerInTx(tx, owner.id, { serverId,
                environmentId: environment.environmentId, expectedRevision: environment.revision + 1, controllerMachineId: next.id })))
                .toEqual(moved);
            expect(writes, 'equal controller input must not republish linked Automation assignments').toBe(0);
        } finally { stop(); }
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: running.id } })).toEqual(frozen);
        expect(await db.automationRunAssignment.findMany({ where: { runId: running.id } })).toEqual(frozenAssignments);
        const nextRun = await runAutomationNow({ accountId: owner.id, automationId: linked.id,
            });
        if (!nextRun) throw new Error('Expected future Workflow Run');
        expect((await db.automationRunAssignment.findMany({ where: { runId: nextRun.id } })).map(row => row.machineId)).toEqual([next.id]);
        expect((await updateAutomation({ accountId: owner.id, automationId: ordinary.id,
            input: { assignments: [{ machineId: next.id }] } }))?.assignments.map(row => row.machineId)).toEqual([next.id]);
    });

    it.each([
        'view-only displaced controller',
        'revoked displaced controller',
        'view-only new controller',
        'displaced controller retained as builder',
    ] as const)('authorizes only resulting controller placement: %s', async scenario => {
        const creator = await db.account.create({ data: { encryptionMode: 'plain' } });
        const manager = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Controller replacement' } });
        await db.teamMembership.createMany({ data: [creator, manager].map(account => ({ accountId: account.id,
            teamId: team.id, role: 'owner' as const })) });
        const source = await inTx(tx => createProjectSourceInTx(tx, creator.id, { serverId,
            requestKey: crypto.randomUUID(), name: 'Controller replacement', audience: [], owner: { kind: 'team', teamId: team.id } }));
        if (!source.ok) throw new Error(source.error);
        const [previous, next] = await Promise.all([0, 1].map(() => db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: creator.id, ...publishedMachine, installationId: crypto.randomUUID(), active: false,
        } })));
        if (!previous || !next) throw new Error('Expected controller placement Machines');
        await db.machineGrant.createMany({ data: [
            { principalKind: 'team', machineId: previous.id, teamId: team.id, createdByAccountId: creator.id,
                accessLevel: scenario === 'view-only new controller' ? 'admin' : 'view' },
            { principalKind: 'team', machineId: next.id, teamId: team.id, createdByAccountId: creator.id,
                accessLevel: scenario === 'view-only new controller' ? 'view' : 'admin' },
        ] });
        const artifact = await createArtifact({ actorUserId: creator.id, artifactId: crypto.randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Controller replacement' })),
            body: environmentArtifactBody, dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!artifact.ok) throw new Error(artifact.error);
        await db.artifactGrant.create({ data: { principalKind: 'team' as const, artifactId: artifact.artifact.id, teamId: team.id,
            accessLevel: 'admin', createdByAccountId: creator.id } });
        const environment = await inTx(tx => createDeploymentEnvironmentInTx(tx, creator.id, { serverId,
            projectSourceId: source.source.id, requestKey: crypto.randomUUID(), protection: 'production', purpose: 'standard',
            deployerMode: 'managers', controllerMachineId: previous.id,
            ...(scenario === 'displaced controller retained as builder' ? { buildMachineId: previous.id } : {}),
            contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 }));
        if (!environment.ok) throw new Error(environment.error);
        const authentication = { authenticationAuthority: 'present_user' as const };
        const automation = await createAutomation({ accountId: creator.id, authentication,
            input: AutomationDefinitionCreateRequestSchema.parse({ automationId: crypto.randomUUID(), name: 'Controller replacement',
                enabled: true, triggers: [], assignments: [{ machineId: previous.id }],
                executionRecipe: { ...createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/workspace/app', prompt: 'Deploy' }),
                    deploymentEnvironment: { serverId, projectSourceId: source.source.id, environmentId: environment.environmentId } } }) });
        const revoked = scenario === 'revoked displaced controller';
        if (revoked) {
            await inTx(tx => removeAutomationMachineAssignmentsTx({ tx, accountId: creator.id, machineId: previous.id,
                markMachineUnavailableTx: async client => { await client.machine.update({ where: { id: previous.id }, data: { revokedAt: new Date() } }); } }));
            expect(await getAutomation({ accountId: creator.id, automationId: automation.id })).toMatchObject({ enabled: false });
        }
        await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: creator.id } });
        const moved = await inTx(tx => setDeploymentEnvironmentControllerInTx(tx, manager.id, { serverId,
            environmentId: environment.environmentId, expectedRevision: environment.revision, controllerMachineId: next.id }, authentication));
        const denied = scenario === 'view-only new controller' || scenario === 'displaced controller retained as builder';
        expect(moved).toMatchObject(denied ? { ok: false, error: 'deployment_access_denied' }
            : { ok: true, revision: environment.revision + 1 });
        expect(await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environment.environmentId } })).toMatchObject({
            controllerMachineId: denied ? previous.id : next.id, revision: environment.revision + (denied ? 0 : 1),
        });
        const retained = await getAutomation({ accountId: creator.id, automationId: automation.id });
        expect(retained).toMatchObject({ accountId: creator.id, enabled: !revoked });
        expect(retained?.assignments.map(assignment => assignment.machineId)).toEqual([denied ? previous.id : next.id]);
    });

    it('uses current Source manager authority without changing the Automation Account when its creator leaves', async () => {
        const creator = await db.account.create({ data: { encryptionMode: 'plain' } });
        const manager = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Environment jobs' } });
        await db.teamMembership.createMany({ data: [creator, manager].map(account => ({ accountId: account.id,
            teamId: team.id, role: 'owner' as const })) });
        const source = await inTx(tx => createProjectSourceInTx(tx, creator.id, { serverId,
            requestKey: crypto.randomUUID(), name: 'Team deployment jobs', audience: [], owner: { kind: 'team', teamId: team.id } }));
        if (!source.ok) throw new Error(source.error);
        const [first, next] = await Promise.all([creator, manager].map(account => db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: account.id, ...publishedMachine, installationId: crypto.randomUUID(), active: false,
        } })));
        await db.machineGrant.createMany({ data: [first, next].map(machine => ({ principalKind: 'team', machineId: machine.id,
            teamId: team.id, accessLevel: 'view' as const, createdByAccountId: machine.accountId })) });
        const artifact = await createArtifact({ actorUserId: creator.id, artifactId: crypto.randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Team controller' })),
            body: environmentArtifactBody,
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!artifact.ok) throw new Error(artifact.error);
        await db.artifactGrant.create({ data: { principalKind: 'team' as const, artifactId: artifact.artifact.id, teamId: team.id,
            accessLevel: 'admin', createdByAccountId: creator.id } });
        const environment = await inTx(tx => createDeploymentEnvironmentInTx(tx, creator.id, { serverId,
            projectSourceId: source.source.id, requestKey: crypto.randomUUID(), protection: 'production', purpose: 'standard',
            deployerMode: 'managers', controllerMachineId: first.id, contentArtifactId: artifact.artifact.id,
            contentHeaderVersion: 1, contentBodyVersion: 1 }));
        if (!environment.ok) throw new Error(environment.error);
        const input = AutomationDefinitionCreateRequestSchema.parse({ automationId: crypto.randomUUID(), name: 'Team deployment',
            enabled: true, triggers: [], assignments: [{ machineId: first.id }],
            executionRecipe: { ...createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/workspace/app', prompt: 'Deploy' }),
                deploymentEnvironment: { serverId, projectSourceId: source.source.id, environmentId: environment.environmentId } } });
        const authentication = { authenticationAuthority: 'present_user' as const };
        const automation = await createAutomation({ accountId: creator.id, authentication, input });
        // An Agent or a plugin that says so may run a deployment now just like the person.
        for (const authenticationAuthority of ['present_user', 'account_automation'] as const) {
            const run = await runAutomationNow({ accountId: creator.id, automationId: automation.id, authentication: { authenticationAuthority } });
            expect(run, authenticationAuthority).toMatchObject({ state: 'queued', automationId: automation.id });
            await db.automationRun.update({ where: { id: run!.id }, data: { state: 'cancelled', finishedAt: new Date() } });
        }
        await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: creator.id } });
        await expect(createAutomation({ accountId: creator.id, authentication, input })).rejects.toBeInstanceOf(AutomationValidationError);
        await expect(updateAutomation({ accountId: creator.id, authentication, automationId: automation.id,
            input: { name: 'Creator cannot keep authoring' } })).rejects.toBeInstanceOf(AutomationValidationError);
        await expect(runAutomationNow({ accountId: creator.id, automationId: automation.id,
            })).rejects.toBeInstanceOf(AutomationValidationError);
        await expect(createAutomationTrigger({ accountId: creator.id, authentication, automationId: automation.id,
            triggerId: crypto.randomUUID(), trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } } }))
            .rejects.toBeInstanceOf(AutomationValidationError);
        const moved = await inTx(tx => setDeploymentEnvironmentControllerInTx(tx, manager.id, { serverId,
            environmentId: environment.environmentId, expectedRevision: environment.revision, controllerMachineId: next.id }, authentication));
        expect(moved).toMatchObject({ ok: true, revision: environment.revision + 1 });
        const retained = await getAutomation({ accountId: creator.id, automationId: automation.id });
        expect(retained).toMatchObject({ accountId: creator.id, deploymentEnvironmentId: environment.environmentId });
        expect(retained?.assignments.map(assignment => assignment.machineId)).toEqual([next.id]);
        await inTx(tx => removeAutomationMachineAssignmentsTx({ tx, accountId: manager.id, machineId: next.id,
            markMachineUnavailableTx: async client => { await client.machine.update({ where: { id: next.id }, data: { revokedAt: new Date() } }); } }));
        const paused = await getAutomation({ accountId: creator.id, automationId: automation.id });
        expect(paused).toMatchObject({ accountId: creator.id, enabled: false });
        expect(paused?.assignments.map(assignment => assignment.machineId)).toEqual([next.id]);
        const replacement = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: manager.id,
            ...publishedMachine, installationId: crypto.randomUUID(), active: false } });
        await db.machineGrant.create({ data: { principalKind: 'team', machineId: replacement.id, teamId: team.id,
            accessLevel: 'view', createdByAccountId: manager.id } });
        expect(await inTx(tx => setDeploymentEnvironmentControllerInTx(tx, manager.id, { serverId,
            environmentId: environment.environmentId, expectedRevision: environment.revision + 1,
            controllerMachineId: replacement.id }, authentication))).toMatchObject({ ok: true, revision: environment.revision + 2 });
        const repaired = await getAutomation({ accountId: creator.id, automationId: automation.id });
        expect(repaired?.enabled, 'choosing a valid controller must not silently re-enable a paused job').toBe(false);
        expect(repaired?.assignments.map(assignment => assignment.machineId)).toEqual([replacement.id]);
        await expect(deleteAutomation({ accountId: creator.id, authentication, automationId: automation.id }))
            .resolves.toMatchObject({ removedRevision: expect.any(Number) });
        await expect(getAutomation({ accountId: creator.id, automationId: automation.id })).resolves.toBeNull();
    });
});
