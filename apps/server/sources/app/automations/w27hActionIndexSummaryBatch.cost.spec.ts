import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import {
    markSharedWorkflowTriggerSummariesChangedInTx,
    readAutomationActionIndex,
} from './automationSharedWorkflowSummaries';

async function recordPrismaRequests<T>(work: () => Promise<T>) {
    const requests: Array<{ model?: string; action: string; args: unknown }> = [];
    const stop = observeSqliteRequests({
        before: (request) => {
            requests.push({ model: request.model, action: request.action, args: request.args });
        },
    });
    try {
        const result = await work();
        return { result, requests };
    } finally {
        stop();
    }
}

describe('W27-H cost contract: shared Workflow trigger summaries batch & Action index discovery', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'w27h-action-index-summary-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1' },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('batches team recipient resolution in markSharedWorkflowTriggerSummariesChangedInTx in O(1) queries instead of N+1', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const teammate = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });

        const team = await db.team.create({
            data: {
                id: randomUUID(),
                name: 'W27H Core Team',
            },
        });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: 'owner', status: 'active' },
                { teamId: team.id, accountId: teammate.id, role: 'member', status: 'active' },
            ],
        });

        const automationIds: string[] = [];
        const workflowIds: string[] = [];
        const batchSize = 8;

        for (let i = 0; i < batchSize; i += 1) {
            const workflowId = randomUUID();
            workflowIds.push(workflowId);
            await db.artifact.create({
                data: {
                    id: workflowId,
                    accountId: owner.id,
                    headerVersion: 1,
                    bodyVersion: 1,
                    header: Buffer.from([1]),
                    body: Buffer.from([1]),
                    dataEncryptionKey: Buffer.from([1]),
                },
            });
            await db.artifactGrant.create({
                data: {
                    artifactId: workflowId,
                    principalKind: 'team',
                    teamId: team.id,
                    accessLevel: 'view',
                    createdByAccountId: owner.id,
                },
            });
            const automationId = randomUUID();
            automationIds.push(automationId);
            const recipe = createAutomationWorkflowRecipeFixture({
                templateVersion: 1,
                directory: '/tmp/w27h',
                prompt: `Run shared workflow ${i}`,
            });
            const recipeWithTeam = {
                ...recipe,
                workflow: recipe.workflow.t === 'plain' && recipe.workflow.v !== null && typeof recipe.workflow.v === 'object'
                    ? { t: 'plain' as const, v: { ...(recipe.workflow.v as Record<string, unknown>), visibleTeamId: team.id } }
                    : recipe.workflow,
            };
            await db.automation.create({
                data: {
                    id: automationId,
                    accountId: owner.id,
                    workflowDefinitionId: workflowId,
                    name: `Shared workflow ${i}`,
                    enabled: true,
                    templateVersion: 1,
                    templateCiphertext: JSON.stringify(recipeWithTeam),
                },
            });
        }

        const observed = await recordPrismaRequests(async () => {
            await inTx(async (tx) => {
                await markSharedWorkflowTriggerSummariesChangedInTx(tx, automationIds);
            });
        });

        const artifactGrantReads = observed.requests.filter(
            (req) => req.model === 'ArtifactGrant' && req.action === 'findMany',
        ).length;
        const teamMembershipReads = observed.requests.filter(
            (req) => req.model === 'TeamMembership' && req.action === 'findMany',
        ).length;

        // Correctness: teammate received AccountChange notifications for all 8 shared workflows; outsider received 0.
        const teammateChanges = await db.accountChange.findMany({
            where: { accountId: teammate.id, kind: 'artifact', entityId: { in: workflowIds } },
            select: { entityId: true },
        });
        expect(new Set(teammateChanges.map((row) => row.entityId)).size).toBe(batchSize);

        const outsiderChanges = await db.accountChange.findMany({
            where: { accountId: outsider.id, kind: 'artifact', entityId: { in: workflowIds } },
            select: { entityId: true },
        });
        expect(outsiderChanges).toHaveLength(0);

        // Before fix: N=8 loop fired 8 separate ArtifactGrant + 8 Artifact + 8 TeamMembership queries.
        // After fix: batched O(1) queries (<= 2 ArtifactGrant reads, <= 2 TeamMembership reads).
        expect(artifactGrantReads).toBeLessThanOrEqual(2);
        expect(teamMembershipReads).toBeLessThanOrEqual(2);
    });

    it('reads Action index candidate artifacts via separate indexed arms rather than an OR of correlated grants', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const workflowId = randomUUID();
        await db.artifact.create({
            data: {
                id: workflowId,
                accountId: owner.id,
                headerVersion: 1,
                bodyVersion: 2,
                header: Buffer.from([1]),
                body: Buffer.from([1]),
                dataEncryptionKey: Buffer.from([1]),
            },
        });
        await db.artifactGrant.create({
            data: {
                artifactId: workflowId,
                principalKind: 'account',
                accountId: reader.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });
        const automationId = randomUUID();
        const triggerId = randomUUID();
        await db.automation.create({
            data: {
                id: automationId,
                accountId: owner.id,
                workflowDefinitionId: workflowId,
                name: 'Shared action trigger',
                enabled: true,
                templateVersion: 1,
                templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({
                    templateVersion: 1,
                    directory: '/tmp/w27h',
                    prompt: 'Shared action trigger',
                })),
                triggers: {
                    create: {
                        id: triggerId,
                        kind: 'action',
                        revision: 1,
                        enabled: true,
                        actionId: 'session.archive',
                        actionIdsJson: JSON.stringify(['session.archive']),
                        phase: 'after',
                        subjectKind: 'machine',
                        subjectKey: 'machine:home:m-1',
                        reachesOthers: true,
                        definitionEnvelope: JSON.stringify({
                            t: 'workflow',
                            revision: { headerVersion: 1, bodyVersion: 2 },
                            content: { t: 'encrypted', c: 'sealed' },
                        }),
                    },
                },
            },
        });

        const observed = await recordPrismaRequests(async () => {
            return await readAutomationActionIndex({ accountId: reader.id });
        });

        // Correctness: reader sees the shared action trigger row.
        expect(observed.result.rows).toHaveLength(1);
        expect(observed.result.rows[0]?.automationId).toBe(automationId);

        // Cost contract: no single Artifact.findMany mixes correlated `grants` arms inside an `OR` branch.
        const hasGrantsInsideOr = (node: unknown): boolean => {
            if (!node || typeof node !== 'object') return false;
            if (Array.isArray(node)) return node.some(hasGrantsInsideOr);
            const record = node as Record<string, unknown>;
            if (Array.isArray(record.OR) && JSON.stringify(record.OR).includes('"grants"')) return true;
            return Object.values(record).some(hasGrantsInsideOr);
        };
        const hasCorrelatedGrantOr = observed.requests.some((req) => (
            req.model === 'Artifact' && req.action === 'findMany' && hasGrantsInsideOr(req.args)
        ));
        expect(hasCorrelatedGrantOr).toBe(false);
    });
});
