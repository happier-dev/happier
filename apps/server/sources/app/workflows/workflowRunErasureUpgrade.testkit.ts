import { cp, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { decodeBase64 } from 'privacy-kit';
import { expect, it } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { deriveArtifactStoredKindV1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { sealWorkflowRunAcceptedEnvelopesV1 } from '@happier-dev/protocol/workflows';
import { WorkflowDefinitionArtifactHeaderV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';

import { deleteArtifact } from '@/app/artifacts/artifactWriteService';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import type { RetentionPolicy } from '@/app/retention/config/retentionPolicyTypes';
import { createAutomationRunRetentionRule } from '@/app/retention/rules/automationRunRetentionRule';
import { db } from '@/storage/db';
import { prismaRuntime } from '@/storage/prisma';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { cancelWorkflowRun, getWorkflowRun, getWorkflowRunControl, listWorkflowRuns, resolveAutomationWorkflowAcceptedSnapshot,
    WorkflowRunServiceError } from './workflowRunService';

export const DETACHMENT_MIGRATION = '20261222203000_automation_run_receipt_detachment';
const FINISHED_AT = '2026-12-01T00:00:00.000Z';
const REQUESTER = { name: 'Erased Requester', avatar: { path: 'avatars/erased-requester.png', width: 1, height: 1, thumbhash: 'x' } };

/** The migration tree a Home had before Runs could be detached from their Account. */
export async function copyMigrationsBeforeDetachment(provider: 'postgres' | 'sqlite'): Promise<{ current: string; previous: string; remove: () => Promise<void> }> {
    const current = resolve(process.cwd(), provider === 'sqlite' ? 'prisma/sqlite/migrations' : 'prisma/migrations');
    const root = await mkdtemp(join(tmpdir(), 'happier-before-detachment-'));
    const previous = join(root, 'migrations');
    await mkdir(previous);
    for (const name of await readdir(current)) {
        if (name < DETACHMENT_MIGRATION || name === 'migration_lock.toml') await cp(join(current, name), join(previous, name), { recursive: true });
    }
    return { current, previous, remove: () => rm(root, { recursive: true, force: true }) };
}

async function seedAccounts() {
    const requester = await db.account.create({ data: { encryptionMode: 'plain', ...REQUESTER } });
    const survivor = await db.account.create({ data: { encryptionMode: 'plain' } });
    const team = await db.team.create({ data: { name: 'Receipt owners' } });
    await db.teamMembership.createMany({ data: [
        { teamId: team.id, accountId: requester.id, role: 'admin' },
        { teamId: team.id, accountId: survivor.id, role: 'owner' },
    ] });
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: requester.id, installationId: crypto.randomUUID(),
        metadata: encodePlainMachineStoredContent({ host: 'workflow-test', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }), metadataVersion: 1,
        dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)) } });
    const createWorkflow = async (owner: { accountId: string } | { ownerTeamId: string; teamEncryptionMode: 'plain' }) => {
        const id = crypto.randomUUID();
        const header = WorkflowDefinitionArtifactHeaderV1Schema.parse({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
            definitionId: id, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Workflow' } });
        await db.artifact.create({ data: { id, ...owner, kind: deriveArtifactStoredKindV1(header),
            header: new Uint8Array(decodeBase64(encodePlainArtifactStoredContent(header))),
            body: new Uint8Array(decodeBase64(encodePlainArtifactStoredContent({}))),
            dataEncryptionKey: new Uint8Array(decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)) } });
        return id;
    };
    const teamWorkflowId = await createWorkflow({ ownerTeamId: team.id, teamEncryptionMode: 'plain' });
    const personalWorkflowId = await createWorkflow({ accountId: requester.id });
    await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: personalWorkflowId, teamId: team.id,
        accessLevel: 'view', createdByAccountId: requester.id } });
    return { requester, survivor, team, machine, teamWorkflowId, personalWorkflowId };
}
type Seed = Awaited<ReturnType<typeof seedAccounts>>;

const definition = { version: 1 as const, inputs: [], defaults: {}, blocks: [{ kind: 'wait' as const, id: 'retain-content',
    document: { text: 'Keep the Team result', references: [], attachments: [] }, result: { kind: 'text' as const } }] };

async function sealAccepted(seed: Seed, runId: string, sourceArtifactId: string) {
    const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({ definition, context: {
        source: { kind: 'inline', sourceArtifactId }, inputs: {}, machineId: seed.machine.id, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: seed.machine.id, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
    } });
    return sealWorkflowRunAcceptedEnvelopesV1({ mode: 'plain', accountId: seed.requester.id, runId, acceptedSnapshot }).acceptedEnvelope;
}

/** Written as the previous Server left it. The current client would name columns this table does not have yet. */
async function insertPreviousReceipt(seed: Seed, sourceArtifactId: string) {
    const runId = crypto.randomUUID();
    const acceptedEnvelope = await sealAccepted(seed, runId, sourceArtifactId);
    const at = new Date(FINISHED_AT);
    const quote = process.env.HAPPIER_DB_PROVIDER === 'mysql' ? '`' : '"';
    const names = (...values: string[]) => prismaRuntime.raw(values.map(value => `${quote}${value}${quote}`).join(', '));
    await db.$executeRaw`INSERT INTO ${names('AutomationRun')} (${names('id', 'accountId', 'originKind', 'causeKind', 'state',
        'workflowCustodyState', 'sourceArtifactId', 'visibleTeamId', 'workflowAcceptedSnapshotEnvelope',
        'scheduledAt', 'dueAt', 'finishedAt', 'createdAt', 'updatedAt')})
        VALUES (${runId}, ${seed.requester.id}, 'direct', NULL, 'succeeded', 'settled', ${sourceArtifactId}, ${seed.team.id},
        ${acceptedEnvelope}, ${at}, ${at}, ${at}, ${at}, ${at})`;
    await db.automationRunAssignment.create({ data: { runId, machineId: seed.machine.id, priority: 0 } });
    return { runId, acceptedEnvelope };
}

/** RED runs without the column. */
const linkedTo = (accountId: string) => 'linkedAccountId' in db.automationRun.fields ? { linkedAccountId: accountId } : {};

async function createScheduledRun(seed: Seed, sourceArtifactId: string, finished: boolean) {
    const runId = crypto.randomUUID();
    const automation = await db.automation.create({ data: { accountId: seed.requester.id, name: 'Nightly', targetType: null, templateCiphertext: '{}' } });
    const definitionEnvelope = JSON.stringify({ t: 'plain', v: { definition, source: { definitionId: sourceArtifactId, revision: '1' } } });
    const at = new Date(FINISHED_AT);
    await db.automationRun.create({ data: { id: runId, accountId: seed.requester.id, ...linkedTo(seed.requester.id), originKind: 'automation', automationId: automation.id,
        state: 'claimed', causeKind: 'trigger', causeTriggerKind: 'schedule', triggerId: crypto.randomUUID(), causeTriggerRevision: 1,
        causeOccurredAt: at, causeScheduledFor: at, occurrenceKey: runId.replaceAll('-', '').padEnd(43, 'A'), scheduledAt: at, dueAt: at,
        claimedByMachineId: seed.machine.id, executionInputEnvelope: definitionEnvelope, workflowCustodyState: 'pending',
        assignments: { create: { machineId: seed.machine.id, priority: 0 } } }, select: { id: true } });
    const acceptedEnvelope = await sealAccepted(seed, runId, sourceArtifactId);
    const { seq } = await db.account.findUniqueOrThrow({ where: { id: seed.requester.id }, select: { seq: true } });
    // The product owner freezes the Team on the scheduled Run.
    await resolveAutomationWorkflowAcceptedSnapshot({ accountId: seed.requester.id, runId, automationId: automation.id, machineId: seed.machine.id,
        expectedAttempt: 0, expectedRevision: 0, definitionEnvelope, acceptedEnvelope, sourceArtifactId, visibleTeamId: seed.team.id,
        accountCurrentness: { mode: 'plain', version: seq, contentKeyFingerprint: null } });
    // Settlement belongs to the Machine worker. Only its stored outcome matters here.
    // The start input names its sender, as a chat or webhook start does.
    const personalStart = JSON.stringify({ t: 'plain', v: { sender: { displayName: REQUESTER.name, avatar: REQUESTER.avatar.path } } });
    if (finished) await db.automationRun.update({ where: { id: runId }, data: { state: 'succeeded', workflowCustodyState: 'settled', finishedAt: at,
        executionInputEnvelope: personalStart, errorMessage: personalStart, summaryCiphertext: personalStart }, select: { id: true } });
    return { runId, acceptedEnvelope };
}

export async function seedBeforeUpgrade() {
    const seed = await seedAccounts();
    return { seed, previousTeam: await insertPreviousReceipt(seed, seed.teamWorkflowId),
        previousPersonal: await insertPreviousReceipt(seed, seed.personalWorkflowId) };
}

export async function finishRunsAndEraseRequester({ seed, previousTeam, previousPersonal }: Awaited<ReturnType<typeof seedBeforeUpgrade>>,
    beforeErasure?: (seed: Seed) => Promise<void>) {
    const scheduledTeam = await createScheduledRun(seed, seed.teamWorkflowId, true);
    const scheduledPersonal = await createScheduledRun(seed, seed.personalWorkflowId, true);
    const unfinishedTeam = await createScheduledRun(seed, seed.teamWorkflowId, false);
    const before = await getWorkflowRun({ accountId: seed.survivor.id, runId: scheduledTeam.runId });
    await beforeErasure?.(seed);
    const erasure = await deleteAccountForErasure({ accountId: seed.requester.id });
    return { seed, previousTeam, previousPersonal, scheduledTeam, scheduledPersonal, unfinishedTeam, before, erasure };
}

export function describeErasedRequesterReceipts(read: () => Awaited<ReturnType<typeof finishRunsAndEraseRequester>>): void {
    it.each(['previousTeam', 'scheduledTeam'] as const)('keeps the %s receipt readable for the Team', async key => {
        const { seed, before, erasure, [key]: receipt } = read();
        expect(erasure).toMatchObject({ status: 'deleted' });
        expect(await db.account.count({ where: { id: seed.requester.id } })).toBe(0);
        const reader = { accountId: seed.survivor.id, runId: receipt.runId };
        await expect(getWorkflowRun(reader)).resolves.toMatchObject({ acceptedEnvelope: receipt.acceptedEnvelope,
            run: { id: receipt.runId, state: 'succeeded', ownerAccountId: seed.requester.id },
            keyCensus: { encryptionMode: 'plain', ownerAccountCurrentness: { mode: 'plain', contentKeyFingerprint: null } } });
        await expect(getWorkflowRunControl({ ...reader, projection: 'control' })).resolves.toMatchObject({ run: { state: 'succeeded' } });
        await expect(cancelWorkflowRun({ ...reader, expectedRevision: before.run.revision })).rejects.toBeInstanceOf(WorkflowRunServiceError);
    });

    it('deletes the erased person’s own and unfinished Runs and lists only the kept receipts', async () => {
        const { seed, previousTeam, previousPersonal, scheduledTeam, scheduledPersonal, unfinishedTeam } = read();
        const rows = await db.automationRun.findMany({ where: { accountId: seed.requester.id }, select: { id: true, automationId: true } });
        expect(rows.map(row => row.id).sort()).toEqual([previousTeam.runId, scheduledTeam.runId].sort());
        expect(rows.every(row => row.automationId === null)).toBe(true);
        expect(await db.automation.count({ where: { accountId: seed.requester.id } })).toBe(0);
        for (const { runId } of [previousPersonal, scheduledPersonal, unfinishedTeam]) {
            await expect(getWorkflowRun({ accountId: seed.survivor.id, runId })).rejects.toMatchObject({ code: 'run_not_found' });
        }
        const listed = await listWorkflowRuns({ accountId: seed.survivor.id, sourceArtifactId: seed.teamWorkflowId, pageByteLimit: 1_000_000 });
        expect(listed.runs.map(run => run.id).sort()).toEqual([previousTeam.runId, scheduledTeam.runId].sort());
    });

    it('stores neither the erased person’s name nor picture with a kept receipt', async () => {
        const rows = await db.automationRun.findMany({ where: { accountId: read().seed.requester.id },
            include: { events: true, assignments: true, workflowInvocations: { include: { destinations: true } } } });
        expect(rows).toHaveLength(2);
        const stored = JSON.stringify(rows, (_key, value) => typeof value === 'bigint' ? value.toString() : value);
        expect(stored).not.toContain(REQUESTER.name);
        expect(stored).not.toContain(REQUESTER.avatar.path);
    });

    it('stops showing a kept receipt when a Team owner deletes its Workflow', async () => {
        const { seed, previousTeam, scheduledTeam } = read();
        const shown = () => Promise.allSettled([previousTeam, scheduledTeam].map(({ runId }) =>
            getWorkflowRun({ accountId: seed.survivor.id, runId })));
        expect((await shown()).map(result => result.status)).toEqual(['fulfilled', 'fulfilled']);
        await expect(deleteArtifact({ actorUserId: seed.survivor.id, artifactId: seed.teamWorkflowId })).resolves.toMatchObject({ ok: true });
        expect(await shown()).toMatchObject([1, 2].map(() => ({ status: 'rejected', reason: { code: 'run_not_found' } })));
    });

    it('expires a kept receipt only under the Home’s own retention limit', async () => {
        const { seed } = read();
        const sweep = (automationRuns: RetentionPolicy['domains']['automationRuns']) => {
            const policy = readRetentionPolicyFromEnv({});
            return createAutomationRunRetentionRule().run({ now: new Date('2027-06-01T00:00:00.000Z'), dryRun: false, batchSize: 100,
                maxDeletesPerRulePerRun: 100, policy: { ...policy, enabled: true, domains: { ...policy.domains, automationRuns } } });
        };
        const kept = () => db.automationRun.count({ where: { accountId: seed.requester.id } });
        await sweep({ mode: 'keep_forever' });
        expect(await kept()).toBe(2);
        await sweep({ mode: 'delete_older_than', days: 90 });
        expect(await kept()).toBe(0);
    });
}
