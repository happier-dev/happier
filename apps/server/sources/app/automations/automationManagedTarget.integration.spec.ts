import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AutomationDefinitionListResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { db } from '@/storage/db';
import { logger } from '@/utils/logging/log';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { createAutomation, updateAutomation, reconcileAutomationDefinition, listAutomationDefinitionsPage } from './automationCrudService';
import { toAutomationDefinitionListItemApiDto } from './automationApiProjection';

describe('managed Automation target custody (SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'automgt1-', env: { HAPPIER_WEB_LATENCY_TRACE: '1' } }); });
    afterAll(async () => { await harness?.close(); });

    it('selects one target plus unknown fallback among 1,000 indexed unrelated rows through the real route', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const managedTarget = { homeId: 'home-1', managedId: 'managed-1' };
        const selectedId = randomUUID();
        const unknownId = randomUUID();
        const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/private/path', prompt: 'private content' });
        const row = (id: string, owner = account.id) => ({ id, accountId: owner, name: 'Fixture',
            templateCiphertext: JSON.stringify(recipe), templateVersion: 1, managedTargetIndexed: true,
            managedTargetHomeId: 'unrelated-home', managedTargetManagedId: 'unrelated-managed' });
        await db.automation.createMany({ data: [
            ...Array.from({ length: 1000 }, () => row(randomUUID())),
            { ...row(selectedId), scopeSessionId: 'session-source', managedTargetHomeId: managedTarget.homeId, managedTargetManagedId: managedTarget.managedId },
            { ...row(unknownId), managedTargetIndexed: false, managedTargetHomeId: null, managedTargetManagedId: null },
            { ...row(randomUUID(), other.id), managedTargetHomeId: managedTarget.homeId, managedTargetManagedId: managedTarget.managedId },
            { ...row(randomUUID()), managedTargetHomeId: managedTarget.homeId, managedTargetManagedId: managedTarget.managedId, deletedAt: new Date() },
        ] });
        await withAuthenticatedTestApp(app => registerAutomationV3Routes(app), async app => {
            const read = async (payload: object) => {
                const response = await app.inject({ method: 'POST', url: '/v3/automations/query', headers: { 'x-test-user-id': account.id }, payload });
                expect(response.statusCode, response.body).toBe(200);
                return AutomationDefinitionListResponseSchema.parse(response.json());
            };
            const page = await read({ managedTarget, includeUnindexedManagedTargets: true });
            expect(page.automations.map(item => item.id).sort()).toEqual([selectedId, unknownId].sort());
            expect(page.nextCursor).toBeNull();
            expect(page.automations.find(item => item.id === selectedId)).toMatchObject({ managedTarget });
            expect(page.automations.find(item => item.id === unknownId)).not.toHaveProperty('managedTarget');
            // Its owner's list carries the recipe: the private name is inside it (263571943a8).
            for (const item of page.automations) expect(item).toMatchObject({ executionRecipe: { v: 2, templateVersion: 1 } });
            expect((await read({ managedTargetUnindexed: true })).automations.map(item => item.id)).toEqual([unknownId]);
            const first = await read({ managedTarget, includeUnindexedManagedTargets: true, limit: 1 });
            const second = await read({ managedTarget, includeUnindexedManagedTargets: true, limit: 1, cursor: first.nextCursor });
            expect([...first.automations, ...second.automations].map(item => item.id).sort()).toEqual([selectedId, unknownId].sort());
            expect(second.nextCursor).toBeNull();
            for (const payload of [{ includeUnindexedManagedTargets: true }, { managedTarget, scopeSessionId: 'session' }, { managedTargte: managedTarget }]) {
                const response = await app.inject({ method: 'POST', url: '/v3/automations/query', headers: { 'x-test-user-id': account.id }, payload });
                expect(response.statusCode).toBe(400);
            }
        });
    });

    it('keeps relationship writes inside recipe CAS and preserves old-client rewrites as unknown', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const managedTarget = { homeId: 'home-cas', managedId: 'managed-cas' };
        const recipe = (templateVersion: number) => createAutomationWorkflowRecipeFixture({ templateVersion, directory: '/private/path', prompt: 'private content' });
        const input = { automationId: randomUUID(), name: 'Custody', enabled: false, assignments: [], triggers: [],
            executionRecipe: { ...recipe(1), managedTarget } };
        const created = await createAutomation({ accountId: account.id, input });
        expect(toAutomationDefinitionListItemApiDto(created, null)).toMatchObject({ managedTarget });
        expect((await createAutomation({ accountId: account.id, input })).templateVersion).toBe(1);
        const legacyRewrite = await updateAutomation({ accountId: account.id, automationId: created.id,
            expectedTemplateVersion: 1, input: { executionRecipe: recipe(2) } });
        expect(legacyRewrite).toMatchObject({ managedTargetIndexed: false, managedTargetHomeId: managedTarget.homeId, managedTargetManagedId: managedTarget.managedId });
        expect(toAutomationDefinitionListItemApiDto(legacyRewrite!, null)).not.toHaveProperty('managedTarget');
        expect((await listAutomationDefinitionsPage({ accountId: account.id, managedTarget })).automations).toEqual([]);
        expect((await listAutomationDefinitionsPage({ accountId: account.id, managedTarget, includeUnindexedManagedTargets: true })).automations.map(item => item.id)).toEqual([created.id]);
        await expect(updateAutomation({ accountId: account.id, automationId: created.id,
            expectedTemplateVersion: 1, input: { executionRecipe: { ...recipe(2), managedTarget: null } } })).rejects.toThrow();
        const current = await reconcileAutomationDefinition({ accountId: account.id, automationId: created.id, input: {
            expectedTemplateVersion: 2, name: 'Custody', description: null, enabled: false, assignments: [], triggers: [], removedTriggers: [],
            executionRecipe: { ...recipe(3), managedTarget: null },
        } });
        expect(current).toMatchObject({ managedTargetIndexed: true, managedTargetHomeId: null, managedTargetManagedId: null });
        expect(toAutomationDefinitionListItemApiDto(current!, null)).toHaveProperty('managedTarget', null);
        expect((await listAutomationDefinitionsPage({ accountId: account.id, managedTargetUnindexed: true })).automations).toEqual([]);
        const replacement = { homeId: 'home-next', managedId: 'managed-next' };
        const replaced = await updateAutomation({ accountId: account.id, automationId: created.id,
            expectedTemplateVersion: 3, input: { executionRecipe: { ...recipe(4), managedTarget: replacement } } });
        expect(toAutomationDefinitionListItemApiDto(replaced!, null)).toMatchObject({ managedTarget: replacement });
    });

    it('recipe-only update preserves a newer metadata edit and every assignment and trigger', async () => {
        const accountId = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId, metadata: '{}' } });
        const recipe = (templateVersion: number) => createAutomationWorkflowRecipeFixture({ templateVersion, directory: '/private', prompt: 'private' });
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const created = await createAutomation({ accountId, input: {
            automationId: randomUUID(), name: 'Before', enabled: false, executionRecipe: recipe(1),
            assignments: [{ machineId, enabled: true, priority: 3 }],
            triggers: [{ triggerId, trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } } }],
        } });
        const renamed = await updateAutomation({ accountId, automationId: created.id, expectedTemplateVersion: 1,
            input: { name: 'Renamed', enabled: true } });
        expect(renamed?.templateVersion).toBe(1);
        const managedTarget = { homeId: 'updated-home', managedId: 'updated-managed' };
        const patched = await updateAutomation({ accountId, automationId: created.id, expectedTemplateVersion: 1,
            input: { executionRecipe: { ...recipe(2), managedTarget } } });
        expect(patched).toMatchObject({ name: 'Renamed', enabled: true, templateVersion: 2,
            managedTargetIndexed: true, managedTargetHomeId: managedTarget.homeId, managedTargetManagedId: managedTarget.managedId });
        expect(patched?.assignments).toEqual(renamed?.assignments);
        expect(patched?.triggers.map(trigger => ({ id: trigger.id, revision: trigger.revision, enabled: trigger.enabled })))
            .toEqual([{ id: triggerId, revision: 0, enabled: true }]);
        await expect(updateAutomation({ accountId, automationId: created.id, expectedTemplateVersion: 1,
            input: { executionRecipe: { ...recipe(2), managedTarget: null } } })).rejects.toThrow();
    });

    it('reports legacyBackfillPending accurately on /v3/automations/worker/assignments for indexed, unindexed, and legacy sessionLifecycle definitions', async () => {
        const accountId = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId, metadata: '{}' } });
        const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/private', prompt: 'private' });
        const indexed = await createAutomation({ accountId, input: {
            automationId: randomUUID(), name: 'Current', enabled: true, executionRecipe: { ...recipe, managedTarget: null },
            assignments: [{ machineId, enabled: true, priority: 0 }], triggers: [],
        } });

        await withAuthenticatedTestApp((app) => registerAutomationV3Routes(app, {
            verifyPublisher: async () => ({
                machineId,
                installationId: 'inst-backfill-route-test',
                requestNonce: 'nonce-1',
                proofExpiresAt: new Date(Date.now() + 60_000),
            }),
        }), async app => {
            const headers = { 'x-test-user-id': accountId };
            const fetchAssignments = async (includeLegacyBackfillPending?: boolean) => {
                const query = new URLSearchParams({ machineId });
                if (includeLegacyBackfillPending !== undefined) {
                    query.set('includeLegacyBackfillPending', String(includeLegacyBackfillPending));
                }
                const previousLogLevel = logger.level;
                logger.level = 'trace';
                let legacyExistenceReads = 0;
                const trace = vi.spyOn(logger, 'trace').mockImplementation((record: unknown) => {
                    if (typeof record === 'object' && record !== null && 'phase' in record
                        && record.phase === 'db.Automation.findFirst') legacyExistenceReads++;
                });
                try {
                    const response = await app.inject({
                        method: 'GET',
                        url: `/v3/automations/worker/assignments?${query}`,
                        headers,
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    expect(legacyExistenceReads).toBe(includeLegacyBackfillPending === false ? 0 : 3);
                    return response.json() as Record<string, unknown>;
                } finally {
                    trace.mockRestore();
                    logger.level = previousLogLevel;
                }
            };

            // Indexed current definition only -> no boot backfill scan needed.
            expect((await fetchAssignments()).legacyBackfillPending).toBe(false);

            // An unindexed Automation flips legacyBackfillPending -> true.
            const unindexedId = randomUUID();
            await db.automation.create({
                data: {
                    id: unindexedId, accountId, name: 'Unindexed', enabled: true,
                    templateVersion: 1, templateCiphertext: JSON.stringify(recipe), managedTargetIndexed: false,
                },
            });
            const startup = await fetchAssignments(true);
            expect(startup.legacyBackfillPending).toBe(true);
            expect(await fetchAssignments()).toEqual(startup);
            const { legacyBackfillPending: _pending, ...projection } = startup;
            expect(await fetchAssignments(false)).toEqual(projection);

            // Resolve unindexed row -> back to false.
            await db.automation.update({ where: { id: unindexedId }, data: { managedTargetIndexed: true } });
            expect((await fetchAssignments()).legacyBackfillPending).toBe(false);

            // A legacy sessionLifecycle trigger (definitionEnvelope === null) flips legacyBackfillPending -> true.
            const legacyTriggerId = randomUUID();
            await db.automationTrigger.create({
                data: {
                    id: legacyTriggerId,
                    automationId: indexed.id,
                    kind: 'sessionLifecycle',
                    enabled: true,
                    revision: 1,
                    definitionEnvelope: null,
                    sessionLifecycleEventsJson: JSON.stringify(['parentTurnCompleted']),
                    sessionLifecyclePolicyKind: 'nextMatches',
                    sessionLifecycleMatchCount: 1,
                    remainingOccurrences: 1,
                    sourceSessionId: 'legacy-session-1',
                },
            });
            expect((await fetchAssignments()).legacyBackfillPending).toBe(true);

            await db.automationTrigger.update({ where: { id: legacyTriggerId }, data: { definitionEnvelope: '{"migrated":true}' } });
            expect((await fetchAssignments()).legacyBackfillPending).toBe(false);
        });
    });
});
