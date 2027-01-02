import { readRestrictedReviewTurnBindingV1 } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { createHash, randomUUID } from 'node:crypto';

import type { ReviewRunKeyV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createReviewRecordPortV1, ReviewRoundBindingV1Schema, type ReviewRoundBindingV1, type ReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { prepareReviewRoundV1, projectPreparedReviewComparisonV1, readReviewPullRequestCaptureV1, type ReviewRoundTaskReturnBinderV1 } from '@happier-dev/protocol/reviews/prepareReviewRoundV1';
import type { readReviewDocumentEditionV1 } from '@happier-dev/protocol/actions/executor/review/rounds';
import { deriveAdmittedDetachedReviewIdV1, ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { ReviewDocumentEditionV1Schema, ReviewDocumentSubjectV1Schema, type ReviewDocumentSubjectV1 } from '@happier-dev/protocol/reviews/reviewKindsV1';
import { captureDocPassageV1 } from '@happier-dev/protocol/artifacts/artifactPassageV1';
import type { ReviewNewRoundScopeV1 } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { ScmComparisonSourceSchema, type ScmComparison } from '@happier-dev/protocol/scm/comparison';
import { ScmLogListResponseSchema } from '@happier-dev/protocol/scm';
import type { ScmComparisonCaptureInput } from '@happier-dev/protocol/scm/diffSummary';
import { projectReviewQuestionSummaryV1, projectReviewRunReasonV1, ReviewPublicationEvidenceSchema } from '@happier-dev/protocol/reviews/reviewPublicationEvidence';
import { buildReviewTriageTransitionRequestV1 } from '@happier-dev/protocol/reviews/comments/triageTransition';
import { createReviewFindingIdentityV1, createReviewFindingMessageHashV1, normalizeReviewFindingPathV1,
  readReviewFindingFoundAgainReasonV1, reviewFindingFoundAgainEvidenceV1, reviewFindingFoundAgainReasonV1 } from '@happier-dev/protocol/reviews/comments/findingIdentity';
import { ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { ReviewTriageOverlaySchema } from '@happier-dev/protocol/messages/structured/reviewFindingsV1';
import { parseReviewFollowUpV1 } from '@happier-dev/protocol/messages/structured/reviewFollowUpV1';
import { ReviewFindingContentSchema, ReviewFindingSeveritySchema, reviewFindingFallsBelowThreshold } from '@happier-dev/protocol/reviews/ReviewFinding';
import { ReviewCommentActionOutputSchemasV1, ReviewCommentBulkTransitionResponseV1Schema, stringifyReviewCommentPrincipalCanonicalJsonV1 } from '@happier-dev/protocol/reviews/comments/actions';
import type { ActionExecuteFailure, ReviewCommentAnchorV1, ReviewCommentCreateRequestV1, ReviewCommentFingerprintV1, ReviewCommentScopeV1, ReviewCommentV1, ReviewCommentPrincipalHeaderV1, ReviewFinding, ReviewTriageOverlay, ReviewTriageStatus } from '@happier-dev/protocol';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { redactTranscriptSecrets, redactTranscriptSecretsExcept } from '@/api/session/client/transport/transcriptSecretRedaction';

import { createCliReviewCommentActionExecutorForReview, createCliReviewCommentActionExecutorFromCredentials, resolveCliReviewCommentPrincipalSigningContext, type ReviewCommentActionExecutor, type ReviewCommentCreateBatchItem } from '@/agent/reviews/comments/executor';
import type { ReviewTryItStepRefV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { createAccountArtifactStore, createAcknowledgedAccountArtifactTransport, createCredentialedAccountArtifactStore, projectRequesterReviewArtifactKey } from '@/api/artifacts/accountArtifactStore';
import { captureServerHttpBaseUrl, readInvocationServerProfileId, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { shouldRepeatHomeExchange } from '@/api/client/classifyServerEndpointError';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { logger } from '@/ui/logger';
import { createAdmittedWorkRequestHeaders, readRequesterAccountActionTransportContext, readRequesterReviewKey } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { HeldReviewRunKey } from '@/daemon/sessionEncryption/reviewRunKeyHandover';
import type { AdmittedRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { isPlainSharedReviewStartBindingV1, readRestrictedWorkflowReviewStartBindingV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { StoredCredentials } from '@/persistence';
import { createReviewCommentSnapshotResolver, resolveDeferredHostedPatchSide } from '@/agent/reviews/comments/snapshots';
import type { ExecutionRunActionResult, ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { captureScmComparison, readCapturedScmComparison, readCapturedScmComparisonPage } from '@/scm/comparisons/captureScmComparison';
import { projectCapturedComparison } from '@/scm/comparisons/projectCapturedComparison';
import { readPullRequestComparisonHead, type ReadPullRequestComparisonPage } from '@/scm/comparisons/readPullRequestComparisonPage';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import { runWithScmExecutionRunAccountScope } from '@/agent/runtime/bridges/executionRun/profileStart';
import { ReviewFollowUpIntentInputSchema } from '@/agent/reviews/followUp/reviewFollowUpIntentInput';
import { readSavedReviewDocument } from './savedReviewDocument';

export type ReviewRoundSettlementDelivery = Readonly<{
  signal: AbortSignal;
  repeatUntilHomeAnswers: ApiSessionClient['repeatUntilHomeAnswers'];
}>;

type ReviewRoundSettlement = Readonly<{ roundCancelled?: true; deliver?: () => void }>;

async function settleReviewRound(
  runId: string,
  records: Pick<ReviewRecordPortV1, 'settle'>,
  settlement: Parameters<ReviewRecordPortV1['settle']>[0],
  delivery?: ReviewRoundSettlementDelivery,
): Promise<ReviewRoundSettlement | undefined> {
  try {
    const round = await records.settle(settlement);
    return round?.state === 'cancelled' && settlement.outcome !== 'cancelled' ? { roundCancelled: true } : undefined;
  } catch (error) {
    if (!delivery || delivery.signal.aborted || !shouldRepeatHomeExchange(error)) throw error;
    // Keep only this round's write, its admitted port and Home until the write settles.
    const readHomeUrl = captureServerHttpBaseUrl();
    const serverId = readInvocationServerProfileId();
    return { deliver: () => {
      void delivery.repeatUntilHomeAnswers(`review-round-settlement:${runId}`, async signal => {
        const serverApiUrl = readHomeUrl();
        await runWithServerHttpBaseUrl(serverId ? { serverId, serverApiUrl } : serverApiUrl,
          () => records.settle({ ...settlement, signal: signal ?? delivery.signal }));
      }, { signal: delivery.signal, shouldRetry: shouldRepeatHomeExchange }).catch(error => {
        if (delivery.signal.aborted) return;
        const failure = normalizeActionExecutorThrownError(error, 'review.round.settle');
        logger.warn('[ExecutionRun] The Review record of an ended Run could not be stored', {
          runId, code: failure.errorCode,
        });
      });
    } };
  }
}

type CreateBatchResults = Awaited<ReturnType<NonNullable<ReviewCommentActionExecutor['createBatch']>>>;

export type ReviewRunMaterialization = Readonly<{
  engineId: string;
  status: 'materialized' | 'partial' | 'failed';
  roundCancelled?: true;
  commentIds: readonly string[];
  comments: readonly Readonly<{ findingId: string; comment: Pick<ReviewCommentV1, 'id' | 'state' | 'serverRevision' | 'reviewId' | 'projectId' | 'workspace' | 'sessionId' | 'runId'> }>[];
  failures: readonly Readonly<{ findingId: string; errorCode: string } & Partial<Omit<ActionExecuteFailure, 'ok'>>>[];
}>;

export type ReviewRunCommentService = ReturnType<typeof createReviewRunCommentService>;

export type RequesterReviewRunPorts = Readonly<{
  execute: ReviewCommentActionExecutor;
  reviewRecords: Pick<ReviewRecordPortV1, 'read' | 'start' | 'settle' | 'linkExecutionRun'>;
  /** These ports hold a Discussion's key, so they end with their round. */
  holdsReviewKey?: true;
}>;

function reviewRunAuthorizationHeaders(authorization: ExternalActionExecutionAuthorizationV1, effectActionId = authorization.binding.actionId) {
  return async (request: Readonly<{ method: string; path: string; body?: unknown }>) => {
    const headers = await createAdmittedWorkRequestHeaders(authorization, { ...request, effectActionId });
    if (!headers) throw createReviewRunCustodyRefusal();
    return headers;
  };
}

function createRequesterReviewRunPorts(requester: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  machineId: string;
  reviewRunKey?: ReviewRunKeyV1;
  authorization?: ExternalActionExecutionAuthorizationV1;
}>): RequesterReviewRunPorts {
  const { credentials, serverHttpBaseUrl, machineId, reviewRunKey } = requester;
  const reviewKey = projectRequesterReviewArtifactKey(reviewRunKey ?? credentials.heldWorkflowRun?.birth.reviewKey);
  const comments = createCliReviewCommentActionExecutorFromCredentials({
    credentials,
    ...(reviewKey ? { reviewKey } : {}),
    resolvePrincipalSigningContext: () => resolveCliReviewCommentPrincipalSigningContext(machineId),
  });
  const invoke = <T>(operation: () => T): T => runWithServerHttpBaseUrl(serverHttpBaseUrl, operation);
  const records = invoke(() => createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
    createCredentialedAccountArtifactStore(credentials, reviewKey ? { reviewKey } : {}),
  )));
  const { authorization } = requester;
  const authorizationHeaders = authorization
    && (authorization.binding.reviewNewRound || isPlainSharedReviewStartBindingV1(authorization.binding))
    ? reviewRunAuthorizationHeaders(authorization) : undefined;
  return {
    ...(reviewKey ? { holdsReviewKey: true as const } : {}),
    execute: Object.assign((...args: Parameters<ReviewCommentActionExecutor>) => invoke(() => comments(...args)), {
      createBatch: (...[items, options]: Parameters<NonNullable<ReviewCommentActionExecutor['createBatch']>>) =>
        invoke(() => comments.createBatch!(items, authorizationHeaders ? { ...options, authorizationHeaders } : options)),
    }),
    reviewRecords: {
      read: (...args) => invoke(() => records.read(...args)),
      start: input => invoke(() => records.start(input)),
      settle: input => invoke(() => records.settle(input)),
      linkExecutionRun: input => invoke(() => records.linkExecutionRun(input)),
    },
  };
}

export function bindAdmittedReviewRunPorts(authorization: ExternalActionExecutionAuthorizationV1,
  workflowReviewKey?: ReturnType<typeof projectRequesterReviewArtifactKey>): RequesterReviewRunPorts {
  const { binding, requesterHttpProjection } = authorization;
  const workflowReviewId = readRestrictedWorkflowReviewStartBindingV1(binding)?.workflowStartRuns?.reviewId;
  const key = workflowReviewId
    ? (workflowReviewKey?.artifactId === workflowReviewId ? workflowReviewKey : undefined)
    : readRequesterReviewKey(authorization);
  if (!requesterHttpProjection || !key && binding.accountEncryptionMode !== 'plain') throw createReviewRunCustodyRefusal();
  const authorizationHeaders = reviewRunAuthorizationHeaders(authorization, workflowReviewId ? REVIEW_START_ACTION_ID_V1 : binding.actionId);
  const invoke = <T>(operation: () => T): T => runWithServerHttpBaseUrl(requesterHttpProjection.serverHttpBaseUrl, operation);
  const store = createAccountArtifactStore({
    accountContent: { accountId: binding.accountId, encryption: null },
    getAccountEncryptionMode: async () => binding.accountEncryptionMode ?? 'unknown',
    serverIdentityId: binding.serverIdentityId,
    ...(key ? { reviewKey: { dataKey: key.dataKey, dataEncryptionKey: key.dataEncryptionKey, artifactId: workflowReviewId
      ?? readRestrictedReviewTurnBindingV1(binding)?.reviewId ?? deriveAdmittedDetachedReviewIdV1(binding) } } : {}),
  });
  const comments = createCliReviewCommentActionExecutorForReview({
    accountId: binding.accountId, store,
    resolvePrincipalSigningContext: () => resolveCliReviewCommentPrincipalSigningContext(binding.machineId),
  });
  const reviewRecords = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport({
    read: (id, options) => invoke(() => store.read(id, { ...options, authorizationHeaders })),
    withUpdate: (id, operation, options) => invoke(() => store.withUpdate(id, operation, { ...options, authorizationHeaders })),
    create: input => invoke(() => store.create({ ...input, authorizationHeaders })),
    update: input => invoke(() => store.update({ ...input, authorizationHeaders })),
  }));
  return {
    ...(key ? { holdsReviewKey: true as const } : {}),
    execute: Object.assign<ReviewCommentActionExecutor, Pick<ReviewCommentActionExecutor, 'createBatch'>>(
      (action, input, options) => invoke(() => comments(action, input, { ...options, authorizationHeaders })),
      { createBatch: (items, options) => invoke(() => comments.createBatch!(items, { ...options, authorizationHeaders })) },
    ),
    reviewRecords,
  };
}

export function bindRequesterReviewRunPorts(input: Readonly<{
  authorization?: ExternalActionExecutionAuthorizationV1;
  bootstrap?: Pick<AdmittedRequesterSessionBootstrap, 'credentials' | 'serverHttpBaseUrl' | 'attribution'>;
  /** What this Session's daemon left for exactly this request; the Session's own sign-in writes with it. */
  held?: HeldReviewRunKey | null;
}>): RequesterReviewRunPorts | undefined {
  if (input.held) return createRequesterReviewRunPorts(input.held);
  const requester = readRequesterAccountActionTransportContext(input.authorization);
  const binding = requester?.authorization.binding;
  if (requester && binding && 'machineId' in binding && typeof binding.machineId === 'string') {
    return createRequesterReviewRunPorts({ ...requester, machineId: binding.machineId });
  }
  if (input.bootstrap) {
    return createRequesterReviewRunPorts({ ...input.bootstrap, machineId: input.bootstrap.attribution.machineId });
  }
  return undefined;
}

export function createReviewRunCustodyRefusal() {
  return new RpcError('Review custody was not admitted for this Run', 'review_comment_permission_denied');
}

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>> : null;
}

function resultComment(value: unknown): ReviewCommentV1 {
  return ReviewCommentV1Schema.parse(record(value)?.comment);
}

function findingAnchor(finding: ReviewFinding, runId: string): ReviewCommentAnchorV1 {
  if (!finding.filePath) return { kind: 'finding', runId, findingId: finding.id };
  if (!finding.startLine) return { kind: 'file', filePath: finding.filePath };
  return finding.endLine && finding.endLine !== finding.startLine
    ? { kind: 'range', filePath: finding.filePath, startLine: finding.startLine, endLine: finding.endLine }
    : { kind: 'line', filePath: finding.filePath, line: finding.startLine };
}

function findingExplanation(finding: Pick<ReviewFinding, 'title' | 'summary' | 'whyItMatters' | 'evidence' | 'suggestion'>): string {
  return [finding.summary === finding.title ? undefined : finding.summary, finding.whyItMatters, finding.evidence, finding.suggestion].filter(Boolean).join('\n\n');
}

/** The finding its own words name: the same place, title and explanation as before, or a new one. */
function exactFindingIdentity(finding: Pick<ReviewFinding, 'filePath' | 'title' | 'summary'>, documentSubject?: ReviewDocumentSubjectV1) {
  return createReviewFindingIdentityV1({ path: finding.filePath, title: finding.title, documentSubject,
    fingerprint: { normalizedMessageHash: createReviewFindingMessageHashV1(finding.summary) } });
}

function storedTriageStatus(comment: ReviewCommentV1): ReviewTriageStatus | null {
  if (comment.reviewTriageStatus) return comment.reviewTriageStatus;
  return null;
}

export function projectReviewRunTriage(comments: readonly ReviewCommentV1[]): ReviewTriageOverlay {
  return { findings: comments.flatMap((comment) => {
    const status = storedTriageStatus(comment);
    if (!comment.findingId || !status) return [];
    const latest = comment.transitions.at(-1);
    return [{ id: comment.findingId, status, ...(latest?.reason ? { comment: latest.reason } : {}) }];
  }) };
}

type FoundAgain = Readonly<{ identity: string; commentId: string; reworded: boolean; replySaved: boolean; lastReply?: ReviewCommentV1 }>;

function foundAgainReplyMutationId(mutation: string, parentId: string): string {
  return `review-found-again-words:${mutation}:${parentId}`;
}

type ReadCapturedComparisonPage = (input: Parameters<typeof readCapturedScmComparisonPage>[0])
  => Promise<Awaited<ReturnType<typeof readCapturedScmComparisonPage>> | null>;

/** Uses only the incumbent signed/encrypted ReviewComment transport and CAS owner. */
export function createReviewRunCommentService(deps: Readonly<{
  cwd: string;
  scope: ReviewCommentScopeV1;
  execute: ReviewCommentActionExecutor;
  reviewRecords?: Pick<ReviewRecordPortV1, 'start' | 'settle' | 'linkExecutionRun'> & Partial<Pick<ReviewRecordPortV1, 'read'>>;
  /** Host-bound live Session Agent; absence never falls back to Account user authority. */
  resolveTriageActor?: () => Extract<ReviewCommentPrincipalHeaderV1['actor'], { kind: 'agent' }> | null;
}>) {
  // These ports spend the installed Account; a Run consumes its start admission.
  const readPorts = (run?: Pick<ExecutionRunState, 'requesterReviewPorts' | 'installedReviewCustody'>) => {
    if (run?.requesterReviewPorts) return run.requesterReviewPorts;
    if (run?.installedReviewCustody === 'refused') throw createReviewRunCustodyRefusal();
    return deps;
  };
  /** A "new commits" round compares a range; its pull request is the one an earlier round of the same Review saved. */
  const readRangePullRequestUrl = async (run: ExecutionRunState | undefined, reviewId: string,
    readSessionPage: ReadCapturedComparisonPage | undefined): Promise<string | undefined> => {
    const capture = readReviewPullRequestCaptureV1(await readPorts(run).reviewRecords?.read?.(reviewId));
    if (!capture?.comparisonId) return undefined;
    const { cwd, sessionId, comparisonId } = capture;
    const request = { cwd, comparisonId, ...(sessionId ? { sessionId } : {}), projection: { kind: 'index' as const, limit: 1 } };
    const page = run ? await runWithScmExecutionRunAccountScope(run, () => readCapturedScmComparisonPage(request))
      : await readSessionPage?.(request);
    return page?.success ? page.comparison.pullRequest?.url : undefined;
  };
  /** A reviewer's answer about a finding stays with that finding, under the Run that reported it. */
  const saveFollowUpAnswer = async (run: ExecutionRunState): Promise<void> => {
    const answer = parseReviewFollowUpV1(run.structuredMeta?.payload);
    // An answer to the reviewer's own question belongs to that question, not to a finding.
    if (!answer?.findingIds?.length || answer.replyToQuestionId) return;
    const { execute } = readPorts(run);
    const asked = ReviewFollowUpIntentInputSchema.parse(run.intentInput).findings
      .flatMap(finding => finding.comment?.reviewId && answer.findingIds?.includes(finding.id)
        ? [{ reviewId: finding.comment.reviewId, commentId: finding.comment.id }] : []);
    const actor = { kind: 'executionRun' as const, agentId: run.backendId, runId: answer.parentRunRef.runId };
    await Promise.all(asked.map(async reference => {
      const parent = resultComment(await execute('reviews.comments.get', reference));
      // The App keeps a person's question with the finding; any other question stands above its answer.
      const question = answer.requestMarkdown;
      const replies = await execute('reviews.comments.list', { reviewId: reference.reviewId, authorKind: 'user', includeHistory: true, allPages: true })
        .then(value => ReviewCommentActionOutputSchemasV1['reviews.comments.list'].parse(value).items, () => []);
      const kept = replies.some(({ parentCommentId, body }) => parentCommentId === parent.id && body === question);
      await execute('reviews.comments.reply', { reviewId: reference.reviewId, parentCommentId: parent.id,
        ...(parent.projectId ? { projectId: parent.projectId } : {}), ...(parent.workspace ? { workspace: parent.workspace } : {}),
        expectedParentServerRevision: parent.serverRevision, body: kept ? answer.answerMarkdown : `${question.replace(/^/gm, '> ')}\n\n${answer.answerMarkdown}`,
        clientMutationId: `review-answer:${run.runId}:${parent.id}` }, { principal: { actor } });
    }));
  };
  /** Match an unambiguous tool occurrence before consulting the reviewer's words or its earlier comment reference. */
  const readFoundAgain = async (execute: ReviewCommentActionExecutor, review: ReviewRoundBindingV1, reviewerId: string,
    findings: readonly ReviewFinding[], reporterRunId: string, mutation: string, documentSubject?: ReviewDocumentSubjectV1): Promise<ReadonlyMap<ReviewFinding, FoundAgain>> => {
    const foundAgain = new Map<ReviewFinding, FoundAgain>();
    const roundKeys = new Map<string, ReviewFinding | null>();
    if (review.roundOrdinal > 1) {
      for (const finding of findings) {
        if (!finding.toolFindingKey) continue;
        const key = createReviewFindingIdentityV1({ toolFindingKey: finding.toolFindingKey });
        roundKeys.set(key, roundKeys.has(key) ? null : finding);
      }
    }
    if (!(documentSubject && review.roundOrdinal > 1 && findings.length > 0) && ![...roundKeys.values()].some(Boolean)
      && !findings.some(finding => finding.earlierFindingId || (review.roundOrdinal > 1 && finding.test))) return foundAgain;
    const listed = ReviewCommentActionOutputSchemasV1['reviews.comments.list'].parse(await execute('reviews.comments.list', {
      reviewId: review.reviewId, includeHistory: true, allPages: true,
    })).items;
    const earlier = new Map<string, ReviewCommentV1>();
    const earlierKeys = new Map<string, ReviewCommentV1 | null>();
    const lastReplies = new Map<string, ReviewCommentV1>();
    // A bound Review stays with one Document. Compare the opened finding's words
    // across editions, then reuse the root's stored identity and original anchor.
    const comparisonIdentity = (comment: ReviewCommentV1) => documentSubject && comment.finding
      ? exactFindingIdentity(comment.finding) : comment.findingIdentity!;
    const exact = new Map(findings.map(finding => [finding, exactFindingIdentity(finding)]));
    const reported = new Set(exact.values());
    const known = new Map<string, ReviewCommentV1>();
    const savedReplies = new Set<string>();
    for (const comment of listed) {
      if (comment.parentCommentId) {
        const reason = readReviewFindingFoundAgainReasonV1(comment);
        if (!reason) continue;
        if (reason === reviewFindingFoundAgainReasonV1(review.roundOrdinal) && comment.author.kind === 'executionRun'
          && comment.author.runId === reporterRunId
          && comment.transitions[0]?.clientMutationId === foundAgainReplyMutationId(mutation, comment.parentCommentId)) {
          savedReplies.add(comment.parentCommentId);
        }
        const previous = lastReplies.get(comment.parentCommentId);
        if (comment.body !== reason && (!previous || previous.createdAt <= comment.createdAt)) {
          lastReplies.set(comment.parentCommentId, comment);
        }
        continue;
      }
      if (!comment.findingIdentity || comment.tombstone) continue;
      if (documentSubject && (comment.reviewId !== review.reviewId || !comment.finding
        || (comment.anchor.kind !== 'finding' && (comment.anchor.kind !== 'doc_passage'
          || comment.anchor.passage.ref.artifactId !== documentSubject.artifactId))
        || (comment.roundOrdinal !== undefined && comment.roundOrdinal > review.roundOrdinal))) continue;
      earlier.set(comment.id, comment);
      const identity = comparisonIdentity(comment);
      if (reported.has(identity)) {
        const previous = known.get(identity);
        const exactEdition = documentSubject && exactFindingIdentity(comment.finding!, documentSubject);
        if (!previous || !documentSubject || comment.findingIdentity === exactEdition) known.set(identity, comment);
      }
      if (comment.finding?.toolFindingKey && comment.appearances?.some(appearance =>
        appearance.reviewerId === reviewerId && appearance.roundOrdinal < review.roundOrdinal)) {
        const key = createReviewFindingIdentityV1({ toolFindingKey: comment.finding.toolFindingKey });
        earlierKeys.set(key, earlierKeys.has(key) ? null : comment);
      }
    }
    const match = (finding: ReviewFinding, comment: ReviewCommentV1, reworded = true) => {
      foundAgain.set(finding, { identity: comment.findingIdentity!, commentId: comment.id, reworded,
        replySaved: savedReplies.has(comment.id), lastReply: lastReplies.get(comment.id) });
      earlier.delete(comment.id);
    };
    for (const [key, finding] of roundKeys) {
      const comment = earlierKeys.get(key);
      if (!finding || !comment?.findingIdentity) continue;
      const ownExact = exact.get(finding);
      // A second, differently reported occurrence still owns its existing exact match.
      const identity = comparisonIdentity(comment);
      if (ownExact !== identity && !reported.has(identity)) match(finding, comment);
    }
    for (const finding of findings) {
      if (foundAgain.has(finding) || !finding.earlierFindingId) continue;
      const comment = earlier.get(finding.earlierFindingId);
      if (!comment?.findingIdentity || known.has(comparisonIdentity(comment)) || known.has(exact.get(finding)!)
        || normalizeReviewFindingPathV1(comment.finding?.filePath) !== normalizeReviewFindingPathV1(finding.filePath)) continue;
      match(finding, comment);
    }
    if (review.roundOrdinal > 1) {
      for (const [finding, identity] of exact) {
        if ((!documentSubject && !finding.test) || foundAgain.has(finding)) continue;
        const comment = known.get(identity);
        if (comment?.appearances?.some(appearance => appearance.roundOrdinal < review.roundOrdinal)) {
          match(finding, comment, false);
        }
      }
    }
    return foundAgain;
  };
  /**
   * A host lost after its findings were saved leaves them to the next one. The mutation id names the Run and the finding,
   * so when the reviewed file changed in between, the refused repeat is the finding that is already there.
   */
  const keepSavedBefore = async (execute: ReviewCommentActionExecutor, review: ReviewRoundBindingV1 | undefined, items: readonly ReviewCommentCreateBatchItem[],
    results: CreateBatchResults): Promise<CreateBatchResults> => {
    if (!review || !results.some(result => !result.ok && result.errorCode === 'review_comment_idempotency_conflict')) return results;
    const saved = await execute('reviews.comments.list', { reviewId: review.reviewId, includeHistory: true, allPages: true })
      .then(value => ReviewCommentActionOutputSchemasV1['reviews.comments.list'].parse(value).items, () => []);
    return results.map((result, index) => {
      if (result.ok || result.errorCode !== 'review_comment_idempotency_conflict') return result;
      const comment = saved.find(({ parentCommentId, findingIdentity }) => !parentCommentId && findingIdentity === items[index]!.input.findingIdentity);
      return comment ? { ok: true, comment, replayed: true } : result;
    });
  };
  /**
   * Keep the reviewer's test for this round, and their words when they describe the finding differently.
   * Open work again when an Agent recorded the fix. A person's own Fixed stays.
   */
  const keepFoundAgain = async (execute: ReviewCommentActionExecutor, roundOrdinal: number, reporter: Readonly<{ agentId: string; runId: string }>, mutation: string,
    principal: ReviewCommentCreateBatchItem['principal'], saved: ReviewCommentV1, finding: ReviewCommentCreateRequestV1['finding'], again?: FoundAgain): Promise<ReviewCommentV1> => {
    const { id, reviewId, projectId, workspace } = saved;
    const scope = { ...(reviewId ? { reviewId } : {}), ...(projectId ? { projectId } : {}), ...(workspace ? { workspace } : {}) };
    const options = { principal: { actor: principal!.actor, ...(principal?.workflowScope ? { workflowScope: principal.workflowScope } : {}) } };
    let comment = saved;
    if (again?.commentId === id && !again.replySaved && finding) {
      const reason = reviewFindingFoundAgainReasonV1(roundOrdinal);
      let body = reason;
      if (again.reworded) {
        const place = finding.filePath ? `\`${finding.filePath}${finding.startLine ? `:${finding.startLine}` : ''}\`` : '';
        const words = [`**${finding.title}**`, [`${reason}, ${finding.severity}`, place].filter(Boolean).join(', '),
          findingExplanation(finding)].join('\n\n');
        const lastReason = again.lastReply && readReviewFindingFoundAgainReasonV1(again.lastReply);
        if (!lastReason || typeof again.lastReply?.body !== 'string' || again.lastReply.body.replace(lastReason, reason) !== words) body = words;
      }
      if (body !== reason || finding.test) comment = ReviewCommentActionOutputSchemasV1['reviews.comments.reply'].parse(await execute('reviews.comments.reply', {
        ...scope, parentCommentId: id, expectedParentServerRevision: comment.serverRevision,
        body, evidence: [reviewFindingFoundAgainEvidenceV1(roundOrdinal), ...(finding.test ? [finding.test] : [])],
        clientMutationId: foundAgainReplyMutationId(mutation, id),
        // The Run that reported the finding speaks about it, as it does when it is asked.
      }, { principal: { actor: { kind: 'executionRun', ...reporter } } })).parent;
    }
    const fixedBy = comment.state === 'resolved'
      ? comment.transitions.filter(({ toState }) => toState === 'resolved').at(-1)?.transitionedBy : undefined;
    if (!fixedBy || fixedBy.kind === 'user') return comment;
    return resultComment(await execute('reviews.comments.transition', { ...scope, commentId: id, toState: 'open', expectedState: 'resolved',
      expectedServerRevision: comment.serverRevision, reason: reviewFindingFoundAgainReasonV1(roundOrdinal),
      clientMutationId: `review-found-again:${mutation}:${id}` }, options));
  };
  return {
    async prepareNewRound(run: ExecutionRunState, captureOptions?: Readonly<{
      readPullRequestComparisonPage: ReadPullRequestComparisonPage;
      readDocumentEdition?: (request: Parameters<typeof readReviewDocumentEditionV1>[0]) => ReturnType<typeof readReviewDocumentEditionV1>;
      bindTaskReturn?: (reviewId: string, ...args: Parameters<ReviewRoundTaskReturnBinderV1>) => ReturnType<ReviewRoundTaskReturnBinderV1>;
      signal?: AbortSignal;
    }>, scope?: ReviewNewRoundScopeV1, subject?: ReviewDocumentSubjectV1) {
      const { reviewRecords } = readPorts(run);
      if (!reviewRecords) throw Object.assign(new Error('Review records are unavailable'), { code: 'review_record_unavailable' });
      const retainedInput = ReviewStartInputSchema.parse(run.intentInput);
      const reviewRound = ReviewRoundBindingV1Schema.parse(retainedInput.reviewRound);
      if (subject && retainedInput.subject?.artifactId !== subject.artifactId) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' });
      }
      const retainedSubject = retainedInput.subject;
      const document = retainedSubject
        && await captureOptions?.readDocumentEdition?.(subject ?? { artifactId: retainedSubject.artifactId });
      if (retainedSubject && !document) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'artifact_content_unavailable', error: 'artifact_content_unavailable' });
      }
      if (document && !document.ok) throw createActionExecuteFailureError(document);
      const reviewInput = document ? { ...retainedInput, subject: document.subject } : retainedInput;
      const cwd = run.launch?.cwd ?? deps.cwd;
      const bindTaskReturn = captureOptions?.bindTaskReturn;
      const prepare = async () => {
        const captured = reviewInput.comparisonId ? await readCapturedScmComparison({ cwd,
          comparisonId: reviewInput.comparisonId, ...(run.sessionId ? { sessionId: run.sessionId } : {}) }) : null;
        const source = ScmComparisonSourceSchema.safeParse(reviewInput.source ?? captured?.comparison.source);
        const captureComparison = (input: ScmComparisonCaptureInput) => captureScmComparison({ ...input,
          source: input.source!, // Round preparation supplies the retained selector for fresh capture.
          ...captureOptions,
          ...(run.sessionId ? { sessionId: run.sessionId } : {}),
        });
        const prepared = await prepareReviewRoundV1({ reviewInput, reviewRound,
          ...(captured ? { comparison: captured.comparison } : {}),
          ...(source.success ? { comparisonCapture: { cwd, source: source.data,
            ...(run.sessionId ? { sessionId: run.sessionId } : {}) } } : {}),
          previousRoundContext: { ...(scope === undefined ? {} : { scope }) },
        }, { reviewRecords, cwd, sourceKind: 'direct', startedAt: Date.now(), signal: captureOptions?.signal,
          bindTaskReturn: bindTaskReturn && ((subject, comparison) => bindTaskReturn(reviewRound.reviewId, subject, comparison)),
          ...(deps.scope.workspace ? { comparisonTarget: { kind: 'machine', machineId: deps.scope.workspace.machineId } } : {}),
          captureComparison: async input => (await captureComparison(input)).comparison,
          captureRange: async input => {
            const captured = await captureComparison(input);
            const page = projectCapturedComparison(captured, { kind: 'index' });
            if (!page.success) {
              throw createActionExecuteFailureError({ ...page, ok: false });
            }
            return { comparison: projectPreparedReviewComparisonV1(page), scopeInventory: captured.comparison.inventory };
          },
          readPullRequestHead: async ({ source }) => (await readPullRequestComparisonHead({ source,
            readPage: captureOptions?.readPullRequestComparisonPage }))?.headOid ?? null,
          readHistory: async input => ScmLogListResponseSchema.parse(await executeScmActionOperation({
            actionId: 'scm.log.list', input, workingDirectory: cwd, signal: captureOptions?.signal,
          })),
          listComments: input => readPorts(run).execute('reviews.comments.list', input),
        });
        const { updateHandle, ...launch } = prepared;
        const machineId = deps.scope.workspace?.machineId;
        const linkRun = updateHandle && machineId ? (runId: string) => reviewRecords.linkExecutionRun({
          ...launch.reviewRound, updateHandle, signal: captureOptions?.signal,
          run: { kind: 'execution', runId, machineId, ...(run.sessionId ? { sessionId: run.sessionId } : {}) },
        }) : undefined;
        return { ...launch, reviewInput, linkRun, ...(document ? { reviewDocumentEdition: document.edition } : {}) };
      };
      return await runWithScmExecutionRunAccountScope(run, prepare);
    },
    async failUnstartedRound(reviewRound: ReviewRoundBindingV1, run: ExecutionRunState,
      reason: Readonly<{ errorCode: string; error?: string }>): Promise<void> {
      const { reviewRecords } = readPorts(run);
      if (!reviewRecords) throw Object.assign(new Error('Review records are unavailable'), { code: 'review_record_unavailable' });
      const reviewerId = record(run.intentInput)?.reviewReviewerId;
      await reviewRecords.settle({ ...reviewRound, outcome: 'failed', finishedAt: Date.now(), runs: [],
        ...(typeof reviewerId === 'string' ? { reviewerOutcomes: [{ key: reviewerId, outcome: 'launch_failed', ...reason }] } : {}) });
    },
    async settleRound(run: ExecutionRunState, delivery?: ReviewRoundSettlementDelivery): Promise<ReviewRoundSettlement | undefined> {
      if (run.structuredMeta?.kind === 'review_follow_up.v1') {
        await saveFollowUpAnswer(run);
        return undefined;
      }
      const input = record(run.intentInput);
      if (run.intent !== 'review' || input?.reviewRoundSettlement !== 'execution') return undefined;
      const { reviewRecords } = readPorts(run);
      const binding = ReviewRoundBindingV1Schema.safeParse(input.reviewRound);
      if (!binding.success) return undefined;
      if (!reviewRecords || !deps.scope.workspace) {
        throw Object.assign(new Error('Artifact content is unavailable'), { code: 'artifact_content_unavailable' });
      }
      const evidence = ReviewPublicationEvidenceSchema.parse(record(run.structuredMeta?.payload) ?? record(run.latestToolResult) ?? {});
      const questionSummary = projectReviewQuestionSummaryV1(run.structuredMeta?.payload ?? run.latestToolResult);
      const outcome = run.status === 'cancelled' ? 'cancelled'
        : run.status === 'failed' || run.status === 'timeout' ? 'failed' : 'completed';

      const settlement = { ...binding.data,
        outcome,
        reviewerOutcomes: typeof input.reviewReviewerId === 'string' ? [{ key: input.reviewReviewerId, runId: run.runId,
          outcome,
          ...projectReviewRunReasonV1(run, evidence.reviewOutcome),
          ...(questionSummary ? { questionSummary } : {}), reviewOutcome: evidence.reviewOutcome, quality: evidence.quality, materialization: evidence.materialization,
          startedAt: run.startedAtMs, ...(run.finishedAtMs === undefined ? {} : { finishedAt: run.finishedAtMs }) }] : [],
        finishedAt: run.finishedAtMs ?? Date.now(), summary: run.summary,
        runs: [{ kind: 'execution', runId: run.runId, machineId: deps.scope.workspace.machineId,
          ...(run.sessionId ? { sessionId: run.sessionId } : {}) }],
      } satisfies Parameters<ReviewRecordPortV1['settle']>[0];
      return await settleReviewRound(run.runId, reviewRecords, settlement, delivery);
    },
    async materialize(params: Readonly<{
      findings: readonly ReviewFinding[];
      tryItEvidence?: ReadonlyMap<string, ReviewTryItStepRefV1>;
      reviewedFingerprint: string | null;
      comparison?: ScmComparison;
      readCapturedFile?: Parameters<ReturnType<typeof createReviewCommentSnapshotResolver>>[0]['readCapturedFile'];
      /** Reads a saved comparison with a reviewer Session's own access; a Run reads with its Account's. */
      readCapturedComparisonPage?: ReadCapturedComparisonPage;
      review?: ReviewRoundBindingV1;
      workflowRunId?: string;
      workflowScope?: NonNullable<ReviewCommentPrincipalHeaderV1['workflowScope']>;
    }> & (Readonly<{ run: ExecutionRunState; session?: never }> | Readonly<{ run?: never; session: Readonly<{
      sessionId: string; localInputId: string; workflowRunId: string; stepId: string; invocationId: string;
      agentId: string; reviewerId: string; cwd?: string; intentInput?: unknown;
    }> }>)): Promise<ReviewRunMaterialization> {
      const engineId = params.run ? params.run.backendId : params.session.agentId;
      let ports: ReturnType<typeof readPorts>;
      try {
        ports = readPorts(params.run);
      } catch (error) {
        const failure = normalizeActionExecutorThrownError(error, 'review.comments.materialize');
        return { engineId, status: 'failed', commentIds: [], comments: [],
          failures: params.findings.map(finding => ({ findingId: finding.id, errorCode: failure.errorCode })) };
      }
      const { execute, reviewRecords } = ports;
      const producingRunId = params.run ? params.run.runId : params.session.workflowRunId;
      const producingCallId = params.run ? params.run.callId : params.session.localInputId;
      const producingSessionId = params.run ? params.run.sessionId : params.session.sessionId;
      const workflowRunId = params.run ? params.workflowRunId : params.session.workflowRunId;
      const intentInput = params.run ? params.run.intentInput : params.session.intentInput;
      const launchCwd = params.run ? params.run.launch?.cwd : params.session.cwd;
      const runReview = ReviewRoundBindingV1Schema.safeParse(record(intentInput)?.reviewRound);
      const review = params.review ?? (runReview.success ? runReview.data : undefined);
      // An execution-owned answer without findings needs only the round settlement below.
      if (review && reviewRecords?.read && (params.findings.length > 0
        || record(intentInput)?.reviewRoundSettlement !== 'execution')) {
        try {
          const record = await reviewRecords.read(review.reviewId);
          if (record?.rounds.find(round => round.ordinal === review.roundOrdinal)?.state === 'cancelled') {
            return { engineId, status: 'materialized', roundCancelled: true, commentIds: [], comments: [], failures: [] };
          }
        } catch (error) {
          const failure = normalizeActionExecutorThrownError(error, 'review.comments.materialize');
          return { engineId, status: 'failed', commentIds: [], comments: [],
            failures: params.findings.map(finding => ({ findingId: finding.id, errorCode: failure.errorCode })) };
        }
      }
      const comments: Array<ReviewRunMaterialization['comments'][number]> = [];
      type PendingFinding = ReviewCommentCreateBatchItem & { findingId: string; again?: FoundAgain };
      const pending: PendingFinding[] = [];
      const failures: Array<ReviewRunMaterialization['failures'][number]> = [];
      const input = record(intentInput);
      const savedImport = readSavedReviewDocument(input) !== undefined;
      const subject = ReviewDocumentSubjectV1Schema.safeParse(input?.subject).data;
      const edition = ReviewDocumentEditionV1Schema.safeParse(input?.reviewDocumentEdition).data;
      const admittedEdition = subject && edition?.ref.serverId && subject.artifactId === edition.ref.artifactId
        && subject.bodyVersion === edition.revision.bodyVersion ? edition : undefined;
      const inlineThreshold = ReviewFindingSeveritySchema.safeParse(input?.inlineThreshold);
      const reviewerId = params.session?.reviewerId ?? (typeof input?.reviewReviewerId === 'string' ? input.reviewReviewerId : review ? null : engineId);
      const cwd = launchCwd ?? deps.cwd;
      const comparison = params.comparison ?? (typeof input?.comparisonId === 'string'
        ? await readCapturedScmComparison({ cwd, comparisonId: input.comparisonId,
          ...(producingSessionId ? { sessionId: producingSessionId } : {}) }).then(captured => captured.comparison, () => null)
        : undefined);
      const pullRequestUrl = comparison?.source.kind === 'pullRequest' ? comparison.pullRequest?.url
        : comparison?.source.kind === 'revisionRange' && review && params.findings.length > 0
          // A missing link never costs the finding.
          ? await readRangePullRequestUrl(params.run, review.reviewId, params.readCapturedComparisonPage).catch(() => undefined) : undefined;
      const resolveSnapshot = createReviewCommentSnapshotResolver();
      const replyMutation = `${producingRunId}:${producingCallId}`;
      const foundAgain = review && reviewerId
        ? await readFoundAgain(execute, review, reviewerId, params.findings, producingRunId, replyMutation, subject).catch(error => {
        const failure = normalizeActionExecutorThrownError(error, 'review.comments.materialize');
        const needsDocumentHistory = subject !== undefined && review.roundOrdinal > 1;
        for (const finding of params.findings) {
          if (needsDocumentHistory || finding.earlierFindingId || finding.toolFindingKey || (review.roundOrdinal > 1 && finding.test)) {
            failures.push({ findingId: finding.id, ...failure, error: redactTranscriptSecrets(failure.error) });
          }
        }
        return undefined;
      }) : undefined;
      const prepared = await Promise.all(params.findings.map(async finding => {
        try {
          if (!reviewerId) throw createActionExecuteFailureError({ ok: false, error: 'Review reviewer provenance is unavailable', errorCode: 'review_comment_invalid_request' });
          if (!review && !producingSessionId && !workflowRunId) throw createActionExecuteFailureError({ ok: false, error: 'Review scope is unavailable', errorCode: 'review_comment_session_unavailable' });
          const scope = deps.scope.workspace && launchCwd
            ? { ...deps.scope, workspace: { ...deps.scope.workspace, path: launchCwd } }
            : deps.scope;
          let anchor: ReviewCommentAnchorV1 = savedImport || subject
            ? { kind: 'finding', runId: producingRunId, findingId: finding.id } : findingAnchor(finding, producingRunId);
          const quote = finding.evidence?.trim();
          if (admittedEdition && quote) {
            const start = admittedEdition.markdown.indexOf(quote);
            if (start >= 0 && admittedEdition.markdown.indexOf(quote, start + 1) === -1) {
              anchor = { kind: 'doc_passage', passage: captureDocPassageV1({
                ref: admittedEdition.ref, revision: admittedEdition.revision,
                source: admittedEdition.markdown, range: { start, end: start + quote.length },
              }) };
            }
          }
          const resolvedSnapshot = savedImport || subject ? null : await resolveSnapshot({
            cwd, anchor, comparison, readCapturedFile: params.readCapturedFile,
          });
          // Preserve the finding and its original location in the Review payload,
          // without inventing a code location when its evidence cannot be verified.
          if (!resolvedSnapshot && 'filePath' in anchor) {
            const deferredSide = resolveDeferredHostedPatchSide({ comparison, anchor });
            anchor = deferredSide && (anchor.kind === 'line' || anchor.kind === 'range') ? { ...anchor, side: deferredSide }
              : { kind: 'finding', runId: producingRunId, findingId: finding.id };
          } else if (resolvedSnapshot?.kind === 'text' && resolvedSnapshot.diffContext
            && (anchor.kind === 'line' || anchor.kind === 'range')) anchor = { ...anchor, side: resolvedSnapshot.diffContext.side };
          const snapshot = resolvedSnapshot ?? { kind: 'none' as const, capturedAt: Date.now() };
          const fingerprint: ReviewCommentFingerprintV1 = {
            normalizedMessageHash: createReviewFindingMessageHashV1(finding.summary), engineId,
            ...(finding.startLine ? { lineRange: { startLine: finding.startLine, endLine: finding.endLine ?? finding.startLine } } : {}),
          };
          const again = foundAgain?.get(finding);
          const findingIdentity = again?.identity ?? exactFindingIdentity(finding, subject);
          const tryItStep = params.tryItEvidence?.get(finding.id);
          const mutationSource = review
            ? JSON.stringify([review.reviewId, review.roundOrdinal, producingRunId, reviewerId,
              scope.workspace?.machineId ?? null, producingSessionId ?? null,
              ...(params.session ? [params.session.stepId, params.session.invocationId, params.session.localInputId] : []), findingIdentity])
            : `${producingRunId}\0${findingIdentity}`;
          const input: ReviewCommentCreateRequestV1 = {
            ...scope, ...(producingSessionId ? { sessionId: producingSessionId } : {}), runId: producingRunId, engineId, findingId: finding.id,
            findingIdentity, findingSeverity: finding.severity, reviewedFingerprint: params.reviewedFingerprint,
            ...(finding.scopeAttribution === undefined ? {} : { scopeAttribution: finding.scopeAttribution }),
            ...(finding.extensions === undefined ? {} : { extensions: finding.extensions }),
            finding: ReviewFindingContentSchema.parse({ ...finding,
              ...(finding.test ? { test: redactTranscriptSecretsExcept(finding.test, ['kind', 'status', 'picture']) } : {}),
              publicationPlacement: inlineThreshold.success && reviewFindingFallsBelowThreshold(finding.severity, inlineThreshold.data)
                ? 'summary' : undefined,
            }),
            ...(review ? { reviewId: review.reviewId, appearance: { roundOrdinal: review.roundOrdinal,
              runId: producingRunId, reviewerId,
              ...(scope.workspace ? { machineId: scope.workspace.machineId } : {}),
              ...(producingSessionId ? { sessionId: producingSessionId } : {}) } } : {}),
            anchor, snapshot, body: [finding.title, findingExplanation(finding)].filter(Boolean).join('\n\n'),
            ...(tryItStep ? { evidence: [{ kind: 'tryIt', ...tryItStep }] } : {}),
            authorIntent: record(intentInput)?.reviewCommentAuthorIntent === 'open' ? 'open' : 'propose', fingerprint,
            linkedRefs: [...(pullRequestUrl ? [{ kind: 'pullRequest' as const, url: pullRequestUrl }] : []), ...(params.run ? [{ kind: 'executionRun' as const, id: producingRunId }] : []), ...(producingSessionId ? [{ kind: 'session' as const, id: producingSessionId }] : [])],
            clientMutationId: `review-finding:${createHash('sha256').update(mutationSource).digest('hex')}`,
          };
          return { pending: { findingId: finding.id, ...(again ? { again } : {}), input,
            principal: {
              ...(params.workflowScope ? { workflowScope: params.workflowScope } : {}),
              actor: workflowRunId
                ? { kind: 'workflow', runId: workflowRunId }
                : producingSessionId ? { kind: 'agent', agentId: engineId, sessionId: producingSessionId }
                  : { kind: 'executionRun', agentId: engineId, runId: producingRunId },
              currentIntent: {
                v: 1, kind: 'review_findings_materialization', actionId: 'reviews.comments.create',
                ...scope, ...(producingSessionId ? { sessionId: producingSessionId } : {}),
                ...(workflowRunId ? { workflowRunId: workflowRunId } : {}),
                runId: producingRunId, callId: producingCallId, agentId: engineId,
                effectBodySha256Base64Url: createHash('sha256').update(stringifyReviewCommentPrincipalCanonicalJsonV1(input)).digest('base64url'),
              },
            },
          } satisfies PendingFinding };
        } catch (error) {
          const failure = normalizeActionExecutorThrownError(error, 'review.comments.materialize');
          return { failure: { findingId: finding.id, ...failure, error: redactTranscriptSecrets(failure.error) } };
        }
      }));
      for (const item of prepared) {
        if (item.pending) pending.push(item.pending);
        else if (item.failure) failures.push(item.failure);
      }
      if (pending.length) {
        try {
          if (!execute.createBatch) throw createActionExecuteFailureError({ ok: false, error: 'Review Comment batch transport is unavailable', errorCode: 'review_comment_request_failed' });
          const results = await keepSavedBefore(execute, review, pending, await execute.createBatch(pending));
          const kept = await Promise.allSettled(results.map(async (result, index) => result.ok && review
            ? keepFoundAgain(execute, review.roundOrdinal, { agentId: engineId, runId: producingRunId }, replyMutation, pending[index]!.principal,
              result.comment, pending[index]!.input.finding, pending[index]!.again) : null));
          for (const [index, result] of results.entries()) {
            const finding = pending[index]!;
            if (!result.ok) {
              const { ok: _ok, ...failure } = result;
              failures.push({ findingId: finding.findingId, ...failure });
              continue;
            }
            const again = kept[index]!;
            if (again.status === 'rejected') {
              // Report the requested reply or reopen that could not be saved with the finding.
              const failure = normalizeActionExecutorThrownError(again.reason, 'review.comments.materialize');
              failures.push({ findingId: finding.findingId, ...failure, error: redactTranscriptSecrets(failure.error) });
            }
            const comment = (again.status === 'fulfilled' ? again.value : null) ?? result.comment;
            const { id, state, serverRevision, reviewId, projectId, workspace, sessionId, runId } = comment;
            comments.push({ findingId: finding.findingId, comment: { id, state, serverRevision, ...(reviewId ? { reviewId } : {}), ...(projectId ? { projectId } : {}), ...(workspace ? { workspace } : {}), ...(sessionId ? { sessionId } : {}), ...(runId ? { runId } : {}) } });
          }
        } catch (error) {
          const failure = normalizeActionExecutorThrownError(error, 'review.comments.materialize');
          failures.push(...pending.map(finding => ({ findingId: finding.findingId, ...failure, error: redactTranscriptSecrets(failure.error) })));
        }
      }
      return {
        engineId, status: failures.length === 0 ? 'materialized' : comments.length > 0 ? 'partial' : 'failed',
        commentIds: [...new Set(comments.map((entry) => entry.comment.id))], comments, failures,
      };
    },
    async triage(_runId: string, input: unknown, retainedFindings?: readonly ReviewFinding[]): Promise<ExecutionRunActionResult> {
      const parsed = ReviewTriageOverlaySchema.safeParse(input);
      if (!parsed.success) return { ok: false, errorCode: 'execution_run_invalid_action_input', error: 'Invalid triage overlay' };
      try {
        const actor = deps.resolveTriageActor?.();
        if (!actor) return { ok: false, errorCode: 'review_comment_principal_unavailable', error: 'The Session review principal is unavailable' };
        const options = { principal: { actor } };
        const comments: ReviewCommentV1[] = [];
        const targets = parsed.data.findings.map(finding => {
          const retained = retainedFindings?.find((entry) => entry.id === finding.id);
          const retainedComment = record(retained?.comment);
          const commentId = typeof finding.commentId === 'string' ? finding.commentId
            : typeof retainedComment?.id === 'string' ? retainedComment.id : null;
          return { finding, commentId };
        });
        if (targets.some(target => !target.commentId)) return { ok: false, errorCode: 'review_comment_reference_unavailable', error: 'The finding has no persisted comment reference' };
        if (!targets.length) return { ok: true, result: { triage: projectReviewRunTriage([]), commentIds: [] } };
        const listed = await deps.execute('reviews.comments.list', { commentIds: [...new Set(targets.map(target => target.commentId!))], includeHistory: true, allPages: true }, options);
        const currentById = new Map(ReviewCommentActionOutputSchemasV1['reviews.comments.list'].parse(listed).items.map(comment => [comment.id, comment]));
        const missingIds = [...new Set(targets.map(target => target.commentId!))].filter(id => !currentById.has(id));
        const missing = await Promise.allSettled(missingIds.map(async commentId =>
          resultComment(await deps.execute('reviews.comments.get', { commentId, includeHistory: true }, options))));
        for (const result of missing) {
          if (result.status === 'rejected') throw result.reason;
          currentById.set(result.value.id, result.value);
        }
        const requests: ReturnType<typeof buildReviewTriageTransitionRequestV1>[] = [];
        for (const { finding, commentId } of targets) {
          const current = currentById.get(commentId!)!;
          requests.push(buildReviewTriageTransitionRequestV1({ comment: current, decision: finding.status,
            ...(finding.comment ? { note: finding.comment } : {}), clientMutationId: `review-triage:${randomUUID()}` }));
        }
        const commonFields = ({ commentId: _id, expectedServerRevision: _revision, clientMutationId: _mutation, ...fields }: typeof requests[number]) => fields;
        if (requests.length > 1 && new Set(requests.map(request => request.commentId)).size === requests.length) {
          const groups = new Map<string, typeof requests>();
          for (const request of requests) {
            const key = stringifyReviewCommentPrincipalCanonicalJsonV1(commonFields(request));
            const group = groups.get(key);
            if (group) group.push(request);
            else groups.set(key, [request]);
          }
          const results = await Promise.allSettled([...groups.values()].map(async group =>
            ReviewCommentBulkTransitionResponseV1Schema.parse(await deps.execute('reviews.comments.bulkTransition', {
              ...commonFields(group[0]!), commentIds: group.map(request => request.commentId),
              expectedServerRevisions: Object.fromEntries(group.map(request => [request.commentId, request.expectedServerRevision])),
              clientMutationId: `review-triage:${randomUUID()}`,
            }, options))));
          const updatedById = new Map<string, ReviewCommentV1>();
          for (const settled of results) {
            if (settled.status === 'rejected') throw settled.reason;
            const result = settled.value;
            if (result.failed.length) throw createActionExecuteFailureError({ ok: false, ...result.failed[0]! });
            for (const comment of result.updated) updatedById.set(comment.id, comment);
          }
          for (const { finding, commentId } of targets) comments.push({ ...ReviewCommentV1Schema.parse(updatedById.get(commentId!)), findingId: finding.id });
        } else for (const { finding, commentId } of targets) {
          const current = currentById.get(commentId!)!;
          const updated = resultComment(await deps.execute('reviews.comments.transition', buildReviewTriageTransitionRequestV1({
            comment: current, decision: finding.status, ...(finding.comment ? { note: finding.comment } : {}),
            clientMutationId: `review-triage:${randomUUID()}`,
          }), options));
          comments.push({ ...updated, findingId: finding.id });
          currentById.set(updated.id, updated);
        }
        return { ok: true, result: { triage: projectReviewRunTriage(comments), commentIds: comments.map((comment) => comment.id) } };
      } catch (error) {
        const failure = normalizeActionExecutorThrownError(error, 'review.comments.triage');
        return { ok: false, ...failure, error: redactTranscriptSecrets(failure.error) };
      }
    },
  };
}
