import { createHash, randomUUID } from "node:crypto";
import type { Fastify } from "@/app/api/types";
import type { FastifyRequest } from "fastify";
import type { ReviewCommentActorRefV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { REVIEW_COMMENT_CREATE_ACTION_ID_V1, REVIEW_COMMENT_VERIFICATION_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ReviewCommentPrincipalHeaderV1 } from '@happier-dev/protocol/reviews/comments/actions';
import type { z } from "zod/mini";
import { createReviewCommentPrincipalSigningInputV1, isWorkflowSessionScopeTargetV1, readWorkflowActionInvocationV1, REVIEW_COMMENT_PRINCIPAL_HEADER_V1, ReviewCommentBulkTransitionRequestV1Schema, ReviewCommentGetRequestV1Schema, ReviewCommentListRequestV1Schema, ReviewCommentPrincipalHeaderV1Schema, stringifyReviewCommentPrincipalCanonicalJsonV1 } from '@happier-dev/protocol/reviews/comments/actions';
import { ReviewCommentAttachEvidenceRequestV1Schema, ReviewCommentCreateRequestV1Schema, ReviewCommentEditRequestV1Schema, ReviewCommentRedactRequestV1Schema, ReviewCommentReplyRequestV1Schema, ReviewCommentSetDispositionRequestV1Schema, ReviewCommentTransitionRequestV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { REVIEW_COMMENT_PUBLICATION_CLAIM_PATH_V1, ReviewCommentPublicationTransportRequestV1Schema } from '@happier-dev/protocol/reviews/comments/publicationTransport';
import { ReviewCommentPrepareMutationRequestV1Schema, ReviewCommentCommitMutationRequestV1Schema, type ReviewCommentPrepareMutationRequestV1 } from '@happier-dev/protocol/reviews/comments/mutation';
import { ReviewCommentMutationBatchRequestV1Schema, ReviewCommentPrepareMutationBatchResponseV1Schema, ReviewCommentCommitMutationBatchResponseV1Schema } from '@happier-dev/protocol/reviews/comments/transport';
import { verifyMachineInstallationStatement } from '@happier-dev/protocol/machines/identity/installationSignature';
import { readReviewCommentPreparationReceipt } from "./mutations";

import {
    createReviewCommentOperations,
    assertReviewCommentCurrentIntent,
    type ReviewCommentOperations,
} from "./operations";
import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from "@/app/encryption/accountEncryptionMode";
import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { readAdmittedReviewTaskLinksInTx } from "../reviewListService";
import { ReviewCommentOperationError } from "./errors";
import type { ReviewAccessCapability, ReviewCommentPrincipal } from "./permissions";
import { createSqlReviewCommentStore } from "./store";
import { createReviewCommentPrincipalReads, type ReviewCommentPrincipalReads } from "./principalReads";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { readSessionManagedSubtreeSessionIdsInTx } from "@/app/session/follow/sessionManagerSubtree";
import { resolveEffectiveSessionAccessWhere } from "@/app/session/access/sessionAccessWhere";

const DEFAULT_REVIEW_COMMENT_PRINCIPAL_PROOF_MAX_AGE_MS = 5 * 60_000;
const DEFAULT_REVIEW_COMMENT_PRINCIPAL_PROOF_CLOCK_SKEW_MS = 60_000;

export type ReviewCommentRoutePrincipalResolver = (
    request: Parameters<typeof readSessionAccessAuthenticationFromRequest>[0] & Readonly<{
        userId: string;
        body?: unknown;
        query?: unknown;
        params?: unknown;
        method?: string;
        path?: string;
        headers?: Record<string, string | string[] | undefined>;
        externalActionReviewFindingsInstallation?: FastifyRequest['externalActionReviewFindingsInstallation'];
    }>,
) => Promise<ReviewCommentPrincipal> | ReviewCommentPrincipal;

export type ReviewCommentRoutesOptions = Readonly<{
    operations?: ReviewCommentOperations;
    resolvePrincipal?: ReviewCommentRoutePrincipalResolver;
}>;

function defaultActorForUser(userId: string): ReviewCommentActorRefV1 {
    return { kind: "user", userId };
}

function createDefaultOperations(): ReviewCommentOperations {
    return createReviewCommentOperations(createSqlReviewCommentStore(), {
        now: () => Date.now(),
        createId: (prefix) => `${prefix}-${randomUUID()}`,
    });
}

function readHeaderValue(
    headers: Record<string, string | string[] | undefined> | undefined,
    name: string,
): string | null {
    const value = headers?.[name] ?? headers?.[name.toLowerCase()];
    if (Array.isArray(value)) {
        return value[0] ?? null;
    }
    return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function readReviewCommentPrincipalHeader(
    headers: Record<string, string | string[] | undefined> | undefined,
): ReviewCommentPrincipalHeaderV1 | null {
    const raw = readHeaderValue(headers, REVIEW_COMMENT_PRINCIPAL_HEADER_V1);
    if (!raw) return null;
    try {
        const decoded = Buffer.from(raw, "base64url").toString("utf8");
        return ReviewCommentPrincipalHeaderV1Schema.parse(JSON.parse(decoded));
    } catch {
        throw new ReviewCommentOperationError(
            "review_comment_permission_denied",
            "Invalid review-comment principal header",
        );
    }
}

function readPositiveIntegerEnv(name: string, fallback: number): number {
    const raw = process.env[name];
    if (!raw) return fallback;
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function createReviewCommentPrincipalBodyHash(body: unknown): string {
    return createHash("sha256")
        .update(stringifyReviewCommentPrincipalCanonicalJsonV1(body ?? null))
        .digest("base64url");
}

function assertReviewCommentPrincipalProofFresh(proof: NonNullable<ReviewCommentPrincipalHeaderV1["proof"]>): void {
    const now = Date.now();
    const maxAgeMs = readPositiveIntegerEnv(
        "HAPPIER_REVIEW_COMMENT_PRINCIPAL_PROOF_MAX_AGE_MS",
        DEFAULT_REVIEW_COMMENT_PRINCIPAL_PROOF_MAX_AGE_MS,
    );
    const clockSkewMs = readPositiveIntegerEnv(
        "HAPPIER_REVIEW_COMMENT_PRINCIPAL_PROOF_CLOCK_SKEW_MS",
        DEFAULT_REVIEW_COMMENT_PRINCIPAL_PROOF_CLOCK_SKEW_MS,
    );
    if (proof.issuedAt > now + clockSkewMs || now - proof.issuedAt > maxAgeMs) {
        throw new ReviewCommentOperationError(
            "review_comment_permission_denied",
            "Review-comment principal proof is expired",
        );
    }
}

/** The Home recorded this placement itself when the Session's own Machine registered it. */
function isSessionHost(placement: Awaited<ReturnType<ReviewCommentPrincipalReads["sessionPlacement"]>>, accountId: string,
    signer: Readonly<{ machineId: string; installationId: string }>): boolean {
    return placement?.accountId === accountId && placement.machineId === signer.machineId
        && placement.installationId === signer.installationId;
}

async function verifyReviewCommentPrincipalHeader(params: Readonly<{
    accountId: string;
    headerPrincipal: ReviewCommentPrincipalHeaderV1;
    method: string | undefined;
    path: string | undefined;
    body: unknown;
    canonicalRequest: ReviewCommentPrepareMutationRequestV1 | null;
    reads: ReviewCommentPrincipalReads;
    reviewAccess: Promise<ReviewAccessCapability | undefined>;
    findingsInstallation?: FastifyRequest['externalActionReviewFindingsInstallation'];
}>): Promise<Readonly<{
    actor: ReviewCommentActorRefV1;
    currentIntent?: ReviewCommentPrincipalHeaderV1["currentIntent"];
    workflowScope?: ReviewCommentPrincipalHeaderV1["workflowScope"];
    machineId: string;
    installationId: string;
    workflowOriginSessionId?: string | null;
}>> {
    const requested = params.canonicalRequest?.mutation;
    // A Run without a Session speaks for its reviewer in three cases: it saves its findings, answers about one in its Review,
    // or reopens one marked fixed that it found again.
    const answersInReview = requested?.actionId === "reviews.comments.reply" && Boolean(requested.input.reviewId);
    const reopensInReview = requested?.actionId === "reviews.comments.transition" && Boolean(requested.input.reviewId)
        && requested.input.expectedState === "resolved" && requested.input.toState === "open";
    if (params.headerPrincipal.actor.kind === "user"
        || (params.headerPrincipal.actor.kind === "executionRun" && !answersInReview && !reopensInReview
            && params.headerPrincipal.currentIntent?.kind !== "review_findings_materialization")) {
        throw new ReviewCommentOperationError(
            "review_comment_permission_denied",
            "Review-comment principal header actor is not trusted",
        );
    }
    const proof = params.headerPrincipal.proof;
    if (!proof) {
        throw new ReviewCommentOperationError(
            "review_comment_permission_denied",
            "Review-comment plugin principal proof is required",
        );
    }
    assertReviewCommentPrincipalProofFresh(proof);
    if (!params.method || !params.path) {
        throw new ReviewCommentOperationError(
            "review_comment_permission_denied",
            "Review-comment principal proof request binding is required",
        );
    }
    if (proof.method !== params.method || proof.path !== params.path) {
        throw new ReviewCommentOperationError(
            "review_comment_permission_denied",
            "Review-comment principal proof request binding is invalid",
        );
    }
    if (proof.bodySha256Base64Url !== createReviewCommentPrincipalBodyHash(params.body)) {
        throw new ReviewCommentOperationError(
            "review_comment_permission_denied",
            "Review-comment principal proof body binding is invalid",
        );
    }
    const currentIntent = params.headerPrincipal.currentIntent;
    if (currentIntent) {
        const prepared = params.canonicalRequest;
        if (proof.method !== "POST" || (!prepared && (proof.path !== "/v1/reviews/comments" || !ReviewCommentCreateRequestV1Schema.safeParse(params.body).success)) || (prepared && prepared.mutation.actionId !== "reviews.comments.create")) {
            throw new ReviewCommentOperationError("review_comment_permission_denied", "Review-comment current intent requires its exact create effect");
        }
        if (prepared?.mutation.actionId === "reviews.comments.create") assertReviewCommentCurrentIntent({ accountId: params.accountId, actor: params.headerPrincipal.actor, currentIntent, input: prepared.mutation.input, contentCommitment: prepared.contentCommitment });
        else {
            const legacy = ReviewCommentCreateRequestV1Schema.parse(params.body);
            assertReviewCommentCurrentIntent({ accountId: params.accountId, actor: params.headerPrincipal.actor, currentIntent, input: legacy });
        }
    }
    const actor = params.headerPrincipal.actor;
    const workflow = actor.kind === "workflow"
        ? await params.reads.workflow(params.accountId, actor.runId) : null;
    if (actor.kind === "workflow" && (!workflow || workflow.assignments[0]?.machineId !== proof.machineId
        || (workflow.claimedByMachineId !== null && workflow.claimedByMachineId !== proof.machineId))) {
        throw new ReviewCommentOperationError("review_comment_permission_denied", "Workflow review host is unavailable");
    }
    const mutation = params.canonicalRequest?.mutation;
    const reviewDecision = mutation !== undefined && REVIEW_COMMENT_VERIFICATION_ACTION_IDS_V1.has(mutation.actionId)
        && "reviewId" in mutation.input && Boolean(mutation.input.reviewId);
    // The bearer owns the Workflow and its Review access. Its active assignment
    // supplies the signing installation for native findings and scoped Review effects.
    const assignedInstallationId = workflow?.assignments[0]?.admittedMachineInstallationId;
    const usesAssignedInstallation = workflow?.state === "running" && workflow.workflowCustodyState === "pending"
        && workflow.claimedByMachineId === proof.machineId
        && assignedInstallationId === proof.installationId
        && (currentIntent?.kind === "review_findings_materialization" || reviewDecision
            || (proof.method === "GET" && params.headerPrincipal.workflowScope !== undefined && Boolean(await params.reviewAccess)));
    // A reviewer's answer comes from the computer its finding names, which can belong to another Account.
    const answersAsReviewer = answersInReview && actor.kind === "executionRun";
    const findingsInstallation = params.findingsInstallation;
    if (findingsInstallation) {
        const matchingActor = findingsInstallation.workflowRunId === undefined
            ? actor.kind === "executionRun" || actor.kind === "agent"
            : actor.kind === "workflow" && actor.runId === findingsInstallation.workflowRunId;
        if (!matchingActor || currentIntent?.kind !== "review_findings_materialization"
            || proof.machineId !== findingsInstallation.machineId || proof.installationId !== findingsInstallation.installationId) {
            throw new ReviewCommentOperationError("review_comment_permission_denied", "Review finding requires its original Run and host");
        }
    }
    let machine = await params.reads.machine(params.accountId, proof.machineId,
        usesAssignedInstallation || answersAsReviewer || (findingsInstallation !== undefined && actor.kind === "executionRun"));
    if (!machine && actor.kind === "agent") {
        const usesSessionInstallation = currentIntent?.kind === "review_findings_materialization"
            || ((await params.reviewAccess)?.ownerAccountId ?? params.accountId) === params.accountId;
        // A Session on a shared Machine signs with its committed installation, also for a Run attached to it.
        const placement = usesSessionInstallation ? await params.reads.sessionPlacement(actor.sessionId) : undefined;
        if (isSessionHost(placement, params.accountId, proof)) {
            machine = await params.reads.machine(params.accountId, proof.machineId, true);
        }
    }
    if (
        !machine
        || machine.revokedAt
        || machine.replacedByMachineId
        || machine.installationId !== proof.installationId
        || !machine.installationMlDsa65PublicKey
    ) {
        throw new ReviewCommentOperationError(
            "review_comment_permission_denied",
            "Review-comment plugin principal proof machine is not trusted",
        );
    }
    const verified = verifyMachineInstallationStatement(
        createReviewCommentPrincipalSigningInputV1({
            actor: params.headerPrincipal.actor,
            ...(currentIntent ? { currentIntent } : {}),
            ...(params.headerPrincipal.workflowScope ? { workflowScope: params.headerPrincipal.workflowScope } : {}),
            proof: {
                v: proof.v,
                alg: proof.alg,
                machineId: proof.machineId,
                installationId: proof.installationId,
                issuedAt: proof.issuedAt,
                nonce: proof.nonce,
                method: proof.method,
                path: proof.path,
                bodySha256Base64Url: proof.bodySha256Base64Url,
            },
        }),
        proof.signatureBase64Url,
        machine.installationMlDsa65PublicKey,
    );
    if (!verified) {
        throw new ReviewCommentOperationError(
            "review_comment_permission_denied",
            "Review-comment plugin principal proof signature is invalid",
        );
    }
    return {
        actor,
        ...(currentIntent ? { currentIntent } : {}),
        ...(params.headerPrincipal.workflowScope ? { workflowScope: params.headerPrincipal.workflowScope } : {}),
        machineId: proof.machineId,
        installationId: proof.installationId,
        ...(workflow ? { workflowOriginSessionId: workflow.originSessionId } : {}),
    };
}

async function resolveDefaultPrincipal(
    request: Parameters<ReviewCommentRoutePrincipalResolver>[0],
    reads = createReviewCommentPrincipalReads(),
    parsedBody?: Readonly<{
        prepareInput?: z.infer<typeof ReviewCommentPrepareMutationRequestV1Schema>;
        commitInput?: z.infer<typeof ReviewCommentCommitMutationRequestV1Schema>;
    }>,
): Promise<ReviewCommentPrincipal> {
    const headerPrincipal = readReviewCommentPrincipalHeader(request.headers);
    const findingsInstallation = request.externalActionReviewFindingsInstallation;
    if (findingsInstallation && !headerPrincipal) {
        throw new ReviewCommentOperationError("review_comment_permission_denied", "Review finding requires its Run");
    }
    const commitInput = parsedBody?.commitInput ?? (request.path === "/v1/reviews/comments/mutations/commit"
        ? parseReviewCommentRouteInput(ReviewCommentCommitMutationRequestV1Schema, request.body, "review_comment_invalid_request") : null);
    const preparationReceipt = commitInput ? { receipt: commitInput.receipt,
        value: readReviewCommentPreparationReceipt(request.userId, commitInput.receipt) } : undefined;
    const canonicalRequest = preparationReceipt?.value.request ?? parsedBody?.prepareInput ?? (request.path === "/v1/reviews/comments/mutations/prepare"
        ? parseReviewCommentRouteInput(ReviewCommentPrepareMutationRequestV1Schema, request.body, "review_comment_invalid_request") : null);
    const pendingReviewAccess = Promise.resolve(preparationReceipt?.value.reviewAccess
        ?? resolveRequestReviewAccess(request, canonicalRequest?.mutation.input, reads));
    // Start the independent reads together. Proof verification may consume Review admission for a shared host.
    const [account, verifiedHeaderPrincipal, reviewAccess] = await Promise.all([
        reads.account(request.userId),
        headerPrincipal ? verifyReviewCommentPrincipalHeader({
            accountId: request.userId, headerPrincipal, method: request.method,
            path: request.path, body: request.body, canonicalRequest, reads, reviewAccess: pendingReviewAccess, findingsInstallation,
        }) : null,
        pendingReviewAccess,
        assertWorkflowReviewInvocation(headerPrincipal, reads),
    ]);
    const currentness = account
        ? deriveAccountEncryptionCurrentnessFromRow(account)
        : null;
    const mode = account
        ? resolveEffectiveAccountEncryptionModeFromAccountRow(account)
        : null;
    if (!account) {
        throw new ReviewCommentOperationError(
            "review_comment_encryption_mode_mismatch",
            "Review comments are unavailable until Account encryption state is consistent",
        );
    }
    const actor = verifiedHeaderPrincipal?.actor ?? defaultActorForUser(request.userId);
    if (!reviewAccess && (mode?.status !== "ready" || currentness?.status !== "ready")) {
        throw new ReviewCommentOperationError("review_comment_encryption_mode_mismatch", "Account encryption state is unavailable");
    }
    if (verifiedHeaderPrincipal?.currentIntent?.kind === "review_findings_materialization") {
        const body = canonicalRequest?.mutation.actionId === "reviews.comments.create" ? canonicalRequest.mutation.input : ReviewCommentCreateRequestV1Schema.parse(request.body);
        if ((actor.kind === "executionRun" || body.workspace) && body.workspace?.machineId !== verifiedHeaderPrincipal.machineId) {
            throw new ReviewCommentOperationError("review_comment_permission_denied", "Review findings must reference their signed host workspace");
        }
    }
    const scopeSessionId = actor.kind === "agent" ? actor.sessionId
        : actor.kind === "workflow" ? verifiedHeaderPrincipal?.workflowOriginSessionId : null;
    const workflowScope = verifiedHeaderPrincipal?.workflowScope;
    const workflowMaterialization = actor.kind === "workflow" && verifiedHeaderPrincipal?.currentIntent?.kind === "review_findings_materialization";
    if (workflowMaterialization && verifiedHeaderPrincipal) {
        const body = canonicalRequest?.mutation.actionId === "reviews.comments.create" ? canonicalRequest.mutation.input : ReviewCommentCreateRequestV1Schema.parse(request.body);
        if (body.workspace?.machineId !== verifiedHeaderPrincipal.machineId
            || (body.sessionId !== undefined && !isWorkflowSessionScopeTargetV1({
                originSessionId: scopeSessionId, scope: workflowScope, sessionId: body.sessionId,
            }))) {
            throw new ReviewCommentOperationError("review_comment_permission_denied", "Workflow finding materialization does not match its assigned host");
        }
    }
    let hostedSession: ReviewCommentPrincipal["hostedSession"];
    if (actor.kind === "agent" && verifiedHeaderPrincipal && !verifiedHeaderPrincipal.currentIntent && !reviewAccess && !commitInput
        && (canonicalRequest?.mutation.actionId === REVIEW_COMMENT_CREATE_ACTION_ID_V1
            || (request.method === "POST" && request.path === "/v1/reviews/comments"))) {
        const [placement, projectKey] = await Promise.all([reads.sessionPlacement(actor.sessionId), reads.sessionProjectKey(actor.sessionId)]);
        if (isSessionHost(placement, request.userId, verifiedHeaderPrincipal)) hostedSession = { projectKey };
    }
    let ledSubtreeSessionIds: string[] | undefined;
    if (!reviewAccess && (actor.kind === "agent" || actor.kind === "workflow")) {
        if ((!scopeSessionId && !workflowScope?.sessions.length && !workflowMaterialization) || !request.authAuthority) {
            throw new ReviewCommentOperationError("review_comment_permission_denied", "Verified Session review authority is unavailable");
        }
        const authentication = readSessionAccessAuthenticationFromRequest(request);
        const capability = request.method === "GET" ? "readTranscript" : "submitAgentInput";
        const [access, ...workflowAccess] = await Promise.all([
            scopeSessionId ? reads.sessionAccess(request.userId, scopeSessionId, capability, authentication) : null,
            ...(workflowScope?.sessions ?? []).map(address => reads.sessionAccess(
                request.userId, address.sessionId, capability, authentication,
            )),
        ]);
        if (access && access.status !== "allowed") {
            throw new ReviewCommentOperationError("review_comment_permission_denied", "Session review access is unavailable");
        }
        if (workflowAccess.some(current => current.status !== "allowed")) {
            throw new ReviewCommentOperationError("review_comment_permission_denied", "Workflow review Session access is unavailable");
        }
        const isCollectionList = request.method === "GET" && request.path === "/v1/reviews/comments";
        const selectedSessionId = isCollectionList && request.query && typeof request.query === "object"
            && "sessionId" in request.query && typeof request.query.sessionId === "string"
            ? request.query.sessionId : undefined;
        if (actor.kind === "agent" && isCollectionList) {
            if (selectedSessionId && selectedSessionId !== actor.sessionId) {
                ledSubtreeSessionIds = await readSessionManagedSubtreeSessionIdsInTx(db, {
                    accountId: request.userId, rootSessionId: actor.sessionId, authentication,
                    sessionIds: [selectedSessionId],
                });
            }
        } else if (actor.kind === "agent" && (request.method === "GET"
            || request.path?.endsWith("/transition") || request.path?.endsWith("/disposition")
            || canonicalRequest?.mutation.actionId === "reviews.comments.transition" || canonicalRequest?.mutation.actionId === "reviews.comments.setDisposition" || canonicalRequest?.mutation.actionId === "reviews.comments.bulkTransition")) {
            ledSubtreeSessionIds = await readSessionManagedSubtreeSessionIdsInTx(db, {
                accountId: request.userId, rootSessionId: actor.sessionId, authentication,
            });
            if (request.method !== "GET") {
                // Relation membership never supplies input authority. Intersect
                // the readable subtree with the canonical credential's access.
                const writable = await resolveEffectiveSessionAccessWhere({ tx: db,
                    accountId: request.userId, capability: "submitAgentInput", mode: "effective_access_v1", authentication });
                ledSubtreeSessionIds = (await db.session.findMany({
                    where: { AND: [writable.where, { id: { in: ledSubtreeSessionIds } }] }, select: { id: true },
                })).map((session) => session.id);
            }
        }
    }
    return {
        accountId: request.userId,
        actor,
        ...(reviewAccess ? { reviewAccess } : {}),
        ...(verifiedHeaderPrincipal ? { signedMachineId: verifiedHeaderPrincipal.machineId } : {}),
        ...(hostedSession ? { hostedSession } : {}),
        ...(actor.kind === "workflow" && scopeSessionId ? { workflowOriginSessionId: scopeSessionId } : {}),
        ...(actor.kind === "workflow" && workflowScope ? { workflowScope } : {}),
        ...(ledSubtreeSessionIds ? { ledSubtreeSessionIds } : {}),
        ...(verifiedHeaderPrincipal?.currentIntent ? { currentIntent: verifiedHeaderPrincipal.currentIntent } : {}),
        storageMode: reviewAccess?.encryptionMode ?? (mode?.status === "ready" ? mode.mode : undefined),
        accountVersion: account.seq,
        ...(preparationReceipt ? { preparationReceipt } : {}),
        ...(currentness?.status === "ready" && !reviewAccess ? { accountEncryptionCurrentness: currentness.currentness } : {}),
    };
}

async function assertWorkflowReviewInvocation(header: ReviewCommentPrincipalHeaderV1 | null, reads: ReviewCommentPrincipalReads): Promise<void> {
    if (header?.actor.kind !== "workflow" || !header.workflowScope) return;
    const { actor, workflowScope } = header;
    const identity = readWorkflowActionInvocationV1(actor.runId, workflowScope.actionRequestId);
    const [logical, invocation] = identity ? await Promise.all([
        reads.logicalInvocation(actor.runId, identity.logicalInvocationId),
        reads.invocation(actor.runId, workflowScope.invocationId),
    ]) : [null, null];
    if (!identity || !logical || !invocation || invocation.attempt.toString() !== identity.attempt
        || invocation.lifecycle === "superseded" || invocation.parentRecordId !== logical.parentRecordId
        || invocation.memberOrdinal !== logical.memberOrdinal) {
        throw new ReviewCommentOperationError("review_comment_permission_denied", "Workflow review invocation is unavailable");
    }
}

/** Resolve structural membership, then consume the Artifact owner's one access decision. */
async function resolveRequestReviewAccess(request: Parameters<ReviewCommentRoutePrincipalResolver>[0], mutationInput: unknown, reads: ReviewCommentPrincipalReads): Promise<ReviewAccessCapability | undefined> {
    const input = mutationInput ?? (request.method === "GET" ? request.query : request.body);
    const fields = input && typeof input === "object" ? input as Record<string, unknown> : {};
    const params = request.params && typeof request.params === "object" ? request.params as Record<string, unknown> : {};
    const isList = request.method === "GET" && request.path === "/v1/reviews/comments";
    const explicit = typeof fields.reviewId === "string" ? fields.reviewId : undefined;
    // A scoped list applies the selection inside the admitted Review.
    const commentIds = isList && explicit ? []
        : Array.isArray(fields.entries) ? fields.entries.flatMap(entry => entry && typeof entry === 'object'
            && 'happierCommentId' in entry && typeof entry.happierCommentId === 'string' ? [entry.happierCommentId] : [])
        : Array.isArray(fields.commentIds) ? fields.commentIds.filter((id): id is string => typeof id === "string")
        : [params.commentId ?? fields.commentId ?? fields.parentCommentId].filter((id): id is string => typeof id === "string");
    const memberships = [...(await reads.commentReviewIds(commentIds)).values()];
    const reviewId = explicit ?? memberships.find((id): id is string => id !== null);
    if (!reviewId) {
        if (request.path === REVIEW_COMMENT_PUBLICATION_CLAIM_PATH_V1 && request.externalActionExecutionAuthorized) {
            throw new ReviewCommentOperationError("review_comment_not_found", "Review not found");
        }
        return undefined;
    }
    if (memberships.some(id => id !== reviewId)) {
        // Unscoped lists retain their Account read so triage can fetch the remaining IDs individually.
        if (isList) return undefined;
        throw new ReviewCommentOperationError("review_comment_permission_denied", "Comment targets must belong to one Review");
    }
    const access = await reads.reviewAccess(request.userId, reviewId, readSessionAccessAuthenticationFromRequest(request));
    if (!access) throw new ReviewCommentOperationError("review_comment_not_found", "Review not found");
    if (!access.encryptionMode) throw new ReviewCommentOperationError("review_comment_encryption_mode_mismatch", "Review encryption state is unavailable");
    return access;
}

function encodeReviewCommentPathSegment(value: string): string {
    return encodeURIComponent(value);
}

function withPrincipalRouteBinding(
    request: Parameters<ReviewCommentRoutePrincipalResolver>[0],
    method: "GET" | "POST" | "PATCH",
    path: string,
): Parameters<ReviewCommentRoutePrincipalResolver>[0] {
    return {
        ...request,
        userId: request.userId,
        body: request.body,
        headers: request.headers,
        method,
        path,
    };
}

function sendOperationError(reply: any, error: unknown): unknown {
    if (error instanceof ReviewCommentOperationError) {
        const statusCode = error.code === "review_comment_not_found"
            ? 404
            : error.code === "review_comment_conflict" || error.code === "review_comment_idempotency_conflict"
                ? 409
                : 400;
        return reply.code(statusCode).send({ error: error.code, message: error.message });
    }
    throw error;
}

function parseReviewCommentRouteInput<T>(
    schema: z.ZodMiniType<T>,
    input: unknown,
    code: ReviewCommentOperationError["code"],
): T {
    const parsed = schema.safeParse(input);
    if (parsed.success) return parsed.data;
    throw new ReviewCommentOperationError(code, "Review comment request is invalid");
}

function parseReviewCommentRouteQuery(query: unknown): unknown {
    if (!query || typeof query !== "object") return query;
    const decoded: Record<string, unknown> = { ...query };
    if (typeof decoded.workspace === "string") {
        try {
            decoded.workspace = JSON.parse(decoded.workspace) as unknown;
        } catch {
            throw new ReviewCommentOperationError("review_comment_invalid_filter", "Review workspace query must be canonical JSON");
        }
    }
    if (decoded.includeHistory === "true") decoded.includeHistory = true;
    if (decoded.includeHistory === "false") decoded.includeHistory = false;
    if (typeof decoded.commentIds === "string") {
        try {
            decoded.commentIds = JSON.parse(decoded.commentIds) as unknown;
        } catch {
            throw new ReviewCommentOperationError("review_comment_invalid_filter", "Review comment selection must be canonical JSON");
        }
    }
    if (typeof decoded.limit === "string" && /^\d+$/.test(decoded.limit)) decoded.limit = Number(decoded.limit);
    if (typeof decoded.roundOrdinal === "string" && /^\d+$/.test(decoded.roundOrdinal)) decoded.roundOrdinal = Number(decoded.roundOrdinal);
    if (decoded["states[]"] !== undefined) {
        if (decoded.states !== undefined) throw new ReviewCommentOperationError("review_comment_invalid_filter", "Review states query cannot use conflicting encodings");
        decoded.states = decoded["states[]"];
        delete decoded["states[]"];
    }
    if (typeof decoded.states === "string") decoded.states = [decoded.states];
    return decoded;
}

export function registerReviewCommentRoutes(app: Fastify, options: ReviewCommentRoutesOptions = {}): void {
    const operations = options.operations ?? createDefaultOperations();
    const resolvePrincipal = options.resolvePrincipal ?? resolveDefaultPrincipal;

    // Keep admission at the individual mutation boundary: each embedded signature
    // binds the same path and body used by the singleton route.
    function batchItemRequest(request: Parameters<ReviewCommentRoutePrincipalResolver>[0], item: { input: unknown; principalHeader?: string }, path: string) {
        const headers = { ...request.headers };
        delete headers[REVIEW_COMMENT_PRINCIPAL_HEADER_V1];
        if (item.principalHeader !== undefined) headers[REVIEW_COMMENT_PRINCIPAL_HEADER_V1] = item.principalHeader;
        return withPrincipalRouteBinding({ ...request, userId: request.userId, body: item.input, headers,
            externalActionReviewFindingsInstallation: request.externalActionReviewFindingsInstallation }, "POST", path);
    }
    function batchError(error: unknown) {
        if (!(error instanceof ReviewCommentOperationError)) throw error;
        return { ok: false as const, errorCode: error.code, error: error.message };
    }
    app.post("/v1/reviews/comments/mutations/prepareBatch", { preHandler: app.authenticate }, async (request, reply) => {
        try {
            const batch = parseReviewCommentRouteInput(ReviewCommentMutationBatchRequestV1Schema, request.body, "review_comment_invalid_request");
            const reads = createReviewCommentPrincipalReads();
            const items: z.infer<typeof ReviewCommentPrepareMutationBatchResponseV1Schema>["items"] = [];
            const admissionResults = await Promise.all(batch.items.map(async (item, index) => {
                try {
                    const input = parseReviewCommentRouteInput(ReviewCommentPrepareMutationRequestV1Schema, item.input, "review_comment_invalid_request");
                    if (input.mutation.actionId !== REVIEW_COMMENT_CREATE_ACTION_ID_V1) throw new ReviewCommentOperationError("review_comment_invalid_request", "Create batches accept only creates");
                    const itemRequest = batchItemRequest(request, item, "/v1/reviews/comments/mutations/prepare");
                    const principal = await (options.resolvePrincipal?.(itemRequest) ?? resolveDefaultPrincipal(itemRequest, reads, { prepareInput: input }));
                    return { ok: true as const, index, principal, input };
                } catch (error) { return { ...batchError(error), index }; }
            }));
            const admitted = admissionResults.filter(result => result.ok);
            for (const result of admissionResults) {
                if (!result.ok) items[result.index] = { ok: false, errorCode: result.errorCode, error: result.error };
            }
            const results = await operations.prepareCreateBatch(admitted);
            results.forEach((result, index) => { items[admitted[index]!.index] = result; });
            return { items };
        } catch (error) { return sendOperationError(reply, error); }
    });
    app.post("/v1/reviews/comments/mutations/commitBatch", { preHandler: app.authenticate }, async (request, reply) => {
        try {
            const batch = parseReviewCommentRouteInput(ReviewCommentMutationBatchRequestV1Schema, request.body, "review_comment_invalid_request");
            const reads = createReviewCommentPrincipalReads();
            const items: z.infer<typeof ReviewCommentCommitMutationBatchResponseV1Schema>["items"] = [];
            const admissionResults = await Promise.all(batch.items.map(async (item, index) => {
                try {
                    const input = parseReviewCommentRouteInput(ReviewCommentCommitMutationRequestV1Schema, item.input, "review_comment_invalid_request");
                    const itemRequest = batchItemRequest(request, item, "/v1/reviews/comments/mutations/commit");
                    const principal = await (options.resolvePrincipal?.(itemRequest) ?? resolveDefaultPrincipal(itemRequest, reads, { commitInput: input }));
                    return { ok: true as const, index, principal, input };
                } catch (error) { return { ...batchError(error), index }; }
            }));
            const admitted = admissionResults.filter(result => result.ok);
            for (const result of admissionResults) {
                if (!result.ok) items[result.index] = { ok: false, errorCode: result.errorCode, error: result.error };
            }
            const results = await operations.commitCreateBatch(admitted);
            results.forEach((result, index) => { items[admitted[index]!.index] = result; });
            return { items };
        } catch (error) { return sendOperationError(reply, error); }
    });

    app.post("/v1/reviews/comments/mutations/prepare", { preHandler: app.authenticate }, async (request, reply) => {
        try {
            const input = parseReviewCommentRouteInput(ReviewCommentPrepareMutationRequestV1Schema, request.body, "review_comment_invalid_request");
            const boundRequest = withPrincipalRouteBinding(request, "POST", "/v1/reviews/comments/mutations/prepare");
            const principal = await (options.resolvePrincipal?.(boundRequest) ?? resolveDefaultPrincipal(boundRequest, createReviewCommentPrincipalReads(), { prepareInput: input }));
            return await operations.prepareMutation({ ...principal, input });
        } catch (error) { return sendOperationError(reply, error); }
    });
    app.post("/v1/reviews/comments/mutations/commit", { preHandler: app.authenticate }, async (request, reply) => {
        try {
            const input = parseReviewCommentRouteInput(ReviewCommentCommitMutationRequestV1Schema, request.body, "review_comment_invalid_request");
            const boundRequest = withPrincipalRouteBinding(request, "POST", "/v1/reviews/comments/mutations/commit");
            const principal = await (options.resolvePrincipal?.(boundRequest) ?? resolveDefaultPrincipal(boundRequest, createReviewCommentPrincipalReads(), { commitInput: input }));
            return await operations.commitMutation({ ...principal, input });
        } catch (error) { return sendOperationError(reply, error); }
    });

    app.get("/v1/reviews/comments", { preHandler: app.authenticate }, async (request, reply) => {
        try {
            const decoded = parseReviewCommentRouteQuery(request.query ?? {}) as Record<string, unknown>;
            const { stored, includeTaskLink, ...query } = decoded;
            const input = parseReviewCommentRouteInput(ReviewCommentListRequestV1Schema, query, "review_comment_invalid_filter");
            const principal = await resolvePrincipal({
                ...withPrincipalRouteBinding(request, "GET", "/v1/reviews/comments"),
                query: input,
            });
            const list = stored === "true" || stored === true ? operations.listStored : operations.list;
            const listed = await list({ ...principal, input });
            const access = principal.reviewAccess;
            if ((includeTaskLink !== "true" && includeTaskLink !== true) || !access || !input.reviewId
                || input.reviewId !== access.reviewId || !access.currentRoundOrdinal || !access.owningTask) return listed;
            const taskLinks = await inReadSnapshot(tx => readAdmittedReviewTaskLinksInTx(tx, {
                actorAccountId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request),
            }, [{ reviewId: access.reviewId, owningTask: access.owningTask }]));
            return { ...listed, taskLink: { currentRoundOrdinal: access.currentRoundOrdinal, ...taskLinks.get(access.reviewId) } };
        } catch (error) {
            return sendOperationError(reply, error);
        }
    });

    app.get("/v1/reviews/comments/:commentId", { preHandler: app.authenticate }, async (request, reply) => {
        try {
            const params = request.params as { commentId: string };
            const principal = await resolvePrincipal(withPrincipalRouteBinding(
                request,
                "GET",
                `/v1/reviews/comments/${encodeReviewCommentPathSegment(params.commentId)}`,
            ));
            const { stored, ...query } = request.query as Record<string, unknown> ?? {};
            const get = stored === "true" || stored === true ? operations.getStored : operations.get;
            return await get({
                ...principal,
                input: parseReviewCommentRouteInput(
                    ReviewCommentGetRequestV1Schema,
                    parseReviewCommentRouteQuery({
                        commentId: params.commentId,
                        ...query,
                    }),
                    "review_comment_invalid_request",
                ),
            });
        } catch (error) {
            return sendOperationError(reply, error);
        }
    });

    app.post("/v1/reviews/comments", {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            const principal = await resolvePrincipal(withPrincipalRouteBinding(request, "POST", "/v1/reviews/comments"));
            return await operations.create({
                ...principal,
                input: parseReviewCommentRouteInput(
                    ReviewCommentCreateRequestV1Schema,
                    request.body,
                    "review_comment_invalid_request",
                ),
            });
        } catch (error) {
            return sendOperationError(reply, error);
        }
    });

    app.patch("/v1/reviews/comments/:commentId", {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            const params = request.params as { commentId: string };
            const principal = await resolvePrincipal(withPrincipalRouteBinding(
                request,
                "PATCH",
                `/v1/reviews/comments/${encodeReviewCommentPathSegment(params.commentId)}`,
            ));
            return await operations.edit({
                ...principal,
                input: parseReviewCommentRouteInput(
                    ReviewCommentEditRequestV1Schema,
                    {
                        commentId: params.commentId,
                        ...(request.body as Record<string, unknown>),
                    },
                    "review_comment_invalid_request",
                ),
            });
        } catch (error) {
            return sendOperationError(reply, error);
        }
    });

    app.post("/v1/reviews/comments/:commentId/transition", {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            const params = request.params as { commentId: string };
            const principal = await resolvePrincipal(withPrincipalRouteBinding(
                request,
                "POST",
                `/v1/reviews/comments/${encodeReviewCommentPathSegment(params.commentId)}/transition`,
            ));
            return await operations.transition({
                ...principal,
                input: parseReviewCommentRouteInput(
                    ReviewCommentTransitionRequestV1Schema,
                    {
                        commentId: params.commentId,
                        ...(request.body as Record<string, unknown>),
                    },
                    "review_comment_invalid_request",
                ),
            });
        } catch (error) {
            return sendOperationError(reply, error);
        }
    });

    app.post("/v1/reviews/comments/:commentId/reply", {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            const params = request.params as { commentId: string };
            const principal = await resolvePrincipal(withPrincipalRouteBinding(
                request,
                "POST",
                `/v1/reviews/comments/${encodeReviewCommentPathSegment(params.commentId)}/reply`,
            ));
            return await operations.reply({
                ...principal,
                input: parseReviewCommentRouteInput(
                    ReviewCommentReplyRequestV1Schema,
                    {
                        parentCommentId: params.commentId,
                        ...(request.body as Record<string, unknown>),
                    },
                    "review_comment_invalid_request",
                ),
            });
        } catch (error) {
            return sendOperationError(reply, error);
        }
    });

    app.post("/v1/reviews/comments/:commentId/redact", {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            const params = request.params as { commentId: string };
            const principal = await resolvePrincipal(withPrincipalRouteBinding(
                request,
                "POST",
                `/v1/reviews/comments/${encodeReviewCommentPathSegment(params.commentId)}/redact`,
            ));
            return await operations.redact({
                ...principal,
                input: parseReviewCommentRouteInput(
                    ReviewCommentRedactRequestV1Schema,
                    {
                        commentId: params.commentId,
                        ...(request.body as Record<string, unknown>),
                    },
                    "review_comment_invalid_request",
                ),
            });
        } catch (error) {
            return sendOperationError(reply, error);
        }
    });

    app.post("/v1/reviews/comments/:commentId/disposition", {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            const params = request.params as { commentId: string };
            const principal = await resolvePrincipal(withPrincipalRouteBinding(
                request,
                "POST",
                `/v1/reviews/comments/${encodeReviewCommentPathSegment(params.commentId)}/disposition`,
            ));
            return await operations.setDisposition({
                ...principal,
                input: parseReviewCommentRouteInput(
                    ReviewCommentSetDispositionRequestV1Schema,
                    {
                        commentId: params.commentId,
                        ...(request.body as Record<string, unknown>),
                    },
                    "review_comment_invalid_request",
                ),
            });
        } catch (error) {
            return sendOperationError(reply, error);
        }
    });

    app.post("/v1/reviews/comments/:commentId/evidence", {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            const params = request.params as { commentId: string };
            const principal = await resolvePrincipal(withPrincipalRouteBinding(
                request,
                "POST",
                `/v1/reviews/comments/${encodeReviewCommentPathSegment(params.commentId)}/evidence`,
            ));
            return await operations.attachEvidence({
                ...principal,
                input: parseReviewCommentRouteInput(
                    ReviewCommentAttachEvidenceRequestV1Schema,
                    {
                        commentId: params.commentId,
                        ...(request.body as Record<string, unknown>),
                    },
                    "review_comment_invalid_request",
                ),
            });
        } catch (error) {
            return sendOperationError(reply, error);
        }
    });

    app.post("/v1/reviews/comments/bulkTransition", {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            const principal = await resolvePrincipal(withPrincipalRouteBinding(request, "POST", "/v1/reviews/comments/bulkTransition"));
            return await operations.bulkTransition({
                ...principal,
                input: parseReviewCommentRouteInput(
                    ReviewCommentBulkTransitionRequestV1Schema,
                    request.body,
                    "review_comment_invalid_request",
                ),
            });
        } catch (error) {
            return sendOperationError(reply, error);
        }
    });

    app.post(REVIEW_COMMENT_PUBLICATION_CLAIM_PATH_V1, {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            const principal = await resolvePrincipal(withPrincipalRouteBinding(
                request,
                "POST",
                REVIEW_COMMENT_PUBLICATION_CLAIM_PATH_V1,
            ));
            return await operations.claimPublicationDispatch({
                ...principal,
                input: parseReviewCommentRouteInput(
                    ReviewCommentPublicationTransportRequestV1Schema,
                    request.body,
                    "review_comment_invalid_request",
                ),
            });
        } catch (error) {
            return sendOperationError(reply, error);
        }
    });
}
