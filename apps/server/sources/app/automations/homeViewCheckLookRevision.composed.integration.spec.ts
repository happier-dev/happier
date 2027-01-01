import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';

import { AutomationTriggerIdSchema, deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol';
import { AutomationDefinitionCreateRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import { buildHomeViewCheckReachedOccurrenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { WorkflowRunListRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { listWorkflowRuns } from '@/app/workflows/workflowRunService';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';

import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { createMachineFixture } from '../../../../ui/sources/dev/testkit/fixtures/machineFixtures';
import { answerExternalActionAccountForHome } from '../../../../ui/sources/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createPromptLibraryCatalogBoundary } from '../../../../ui/sources/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness,
    installBundledProviderDeclarationsRpcBoundary, installProviderSettingsRpcBoundary } from '../../../../ui/sources/dev/testkit/harness/providerSettingsHarness';

import { settleCloudAutomationRun } from './automationCloudClaimService';
import { createAutomation, reconcileAutomationDefinition } from './automationCrudService';

vi.mock('expo-router', async () => (await import('../../../../ui/sources/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('expo-updates', async () => (await import('../../../../ui/sources/dev/testkit/mocks/expoUpdates')).createExpoUpdatesMock());
vi.mock('react-native-unistyles', async () => (await import('../../../../ui/sources/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@shopify/react-native-skia', async () => (await import('../../../../ui/sources/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());

it.each(['Look', 'experiment', 'new experiment', 'chosen Workflow'] as const)('keeps another trigger and admits exactly one %s Run after saving a newer View revision or explicitly starting a refused crossing', async kind => {
    const sqlite = await createLightSqliteHarness({ tempDirPrefix: 'happier-look-view-revision-', initAuth: false, initEncrypt: true,
        env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    const appAccount = createProviderSettingsAccountHarness();
    if (kind === 'experiment' || kind === 'new experiment') {
        const daemon = createProviderSettingsHarness({ machines: [] });
        installBundledProviderDeclarationsRpcBoundary(daemon);
        installProviderSettingsRpcBoundary(daemon);
    }
    try {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { serverId } = await appAccount.restore({ accountId, currentAccount: true, serverIdentityId: 'srv_look_revision' });
        await appAccount.home.setActionPolicy(serverId, ['artifact.get', 'workflow.trigger.add', 'workflow.trigger.list', 'workflow.trigger.remove', 'workflow.trigger.update',
            'workflow.definition.create', 'workflow.definition.get', 'workflow.definition.update', 'workflow.definition.delete'], 'ui', 'allowed');
        if (kind === 'experiment' || kind === 'new experiment') {
            const roles = createPromptLibraryCatalogBoundary();
            for (const route of ['/v2/account/settings', '/v1/account/entity-rows/prompt-library', '/v1/account/entity-rows/prompt-library/role-overrides']) {
                appAccount.home.answer(serverId, 'GET ' + route, { select: async (_body, request) => {
                    const response = await roles.handle(route, request.init);
                    return { status: response!.status, body: await response!.json() };
                } });
            }
        }
        const { captureActiveServerAccountScopeLifetime } = await import('../../../../ui/sources/sync/domains/scope/activeServerAccountScope');
        const accountLifetime = captureActiveServerAccountScopeLifetime()!;
        const { findHomeCheckLookSet, saveHomeCheckLook } = await import('../../../../ui/sources/components/workflows/checks/homeCheckLook');
        const { createCheckLookStep } = await import('../../../../ui/sources/components/workflows/checks/useCheckEdit');
        const { BUNDLED_CANONICAL_AGENT_DECLARATIONS } = await import('../../../../ui/sources/agents/registry/generatedBundledPluginEntries');
        const { createWorkflowDefinition, getWorkflowDefinition } = await import('../../../../ui/sources/sync/domains/workflows/workflowDefinitionActions');
        const { addWorkflowTrigger, listWorkflowTriggerSets } = await import('../../../../ui/sources/sync/domains/workflows/workflowTriggerActions');

        const machineId = randomUUID();
        const boundary = await answerExternalActionAccountForHome(appAccount.home, serverId, { actionId: 'action.invoke', machineId, tokenEpoch: 0,
            execute: () => { throw new Error('Saving a check must not start its Agent'); } });
        const metadata = { host: 'worker', platform: 'linux', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' };
        await db.machine.create({ data: { id: machineId, accountId, active: true, metadata: encodePlainMachineStoredContent(metadata),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        await appAccount.publishMachines(serverId, [createMachineFixture({ id: machineId, activeAt: Date.now(), accessClass: 'full', access: boundary.machine.access,
            installationId: boundary.machine.installationId, installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey })]);
        if (kind === 'experiment' || kind === 'new experiment') {
            const { ACP_CATALOG_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/acp/catalog/catalogRowsV1');
            const { refreshAcpCatalog } = await import('../../../../ui/sources/sync/engine/settings/acpCatalogEngine');
            appAccount.home.answer(serverId, `GET ${ACP_CATALOG_ROWS_ROUTE_V1}`, { body: { status: 'absent' } });
            const { machineAgentInventoryStore } = await import('../../../../ui/sources/agents/machineAgents/machineAgentInventoryStore');
            const { MachineAgentInventoryItemSchema } = await import('@happier-dev/protocol/capabilities/machineAgentInventory');
            const { serverAccountScopedResourceKey } = await import('../../../../ui/sources/sync/domains/scope/serverAccountScope');
            machineAgentInventoryStore.publish(serverAccountScopedResourceKey(accountLifetime.scope, 'machine-agents', machineId), {
                status: 'ready', lastCheckedAt: Date.now(),
                items: [MachineAgentInventoryItemSchema.parse({ agentId: 'claude', title: 'Claude', installed: true, version: '1', latestVersion: null,
                    update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'login_terminal' }, platform: { supported: true },
                    install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] })],
            });
            await refreshAcpCatalog(accountLifetime.scope);
        }
        const view = await db.dataView.create({ data: {
            accountId, viewArtifactId: randomUUID(), sourceKind: 'broker_delivery', sourceRef: {}, revision: 1,
            hostedSourceCiphertext: Buffer.alloc(0), rowLimit: 1000, outputBytesLimit: 65536,
        } });
        await db.artifact.create({ data: { id: view.viewArtifactId, accountId, header: Buffer.alloc(0),
            body: Buffer.alloc(0), dataEncryptionKey: Buffer.alloc(0), headerVersion: 1, bodyVersion: 3 } });
        const automationId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const check = { automationId, triggerId };
        const authentication = { authenticationAuthority: 'present_user' } as const;
        const schedule = { kind: 'interval', scheduleExpr: null, everyMs: 900_000, timezone: null } as const;
        const brokerDelivery = { brokerId: 'schedule-broker',
            permission: { permissionId: randomUUID(), permissionDigest: encodeBase64(new Uint8Array(32).fill(17), 'base64url') },
            input: { sealedOperand: { keyId: 'broker-key', ciphertext: 'YQ' } } };
        const brokerDeliveryReview = JSON.stringify({ t: 'plain', v: {
            ...check, artifactId: view.viewArtifactId, permission: brokerDelivery.permission, readingGrants: {},
        } });
        const observationOnly = { kind: 'observationOnly', templateVersion: 1, brokerDelivery, brokerDeliveryReview } as const;
        await createAutomation({ accountId, authentication, input: AutomationDefinitionCreateRequestSchema.parse({
            automationId, name: 'Audience', enabled: true, cloudDataView: { dataViewId: view.id, revision: 1 }, assignments: [],
            observationOnly, triggers: [{ triggerId, trigger: { kind: 'schedule', enabled: true, schedule } }],
        }) });

        await withAuthenticatedTestApp(app => registerAutomationV3Routes(app), async app => {
            // The App's Automation HTTP goes to the real Home. The testkit serves other App HTTP and native dependencies.
            const path = '/v3/automations';
            const answer = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', route: string) => appAccount.home.answer(serverId, method + ' ' + route, {
                select: async (payload, request) => {
                    const { pathname, search } = new URL(request.url);
                    const headers = { ...Object.fromEntries(new Headers(request.init?.headers)), 'x-test-user-id': accountId };
                    const response = await app.inject({ method, url: pathname + search, headers,
                        ...(method === 'POST' || method === 'PUT' ? { payload: JSON.stringify(payload) } : {}) });
                    if (method === 'POST' && pathname === path) {
                        expect(response.statusCode, response.body).toBeLessThan(300);
                        const companions = await db.automation.findMany({ where: { accountId, workflowDefinitionId: { not: null } }, select: { id: true } });
                        for (const { id } of companions) for (const verb of ['GET', 'PUT', 'DELETE'] as const) answer(verb, path + '/' + id);
                    }
                    return { status: response.statusCode, body: response.json() };
                },
            });
            answer('POST', path);
            answer('POST', path + '/query');
            answer('GET', path);
            const source = (bodyVersion: number) => ({ granularity: bodyVersion === 3 ? 'hour' as const : 'day' as const,
                viewRef: { artifactId: view.viewArtifactId, revision: { headerVersion: 1, bodyVersion } } });
            const step = { ...createCheckLookStep('Audience', true),
                execution: { permissionMode: 'read-only' as const, agentTarget: { kind: 'agent' as const, identity: BUNDLED_CANONICAL_AGENT_DECLARATIONS.claude!.identity } } };
            const list = () => listWorkflowTriggerSets({ scope: 'account_all' }, { accountLifetime });
            const experiment = {
                project: { machineId, directory: '/home/test/work' },
                roles: ['builder', 'second_opinion'].map(roleId => ({ roleId,
                    engine: { agentTargetKey: buildBackendTargetKeyV2(step.execution.agentTarget) } })),
                inputs: { objective: 'Grow the audience', measurement: './measure-audience',
                    conditions: [{ kind: 'measure', id: 'visits', name: 'Visits', measure: 'visits', subject: 'audience',
                        unit: 'visits', comparator: 'gt', target: '100', precision: 0, mustStay: false, proof: 'self' }],
                    mode: 'keep_trying', maxTries: 3, maxElapsedMs: 60_000 },
            };
            const improve = kind === 'experiment' ? experiment : undefined;
            const edit = { name: 'Audience', machineId, step: improve ? null : step, improve };
            await saveHomeCheckLook(check, { ...edit, stored: null, source: source(1) }, accountLifetime);
            const set = findHomeCheckLookSet(await list(), check);
            if (set?.target?.kind !== 'workflow') throw new Error('Expected the saved companion Workflow');
            const saved = await getWorkflowDefinition({ definitionId: set.target.ref, accountLifetime });
            const oldTrigger = set.triggers.find(item => item.kind === 'pluginEvent');
            const second = await addWorkflowTrigger({ workflow: saved.definitionId, project: set.project ?? undefined,
                executionTarget: { kind: 'session' }, trigger: { kind: 'schedule', enabled: true, schedule } }, { accountLifetime });
            expect(second.set.automationId).toBe(set.automationId);
            expect(second.triggerId).toBeDefined();
            const stored = { saved, set: second.set, step: edit.step, machineId, improve };

            const chosen = kind === 'chosen Workflow' ? await createWorkflowDefinition({ accountLifetime,
                metadata: { title: 'What I do about the audience' },
                definition: { version: 1, inputs: [], defaults: {}, blocks: [step] } }) : undefined;
            const ownWorkflow = chosen ? { workflowRef: chosen.definitionId, inputs: {}, crossingInputs: {} } : undefined;
            await db.dataView.update({ where: { id: view.id }, data: { revision: 2 } });
            const trigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
            await reconcileAutomationDefinition({ accountId, authentication, automationId, input: {
                expectedTemplateVersion: 1, name: 'Audience', description: null, enabled: true,
                cloudDataView: { dataViewId: view.id, revision: 2 }, assignments: [], removedTriggers: [],
                observationOnly: { ...observationOnly, templateVersion: 2 },
                triggers: [{ kind: 'existing', triggerId, expectedRevision: trigger.revision, enabled: true,
                    trigger: { kind: 'schedule', schedule, advanceRevision: true } }],
            } });
            const revisedExperiment = kind === 'experiment' || kind === 'new experiment' ? {
                ...experiment, project: { machineId, directory: '/home/test/revised' },
                inputs: { ...experiment.inputs, objective: 'Retain the audience', measurement: './measure-retention' },
            } : undefined;
            await saveHomeCheckLook(check, { ...edit, stored, source: source(2),
                ...(revisedExperiment ? { step: null, improve: revisedExperiment } : {}),
                ...(ownWorkflow ? { step: null, ownWorkflow,
                    homeThreshold: { direction: 'below' as const, threshold: 10 } } : {}) }, accountLifetime);
            if (revisedExperiment) {
                expect(findHomeCheckLookSet(await list(), check)).toMatchObject({
                    project: revisedExperiment.project,
                    context: { inputs: { objective: revisedExperiment.inputs.objective } },
                });
            }
            const currentTrigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
            const scheduledAt = new Date(Date.now() - 10_000);
            const occurredAt = scheduledAt.getTime() - 1000;
            const workerId = randomUUID();
            const { id } = await db.automationRun.create({ data: {
                accountId, linkedAccountId: accountId, automationId, cloudJobKind: 'data_view_run',
                cloudDataViewId: view.id, cloudDataViewRevision: 2, triggerId, causeTriggerRevision: currentTrigger.revision,
                causeKind: 'trigger', causeTriggerKind: 'schedule', causeOccurredAt: scheduledAt, causeScheduledFor: scheduledAt, scheduledAt, dueAt: scheduledAt,
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: scheduledAt.getTime() } }),
                state: 'running', startedAt: scheduledAt, claimedByWorkerId: workerId, attempt: 1, leaseExpiresAt: new Date(Date.now() + 60_000),
            } });
            const retained = (at: number, value: number, limit: number) => {
                const from = at - 86_400_000;
                return { at, evidence: { t: 'plain' as const, v: {
                    period: { from, to: at }, value, limit, chart: { points: [{ periodStart: from, periodEnd: at, value }], pointIndex: 0 },
                } } };
            };
            expect(await settleCloudAutomationRun({ runId: id, workerId, attempt: 1, investigation: retained(occurredAt, 4, 5),
                outcome: { kind: 'succeeded', alertObservation: { conditionFingerprint: 'alert-condition',
                    signal: 'active', lastDeliveredAt: null, lastObservedPeriodTo: occurredAt } },
            })).toBe(true);
            const runs = await db.automationRun.findMany({ where: { accountId, causeTriggerKind: 'pluginEvent' } });
            expect(runs).toEqual([expect.objectContaining({ state: 'queued' })]);
            if (kind === 'Look') {
                const first = runs[0]!;
                await db.automationRun.update({ where: { id: first.id }, data: { state: 'running', startedAt: scheduledAt } });
                await db.automationAssignment.updateMany({ where: { automationId: first.automationId }, data: { enabled: false } });
                const nextAt = occurredAt + 86_400_000;
                const secondScheduledAt = new Date(scheduledAt.getTime() + 86_400_000);
                const { id: secondRun } = await db.automationRun.create({ data: {
                    accountId, linkedAccountId: accountId, automationId, cloudJobKind: 'data_view_run',
                    cloudDataViewId: view.id, cloudDataViewRevision: 2, triggerId, causeTriggerRevision: currentTrigger.revision,
                    causeKind: 'trigger', causeTriggerKind: 'schedule', causeOccurredAt: secondScheduledAt,
                    causeScheduledFor: secondScheduledAt, scheduledAt: secondScheduledAt, dueAt: secondScheduledAt,
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: secondScheduledAt.getTime() } }),
                    state: 'running', startedAt: secondScheduledAt, claimedByWorkerId: workerId, attempt: 1, leaseExpiresAt: new Date(Date.now() + 60_000),
                } });
                expect(await settleCloudAutomationRun({ runId: secondRun, workerId, attempt: 1, investigation: retained(nextAt, 4, 4.5),
                    outcome: { kind: 'succeeded', alertObservation: { conditionFingerprint: 'alert-condition',
                        signal: 'active', lastDeliveredAt: null, lastObservedPeriodTo: nextAt } },
                })).toBe(true);
                await expect(db.automationRun.findMany({ where: { automationId: first.automationId, causeTriggerKind: 'pluginEvent' },
                    select: { id: true, state: true } })).resolves.toEqual([{ id: first.id, state: 'running' }]);
                const companionTrigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: first.triggerId! } });
                const companionTriggerId = AutomationTriggerIdSchema.parse(companionTrigger.id);
                const keyAt = (at: number) => buildHomeViewCheckReachedOccurrenceV1({ at, source: {
                        ...check, viewId: view.viewArtifactId, viewRevision: 2,
                    }, triggerId: companionTriggerId, sourceSelectorId: companionTrigger.sourceSelectorId! }).occurrenceKey;
                const readCrossing = async (at: number) => {
                    const occurrenceKey = keyAt(at);
                    const input = WorkflowRunListRequestV1Schema.parse({ limit: 1, automationId: first.automationId,
                        triggerId: companionTriggerId, occurrenceKey, includeTriggerDispositions: true });
                    return listWorkflowRuns({ accountId, authentication, automationId: input.automationId,
                        triggerId: input.triggerId, occurrenceKey: input.occurrenceKey, includeTriggerDispositions: input.includeTriggerDispositions,
                        limit: input.limit, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES });
                };
                await expect(readCrossing(nextAt)).resolves.toMatchObject({ runs: [],
                    triggerDispositions: [{ disposition: 'source_unavailable', reasonCode: 'noEnabledAssignment' }] });
                await expect(readCrossing(occurredAt)).resolves.toMatchObject({ runs: [expect.objectContaining({ id: first.id, state: 'running' })],
                    triggerDispositions: [] });
                const startResponse = (at: number, as = accountId) => app.inject({
                    method: 'POST', url: `/v3/automations/${first.automationId}/triggers/${companionTriggerId}/start-check-response`,
                    headers: { 'x-test-user-id': as },
                    payload: { at, occurrenceKey: keyAt(at) },
                });
                const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
                expect((await startResponse(occurredAt, stranger.id)).statusCode).toBe(404);
                await db.automationRun.update({ where: { id: first.id }, data: { state: 'succeeded' } });
                await db.automationAssignment.updateMany({ where: { automationId: first.automationId }, data: { enabled: true } });
                await expect(readCrossing(nextAt)).resolves.toMatchObject({ runs: [] });
                expect((await startResponse(nextAt + 1)).statusCode).toBe(404);
                expect((await startResponse(nextAt, stranger.id)).statusCode).toBe(404);
                await db.dataView.update({ where: { id: view.id }, data: { revision: 3 } });
                await reconcileAutomationDefinition({ accountId, authentication, automationId, input: {
                    expectedTemplateVersion: 2, name: 'Audience', description: null, enabled: true,
                    cloudDataView: { dataViewId: view.id, revision: 3 }, assignments: [], removedTriggers: [],
                    observationOnly: { ...observationOnly, templateVersion: 3 },
                    triggers: [{ kind: 'existing', triggerId, expectedRevision: currentTrigger.revision, enabled: true,
                        trigger: { kind: 'schedule', schedule, advanceRevision: true } }],
                } });
                const beforeRebind = findHomeCheckLookSet(await list(), check);
                if (!beforeRebind) throw new Error('Expected the companion Look');
                const currentPrompt = 'Use the current response instructions.';
                await saveHomeCheckLook(check, { ...edit, step: { ...step, document: { ...step.document, text: currentPrompt } },
                    source: source(3), stored: { ...stored, set: beforeRebind,
                        saved: await getWorkflowDefinition({ definitionId: saved.definitionId, accountLifetime }) } }, accountLifetime);
                const currentDefinition = (await getWorkflowDefinition({ definitionId: saved.definitionId, accountLifetime })).definition;
                expect(currentDefinition.blocks).toMatchObject([{ document: { text: currentPrompt } }]);
                expect(currentDefinition.homeViewCheck?.granularity).toBe('hour');
                const scheduleBeforeDeletion = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId },
                    select: { enabled: true, scheduleKind: true, everyMs: true, nextRunAt: true, subjectKind: true, subjectKey: true } });
                await db.automationTrigger.update({ where: { id: triggerId }, data: { deletedAt: new Date(), enabled: false,
                    scheduleKind: null, everyMs: null, nextRunAt: null, subjectKind: null, subjectKey: null } });
                expect((await startResponse(nextAt)).json()).toEqual({ kind: 'unavailable' });
                await db.automationTrigger.update({ where: { id: triggerId }, data: { deletedAt: null, ...scheduleBeforeDeletion } });
                await db.artifact.update({ where: { id: view.viewArtifactId }, data: { deletedAt: new Date() } });
                expect((await startResponse(nextAt)).json()).toEqual({ kind: 'unavailable' });
                expect((await startResponse(occurredAt)).json()).toEqual({ kind: 'run', runId: first.id });
                await db.artifact.update({ where: { id: view.viewArtifactId }, data: { deletedAt: null } });
                await db.automationTrigger.update({ where: { id: triggerId }, data: { enabled: false } });
                await db.automation.update({ where: { id: automationId }, data: { enabled: false } });
                const { startHomeViewCheckResponsePathV1 } = await import('@happier-dev/protocol/dataViews/homeViewCheckV1');
                const { startHomeViewCheckResponse } = await import('../../../../ui/sources/sync/api/automations/apiAutomations');
                const { captureActionAccountTransport } = await import('../../../../ui/sources/sync/ops/actions/actionAccountContext');
                const companion = { automationId: first.automationId, triggerId: companionTriggerId };
                answer('POST', startHomeViewCheckResponsePathV1(companion));
                const transport = await captureActionAccountTransport(accountLifetime.scope);
                const startedBody = await startHomeViewCheckResponse(transport.credentials, companion,
                    { at: nextAt, occurrenceKey: keyAt(nextAt) }, { ...transport, serverId }).finally(() => transport.dispose());
                if (startedBody.kind !== 'run') throw new Error(JSON.stringify(startedBody));
                expect(startedBody).toMatchObject({ kind: 'run', runId: expect.any(String) });
                expect(startedBody.runId).not.toBe(first.id);
                const delayed = await db.automationRun.findUniqueOrThrow({ where: { id: startedBody.runId } });
                expect(JSON.parse(delayed.triggerEvidenceEnvelope!)).toMatchObject({
                    t: 'plain', v: { payload: { viewRevision: 2 }, homeViewCheck: retained(nextAt, 4, 4.5) },
                });
                await expect(readCrossing(nextAt)).resolves.toMatchObject({ runs: [{ id: startedBody.runId }] });
                await db.automationRun.update({ where: { id: startedBody.runId }, data: { state: 'outcome_uncertain' } });
                expect((await startResponse(nextAt)).json()).toEqual(startedBody);
                expect((await startResponse(occurredAt)).json()).toEqual({ kind: 'run', runId: first.id });
            }
            const sets = await list();
            const editingSet = sets.find(candidate => candidate.automationId === second.set.automationId);
            expect(editingSet?.triggers ?? [], 'The other trigger on the companion survives').toContainEqual(
                expect.objectContaining({ id: second.triggerId, kind: 'schedule', enabled: true }));
            const after = findHomeCheckLookSet(sets, check);
            expect(after?.target).toMatchObject({ kind: 'workflow', ref: saved.definitionId });
            expect(after?.automationId).toBe(runs[0]!.automationId);
            const latestRevision = kind === 'Look' ? 3 : 2;
            expect(after?.triggers.filter(item => item.kind === 'pluginEvent')).toEqual([
                expect.objectContaining({ homeViewCheck: { ...check, viewId: view.viewArtifactId, viewRevision: latestRevision } }),
            ]);
            expect(runs[0]!.triggerId).toBe(oldTrigger?.id);
            const current = await getWorkflowDefinition({ definitionId: saved.definitionId, accountLifetime });
            expect(current.definition.homeViewCheck?.viewRef).toEqual(source(latestRevision).viewRef);
            if (chosen) {
                expect(current.definition.blocks).toMatchObject([{ kind: 'workflow', workflowRef: chosen.definitionId }]);
                await expect(getWorkflowDefinition({ definitionId: chosen.definitionId, accountLifetime }))
                    .resolves.toMatchObject({ definition: { blocks: [step] } });
            }
        });
    } finally {
        await appAccount.reset();
        await sqlite.close();
    }
}, 120_000);
