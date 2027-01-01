import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';

import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import type { WorkflowRunCustodyState } from '@/storage/enums.generated';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { readPendingFollowReceivers } from './pendingFollowReceivers';
import { readSessionManagerFinishedPersonRouteInTx } from './sessionManagerService';
import {
    admitSessionFollowRelationsForInputInTx,
    authorizeSessionFollowSourceKeyPreparer,
    listOtherSessionFollowers,
    listSessionFollowSources,
    projectSessionFollowSourceForRunnerInTx,
    setOtherSessionFollowSource,
} from './sessionFollowEdgeService';
import { sourceKeyForSessionFollowSourceV1 } from './sessionFollowSourceIdentity';

type TxAndSqlMeasurement<T> = Readonly<{
    result: T;
    totalOps: number;
    totalTxOps: number;
    maxConcurrentTxOps: number;
    overlaps: readonly string[];
    countForModel: (model: string) => number;
    countFor: (model: string, action: string) => number;
    countsSnapshot: Readonly<Record<string, number>>;
}>;

/**
 * Observes real Prisma SQLite requests across every interactive transaction
 * (`inTx` / `inReadSnapshot`) and records both peak per-tx concurrency
 * (`maxConcurrentTxOps`) and exact per-model / per-action SQL counts.
 */
async function measureTxAndSql<T>(label: string, fn: () => Promise<T>): Promise<TxAndSqlMeasurement<T>> {
    const inFlightByTx = new Map<string, string[]>();
    const countsByModel = new Map<string, number>();
    const countsByModelAction = new Map<string, number>();
    let totalOps = 0;
    let totalTxOps = 0;
    let maxConcurrentTxOps = 0;
    const overlaps: string[] = [];

    const stop = observeSqliteRequests({
        before: (req) => {
            totalOps += 1;
            const model = req.model ?? 'raw';
            const opName = `${model}.${req.action}`;
            countsByModel.set(model, (countsByModel.get(model) ?? 0) + 1);
            countsByModelAction.set(opName, (countsByModelAction.get(opName) ?? 0) + 1);
            if (!req.transactionId) return;
            totalTxOps += 1;
            const active = inFlightByTx.get(req.transactionId) ?? [];
            active.push(opName);
            inFlightByTx.set(req.transactionId, active);
            if (active.length > maxConcurrentTxOps) {
                maxConcurrentTxOps = active.length;
            }
            if (active.length > 1) {
                overlaps.push(`${label} tx=${req.transactionId} concurrent=${active.length} [${active.join(', ')}]`);
            }
        },
        after: (req) => {
            if (!req.transactionId) return;
            const active = inFlightByTx.get(req.transactionId);
            if (!active || active.length === 0) return;
            const opName = `${req.model ?? 'raw'}.${req.action}`;
            const idx = active.lastIndexOf(opName);
            if (idx >= 0) active.splice(idx, 1);
            else active.pop();
        },
    });

    try {
        const result = await fn();
        const countsSnapshot: Record<string, number> = {};
        for (const [k, v] of [...countsByModelAction.entries()].sort(([a], [b]) => a.localeCompare(b))) {
            countsSnapshot[k] = v;
        }
        return {
            result,
            totalOps,
            totalTxOps,
            maxConcurrentTxOps,
            overlaps,
            countForModel: (model: string) => countsByModel.get(model) ?? 0,
            countFor: (model: string, action: string) => countsByModelAction.get(`${model}.${action}`) ?? 0,
            countsSnapshot,
        };
    } finally {
        stop();
    }
}

const authentication = createPresentUserSessionAccessAuthentication({ env: {} });

describe('W95A-2 Session Follow N+1 elimination, duplicate-read removal & tx serialization (SQLite)', () => {
    let harness: LightSqliteHarness;
    let previousStoragePolicy: string | undefined;

    beforeAll(async () => {
        previousStoragePolicy = process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY;
        process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = 'optional';
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-w95a2-follow-', initAuth: false });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
        if (previousStoragePolicy === undefined) delete process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY;
        else process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = previousStoragePolicy;
    });

    async function createAccount() {
        return await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' } });
    }

    async function createSession(accountId: string, overrides: Record<string, unknown> = {}) {
        return await db.session.create({
            data: {
                accountId,
                tag: `s-${randomUUID()}`,
                metadata: '{}',
                encryptionMode: 'plain',
                ...overrides,
            },
        });
    }

    async function createDiscussion(ownerAccountId: string, anchorSessionId: string, messageSeq = 5) {
        return await db.discussion.create({
            data: {
                ownerAccountId,
                encryptionMode: 'plain',
                dataEncryptionKey: Uint8Array.from(decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
                anchorV1: { kind: 'session', sessionId: anchorSessionId },
                anchorSessionId,
                creationLocalId: randomUUID(),
                creationEqualityEvidenceV1: { kind: 'plainDigest', digest: randomUUID() },
                createdByAccountId: ownerAccountId,
                titleContent: { t: 'plain', v: { v: 1, title: `Discussion ${randomUUID()}` } },
                messageSeq,
                lastMessageAt: new Date(),
            },
        });
    }

    async function createWorkflowRun(input: Readonly<{
        accountId: string;
        sourceArtifactId?: string | null;
        visibleTeamId?: string | null;
        workflowCustodyState?: WorkflowRunCustodyState | null;
        revision?: number;
    }>) {
        const now = new Date();
        return await db.automationRun.create({
            data: {
                id: randomUUID(),
                accountId: input.accountId, linkedAccountId: input.accountId,
                originKind: 'direct',
                causeKind: null,
                sourceArtifactId: input.sourceArtifactId ?? null,
                visibleTeamId: input.visibleTeamId ?? null,
                state: 'running',
                scheduledAt: now,
                dueAt: now,
                revision: input.revision ?? 4,
                workflowAcceptedSnapshotEnvelope: '{}',
                workflowCustodyState: input.workflowCustodyState === undefined ? 'pending' : input.workflowCustodyState,
            },
        });
    }

    it('resolves a finished worker through its manager edge without scanning other Sessions', async () => {
        const owner = await createAccount();
        const someoneElse = await createAccount();
        const worker = await createSession(owner.id);
        const manager = await createSession(owner.id, { active: true });
        const readRoute = () => inTx(tx => readSessionManagerFinishedPersonRouteInTx(tx, worker.id));
        await expect(readRoute()).resolves.toBeUndefined();
        await db.sessionFollowEdge.create({
            data: {
                sourceSessionId: worker.id,
                sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: worker.id }),
                destinationSessionId: manager.id,
                managerSourceSessionId: worker.id,
                relation: 'manager',
                policyJson: '{"preset":"important"}',
            },
        });

        const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
        let statements: string[];
        try {
            await expect(readRoute()).resolves.toBe('assigned');
            statements = prepare.mock.calls.map(([sql]) => sql).filter(sql => /^\s*SELECT\b/i.test(sql));
        } finally {
            prepare.mockRestore();
        }

        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: someoneElse.id, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        await db.session.update({ where: { id: manager.id }, data: { runtimeMachineTarget: {
            homeId: await getOrCreateServerIdentityId(), accountId: owner.id, sessionId: manager.id,
            machineId: machine.id, installationId: machine.installationId!,
        } } });
        await expect(readRoute()).resolves.toBe('offline');
        await db.machine.update({ where: { id: machine.id }, data: { accountId: owner.id } });
        await expect(readRoute()).resolves.toBe('assigned');
        await db.session.update({ where: { id: manager.id }, data: { archivedAt: new Date() } });
        await expect(readRoute()).resolves.toBe('offline');

        const connection = new DatabaseSync(harness.dbPath, { readOnly: true });
        try {
            const plan = statements.flatMap(sql => connection.prepare(`EXPLAIN QUERY PLAN ${sql}`)
                .all(...Array.from(sql.matchAll(/\?/g), () => null)).map(row => String(row.detail)));
            expect(plan.join('\n')).toMatch(/SEARCH .*Session.*\(id=\?\)/i);
            expect(plan.join('\n')).not.toMatch(/\bSCAN\s+(?:main\.)?Session\b/i);
        } finally {
            connection.close();
        }
    });

    it('batches workflow_run audience admission in O(1) serial SQL across N=10 viewers and preserves fail-closed cross-account/non-workflow/revoked refusal', async () => {
        const owner = await createAccount();
        const viewers = [];
        for (let i = 0; i < 10; i++) viewers.push(await createAccount());
        const outsider = await createAccount();

        const team = await db.team.create({ data: { name: `W95A2 team ${randomUUID()}` } });
        for (const viewer of viewers) {
            await db.teamMembership.create({ data: { teamId: team.id, accountId: viewer.id, role: 'member' } });
        }

        const artifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                header: new Uint8Array(decodeBase64(encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1' }))),
                body: new Uint8Array(decodeBase64(encodePlainArtifactStoredContent({}))),
                dataEncryptionKey: new Uint8Array(decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
            },
        });
        await db.artifactGrant.create({
            data: {
                principalKind: 'team',
                artifactId: artifact.id,
                teamId: team.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });

        const sharedRun = await createWorkflowRun({
            accountId: owner.id,
            sourceArtifactId: artifact.id,
            visibleTeamId: team.id,
            revision: 3,
        });
        const nonWorkflowAutomation = await db.automation.create({
            data: {
                accountId: owner.id,
                name: `W95A2 non-workflow ${randomUUID()}`,
                templateCiphertext: '{}',
            },
        });
        const nowNonWorkflow = new Date();
        const nonWorkflowRun = await db.automationRun.create({
            data: {
                id: randomUUID(),
                accountId: owner.id, linkedAccountId: owner.id,
                automationId: nonWorkflowAutomation.id,
                originKind: 'automation',
                causeKind: 'manual',
                causeOccurredAt: nowNonWorkflow,
                state: 'queued',
                scheduledAt: nowNonWorkflow,
                dueAt: nowNonWorkflow,
                revision: 2,
                workflowCustodyState: null,
            },
        });
        const privateOwnerRun = await createWorkflowRun({
            accountId: owner.id,
            revision: 2,
        });

        // Destination shared with all 10 team viewers (audience size A = 11: owner + 10 viewers)
        const sharedDestination = await createSession(owner.id);
        await db.sessionGrant.createMany({
            data: viewers.map(viewer => ({
                principalKind: 'account',
                sessionId: sharedDestination.id,
                accountId: viewer.id,
                createdByAccountId: owner.id,
                accessLevel: 'view',
                canApprovePermissions: false,
            })),
        });

        // 1A. Authorized shared team audience (A = 11): O(1) SQL + strict maxConcurrentTxOps === 1
        const attachMeasured = await measureTxAndSql('setOtherSessionFollowSource(workflow_run,A=11)', () =>
            setOtherSessionFollowSource({
                accountId: owner.id,
                destinationSessionId: sharedDestination.id,
                source: { kind: 'workflow_run', runId: sharedRun.id },
                policy: { preset: 'important' },
                authentication,
            }),
        );
        console.info('[W95A2-METRIC] setOtherSessionFollowSource(A=11)', JSON.stringify({
            maxConcurrentTxOps: attachMeasured.maxConcurrentTxOps,
            totalTxOps: attachMeasured.totalTxOps,
            automationRunQueries: attachMeasured.countForModel('AutomationRun'),
            teamMembershipQueries: attachMeasured.countForModel('TeamMembership'),
            artifactGrantQueries: attachMeasured.countForModel('ArtifactGrant'),
        }));

        expect(attachMeasured.result.ok).toBe(true);

        // Also measure direct admitSessionFollowRelationsForInputInTx on the same A = 11 destination
        const admitMeasured = await measureTxAndSql('admitRunFollowRelations(workflow_run,A=11)', () =>
            inTx(tx => admitSessionFollowRelationsForInputInTx(tx, {
                accountId: owner.id,
                destinationSessionId: sharedDestination.id,
                authentication,
                delivery: {
                    v: 1,
                    delivery: 'wake',
                    original: { source: { kind: 'workflow_run', runId: sharedRun.id }, revision: 3 },
                    event: { kind: 'needs_you', type: 'approval' },
                },
                relations: [{ source: { kind: 'workflow_run', runId: sharedRun.id }, relation: 'follower', attachedAt: 1, expectedRevision: 0 }],
            })),
        );
        console.info('[W95A2-METRIC] admitRunFollowRelations(A=11)', JSON.stringify({
            maxConcurrentTxOps: admitMeasured.maxConcurrentTxOps,
            totalTxOps: admitMeasured.totalTxOps,
            automationRunQueries: admitMeasured.countForModel('AutomationRun'),
            teamMembershipQueries: admitMeasured.countForModel('TeamMembership'),
            artifactGrantQueries: admitMeasured.countForModel('ArtifactGrant'),
        }));

        expect(attachMeasured.overlaps).toEqual([]);
        expect(attachMeasured.maxConcurrentTxOps).toBe(1);
        // Previously: 1 (canRead) + 11 (Promise.all over A=11 accounts) + 1 (baseline) + 1 (project) = 14 AutomationRun queries,
        // plus 10 TeamMembership + 10 ArtifactGrant + 10 Artifact queries.
        // Now: batched O(1) audience admission (<= 4 AutomationRun, <= 3 TeamMembership, <= 2 ArtifactGrant).
        expect(attachMeasured.countForModel('AutomationRun')).toBeLessThanOrEqual(4);
        expect(attachMeasured.countForModel('TeamMembership')).toBeLessThanOrEqual(3);
        expect(attachMeasured.countForModel('ArtifactGrant')).toBeLessThanOrEqual(2);

        expect(admitMeasured.maxConcurrentTxOps).toBe(1);
        expect(admitMeasured.overlaps).toEqual([]);
        expect(admitMeasured.countForModel('AutomationRun')).toBeLessThanOrEqual(3);
        expect(admitMeasured.countForModel('TeamMembership')).toBeLessThanOrEqual(2);

        // 1B. Cross-account security parity: outsider in destination audience MUST be refused fail-closed
        const destinationWithOutsider = await createSession(owner.id);
        await db.sessionGrant.createMany({
            data: [...viewers.slice(0, 3), outsider].map(account => ({
                principalKind: 'account',
                sessionId: destinationWithOutsider.id,
                accountId: account.id,
                createdByAccountId: owner.id,
                accessLevel: 'view',
                canApprovePermissions: false,
            })),
        });
        const outsiderRefused = await measureTxAndSql('setOtherSessionFollowSource(outsider)', () =>
            setOtherSessionFollowSource({
                accountId: owner.id,
                destinationSessionId: destinationWithOutsider.id,
                source: { kind: 'workflow_run', runId: sharedRun.id },
                policy: { preset: 'important' },
                authentication,
            }),
        );
        expect(outsiderRefused.result).toEqual({ ok: false, error: 'session_follow_source_forbidden' });
        expect(outsiderRefused.maxConcurrentTxOps).toBe(1);

        // 1C. Non-workflow run (workflowCustodyState: null) is strictly owner-only: MUST refuse shared destination
        const nonWorkflowRefused = await setOtherSessionFollowSource({
            accountId: owner.id,
            destinationSessionId: sharedDestination.id,
            source: { kind: 'workflow_run', runId: nonWorkflowRun.id },
            policy: { preset: 'important' },
            authentication,
        });
        expect(nonWorkflowRefused).toEqual({ ok: false, error: 'session_follow_source_forbidden' });

        // 1D. Private owner-only destination still admits owner-only workflow run cleanly
        const privateDestination = await createSession(owner.id);
        const privateAdmitted = await measureTxAndSql('setOtherSessionFollowSource(owner-only)', () =>
            setOtherSessionFollowSource({
                accountId: owner.id,
                destinationSessionId: privateDestination.id,
                source: { kind: 'workflow_run', runId: privateOwnerRun.id },
                policy: { preset: 'important' },
                authentication,
            }),
        );
        expect(privateAdmitted.result.ok).toBe(true);
        expect(privateAdmitted.maxConcurrentTxOps).toBe(1);

        // 1E. Revoked team grant MUST refuse shared destination fail-closed
        await db.artifactGrant.deleteMany({ where: { artifactId: artifact.id, teamId: team.id } });
        const freshSharedDestination = await createSession(owner.id);
        await db.sessionGrant.create({
            data: {
                principalKind: 'account',
                sessionId: freshSharedDestination.id,
                accountId: viewers[0]!.id,
                createdByAccountId: owner.id,
                accessLevel: 'view',
                canApprovePermissions: false,
            },
        });
        const revokedRefused = await setOtherSessionFollowSource({
            accountId: owner.id,
            destinationSessionId: freshSharedDestination.id,
            source: { kind: 'workflow_run', runId: sharedRun.id },
            policy: { preset: 'important' },
            authentication,
        });
        expect(revokedRefused).toEqual({ ok: false, error: 'session_follow_source_forbidden' });
    });

    it('batches listSessionFollowSources across K=15 discussions + K=15 workflow runs in O(1) SQL while omitting unauthorized/revoked sources', async () => {
        const owner = await createAccount();
        const colleague = await createAccount();
        const destination = await createSession(owner.id);
        const ownerAnchor = await createSession(owner.id);
        const colleagueAnchor = await createSession(colleague.id);

        const K = 15;
        const readableDiscussions = [];
        for (let i = 0; i < K; i++) {
            readableDiscussions.push(await createDiscussion(owner.id, ownerAnchor.id, 6));
        }
        const unreadableDiscussions = [
            await createDiscussion(colleague.id, colleagueAnchor.id, 6),
            await createDiscussion(colleague.id, colleagueAnchor.id, 6),
        ];

        const readableRuns = [];
        for (let i = 0; i < K; i++) {
            readableRuns.push(await createWorkflowRun({ accountId: owner.id, revision: 5 }));
        }
        const unreadableRuns = [
            await createWorkflowRun({ accountId: colleague.id, revision: 5 }),
            await createWorkflowRun({ accountId: colleague.id, revision: 5 }),
        ];

        await db.sessionFollowEdge.createMany({
            data: [
                ...[...readableDiscussions, ...unreadableDiscussions].map(discussion => ({
                    destinationSessionId: destination.id,
                    sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'discussion', discussionId: discussion.id }),
                    sourceDiscussionId: discussion.id,
                    relation: 'follower',
                    policyJson: '{"preset":"important"}',
                    deliveredTranscriptSeq: 2,
                })),
                ...[...readableRuns, ...unreadableRuns].map(run => ({
                    destinationSessionId: destination.id,
                    sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'workflow_run', runId: run.id }),
                    sourceWorkflowRunId: run.id,
                    relation: 'follower',
                    policyJson: '{"preset":"important"}',
                    deliveredWorkflowRunRevision: 2,
                })),
            ],
        });

        const measured = await measureTxAndSql('listSessionFollowSources(15d+15w+4unreadable)', () =>
            listSessionFollowSources({
                accountId: owner.id,
                destinationSessionId: destination.id,
                authentication,
            }),
        );
        console.info('[W95A2-METRIC] listSessionFollowSources(K=15d+15w)', JSON.stringify({
            maxConcurrentTxOps: measured.maxConcurrentTxOps,
            totalTxOps: measured.totalTxOps,
            discussionQueries: measured.countForModel('Discussion'),
            automationRunQueries: measured.countForModel('AutomationRun'),
            counts: measured.countsSnapshot,
        }));

        expect(measured.result.ok).toBe(true);
        if (!measured.result.ok) throw new Error(measured.result.error);
        expect(measured.maxConcurrentTxOps).toBe(1);
        expect(measured.overlaps).toEqual([]);

        // Exact visibility parity: 15 readable discussions + 15 readable workflow runs; 0 unauthorized sources leaked
        expect(measured.result.value.sources).toHaveLength(2 * K);
        const visibleDiscussionIds = new Set(
            measured.result.value.sources.flatMap(row => ('source' in row && row.source.kind === 'discussion' ? [row.source.discussionId] : [])),
        );
        const visibleRunIds = new Set(
            measured.result.value.sources.flatMap(row => ('source' in row && row.source.kind === 'workflow_run' ? [row.source.runId] : [])),
        );
        expect(visibleDiscussionIds.size).toBe(K);
        expect(visibleRunIds.size).toBe(K);
        for (const d of unreadableDiscussions) expect(visibleDiscussionIds.has(d.id)).toBe(false);
        for (const r of unreadableRuns) expect(visibleRunIds.has(r.id)).toBe(false);
        for (const row of measured.result.value.sources) {
            expect('sourceAvailability' in row ? row.sourceAvailability : null).toBe('available');
            expect(row.hasPendingUpdates).toBe(true);
            expect(row.deliveryState).toBe('eligible');
        }

        // O(1) batched SQL instead of 2K per-source N+1 queries (HEAD: >= 32 Discussion + >= 32 AutomationRun)
        expect(measured.countForModel('Discussion')).toBeLessThanOrEqual(3);
        expect(measured.countForModel('AutomationRun')).toBeLessThanOrEqual(2);
        expect(measured.countFor('Discussion', 'findUnique')).toBe(0);
        expect(measured.countFor('AutomationRun', 'findUnique')).toBe(0);

        // Cross-account refusal: unauthorized colleague cannot list owner's destination sources
        const unauthorizedList = await listSessionFollowSources({
            accountId: colleague.id,
            destinationSessionId: destination.id,
            authentication,
        });
        expect(unauthorizedList).toEqual({ ok: false, error: 'session_not_found' });
    });

    it('loads the single source row once in listOtherSessionFollowers across K=15 followers and omits private cross-account followers', async () => {
        const owner = await createAccount();
        const colleague = await createAccount();
        const anchor = await createSession(owner.id);
        const discussion = await createDiscussion(owner.id, anchor.id, 9);
        const workflowRun = await createWorkflowRun({ accountId: owner.id, revision: 7 });

        const K = 15;
        const ownerFollowers = [];
        for (let i = 0; i < K; i++) ownerFollowers.push(await createSession(owner.id));
        const privateColleagueFollowers = [await createSession(colleague.id), await createSession(colleague.id)];

        const discussionKey = sourceKeyForSessionFollowSourceV1({ kind: 'discussion', discussionId: discussion.id });
        const workflowRunKey = sourceKeyForSessionFollowSourceV1({ kind: 'workflow_run', runId: workflowRun.id });

        await db.sessionFollowEdge.createMany({
            data: [
                ...[...ownerFollowers, ...privateColleagueFollowers].map(follower => ({
                    destinationSessionId: follower.id,
                    sourceKey: discussionKey,
                    sourceDiscussionId: discussion.id,
                    relation: 'follower',
                    policyJson: '{"preset":"important"}',
                    deliveredTranscriptSeq: 3,
                })),
                ...[...ownerFollowers, ...privateColleagueFollowers].map(follower => ({
                    destinationSessionId: follower.id,
                    sourceKey: workflowRunKey,
                    sourceWorkflowRunId: workflowRun.id,
                    relation: 'follower',
                    policyJson: '{"preset":"important"}',
                    deliveredWorkflowRunRevision: 2,
                })),
            ],
        });

        const discussionMeasured = await measureTxAndSql('listOtherSessionFollowers(discussion,K=15)', () =>
            listOtherSessionFollowers({
                accountId: owner.id,
                source: { kind: 'discussion', discussionId: discussion.id },
                authentication,
            }),
        );
        console.info('[W95A2-METRIC] listOtherSessionFollowers(discussion,K=15)', JSON.stringify({
            maxConcurrentTxOps: discussionMeasured.maxConcurrentTxOps,
            totalTxOps: discussionMeasured.totalTxOps,
            discussionQueries: discussionMeasured.countForModel('Discussion'),
            discussionFindUnique: discussionMeasured.countFor('Discussion', 'findUnique'),
            discussionFindMany: discussionMeasured.countFor('Discussion', 'findMany'),
        }));

        // Measure both discussion and workflow_run before asserting so RED.log records both exact baselines
        const workflowMeasured = await measureTxAndSql('listOtherSessionFollowers(workflow_run,K=15)', () =>
            listOtherSessionFollowers({
                accountId: owner.id,
                source: { kind: 'workflow_run', runId: workflowRun.id },
                authentication,
            }),
        );
        console.info('[W95A2-METRIC] listOtherSessionFollowers(workflow_run,K=15)', JSON.stringify({
            maxConcurrentTxOps: workflowMeasured.maxConcurrentTxOps,
            totalTxOps: workflowMeasured.totalTxOps,
            automationRunQueries: workflowMeasured.countForModel('AutomationRun'),
            automationRunFindUnique: workflowMeasured.countFor('AutomationRun', 'findUnique'),
            automationRunFindMany: workflowMeasured.countFor('AutomationRun', 'findMany'),
        }));

        expect(discussionMeasured.result.ok).toBe(true);
        if (!discussionMeasured.result.ok) throw new Error(discussionMeasured.result.error);
        expect(discussionMeasured.maxConcurrentTxOps).toBe(1);
        expect(discussionMeasured.overlaps).toEqual([]);
        expect(discussionMeasured.result.value.sources).toHaveLength(K);
        const visibleDiscFollowers = new Set(discussionMeasured.result.value.sources.map(r => r.destinationSessionId));
        for (const privateFollower of privateColleagueFollowers) {
            expect(visibleDiscFollowers.has(privateFollower.id)).toBe(false);
        }
        // HEAD ran 1 (canRead) + 15 (projectOtherFollowSourceInTx loop) = 16 Discussion queries;
        // after preloading once before the follower loop: <= 2 Discussion queries total!
        expect(discussionMeasured.countForModel('Discussion')).toBeLessThanOrEqual(2);

        expect(workflowMeasured.result.ok).toBe(true);
        if (!workflowMeasured.result.ok) throw new Error(workflowMeasured.result.error);
        expect(workflowMeasured.maxConcurrentTxOps).toBe(1);
        expect(workflowMeasured.overlaps).toEqual([]);
        expect(workflowMeasured.result.value.sources).toHaveLength(K);
        const visibleRunFollowers = new Set(workflowMeasured.result.value.sources.map(r => r.destinationSessionId));
        for (const privateFollower of privateColleagueFollowers) {
            expect(visibleRunFollowers.has(privateFollower.id)).toBe(false);
        }
        // HEAD ran 1 (canRead) + 15 (projectOtherFollowSourceInTx loop) = 16 AutomationRun queries;
        // after preloading once before the follower loop: <= 2 AutomationRun queries total!
        expect(workflowMeasured.countForModel('AutomationRun')).toBeLessThanOrEqual(2);

        // Unauthorized colleague cannot inspect followers of owner's discussion or workflow run
        expect(await listOtherSessionFollowers({
            accountId: colleague.id,
            source: { kind: 'discussion', discussionId: discussion.id },
            authentication,
        })).toEqual({ ok: false, error: 'session_not_found' });
        expect(await listOtherSessionFollowers({
            accountId: colleague.id,
            source: { kind: 'workflow_run', runId: workflowRun.id },
            authentication,
        })).toEqual({ ok: false, error: 'session_not_found' });
    });

    it('maintains maxConcurrentTxOps === 1 across every Session Follow read/write transaction (pendingFollowReceivers, runner projection, key preparer, input admission, execution_run materialization)', async () => {
        const owner = await createAccount();
        const machineId = randomUUID();
        const installationId = randomUUID();
        const homeId = await getOrCreateServerIdentityId();
        await db.machine.create({
            data: {
                id: machineId,
                accountId: owner.id,
                installationId,
                active: true,
                metadata: encodePlainMachineStoredContent({}),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
            },
        });

        const sourceSessionId = randomUUID();
        const sourceSession = await createSession(owner.id, {
            id: sourceSessionId,
            seq: 2,
            runtimeMachineTarget: { homeId, accountId: owner.id, sessionId: sourceSessionId, machineId, installationId },
        });
        await db.accessKey.create({
            data: { accountId: owner.id, machineId, sessionId: sourceSession.id, data: MACHINE_PLAIN_DATA_KEY_MARKER },
        });

        const destSessionIds = [randomUUID(), randomUUID()];
        const destSessions: Array<Awaited<ReturnType<typeof createSession>>> = [];
        for (const id of destSessionIds) {
            const dest = await createSession(owner.id, {
                id,
                seq: 1,
                runtimeMachineTarget: { homeId, accountId: owner.id, sessionId: id, machineId, installationId },
            });
            await db.accessKey.create({
                data: { accountId: owner.id, machineId, sessionId: dest.id, data: MACHINE_PLAIN_DATA_KEY_MARKER },
            });
            await db.sessionFollowEdge.create({
                data: {
                    destinationSessionId: dest.id,
                    sourceSessionId: sourceSession.id,
                    sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: sourceSession.id }),
                    policyJson: '{"preset":"important"}',
                    deliveredTranscriptSeq: 0,
                },
            });
            destSessions.push(dest);
        }

        // 4A. readPendingFollowReceivers (pendingFollowReceivers.ts:32 & 114)
        const pendingMeasured = await measureTxAndSql('readPendingFollowReceivers', () =>
            readPendingFollowReceivers({ accountId: owner.id, machineId, installationId, authentication }),
        );
        console.info('[W95A2-METRIC] readPendingFollowReceivers', JSON.stringify({
            maxConcurrentTxOps: pendingMeasured.maxConcurrentTxOps,
            totalTxOps: pendingMeasured.totalTxOps,
        }));

        // 4B. projectSessionFollowSourceForRunnerInTx (sessionFollowEdgeService.ts:223 & 253)
        const runnerMeasured = await measureTxAndSql('projectSessionFollowSourceForRunnerInTx', () =>
            inTx(tx => projectSessionFollowSourceForRunnerInTx(tx, {
                principal: {
                    kind: 'destination_runtime',
                    destinationRuntimeAccountId: owner.id,
                    authentication,
                },
                destinationSessionId: destSessions[0]!.id,
                request: {
                    v: 1,
                    sourceSessionId: sourceSession.id,
                    relation: 'follower',
                    afterTranscriptSeq: 0,
                    observedTranscriptSeq: 2,
                    limit: 10,
                },
            })),
        );
        console.info('[W95A2-METRIC] projectSessionFollowSourceForRunnerInTx', JSON.stringify({
            maxConcurrentTxOps: runnerMeasured.maxConcurrentTxOps,
            totalTxOps: runnerMeasured.totalTxOps,
        }));

        // 4C. authorizeSessionFollowSourceKeyPreparer (sessionFollowEdgeService.ts:1140)
        const keyPreparerMeasured = await measureTxAndSql('authorizeSessionFollowSourceKeyPreparer', () =>
            authorizeSessionFollowSourceKeyPreparer({
                accountId: owner.id,
                sourceSessionId: sourceSession.id,
                destinationSessionId: destSessions[0]!.id,
                authentication,
            }),
        );
        console.info('[W95A2-METRIC] authorizeSessionFollowSourceKeyPreparer', JSON.stringify({
            maxConcurrentTxOps: keyPreparerMeasured.maxConcurrentTxOps,
            totalTxOps: keyPreparerMeasured.totalTxOps,
        }));

        // 4D. admitSessionFollowRelationsForInputInTx with sourceMachineId (sessionFollowEdgeService.ts:1843)
        await db.sessionMessage.create({
            data: {
                sessionId: sourceSession.id,
                seq: 1,
                localId: 'w95a2-msg-1',
                messageRole: 'agent',
                content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Update' } } },
            },
        });
        const admitMachineMeasured = await measureTxAndSql('admitSessionFollowRelationsForInputInTx(sourceMachineId)', () =>
            inTx(tx => admitSessionFollowRelationsForInputInTx(tx, {
                accountId: owner.id,
                destinationSessionId: destSessions[0]!.id,
                sourceMachineId: machineId,
                delivery: {
                    v: 1,
                    delivery: 'wake',
                    original: {
                        sourceSessionId: sourceSession.id,
                        sourceMessage: { seq: 1, localId: 'w95a2-msg-1' },
                    },
                    event: { kind: 'update_posted' },
                },
                relations: [{ relation: 'follower' }],
            })),
        );
        console.info('[W95A2-METRIC] admitSessionFollowRelationsForInputInTx(sourceMachineId)', JSON.stringify({
            maxConcurrentTxOps: admitMachineMeasured.maxConcurrentTxOps,
            totalTxOps: admitMachineMeasured.totalTxOps,
            resultCount: admitMachineMeasured.result?.length ?? null,
        }));

        // 4E. listSessionFollowSources & listOtherSessionFollowers execution_run materialization (sessionFollowEdgeService.ts:853 & 952)
        const execRunSources = [
            { kind: 'execution_run' as const, sessionId: sourceSession.id, runId: `exec-run-a-${randomUUID()}` },
            { kind: 'execution_run' as const, sessionId: sourceSession.id, runId: `exec-run-b-${randomUUID()}` },
        ];
        // Attach 2 execution runs to destSessions[0] (for listSessionFollowSources:853)
        // and attach execRunSources[0] to both destSessions[0] & destSessions[1] (for listOtherSessionFollowers:952)
        await db.sessionFollowEdge.createMany({
            data: [
                ...execRunSources.map(src => ({
                    destinationSessionId: destSessions[0]!.id,
                    sourceKey: sourceKeyForSessionFollowSourceV1(src),
                    sourceExecutionRunSessionId: src.sessionId,
                    sourceExecutionRunId: src.runId,
                    relation: 'follower',
                    policyJson: '{"preset":"important"}',
                })),
                {
                    destinationSessionId: destSessions[1]!.id,
                    sourceKey: sourceKeyForSessionFollowSourceV1(execRunSources[0]!),
                    sourceExecutionRunSessionId: execRunSources[0]!.sessionId,
                    sourceExecutionRunId: execRunSources[0]!.runId,
                    relation: 'follower',
                    policyJson: '{"preset":"important"}',
                },
            ],
        });

        const stubApp = {
            forwardRpcForUser: async (req: Readonly<{ params: unknown }>) => {
                const params = req.params as { sessionId?: string; runId: string };
                return {
                    ok: true as const,
                    result: {
                        sessionId: params.sessionId ?? sourceSession.id,
                        runId: params.runId,
                        status: 'running',
                        terminalEventId: null,
                        attention: {
                            kind: 'permission_required',
                            requestIds: ['perm-req-1'],
                            requests: [{ requestId: 'perm-req-1', createdAt: 1 }],
                        },
                    },
                };
            },
        };

        const listSourcesExecMeasured = await measureTxAndSql('listSessionFollowSources(execution_run materialize)', () =>
            listSessionFollowSources({
                app: stubApp as never,
                accountId: owner.id,
                destinationSessionId: destSessions[0]!.id,
                sourceKinds: ['execution_run'],
                authentication,
            }),
        );
        console.info('[W95A2-METRIC] listSessionFollowSources(execution_run materialize)', JSON.stringify({
            maxConcurrentTxOps: listSourcesExecMeasured.maxConcurrentTxOps,
            totalTxOps: listSourcesExecMeasured.totalTxOps,
        }));

        const listFollowersExecMeasured = await measureTxAndSql('listOtherSessionFollowers(execution_run materialize)', () =>
            listOtherSessionFollowers({
                app: stubApp as never,
                accountId: owner.id,
                source: execRunSources[0]!,
                authentication,
            }),
        );
        console.info('[W95A2-METRIC] listOtherSessionFollowers(execution_run materialize)', JSON.stringify({
            maxConcurrentTxOps: listFollowersExecMeasured.maxConcurrentTxOps,
            totalTxOps: listFollowersExecMeasured.totalTxOps,
        }));

        expect(pendingMeasured.result).toEqual({ ok: true, v: 1, sessionIds: [...destSessionIds].sort() });
        expect(runnerMeasured.result).not.toBeNull();
        expect(keyPreparerMeasured.result).toEqual({ ok: true, value: { destinationRuntimeAccountId: owner.id } });
        expect(listSourcesExecMeasured.result.ok).toBe(true);
        if (!listSourcesExecMeasured.result.ok) throw new Error(listSourcesExecMeasured.result.error);
        expect(listSourcesExecMeasured.result.value.sources).toHaveLength(2);
        expect(listSourcesExecMeasured.result.value.sources.every(s => 'sourceAvailability' in s && s.sourceAvailability === 'available' && s.hasPendingUpdates === true)).toBe(true);
        expect(listFollowersExecMeasured.result.ok).toBe(true);
        if (!listFollowersExecMeasured.result.ok) throw new Error(listFollowersExecMeasured.result.error);
        expect(listFollowersExecMeasured.result.value.sources).toHaveLength(2);
        expect(listFollowersExecMeasured.result.value.sources.every(s => 'sourceAvailability' in s && s.sourceAvailability === 'available' && s.hasPendingUpdates === true)).toBe(true);

        expect(pendingMeasured.maxConcurrentTxOps).toBe(1);
        expect(pendingMeasured.overlaps).toEqual([]);
        expect(runnerMeasured.maxConcurrentTxOps).toBe(1);
        expect(runnerMeasured.overlaps).toEqual([]);
        expect(keyPreparerMeasured.maxConcurrentTxOps).toBe(1);
        expect(keyPreparerMeasured.overlaps).toEqual([]);
        expect(admitMachineMeasured.maxConcurrentTxOps).toBe(1);
        expect(admitMachineMeasured.overlaps).toEqual([]);
        expect(listSourcesExecMeasured.maxConcurrentTxOps).toBe(1);
        expect(listSourcesExecMeasured.overlaps).toEqual([]);
        expect(listFollowersExecMeasured.maxConcurrentTxOps).toBe(1);
        expect(listFollowersExecMeasured.overlaps).toEqual([]);
    });
});
