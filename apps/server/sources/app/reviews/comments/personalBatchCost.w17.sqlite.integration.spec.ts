import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { signMachineInstallationMessage, signMachineInstallationStatement } from '@happier-dev/protocol/machines/identity/installationSignature';
import {
    applyReviewCommentPreparedSensitiveMutationV1,
    buildReviewCommentEventRequestBindingV1,
    openReviewCommentSensitiveMigrationSourceV1,
    projectReviewCommentStructuralMutationV1,
    sealReviewCommentEventSensitiveEnvelopeV1,
    sealReviewCommentSensitiveEnvelopeV1,
    type ReviewCommentActorRefV1,
    type ReviewCommentCreateRequestV1,
    type ReviewCommentWorkspaceV1,
} from '@happier-dev/protocol';
import {
    createReviewCommentPrincipalSigningInputV1,
    ReviewCommentBulkTransitionResponseV1Schema,
    stringifyReviewCommentPrincipalCanonicalJsonV1,
    type ReviewCommentCurrentIntentV1,
} from '@happier-dev/protocol/reviews/comments/actions';
import {
    buildReviewCommentEventSensitivePayloadV1,
    reviewCommentMutationInputWithoutEventEnvelopeV1,
} from '@happier-dev/protocol/reviews/comments/content';
import {
    ReviewCommentCommitMutationResponseV1Schema,
    ReviewCommentPrepareMutationResponseV1Schema,
} from '@happier-dev/protocol/reviews/comments/mutation';
import {
    executeReviewCommentCreateBatchTransportV1,
    ReviewCommentCommitMutationBatchResponseV1Schema,
    ReviewCommentPrepareMutationBatchResponseV1Schema,
} from '@happier-dev/protocol/reviews/comments/transport';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import {
    createAccountTokenForTests,
    createLightSqliteHarness,
    type LightSqliteHarness,
} from '@/testkit/lightSqliteHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { createTrustedMachineInstallation } from '@/testkit/pluginInstallationPublisherTestkit';
import { createReviewCommentPrincipalReads } from './principalReads';
import { registerReviewCommentRoutes } from './routes';

const digest = (value: string) => createHash('sha256').update(value);

function createSignedPrincipalHeader(params: Readonly<{
    actor: ReviewCommentActorRefV1;
    currentIntent: ReviewCommentCurrentIntentV1;
    keyPair: tweetnacl.SignKeyPair;
    machineId: string;
    installationId: string;
    path: string;
    body: unknown;
}>): string {
    const proof = {
        v: 1 as const,
        alg: 'ml-dsa-65-machine-installation-v1' as const,
        machineId: params.machineId,
        installationId: params.installationId,
        issuedAt: Date.now(),
        nonce: randomUUID(),
        method: 'POST' as const,
        path: params.path,
        bodySha256Base64Url: digest(stringifyReviewCommentPrincipalCanonicalJsonV1(params.body ?? null)).digest('base64url'),
    };
    const signingInput = createReviewCommentPrincipalSigningInputV1({
        actor: params.actor,
        currentIntent: params.currentIntent,
        proof,
    });
    const header = {
        actor: params.actor,
        currentIntent: params.currentIntent,
        proof: {
            ...proof,
            signatureBase64Url: signMachineInstallationStatement(signingInput, params.keyPair.secretKey, signMachineInstallationMessage),
        },
    };
    return Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
}

async function createPlainOwner() {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
    return { accountId: account.id, headers: { authorization: `Bearer ${token}` } };
}

function makePersonalFindingInput(params: Readonly<{
    workspace: ReviewCommentWorkspaceV1;
    index: number;
    tag: string;
    sessionId?: string;
    runId?: string;
    engineId?: string;
    findingIdentity?: string;
    clientMutationId?: string;
    body?: string;
    authorIntent?: 'open' | 'propose';
}>): ReviewCommentCreateRequestV1 {
    return {
        workspace: params.workspace,
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
        ...(params.runId ? { runId: params.runId } : {}),
        ...(params.engineId ? { engineId: params.engineId } : {}),
        findingId: `finding-${params.tag}-${params.index}`,
        findingIdentity: params.findingIdentity ?? digest(`identity-${params.tag}-${params.index}`).digest('hex'),
        anchor: params.runId
            ? { kind: 'finding' as const, runId: params.runId, findingId: `finding-${params.tag}-${params.index}` }
            : { kind: 'file' as const, filePath: `src/${params.tag}-${params.index}.ts` },
        snapshot: { kind: 'none' as const, capturedAt: 1 },
        body: params.body ?? `Personal finding ${params.tag} #${params.index}`,
        authorIntent: params.authorIntent ?? 'open',
        clientMutationId: params.clientMutationId ?? `personal-create-${params.tag}-${params.index}`,
    };
}

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'review-comment-personal-batch-w17-',
        initAuth: true,
        initEncrypt: true,
    });
}, 120_000);
afterAll(async () => {
    await harness?.close();
});

it('keeps agent personal prepareBatch and commitBatch session-access reads O(1) while refusing unauthorized sessions and capabilities', async () => {
    const owner = await createPlainOwner();
    const other = await createPlainOwner();
    const machineId = `machine-agent-${randomUUID()}`;
    const installationId = `installation-agent-${randomUUID()}`;
    const keyPair = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(91));
    await createTrustedMachineInstallation({ accountId: owner.accountId, machineId, installationId, keyPair });

    const ownedSessionId = `session-owned-${randomUUID()}`;
    const foreignSessionId = `session-foreign-${randomUUID()}`;
    const viewOnlySessionId = `session-view-only-${randomUUID()}`;
    await db.session.create({
        data: { id: ownedSessionId, accountId: owner.accountId, tag: 'owned-agent-session', metadata: '{}', encryptionMode: 'plain' },
    });
    await db.session.create({
        data: { id: foreignSessionId, accountId: other.accountId, tag: 'foreign-agent-session', metadata: '{}', encryptionMode: 'plain' },
    });
    await db.session.create({
        data: {
            id: viewOnlySessionId,
            accountId: other.accountId,
            tag: 'view-only-agent-session',
            metadata: '{}',
            encryptionMode: 'plain',
            currentStorageState: 'hosted',
        },
    });
    await db.sessionGrant.create({
        data: {
            sessionId: viewOnlySessionId,
            principalKind: 'account',
            accountId: owner.accountId,
            createdByAccountId: other.accountId,
            accessLevel: 'view',
        },
    });

    const workspace = { machineId, path: '/repo/agent-batch' };
    const context = { accountId: owner.accountId, mode: 'plain' as const, material: null };
    const makeAgentItems = (count: number, tag: string, sessionId: string) => {
        const actor = { kind: 'agent' as const, agentId: 'codex', sessionId };
        const runId = `run-${tag}`;
        return Array.from({ length: count }, (_, index) => ({
            context,
            actor,
            runId,
            input: makePersonalFindingInput({
                workspace,
                index,
                tag,
                sessionId,
                runId,
                engineId: actor.agentId,
                authorIntent: 'propose',
            }),
        }));
    };

    await withAuthenticatedTestApp(registerReviewCommentRoutes, async app => {
        const runBatch = async (items: ReturnType<typeof makeAgentItems>) => {
            const metrics = {
                prepare: { sessionReads: 0, sessionAccessReads: 0 },
                commit: { sessionReads: 0, sessionAccessReads: 0 },
            };
            const results = await executeReviewCommentCreateBatchTransportV1({
                items,
                randomBytes: length => randomBytes(length),
                request: async req => {
                    const phase = req.path.endsWith('/prepareBatch') ? 'prepare' : 'commit';
                    const submitted = req.items.map(item => {
                        const source = items[item.itemIndex]!;
                        const currentIntent: ReviewCommentCurrentIntentV1 = {
                            v: 1,
                            kind: 'review_findings_materialization',
                            actionId: 'reviews.comments.create',
                            workspace: source.input.workspace,
                            sessionId: source.input.sessionId,
                            runId: source.runId,
                            callId: `call-${source.runId}`,
                            agentId: source.actor.agentId,
                            effectBodySha256Base64Url: item.contentCommitment!,
                        };
                        return {
                            input: item.body,
                            principalHeader: createSignedPrincipalHeader({
                                actor: source.actor,
                                currentIntent,
                                keyPair,
                                machineId,
                                installationId,
                                path: item.path,
                                body: item.body,
                            }),
                        };
                    });
                    const stop = observePrismaRequests(db, {
                        before: observed => {
                            if (observed.model === 'Session') {
                                metrics[phase].sessionReads += 1;
                                metrics[phase].sessionAccessReads += 1;
                            } else if (observed.model === 'TeamMembership') {
                                metrics[phase].sessionAccessReads += 1;
                            }
                        },
                    });
                    try {
                        const response = await app.inject({
                            method: 'POST',
                            url: req.path,
                            headers: owner.headers,
                            payload: { items: submitted },
                        });
                        expect(response.statusCode, response.body).toBe(200);
                        return (phase === 'prepare'
                            ? ReviewCommentPrepareMutationBatchResponseV1Schema
                            : ReviewCommentCommitMutationBatchResponseV1Schema).parse(response.json());
                    } finally {
                        stop();
                    }
                },
            });
            return { results, metrics };
        };

        const small = await runBatch(makeAgentItems(2, 'agent-n2', ownedSessionId));
        const large = await runBatch(makeAgentItems(12, 'agent-n12', ownedSessionId));
        expect(small.results.every(item => item.ok && !item.replayed)).toBe(true);
        expect(large.results.every(item => item.ok && !item.replayed)).toBe(true);
        expect(small.metrics.prepare.sessionReads).toBe(1);
        expect(small.metrics.commit.sessionReads).toBe(1);
        expect(large.metrics.prepare.sessionReads - small.metrics.prepare.sessionReads).toBe(0);
        expect(large.metrics.commit.sessionReads - small.metrics.commit.sessionReads).toBe(0);
        expect(large.metrics.prepare.sessionAccessReads - small.metrics.prepare.sessionAccessReads).toBe(0);
        expect(large.metrics.commit.sessionAccessReads - small.metrics.commit.sessionAccessReads).toBe(0);

        const beforeUnauthorized = await db.reviewComment.count({ where: { accountId: owner.accountId } });
        expect(beforeUnauthorized).toBe(14);
        const mixedAuth = await runBatch([
            ...makeAgentItems(1, 'agent-foreign', foreignSessionId),
            ...makeAgentItems(1, 'agent-view-only', viewOnlySessionId),
            ...makeAgentItems(1, 'agent-allowed', ownedSessionId),
        ]);
        expect(mixedAuth.results[0]).toMatchObject({ ok: false, errorCode: 'review_comment_permission_denied' });
        expect(mixedAuth.results[1]).toMatchObject({ ok: false, errorCode: 'review_comment_permission_denied' });
        expect(mixedAuth.results[2]).toMatchObject({ ok: true, replayed: false });
        expect(await db.reviewComment.count({ where: { accountId: owner.accountId } })).toBe(beforeUnauthorized + 1);

        // Verify principalReads exposes capability-isolated sessionAccess and deduplicated commentReviewIds.
        const reads = createReviewCommentPrincipalReads() as Record<string, unknown>;
        expect(typeof reads.sessionAccess).toBe('function');
        expect(typeof reads.commentReviewIds).toBe('function');
        const sessionAccess = reads.sessionAccess as (
            accountId: string,
            sessionId: string,
            capability: 'readTranscript' | 'submitAgentInput',
            authentication: { env: NodeJS.ProcessEnv; authority: 'present_user'; authenticationEvidence: undefined },
        ) => Promise<{ status: string }>;
        const auth = { env: process.env, authority: 'present_user' as const, authenticationEvidence: undefined };
        const readDecision = await sessionAccess(owner.accountId, viewOnlySessionId, 'readTranscript', auth);
        const writeDecision = await sessionAccess(owner.accountId, viewOnlySessionId, 'submitAgentInput', auth);
        expect(readDecision.status).toBe('allowed');
        expect(writeDecision.status).toBe('forbidden');

        const createdIds = small.results.flatMap(item => (item.ok ? [item.comment.id] : []));
        const commentReviewIds = reads.commentReviewIds as (ids: readonly string[]) => Promise<ReadonlyMap<string, string | null>>;
        let membershipQueries = 0;
        const stopMembership = observePrismaRequests(db, {
            before: observed => {
                if (/^\s*SELECT\b.*\bFROM\s+review_comments\b/is.test(observed.rawSql ?? '')) membershipQueries += 1;
            },
        });
        try {
            const [firstMap, repeatedMap] = await Promise.all([
                commentReviewIds([createdIds[0]!, createdIds[1]!]),
                commentReviewIds([createdIds[0]!]),
            ]);
            expect(firstMap.get(createdIds[0]!)).toBeNull();
            expect(firstMap.get(createdIds[1]!)).toBeNull();
            expect(repeatedMap.get(createdIds[0]!)).toBeNull();
            expect(membershipQueries).toBe(1);
            const withMissing = await commentReviewIds([createdIds[0]!, `missing-${randomUUID()}`]);
            expect(withMissing.get(createdIds[0]!)).toBeNull();
            expect(withMissing.size).toBe(1);
        } finally {
            stopMembership();
        }
    }, { authentication: 'real' });
});

it('keeps personal createCanonicalBatch SQL statements O(1) while preserving idempotency and findingScopeKey deduplication', async () => {
    const owner = await createPlainOwner();
    const other = await createPlainOwner();
    const workspace = { machineId: `machine-f3a-${randomUUID()}`, path: '/repo/f3a' };
    const ownerActor = { kind: 'user' as const, userId: owner.accountId };
    const otherActor = { kind: 'user' as const, userId: other.accountId };
    const ownerContext = { accountId: owner.accountId, mode: 'plain' as const, material: null };
    const otherContext = { accountId: other.accountId, mode: 'plain' as const, material: null };

    await withAuthenticatedTestApp(registerReviewCommentRoutes, async app => {
        const ingest = async (
            actorOwner: Awaited<ReturnType<typeof createPlainOwner>>,
            items: readonly { context: typeof ownerContext; actor: ReviewCommentActorRefV1; input: ReviewCommentCreateRequestV1 }[],
        ) => {
            const commitMetrics = { txStatements: 0, commentInserts: 0, eventInserts: 0 };
            const results = await executeReviewCommentCreateBatchTransportV1({
                items,
                randomBytes: length => randomBytes(length),
                request: async req => {
                    const isCommit = req.path.endsWith('/commitBatch');
                    const stop = isCommit
                        ? observePrismaRequests(db, {
                            before: observed => {
                                if (!observed.transactionId) return;
                                commitMetrics.txStatements += 1;
                                if (observed.model === 'ReviewComment' && /^create/.test(observed.action)) {
                                    commitMetrics.commentInserts += 1;
                                }
                                if (/^\s*INSERT\s+INTO\s+review_comment_events\b/i.test(observed.rawSql ?? '')) {
                                    commitMetrics.eventInserts += 1;
                                }
                            },
                        })
                        : () => {};
                    try {
                        const response = await app.inject({
                            method: 'POST',
                            url: req.path,
                            headers: actorOwner.headers,
                            payload: { items: req.items.map(item => ({ input: item.body })) },
                        });
                        expect(response.statusCode, response.body).toBe(200);
                        return (isCommit
                            ? ReviewCommentCommitMutationBatchResponseV1Schema
                            : ReviewCommentPrepareMutationBatchResponseV1Schema).parse(response.json());
                    } finally {
                        stop();
                    }
                },
            });
            return { results, commitMetrics };
        };

        const batchN2 = Array.from({ length: 2 }, (_, index) => ({
            context: ownerContext,
            actor: ownerActor,
            input: makePersonalFindingInput({ workspace, index, tag: 'f3a-n2' }),
        }));
        const batchN12 = Array.from({ length: 12 }, (_, index) => ({
            context: ownerContext,
            actor: ownerActor,
            input: makePersonalFindingInput({ workspace, index, tag: 'f3a-n12' }),
        }));

        const small = await ingest(owner, batchN2);
        const large = await ingest(owner, batchN12);
        expect(small.results.every(item => item.ok && !item.replayed)).toBe(true);
        expect(large.results.every(item => item.ok && !item.replayed)).toBe(true);
        expect(small.commitMetrics.commentInserts).toBe(1);
        expect(large.commitMetrics.commentInserts).toBe(1);
        expect(small.commitMetrics.eventInserts).toBe(1);
        expect(large.commitMetrics.eventInserts).toBe(1);
        expect(large.commitMetrics.txStatements - small.commitMetrics.txStatements).toBe(0);
        expect(await db.reviewComment.count({ where: { accountId: owner.accountId } })).toBe(14);
        expect(await db.reviewCommentEvent.count({ where: { accountId: owner.accountId } })).toBe(14);

        // Same-batch duplicate clientMutationId (identical payload replays cleanly).
        const dupMutationItem = {
            context: ownerContext,
            actor: ownerActor,
            input: makePersonalFindingInput({ workspace, index: 1, tag: 'f3a-same-mut' }),
        };
        const sameMutation = await ingest(owner, [dupMutationItem, dupMutationItem]);
        expect(sameMutation.results).toMatchObject([{ ok: true, replayed: false }, { ok: true, replayed: true }]);
        expect(new Set(sameMutation.results.flatMap(item => (item.ok ? [item.comment.id] : []))).size).toBe(1);
        expect(await db.reviewComment.count({ where: { accountId: owner.accountId } })).toBe(15);
        expect(await db.reviewCommentEvent.count({ where: { accountId: owner.accountId } })).toBe(15);

        // Same-batch duplicate clientMutationId with conflicting body isolates conflict to that item.
        const conflictBase = makePersonalFindingInput({ workspace, index: 1, tag: 'f3a-conflict-mut' });
        const conflictSibling = makePersonalFindingInput({ workspace, index: 2, tag: 'f3a-conflict-mut' });
        const conflictBatch = await ingest(owner, [
            { context: ownerContext, actor: ownerActor, input: conflictBase },
            { context: ownerContext, actor: ownerActor, input: { ...conflictBase, body: 'Different body for same mutationId' } },
            { context: ownerContext, actor: ownerActor, input: conflictSibling },
        ]);
        expect(conflictBatch.results).toMatchObject([
            { ok: true, replayed: false },
            { ok: false, errorCode: 'review_comment_idempotency_conflict' },
            { ok: true, replayed: false },
        ]);
        expect(await db.reviewComment.count({ where: { accountId: owner.accountId } })).toBe(17);
        expect(await db.reviewCommentEvent.count({ where: { accountId: owner.accountId } })).toBe(17);

        // Same-batch duplicate (accountId, findingScopeKey) with distinct clientMutationIds deduplicates.
        const scopeBase = makePersonalFindingInput({ workspace, index: 1, tag: 'f3a-same-scope' });
        const sameScope = await ingest(owner, [
            { context: ownerContext, actor: ownerActor, input: scopeBase },
            { context: ownerContext, actor: ownerActor, input: { ...scopeBase, clientMutationId: `${scopeBase.clientMutationId}-second` } },
        ]);
        expect(sameScope.results).toMatchObject([{ ok: true, replayed: false }, { ok: true, replayed: true }]);
        const canonicalScopeId = sameScope.results[0]?.ok ? sameScope.results[0].comment.id : '';
        expect(sameScope.results[1]?.ok ? sameScope.results[1].comment.id : '').toBe(canonicalScopeId);
        expect(await db.reviewComment.count({ where: { accountId: owner.accountId } })).toBe(18);
        expect(await db.reviewCommentEvent.count({ where: { accountId: owner.accountId } })).toBe(18);

        // Cross-batch replay by (accountId, findingScopeKey) returns existing comment without writing.
        const crossBatchReplay = await ingest(owner, [
            { context: ownerContext, actor: ownerActor, input: { ...scopeBase, clientMutationId: `${scopeBase.clientMutationId}-third` } },
        ]);
        expect(crossBatchReplay.results).toMatchObject([{ ok: true, replayed: true, comment: { id: canonicalScopeId } }]);
        expect(await db.reviewComment.count({ where: { accountId: owner.accountId } })).toBe(18);
        expect(await db.reviewCommentEvent.count({ where: { accountId: owner.accountId } })).toBe(18);

        // Interleaved DB create between prepareBatch and commitBatch replays via persistCreateBatchInTx's batched DB lookup.
        const racedInput = makePersonalFindingInput({ workspace, index: 1, tag: 'f3a-race-replay' });
        const racedMutation = projectReviewCommentStructuralMutationV1('reviews.comments.create', racedInput);
        const racedHash = digest(JSON.stringify(racedInput)).digest('base64url');
        const racedPrepareRes = await app.inject({
            method: 'POST',
            url: '/v1/reviews/comments/mutations/prepareBatch',
            headers: owner.headers,
            payload: {
                items: [{
                    input: {
                        v: 1,
                        mutation: racedMutation,
                        createRequestFingerprint: racedHash,
                        contentCommitment: racedHash,
                    },
                }],
            },
        });
        expect(racedPrepareRes.statusCode, racedPrepareRes.body).toBe(200);
        const racedPreparedItem = ReviewCommentPrepareMutationBatchResponseV1Schema.parse(racedPrepareRes.json()).items[0];
        if (!racedPreparedItem?.ok) throw new Error('Expected raced finding prepare to succeed');
        const racedRecord = racedPreparedItem.value.records[0]!;
        if (!racedRecord.event) throw new Error('Expected prepared create event');

        // Persist the same finding scope directly before committing the prepared receipt.
        const winningCreateRes = await app.inject({
            method: 'POST',
            url: '/v1/reviews/comments',
            headers: owner.headers,
            payload: { ...racedInput, clientMutationId: `${racedInput.clientMutationId}-winner` },
        });
        expect(winningCreateRes.statusCode, winningCreateRes.body).toBe(200);
        const winnerId = (winningCreateRes.json() as { comment: { id: string } }).comment.id;

        const racedSensitive = applyReviewCommentPreparedSensitiveMutationV1({
            mutation: racedMutation,
            input: racedInput,
            prepared: racedRecord,
        });
        const racedSensitiveEnvelope = sealReviewCommentSensitiveEnvelopeV1({
            structural: racedRecord.structural,
            sensitive: racedSensitive,
            mode: 'plain',
        });
        const racedRequestBinding = buildReviewCommentEventRequestBindingV1({
            accountId: owner.accountId,
            reviewId: racedRecord.structural.reviewId,
            projectId: racedRecord.structural.projectId,
            workspace: racedRecord.structural.workspace,
            actor: ownerActor,
            actionId: 'reviews.comments.create',
            input: racedMutation.input,
        });
        const racedEventEnvelope = sealReviewCommentEventSensitiveEnvelopeV1({
            mode: 'plain',
            payload: buildReviewCommentEventSensitivePayloadV1({
                event: racedRecord.event,
                requestBinding: racedRequestBinding,
                details: reviewCommentMutationInputWithoutEventEnvelopeV1(racedInput),
            }),
        });
        const racedCommitRes = await app.inject({
            method: 'POST',
            url: '/v1/reviews/comments/mutations/commitBatch',
            headers: owner.headers,
            payload: {
                items: [{
                    input: {
                        v: 1,
                        receipt: racedPreparedItem.value.receipt,
                        records: [{
                            commentId: racedRecord.structural.id,
                            sensitiveEnvelope: racedSensitiveEnvelope,
                            eventEnvelope: racedEventEnvelope,
                        }],
                    },
                }],
            },
        });
        expect(racedCommitRes.statusCode, racedCommitRes.body).toBe(200);
        expect(ReviewCommentCommitMutationBatchResponseV1Schema.parse(racedCommitRes.json()).items).toMatchObject([
            { ok: true, value: { replayed: true, comments: [{ structural: { id: winnerId } }] } },
        ]);
        expect(await db.reviewComment.count({ where: { accountId: owner.accountId } })).toBe(19);
        expect(await db.reviewCommentEvent.count({ where: { accountId: owner.accountId } })).toBe(19);

        // Distinct Account with identical workspace, findingIdentity, and clientMutationId is isolated.
        const otherAccountResult = await ingest(other, [{ context: otherContext, actor: otherActor, input: scopeBase }]);
        expect(otherAccountResult.results).toMatchObject([{ ok: true, replayed: false }]);
        const otherId = otherAccountResult.results[0]?.ok ? otherAccountResult.results[0].comment.id : '';
        expect(otherId).not.toBe(canonicalScopeId);
        expect(await db.reviewComment.count({ where: { accountId: other.accountId } })).toBe(1);
    }, { authentication: 'real' });
});

it('keeps personal bulkTransition SQL statements O(1) and isolates per-item review_comment_conflict', async () => {
    const owner = await createPlainOwner();
    const workspace = { machineId: `machine-f3b-${randomUUID()}`, path: '/repo/f3b' };
    const actor = { kind: 'user' as const, userId: owner.accountId };
    const context = { accountId: owner.accountId, mode: 'plain' as const, material: null };

    await withAuthenticatedTestApp(registerReviewCommentRoutes, async app => {
        const seedComments = async (count: number, tag: string): Promise<string[]> => {
            const items = Array.from({ length: count }, (_, index) => ({
                context,
                actor,
                input: makePersonalFindingInput({ workspace, index, tag }),
            }));
            const created = await executeReviewCommentCreateBatchTransportV1({
                items,
                randomBytes: length => randomBytes(length),
                request: async req => {
                    const response = await app.inject({
                        method: 'POST',
                        url: req.path,
                        headers: owner.headers,
                        payload: { items: req.items.map(item => ({ input: item.body })) },
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    return (req.path.endsWith('/prepareBatch')
                        ? ReviewCommentPrepareMutationBatchResponseV1Schema
                        : ReviewCommentCommitMutationBatchResponseV1Schema).parse(response.json());
                },
            });
            return created.map(result => {
                if (!result.ok) throw new Error(`Seed create failed: ${result.errorCode}`);
                return result.comment.id;
            });
        };

        const idsN2 = await seedComments(2, 'f3b-n2');
        const idsN12 = await seedComments(12, 'f3b-n12');

        const runBulkTransition = async (commentIds: readonly string[], mutationId: string) => {
            const metrics = { totalSql: 0, txStatements: 0, commentUpdates: 0, eventInserts: 0 };
            const stop = observePrismaRequests(db, {
                before: observed => {
                    metrics.totalSql += 1;
                    if (observed.transactionId) metrics.txStatements += 1;
                    if (/^\s*UPDATE\s+review_comments\b/i.test(observed.rawSql ?? '')) metrics.commentUpdates += 1;
                    if (/^\s*INSERT\s+INTO\s+review_comment_events\b/i.test(observed.rawSql ?? '')) metrics.eventInserts += 1;
                },
            });
            try {
                const response = await app.inject({
                    method: 'POST',
                    url: '/v1/reviews/comments/bulkTransition',
                    headers: owner.headers,
                    payload: {
                        workspace,
                        commentIds,
                        expectedServerRevisions: Object.fromEntries(commentIds.map(id => [id, 1])),
                        expectedState: 'open',
                        toState: 'dismissed',
                        reason: 'Batch dismiss personal comments',
                        clientMutationId: mutationId,
                    },
                });
                expect(response.statusCode, response.body).toBe(200);
                return { body: ReviewCommentBulkTransitionResponseV1Schema.parse(response.json()), metrics };
            } finally {
                stop();
            }
        };

        const eventsBefore = await db.reviewCommentEvent.count({ where: { accountId: owner.accountId } });
        const small = await runBulkTransition(idsN2, 'bulk-f3b-n2');
        const large = await runBulkTransition(idsN12, 'bulk-f3b-n12');

        expect(small.body.failed).toEqual([]);
        expect(small.body.updated).toHaveLength(2);
        expect(large.body.failed).toEqual([]);
        expect(large.body.updated).toHaveLength(12);
        expect(large.body.updated.every(comment => comment.state === 'dismissed' && comment.serverRevision === 2)).toBe(true);
        expect(small.metrics.commentUpdates).toBe(1);
        expect(large.metrics.commentUpdates).toBe(1);
        expect(small.metrics.eventInserts).toBe(1);
        expect(large.metrics.eventInserts).toBe(1);
        expect(large.metrics.txStatements - small.metrics.txStatements).toBe(0);
        expect(large.metrics.totalSql - small.metrics.totalSql).toBe(0);
        expect(await db.reviewCommentEvent.count({ where: { accountId: owner.accountId } })).toBe(eventsBefore + 14);

        const persistedN12 = await db.reviewComment.findMany({ where: { id: { in: idsN12 } } });
        expect(persistedN12).toHaveLength(12);
        expect(persistedN12.every(row => row.state === 'dismissed' && row.serverRevision === 2 && row.updatedAt > 0n)).toBe(true);

        // Verify per-item review_comment_conflict isolation inside commitCanonicalBatch when 1 sibling is stale.
        const conflictIds = await seedComments(4, 'f3b-conflict');
        const staleId = conflictIds[1]!;
        const siblingIds = conflictIds.filter(id => id !== staleId);
        const bulkInput = {
            workspace,
            commentIds: conflictIds,
            expectedServerRevisions: Object.fromEntries(conflictIds.map(id => [id, 1])),
            expectedState: 'open' as const,
            toState: 'dismissed' as const,
            reason: 'Dismiss siblings despite stale item',
            clientMutationId: 'bulk-f3b-conflict',
        };
        const mutation = projectReviewCommentStructuralMutationV1('reviews.comments.bulkTransition', bulkInput);
        const prepareRes = await app.inject({
            method: 'POST',
            url: '/v1/reviews/comments/mutations/prepare',
            headers: owner.headers,
            payload: {
                v: 1,
                mutation,
                contentCommitment: digest(JSON.stringify(bulkInput)).digest('base64url'),
            },
        });
        expect(prepareRes.statusCode, prepareRes.body).toBe(200);
        const prepared = ReviewCommentPrepareMutationResponseV1Schema.parse(prepareRes.json());
        expect(prepared.records).toHaveLength(4);

        // Interleave a concurrent mutation on staleId after prepare so commitCanonicalBatch sees serverRevision=2.
        const bumpRes = await app.inject({
            method: 'POST',
            url: `/v1/reviews/comments/${encodeURIComponent(staleId)}/disposition`,
            headers: owner.headers,
            payload: {
                workspace,
                expectedServerRevision: 1,
                disposition: 'working',
                clientMutationId: 'f3b-interleave-bump',
            },
        });
        expect(bumpRes.statusCode, bumpRes.body).toBe(200);

        const commitRecords = await Promise.all(prepared.records.map(async record => {
            if (!record.event || !record.previous) throw new Error('Expected prepared bulkTransition record');
            const opened = await openReviewCommentSensitiveMigrationSourceV1(record.previous);
            if (opened.status !== 'available') throw new Error('Expected plain personal comment');
            const sensitive = applyReviewCommentPreparedSensitiveMutationV1({
                mutation,
                input: bulkInput,
                prepared: record,
                previous: opened.comment,
            });
            const sensitiveEnvelope = sealReviewCommentSensitiveEnvelopeV1({
                structural: record.structural,
                sensitive,
                mode: 'plain',
            });
            const requestBinding = buildReviewCommentEventRequestBindingV1({
                accountId: owner.accountId,
                reviewId: record.structural.reviewId,
                projectId: record.structural.projectId,
                workspace: record.structural.workspace,
                actor,
                actionId: 'reviews.comments.bulkTransition',
                input: mutation.input,
            });
            const eventEnvelope = sealReviewCommentEventSensitiveEnvelopeV1({
                mode: 'plain',
                payload: buildReviewCommentEventSensitivePayloadV1({
                    event: record.event,
                    requestBinding,
                    details: reviewCommentMutationInputWithoutEventEnvelopeV1(bulkInput),
                }),
            });
            return { commentId: record.structural.id, sensitiveEnvelope, eventEnvelope };
        }));

        const conflictCommitMetrics = { commentUpdates: 0, eventInserts: 0 };
        const stopConflict = observePrismaRequests(db, {
            before: observed => {
                if (/^\s*UPDATE\s+review_comments\b/i.test(observed.rawSql ?? '')) conflictCommitMetrics.commentUpdates += 1;
                if (/^\s*INSERT\s+INTO\s+review_comment_events\b/i.test(observed.rawSql ?? '')) conflictCommitMetrics.eventInserts += 1;
            },
        });
        const commitRes = await (async () => {
            try {
                return await app.inject({
                    method: 'POST',
                    url: '/v1/reviews/comments/mutations/commit',
                    headers: owner.headers,
                    payload: { v: 1, receipt: prepared.receipt, records: commitRecords },
                });
            } finally {
                stopConflict();
            }
        })();
        expect(commitRes.statusCode, commitRes.body).toBe(200);
        const committed = ReviewCommentCommitMutationResponseV1Schema.parse(commitRes.json());
        expect(committed.failed).toMatchObject([{ commentId: staleId, errorCode: 'review_comment_conflict' }]);
        expect(committed.comments.map(comment => comment.structural.id)).toEqual(siblingIds);
        expect(committed.comments.every(comment => comment.structural.state === 'dismissed' && comment.structural.serverRevision === 2)).toBe(true);
        expect(conflictCommitMetrics).toEqual({ commentUpdates: 1, eventInserts: 1 });

        const staleRow = await db.reviewComment.findUniqueOrThrow({ where: { id: staleId } });
        expect(staleRow.state).toBe('open');
        expect(staleRow.serverRevision).toBe(2);
        expect(await db.reviewCommentEvent.count({ where: { commentId: staleId } })).toBe(2);

        const siblingRows = await db.reviewComment.findMany({ where: { id: { in: siblingIds } } });
        expect(siblingRows.every(row => row.state === 'dismissed' && row.serverRevision === 2)).toBe(true);
        expect(await db.reviewCommentEvent.count({ where: { commentId: { in: siblingIds } } })).toBe(6);
    }, { authentication: 'real' });
});
