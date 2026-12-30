import { randomUUID } from 'node:crypto';
import { automationPullRequestWatchDeadlineId } from './automationPullRequestWatch';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, MACHINE_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { AutomationDefinitionListResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { automationSubjectKeyV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationActionTriggerSchema, projectAutomationActionTriggerStructuralV1, type AutomationActionTrigger } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { inTx } from '@/storage/inTx';
import { getWorkflowPublicationAudienceInTx } from '@/app/workflows/workflowPublicationAudience';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { createAutomation, getAutomation, markAutomationChangedTx } from './automationCrudService';
import { readAutomationActionIndex } from './automationSharedWorkflowSummaries';
import { applyAutomationRunTerminalEffectsTx } from './automationRunSucceeded';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { encodeAutomationRunCause } from './automationRunCauseCodec';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { setMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { removeArtifactAccessGrantInTx, setArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';

function createActionTriggerRow(input: Readonly<{ automationId: string; triggerId: string;
    subject?: { kind: 'machine'; serverId: string; machineId: string } }>) {
    const definition = AutomationActionTriggerSchema.parse({ kind: 'action', phase: 'after',
        actionIds: ['session.archive'], ...(input.subject ? { subject: input.subject } : {}) });
    const { actionIds, ...structural } = projectAutomationActionTriggerStructuralV1(definition);
    return { ...structural, reachesOthers: input.subject !== undefined, id: input.triggerId,
        actionId: actionIds.length === 1 ? actionIds[0]! : null,
        actionIdsJson: JSON.stringify(actionIds),
        definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, automationId: input.automationId, triggerId: AutomationTriggerIdSchema.parse(input.triggerId),
                triggerRevision: 0, triggerKind: 'action' },
            definition })) };
}

describe('Team workflow schedule summaries', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-team-schedules-' }); }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it('lists an off Session-lifetime inline schedule directly on its own Session', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted' } });
        const otherSession = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted' } });
        const machine = await db.machine.create({ data: { accountId: owner.id, id: randomUUID(), metadata: '{}' } });
        const serverId = await getOrCreateServerIdentityId();
        const automationId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const schedule = { kind: 'cron', scheduleExpr: '0 9 * * 1', everyMs: null, timezone: 'UTC' } as const;
        const save = await createAutomation({ accountId: owner.id, input: { automationId, scopeSessionId: session.id,
            name: 'Review QA spec', enabled: true,
            executionRecipe: createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo',
                prompt: 'Review the QA spec', conversation: { kind: 'origin_session' } }),
            assignments: [{ machineId: machine.id, enabled: true }],
            triggers: [{ triggerId, trigger: { kind: 'schedule', enabled: false, schedule } }],
        } });
        expect(save.triggers[0]).toMatchObject({ id: triggerId, enabled: false });

        const app = createAuthenticatedTestApp();
        registerAutomationV3Routes(app);
        const subject = { kind: 'session', serverId, sessionId: session.id } as const;
        const query = async (accountId: string, selected: typeof subject) => {
            const response = await app.inject({ method: 'POST', url: '/v3/automations/query',
                headers: { 'x-test-user-id': accountId }, payload: { subject: selected } });
            expect(response.statusCode, response.body).toBe(200);
            return AutomationDefinitionListResponseSchema.parse(response.json());
        };
        try {
            expect(await query(owner.id, subject)).toMatchObject({ automations: [], nextCursor: null,
                attached: [{ automationId, triggerId, relation: 'direct', enabled: false,
                    summary: { kind: 'schedule', schedule } }] });
            expect((await query(owner.id, { ...subject, sessionId: otherSession.id })).attached).toEqual([]);
            expect((await query(owner.id, { ...subject, serverId: randomUUID() })).attached).toEqual([]);
            expect((await query(viewer.id, subject)).attached).toEqual([]);
        } finally {
            await app.close();
        }
    });

    it('omits a private PR deadline from the public Session attachment page', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted' } });
        const serverId = await getOrCreateServerIdentityId();
        const automationId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse('watch-' + randomUUID());
        const scheduledAt = new Date(Date.now() + 60_000);
        await db.automation.create({ data: { id: automationId, accountId: owner.id, scopeSessionId: session.id,
            name: 'Watch a pull request', enabled: true, templateVersion: 1, templateCiphertext: '{}',
            triggers: { create: [
                { id: triggerId, kind: 'ciFailed', enabled: true, sourceSessionId: session.id,
                    definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
                        binding: { v: 1, automationId, triggerId, triggerRevision: 0, triggerKind: 'ciFailed' },
                        definition: { kind: 'ciFailed', pullRequest: { repository: 'acme/widgets', number: 42 } } })) },
                { id: automationPullRequestWatchDeadlineId(triggerId), kind: 'schedule', enabled: true, scheduleKind: 'once',
                    scheduledAt, nextRunAt: scheduledAt, remainingOccurrences: 1 },
            ] } } });
        const app = createAuthenticatedTestApp();
        try {
            registerAutomationV3Routes(app);
            const response = await app.inject({ method: 'POST', url: '/v3/automations/query',
                headers: { 'x-test-user-id': owner.id },
                payload: { subject: { kind: 'session', serverId, sessionId: session.id }, limit: 1 } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ attached: [{ automationId, triggerId }], nextCursor: null });
        } finally { await app.close(); }
    });

    it('lists the configured Backup stream directly on its Environment and as context on the Machine', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const serverId = await getOrCreateServerIdentityId();
        const environmentId = randomUUID();
        const subject = { kind: 'backup' as const, serverId, environmentId };
        const automationId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
        const eventRef = { pluginId: 'happier.machine.services', localId: 'backup-succeeded' };
        const definitionEnvelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, automationId, triggerId, triggerRevision: 0, triggerKind: 'pluginEvent', eventRef, sourceSelectorId },
            definition: { v: 1, sourceInstanceId: 'configured-backup', sourceConfig: { v: 1, serverId },
                displayLabel: 'Backup', filter: null, maximumObservationAgeMs: null },
        });
        await db.automation.create({ data: { id: automationId, accountId: owner.id, name: 'Backup habit', templateCiphertext: '{}',
            triggers: { create: { id: triggerId, kind: 'pluginEvent', subjectKind: subject.kind,
                subjectKey: automationSubjectKeyV1(subject), eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId,
                sourceSelectorId, sourceContractVersion: 1, observationTransport: 'checkpointedPull',
                definitionEnvelope: JSON.stringify(definitionEnvelope) } } } });

        const app = createAuthenticatedTestApp();
        registerAutomationV3Routes(app);
        await app.ready();
        const query = (payload: object) => app.inject({ method: 'POST', url: '/v3/automations/query',
            headers: { 'x-test-user-id': owner.id }, payload });
        try {
            const exact = { attached: [{ triggerId, relation: 'direct' }] };
            const context = { attached: [{ triggerId, relation: 'context' }] };
            expect((await query({ subject })).json()).toMatchObject(exact);
            expect((await query({ subject: { kind: 'machine', serverId, machineId: randomUUID() },
                contextSubjects: [subject] })).json()).toMatchObject(context);
            expect((await query({ subject: { kind: 'environment', serverId, environmentId: randomUUID() },
                contextSubjects: [subject] })).json()).toMatchObject(context);
            expect((await query({ subject: { kind: 'environment', serverId, environmentId },
                contextSubjects: [subject] })).json()).toMatchObject(exact);
        } finally { await app.close(); }
    });

    it('agrees across Workflow and Machine surfaces for a direct grant and withdraws both summaries on revocation', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', name: 'Shared check author' } });
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const subject = { kind: 'machine' as const, serverId: await getOrCreateServerIdentityId(), machineId: randomUUID() };
        await db.machine.create({ data: { id: subject.machineId, accountId: owner.id,
            metadata: encodePlainMachineStoredContent({ host: 'shared-check-host', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
            installationId: randomUUID() } });
        const grantMachine = () => inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: owner.id,
            machineId: subject.machineId, principal: { kind: 'account' as const, accountId: viewer.id }, level: 'view' }));
        expect(await grantMachine()).toEqual({ kind: 'refused', code: 'principal_ineligible' });
        await makeShareEligibleForTest(owner.id, viewer.id);
        expect(await grantMachine()).toMatchObject({ kind: 'saved' });
        const visibleWorkflowId = randomUUID();
        const deniedWorkflowId = randomUUID();
        const visibleTriggerId = randomUUID();
        const triggerRow = (automationId: string, id: string, overrides: Partial<AutomationActionTrigger> = {}) => {
            const { subject: authoredSubject, ...fields } = { kind: 'action', phase: 'after',
                actionIds: ['session.archive'], subject, ...overrides };
            const definition = AutomationActionTriggerSchema.parse({ ...fields,
                ...(authoredSubject === undefined ? {} : { subject: authoredSubject }) });
            const { actionIds, ...structural } = projectAutomationActionTriggerStructuralV1(definition);
            return { ...structural, reachesOthers: definition.subject !== undefined, id,
                actionId: actionIds.length === 1 ? actionIds[0]! : null,
                actionIdsJson: JSON.stringify(actionIds),
                definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
                    binding: { v: 1, automationId, triggerId: AutomationTriggerIdSchema.parse(id), triggerRevision: 0, triggerKind: 'action' },
                    definition })),
            };
        };
        for (const id of [visibleWorkflowId, deniedWorkflowId]) {
            await db.artifact.create({ data: { id, accountId: owner.id,
                header: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1' }))),
                body: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ privateSteps: 'not summary evidence' }))),
                dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)) } });
            const automationId = randomUUID();
            await db.automation.create({ data: { id: automationId, accountId: owner.id, workflowDefinitionId: id,
                name: 'Private recipe name', templateCiphertext: 'opaque private context',
                triggers: { create: triggerRow(automationId, id === visibleWorkflowId ? visibleTriggerId : randomUUID()) } } });
        }
        const grant = { actorAccountId: owner.id, artifactId: visibleWorkflowId,
            principal: { kind: 'account' as const, accountId: viewer.id } };
        const privateAutomationId = randomUUID();
        await db.automation.create({ data: { id: privateAutomationId, accountId: owner.id,
            workflowDefinitionId: visibleWorkflowId, name: 'Author-only check', templateCiphertext: 'opaque private context',
            triggers: { create: { ...triggerRow(privateAutomationId, randomUUID()), reachesOthers: false } } } });
        const app = createAuthenticatedTestApp();
        registerAutomationV3Routes(app);
        await app.ready();
        const query = (payload: object) => app.inject({ method: 'POST', url: '/v3/automations/query',
            headers: { 'x-test-user-id': viewer.id }, payload });
        const readWorkflowSummaries = async () => {
            const response = await query({ workflowDefinitionIds: [visibleWorkflowId, deniedWorkflowId] });
            expect(response.statusCode, response.body).toBe(200);
            const page = AutomationDefinitionListResponseSchema.parse(response.json());
            expect(page.automations).toEqual([]);
            return page.sharedWorkflowSummaries;
        };
        try {
            expect(await readWorkflowSummaries()).toEqual([]);
            expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { ...grant, accessLevel: 'view' })))
                .toMatchObject({ ok: true, value: { changed: true } });
            const direct = await query({ subject });
            expect(direct.statusCode, direct.body).toBe(200);
            expect(direct.json()).toMatchObject({ automations: [], attached: [{ triggerId: visibleTriggerId,
                workflowDefinitionId: visibleWorkflowId, relation: 'direct',
                setUpBy: { accountId: owner.id, displayName: owner.name } }], nextCursor: null, skippedNotSharedCount: 1 });
            expect(direct.body).not.toContain(deniedWorkflowId);
            expect(direct.body).not.toContain('Private recipe name');
            expect(direct.body).not.toContain('opaque private context');
            expect(direct.body).not.toContain('not summary evidence');
            const attachment = AutomationDefinitionListResponseSchema.parse(direct.json()).attached![0]!;
            expect(await readWorkflowSummaries()).toEqual([{ workflowDefinitionId: visibleWorkflowId, nextRunAt: null,
                triggers: [{ ...attachment.summary, setUpBy: attachment.setUpBy }] }]);
            const otherHome = { ...subject, serverId: randomUUID() };
            expect((await query({ subject: otherHome })).json()).toMatchObject({
                automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 });
            expect((await query({ subject: otherHome, contextSubjects: [subject] })).json()).toMatchObject({
                attached: [{ triggerId: visibleTriggerId, relation: 'context' }], skippedNotSharedCount: 1 });
            expect((await query({ subject, details: true })).statusCode).toBe(400);
            // The Action-detail read has no synthetic resource. A multi-Action row
            // remains attached, including while disabled; phase is selective.
            const automationId = attachment.automationId;
            const multiId = randomUUID();
            const beforeId = randomUUID();
            await db.automationTrigger.create({ data: { ...triggerRow(automationId, multiId, { actionIds: ['session.title.set', 'session.archive'] }),
                automationId, enabled: false, actionId: null } });
            await db.automationTrigger.create({ data: { ...triggerRow(automationId, beforeId, { phase: 'before', mode: 'notify' }),
                automationId } });
            const ownAutomationId = randomUUID();
            const ownTriggerId = randomUUID();
            await db.automation.create({ data: { id: ownAutomationId, accountId: viewer.id,
                name: 'Own unscoped check', templateCiphertext: '{}', triggers: { create: {
                    ...triggerRow(ownAutomationId, ownTriggerId, { subject: undefined }) } } } });
            const selected: string[] = [];
            let cursor: string | null = null;
            do {
                const response = await query({ actionId: 'session.archive', phase: 'after', limit: 1, ...(cursor ? { cursor } : {}) });
                expect(response.statusCode, response.body).toBe(200);
                const page = AutomationDefinitionListResponseSchema.parse(response.json());
                expect(page.skippedNotSharedCount).toBe(0);
                expect(page.attached).toHaveLength(1);
                expect(page.attached![0]!.relation).toBe('direct');
                expect(response.body).not.toContain(deniedWorkflowId);
                expect(response.body).not.toContain('opaque private context');
                selected.push(page.attached![0]!.triggerId);
                cursor = page.nextCursor;
            } while (cursor);
            expect(selected).toEqual([visibleTriggerId, multiId, ownTriggerId].sort());
            expect((await query({ actionId: 'session.archive', phase: 'after', subject })).statusCode).toBe(400);
            expect((await query({ actionId: 'session.archive', phase: 'after', details: true })).statusCode).toBe(400);
            const bothPhases = await query({ actionId: 'session.archive' });
            expect(bothPhases.statusCode, bothPhases.body).toBe(200);
            expect(AutomationDefinitionListResponseSchema.parse(bothPhases.json()).attached?.map(row => row.triggerId).sort())
                .toEqual([...selected, beforeId].sort());
            expect((await query({ phase: 'after' })).statusCode).toBe(400);
            expect(await inTx(tx => removeArtifactAccessGrantInTx(tx, grant)))
                .toMatchObject({ ok: true, value: { changed: true } });
            expect(await readWorkflowSummaries()).toEqual([]);
            expect((await query({ subject })).json()).toMatchObject({ attached: [] });
        } finally { await app.close(); }
    });

    it('shows only Team-visible schedules to current Team viewers, retaining private Account details', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const personal = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Team workflows' } });
        const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: viewer.id, role: 'member' } });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id,
            header: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1' }))),
            body: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({}))),
            dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)) } });
        await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.id, teamId: team.id, accessLevel: 'edit', createdByAccountId: owner.id } });
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: artifact.id, accountId: personal.id, accessLevel: 'edit', createdByAccountId: owner.id } });
        const nextRunAt = new Date('2030-01-01T12:00:00Z');
        const makeSchedule = async (visibleTeamId: string | null) => {
            const recipe = AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: 1,
                workflow: { t: 'plain', v: { workspace: { directory: '/private-owner-workspace' }, executionTarget: { kind: 'session' }, visibleTeamId } }, triggerEvidence: null });
            return db.automation.create({ data: { id: randomUUID(), accountId: owner.id, workflowDefinitionId: artifact.id,
                name: 'Private trigger name', enabled: true, templateCiphertext: JSON.stringify(recipe), templateVersion: 1,
                triggers: { create: { id: randomUUID(), kind: 'schedule', enabled: true, scheduleKind: 'interval', everyMs: 60_000, nextRunAt } } } });
        };
        const shared = await makeSchedule(team.id);
        const sharedTrigger = await db.automationTrigger.findFirstOrThrow({ where: { automationId: shared.id } });
        const privateSchedule = await makeSchedule(null);
        const app = createAuthenticatedTestApp();
        registerAutomationV3Routes(app);
        await app.ready();
        const query = async (accountId: string, details = false) => app.inject({ method: 'POST', url: '/v3/automations/query',
            headers: { 'x-test-user-id': accountId }, payload: { workflowDefinitionIds: [artifact.id], ...(details ? { details: true } : {}) } });
        try {
            const response = await query(viewer.id);
            expect(response.statusCode, response.body).toBe(200);
            const page = AutomationDefinitionListResponseSchema.parse(response.json());
            expect(page).toMatchObject({ automations: [], sharedWorkflowSummaries: [{ workflowDefinitionId: artifact.id,
                nextRunAt: nextRunAt.getTime(), triggers: [{ kind: 'schedule', automationId: shared.id,
                    triggerId: sharedTrigger.id, nextRunAt: nextRunAt.getTime() }] }] });
            const serialized = JSON.stringify(page);
            expect(serialized).not.toContain('/private-owner-workspace');
            expect(serialized).not.toContain('Private trigger name');
            expect(serialized).not.toContain(privateSchedule.id);
            expect((await query(viewer.id, true)).json()).toMatchObject({ automations: [] });
            expect((await query(owner.id)).json().automations).toHaveLength(2);
            expect((await query(personal.id)).json().sharedWorkflowSummaries ?? []).toEqual([]);
            const publication = await inTx(tx => getWorkflowPublicationAudienceInTx(tx, {
                accountId: owner.id, automationIds: [shared.id],
            }));
            // The publication fence admits all Artifact readers. The schedule
            // query and its invalidation below still use the selected Team.
            const artifactReaders = [owner.id, viewer.id, personal.id].sort();
            expect(publication.accountIds).toEqual(artifactReaders);
            for (const id of [privateSchedule.id, randomUUID()]) {
                const prospective = await inTx(tx => getWorkflowPublicationAudienceInTx(tx, {
                    accountId: owner.id, automationIds: [id], automationDefinitionWrite: { id, accountId: owner.id,
                        workflowDefinitionId: artifact.id, executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
                            v: 2, templateVersion: 2, workflow: { t: 'plain', v: { workspace: { directory: '/private' },
                                executionTarget: { kind: 'session' }, visibleTeamId: team.id } }, visibleTeamId: team.id, triggerEvidence: null,
                        }) },
                }));
                expect(prospective.accountIds).toEqual(artifactReaders);
            }
            await inTx(tx => markAutomationChangedTx(tx, { accountId: owner.id, automationId: privateSchedule.id }));
            expect(await db.accountChange.count({ where: { accountId: viewer.id, kind: 'artifact', entityId: artifact.id } })).toBe(0);
            await db.account.update({ where: { id: owner.id }, data: { encryptionMode: 'e2ee' } });
            expect((await query(viewer.id)).json().sharedWorkflowSummaries ?? []).toEqual([]);
            // The server reads only the explicit audience metadata, never the encrypted context.
            await db.automation.update({ where: { id: shared.id }, data: { templateCiphertext: JSON.stringify({
                v: 2, templateVersion: 1, workflow: { t: 'encrypted', c: 'opaque-owner-context' },
                visibleTeamId: team.id, triggerEvidence: null,
            }) } });
            expect((await query(viewer.id)).json().sharedWorkflowSummaries).toMatchObject([
                { workflowDefinitionId: artifact.id, nextRunAt: nextRunAt.getTime(),
                    triggers: [{ triggerId: sharedTrigger.id, nextRunAt: nextRunAt.getTime() }] },
            ]);
            await inTx(tx => markAutomationChangedTx(tx, { accountId: owner.id, automationId: shared.id }));
            expect(await db.accountChange.count({ where: { accountId: viewer.id, kind: 'artifact', entityId: artifact.id } })).toBe(1);
            expect(await db.accountChange.count({ where: { accountId: personal.id, kind: 'artifact', entityId: artifact.id } })).toBe(0);
            const priorWake = await db.accountChange.findFirstOrThrow({ where: { accountId: viewer.id, kind: 'artifact', entityId: artifact.id } });
            const trigger = await db.automationTrigger.findFirstOrThrow({ where: { automationId: shared.id } });
            const occurrence = await db.automationRun.create({ data: { accountId: owner.id, linkedAccountId: owner.id, automationId: shared.id,
                state: 'succeeded', scheduledAt: nextRunAt, dueAt: nextRunAt,
                ...encodeAutomationRunCause({ kind: 'trigger', triggerId: AutomationTriggerIdSchema.parse(trigger.id), triggerKind: 'schedule',
                    triggerRevision: trigger.revision, occurredAt: nextRunAt.getTime(),
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: trigger.id,
                        evidence: { v: 1, kind: 'schedule', scheduledFor: nextRunAt.getTime() } }),
                    evidence: { scheduledFor: nextRunAt.getTime() } }) } });
            await inTx(tx => applyAutomationRunTerminalEffectsTx({ tx, accountId: owner.id, runId: occurrence.id,
                previousState: 'running', state: 'succeeded', now: nextRunAt }));
            const advancedWake = await db.accountChange.findFirstOrThrow({ where: { accountId: viewer.id, kind: 'artifact', entityId: artifact.id } });
            expect(advancedWake.cursor).toBeGreaterThan(priorWake.cursor);
            expect((await query(viewer.id)).json().sharedWorkflowSummaries).toMatchObject([
                { workflowDefinitionId: artifact.id, nextRunAt: nextRunAt.getTime() + 60_000,
                    triggers: [{ triggerId: sharedTrigger.id, nextRunAt: nextRunAt.getTime() + 60_000 }] },
            ]);
            const newViewer = await db.account.create({ data: { encryptionMode: 'plain' } });
            const newTeam = await db.team.create({ data: { name: 'Destination Team' } });
            await db.teamMembership.create({ data: { teamId: newTeam.id, accountId: newViewer.id, role: 'member' } });
            await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.id,
                teamId: newTeam.id, accessLevel: 'edit', createdByAccountId: owner.id } });
            const previous = await getAutomation({ accountId: owner.id, automationId: shared.id });
            if (!previous) throw new Error('Expected the source schedule');
            const templateCiphertext = JSON.stringify({ ...JSON.parse(previous.templateCiphertext), visibleTeamId: newTeam.id });
            await inTx(async tx => {
                await tx.automation.update({ where: { id: shared.id }, data: { templateCiphertext } });
                const current = { ...previous, templateCiphertext };
                await markAutomationChangedTx(tx, { accountId: owner.id, automationId: shared.id,
                    publication: { previous, current } });
            });
            expect((await query(viewer.id)).json().sharedWorkflowSummaries ?? []).toEqual([]);
            expect((await query(newViewer.id)).json().sharedWorkflowSummaries).toMatchObject([
                { workflowDefinitionId: artifact.id, triggers: [{ triggerId: sharedTrigger.id }] },
            ]);
            const selectWake = (accountId: string) => db.accountChange.findFirstOrThrow({
                where: { accountId, kind: 'artifact', entityId: artifact.id },
            });
            expect(await selectWake(newViewer.id)).toHaveProperty('entityId', artifact.id);
            expect((await selectWake(viewer.id)).cursor).toBeGreaterThan(advancedWake.cursor);
            await db.automation.update({ where: { id: shared.id }, data: { templateCiphertext: previous.templateCiphertext } });
            await db.teamMembership.update({ where: { id: member.id }, data: { status: 'suspended' } });
            expect((await query(viewer.id)).json().sharedWorkflowSummaries ?? []).toEqual([]);
            await db.teamMembership.update({ where: { id: member.id }, data: { status: 'active' } });
            await db.artifactGrant.delete({ where: { principalKind: 'team', artifactId_teamId: { artifactId: artifact.id, teamId: team.id } } });
            expect((await query(viewer.id)).json().sharedWorkflowSummaries ?? []).toEqual([]);
        } finally { await app.close(); }
    });

    it('publishes the source and destination Workflow scopes to their own Action-index readers on retarget', async () => {
        const [owner, oldOnly, newOnly, both] = await Promise.all([0, 1, 2, 3].map(() =>
            db.account.create({ data: { encryptionMode: 'plain' } })));
        const oldWorkflowId = randomUUID();
        const newWorkflowId = randomUUID();
        for (const [id, readers] of [[oldWorkflowId, [oldOnly!, both!]], [newWorkflowId, [newOnly!, both!]]] as const) {
            await db.artifact.create({ data: { id, accountId: owner!.id,
                header: Buffer.from(encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1' }), 'base64'),
                body: Buffer.from(encodePlainArtifactStoredContent({}), 'base64'),
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64') } });
            await db.artifactGrant.createMany({ data: readers.map(reader => ({ principalKind: 'account', artifactId: id,
                accountId: reader.id, accessLevel: 'view', createdByAccountId: owner!.id })) });
        }
        const automationId = randomUUID();
        const subject = { kind: 'machine' as const, serverId: await getOrCreateServerIdentityId(), machineId: randomUUID() };
        await db.automation.create({ data: { id: automationId, accountId: owner!.id, workflowDefinitionId: oldWorkflowId,
            name: 'Retarget a shared Action', templateCiphertext: 'opaque', templateVersion: 1,
            triggers: { create: createActionTriggerRow({ automationId, triggerId: randomUUID(), subject }) } } });
        const previous = await getAutomation({ accountId: owner!.id, automationId });
        if (!previous) throw new Error('Expected the source Automation');
        await inTx(async tx => {
            await tx.automation.update({ where: { id: automationId }, data: { workflowDefinitionId: newWorkflowId } });
            await markAutomationChangedTx(tx, { accountId: owner!.id, automationId,
                publication: { previous, current: { ...previous, workflowDefinitionId: newWorkflowId } } });
        });
        const scopesFor = async (accountId: string) => (await db.accountChange.findMany({
            where: { accountId, kind: 'artifact' }, select: { entityId: true },
        })).map(row => row.entityId).sort();
        expect(await scopesFor(oldOnly!.id)).toEqual([oldWorkflowId]);
        expect(await scopesFor(newOnly!.id)).toEqual([newWorkflowId]);
        expect(await scopesFor(both!.id)).toEqual([oldWorkflowId, newWorkflowId].sort());
        expect((await readAutomationActionIndex({ accountId: oldOnly!.id,
            selection: { automationIds: [], workflowDefinitionIds: [oldWorkflowId] } })).rows).toEqual([]);
    });

    it('reads Action index seed and selected scopes with coalesced trigger/Artifact queries and zero unauthorized Automation rows', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const subject = { kind: 'machine' as const, serverId: await getOrCreateServerIdentityId(), machineId: randomUUID() };
        const visibleWorkflowId = randomUUID();
        const deniedWorkflowId = randomUUID();
        for (const [id, bodyVersion] of [[visibleWorkflowId, 9], [deniedWorkflowId, 4]] as const) {
            await db.artifact.create({ data: { id, accountId: owner.id, bodyVersion,
                header: Buffer.from(encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1' }), 'base64'),
                body: Buffer.from(encodePlainArtifactStoredContent({}), 'base64'),
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64') } });
        }
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: visibleWorkflowId,
            accountId: viewer.id, accessLevel: 'view', createdByAccountId: owner.id } });

        const actionDefinition = (automationId: string, triggerId: string, reachesOthers: boolean) =>
            createActionTriggerRow({ automationId, triggerId, ...(reachesOthers ? { subject } : {}) });

        const sharedId = randomUUID();
        const sharedTriggerId = randomUUID();
        await db.automation.create({ data: { id: sharedId, accountId: owner.id, workflowDefinitionId: visibleWorkflowId,
            name: 'shared-private-name', templateCiphertext: 'opaque', templateVersion: 1,
            triggers: { create: actionDefinition(sharedId, sharedTriggerId, true) } } });
        const deniedId = randomUUID();
        await db.automation.create({ data: { id: deniedId, accountId: owner.id, workflowDefinitionId: deniedWorkflowId,
            name: 'denied-private-name', templateCiphertext: 'opaque', templateVersion: 1,
            triggers: { create: actionDefinition(deniedId, randomUUID(), true) } } });
        const ownId = randomUUID();
        const ownTriggerId = randomUUID();
        await db.automation.create({ data: { id: ownId, accountId: viewer.id,
            name: 'own-action', templateCiphertext: 'opaque', templateVersion: 3,
            triggers: { create: actionDefinition(ownId, ownTriggerId, false) } } });
        const consentId = randomUUID();
        const consentTriggerId = randomUUID();
        await db.automation.create({ data: { id: consentId, accountId: viewer.id, workflowDefinitionId: visibleWorkflowId,
            name: 'consent-action', templateCiphertext: 'opaque', templateVersion: 1,
            triggers: { create: { id: consentTriggerId, kind: 'action',
                consentForAutomationId: sharedId, consentForTriggerId: sharedTriggerId, consentedWorkflowRevision: 9 } } } });

        const observeIndex = async (selection?: Parameters<typeof readAutomationActionIndex>[0]['selection']) => {
            const calls: Array<{ model?: string; action: string }> = [];
            const selectedWorkflows = new Set<string>();
            const stop = observeSqliteRequests({
                after: (req, res) => {
                    calls.push({ model: req.model, action: req.action });
                    if (req.model === 'Automation' && req.action === 'findMany' && Array.isArray(res)) {
                        for (const row of res as Array<{ workflowDefinitionId?: string | null }>) {
                            if (typeof row?.workflowDefinitionId === 'string') selectedWorkflows.add(row.workflowDefinitionId);
                        }
                    }
                },
            });
            try {
                const index = await readAutomationActionIndex({ accountId: viewer.id, ...(selection ? { selection } : {}) });
                return { index, calls, selectedWorkflows };
            } finally {
                stop();
            }
        };

        const seed = await observeIndex();
        expect(seed.index.rows.map(row => row.automationId).sort()).toEqual([consentId, ownId, sharedId].sort());
        expect(seed.index.rows.find(row => row.automationId === sharedId)?.workflowRevision).toBe(9);
        expect(seed.calls.filter(c => c.model === 'AutomationTrigger' && c.action === 'findMany')).toHaveLength(1);
        // One indexed query per access arm (owned, Team-owned, and direct/team/group grants) instead of a full-table OR scan.
        expect(seed.calls.filter(c => c.model === 'Artifact' && c.action === 'findMany').length).toBeLessThanOrEqual(5);
        expect(seed.selectedWorkflows).toEqual(new Set([visibleWorkflowId]));

        const selected = await observeIndex({ automationIds: [ownId], workflowDefinitionIds: [visibleWorkflowId, deniedWorkflowId] });
        expect(selected.index.rows.map(row => row.automationId).sort()).toEqual([consentId, ownId, sharedId].sort());
        expect(selected.calls.filter(c => c.model === 'Artifact' && c.action === 'findMany').length).toBeLessThanOrEqual(1);
        expect(selected.selectedWorkflows).toEqual(new Set([visibleWorkflowId]));
    });

    it('arms a PR watch deadline on the initial scoped Automation write', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted' } });
        const machine = await db.machine.create({ data: { accountId: owner.id, id: randomUUID(), metadata: '{}' } });
        const automationId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const deadline = new Date(Date.now() + 60_000);
        const saved = await createAutomation({ accountId: owner.id, input: { automationId, scopeSessionId: session.id,
            name: 'Watch a pull request', enabled: true,
            executionRecipe: createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo',
                prompt: 'Review the pull request', conversation: { kind: 'origin_session' } }),
            assignments: [{ machineId: machine.id, enabled: true }],
            triggers: [{ triggerId, trigger: { kind: 'ciFailed', enabled: true, pullRequest: { repository: 'acme/widgets', number: 42 },
                deadline: { kind: 'once', scheduledAt: deadline.getTime() } } }],
        } });
        expect(saved.triggers).toMatchObject([{ id: triggerId,
            watchDeadline: { scheduledAt: deadline, nextRunAt: deadline, remainingOccurrences: 1 } }]);
        await runAutomationScheduleWorkerPass({ now: deadline });
        await runAutomationScheduleWorkerPass({ now: deadline });
        expect(await db.automationRun.count({ where: { automationId, causeTriggerKind: 'schedule', causeScheduledFor: deadline } })).toBe(1);
    });

    it('lists own and Team-owned Workflows together, and the Team-owned one only for its Team', async () => {
        const [colleague, viewer, outsider] = await Promise.all([1, 2, 3].map(() => db.account.create({ data: { encryptionMode: 'plain' } })));
        const team = await db.team.create({ data: { name: 'Workflow owners' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: colleague!.id, role: 'owner' }, { teamId: team.id, accountId: viewer!.id, role: 'member' }] });
        const subject = { kind: 'machine' as const, serverId: await getOrCreateServerIdentityId(), machineId: randomUUID() };
        const createWorkflowWithAction = async (automationAccountId: string,
            owner: { accountId: string } | { ownerTeamId: string; teamEncryptionMode: 'plain' }) => {
            const workflowDefinitionId = randomUUID();
            const automationId = randomUUID();
            await db.artifact.create({ data: { id: workflowDefinitionId, ...owner, bodyVersion: 3,
                header: Buffer.from(encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1' }), 'base64'),
                body: Buffer.from(encodePlainArtifactStoredContent({}), 'base64'),
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64') } });
            await db.automation.create({ data: { id: automationId, accountId: automationAccountId, workflowDefinitionId,
                name: 'action', templateCiphertext: 'opaque', templateVersion: 1,
                triggers: { create: createActionTriggerRow({ automationId, triggerId: randomUUID(), subject }) } } });
            return automationId;
        };
        const ownId = await createWorkflowWithAction(viewer!.id, { accountId: viewer!.id });
        const teamOwnedId = await createWorkflowWithAction(colleague!.id, { ownerTeamId: team.id, teamEncryptionMode: 'plain' });

        const viewed = await readAutomationActionIndex({ accountId: viewer!.id });
        expect(viewed.rows.map(row => row.automationId).sort()).toEqual([ownId, teamOwnedId].sort());
        expect(viewed.rows.find(row => row.automationId === teamOwnedId)?.workflowRevision).toBe(3);
        expect((await readAutomationActionIndex({ accountId: outsider!.id })).rows).toEqual([]);
        const app = createAuthenticatedTestApp();
        try {
            registerAutomationV3Routes(app);
            await app.ready();
            const page = await app.inject({ method: 'POST', url: '/v3/automations/query',
                headers: { 'x-test-user-id': viewer!.id }, payload: { subject } });
            expect(page.statusCode, page.body).toBe(200);
            const accessOf = new Map(AutomationDefinitionListResponseSchema.parse(page.json()).attached?.map(row => [row.automationId, row.workflowAccess]));
            expect(accessOf).toEqual(new Map([[ownId, { ownerAccountId: viewer!.id, access: 'owner' }],
                [teamOwnedId, { ownerAccountId: null, access: 'view' }]]));
        } finally { await app.close(); }

        // A Team that requires a sign-in method keeps its Workflow for the member who used that method.
        await db.account.update({ where: { id: viewer!.id }, data: { publicKey: `viewer-${randomUUID()}` } });
        await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: {
            v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] } } });
        const readSignedInWith = async (methodId: string) => (await readAutomationActionIndex({ accountId: viewer!.id,
            authentication: { env: { ...process.env, HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1' },
                authority: 'present_user', authenticationEvidence: [{ kind: 'home_method', methodId }] },
        })).rows.map(row => row.automationId).sort();
        expect(await readSignedInWith('key_challenge')).toEqual([ownId, teamOwnedId].sort());
        expect(await readSignedInWith('email_password')).toEqual([ownId]);
        await db.teamMembership.updateMany({ where: { teamId: team.id, accountId: viewer!.id }, data: { status: 'suspended' } });
        expect(await readSignedInWith('key_challenge')).toEqual([ownId]);
    });

    it("shows a Team's Workflow summaries only for the sign-in that Team accepts", async () => {
        const [colleague, viewer] = await Promise.all(['colleague', 'viewer'].map(name => db.account.create({
            data: { encryptionMode: 'plain', publicKey: `${name}-${randomUUID()}` } })));
        const team = await db.team.create({ data: { name: 'Restricted Workflow owners', authenticationPolicy: {
            v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] } } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: colleague!.id, role: 'owner' }, { teamId: team.id, accountId: viewer!.id, role: 'member' }] });
        const subject = { kind: 'machine' as const, serverId: await getOrCreateServerIdentityId(), machineId: randomUUID() };
        const createWorkflow = async (owner: { accountId: string } | { ownerTeamId: string; teamEncryptionMode: 'plain' }) => {
            const workflowDefinitionId = randomUUID();
            await db.artifact.create({ data: { id: workflowDefinitionId, ...owner,
                header: Buffer.from(encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1' }), 'base64'),
                body: Buffer.from(encodePlainArtifactStoredContent({}), 'base64'),
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64') } });
            const recipe = AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: 1,
                workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' }, visibleTeamId: team.id } },
                triggerEvidence: null });
            const automationId = randomUUID();
            await db.automation.create({ data: { id: automationId, accountId: colleague!.id, workflowDefinitionId,
                name: 'schedule', enabled: true, templateCiphertext: JSON.stringify(recipe), templateVersion: 1,
                triggers: { create: { id: randomUUID(), kind: 'schedule', enabled: true, scheduleKind: 'interval', everyMs: 60_000,
                    nextRunAt: new Date('2030-01-01T12:00:00Z') } } } });
            const actionAutomationId = randomUUID();
            await db.automation.create({ data: { id: actionAutomationId, accountId: colleague!.id, workflowDefinitionId,
                name: 'action', templateCiphertext: 'opaque', templateVersion: 1,
                triggers: { create: createActionTriggerRow({ automationId: actionAutomationId, triggerId: randomUUID(), subject }) } } });
            return workflowDefinitionId;
        };
        const teamOwned = await createWorkflow({ ownerTeamId: team.id, teamEncryptionMode: 'plain' });
        const teamShared = await createWorkflow({ accountId: colleague!.id });
        await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: teamShared, teamId: team.id,
            accessLevel: 'view', createdByAccountId: colleague!.id } });
        const workflowDefinitionIds = [teamOwned, teamShared].sort();
        const app = createAuthenticatedTestApp();
        registerAutomationV3Routes(app);
        await app.ready();
        vi.stubEnv('HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED', '1');
        const visibleWith = async (methodId: string) => {
            const query = async (payload: object) => {
                const response = await app.inject({ method: 'POST', url: '/v3/automations/query', payload, headers: {
                    'x-test-user-id': viewer!.id, 'x-test-authentication-evidence': JSON.stringify([{ kind: 'home_method', methodId }]) } });
                expect(response.statusCode, response.body).toBe(200);
                return AutomationDefinitionListResponseSchema.parse(response.json());
            };
            const ids = (rows: readonly { workflowDefinitionId?: string | null }[] | undefined) =>
                (rows ?? []).map(row => row.workflowDefinitionId).sort();
            return {
                summaries: ids((await query({ workflowDefinitionIds, workflowSummaries: true })).workflowSummaries),
                besideDefinitions: ids((await query({ workflowDefinitionIds })).sharedWorkflowSummaries),
                attached: ids((await query({ subject })).attached),
            };
        };
        try {
            expect(await visibleWith('key_challenge')).toEqual({
                summaries: workflowDefinitionIds, besideDefinitions: workflowDefinitionIds, attached: workflowDefinitionIds });
            expect(await visibleWith('email_password')).toEqual({ summaries: [], besideDefinitions: [], attached: [] });
        } finally {
            vi.unstubAllEnvs();
            await app.close();
        }
    });
});
