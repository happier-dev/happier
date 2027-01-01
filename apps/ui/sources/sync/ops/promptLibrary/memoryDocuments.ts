import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import {
  type ActionExecuteResult,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PromptDocArtifactRefV1 } from '@happier-dev/protocol/prompts/library/promptArtifactRefsV1';
import { MEMORY_ARCHIVE_TOPIC_TITLE_V1 } from '@happier-dev/protocol/prompts/library/memoryDocV1';
import { selectMemoryTargetV1 } from '@happier-dev/protocol/prompts/library/memoryDocV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { MemoryScopeTargetV1 } from '@happier-dev/protocol/actions/executor/types';
import type { CoordinationMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import { MemoryMutationResultV1Schema, MemoryDocReadResultV1Schema, MemoryDuplicateChoiceRequiredV1Schema,
  type MemoryDuplicateChoiceV1, type MemoryAttachmentFailureV1 } from '@happier-dev/protocol/prompts/library/memoryActionsV1';

export type MemoryCreationReceipt = Readonly<{
  ref: PromptDocArtifactRefV1;
  attachment: 'attached' | 'conflict';
  attachmentFailure?: MemoryAttachmentFailureV1;
  /** Exact persisted fact; recovery opens this fact rather than submitting the draft again. */
  factId?: string;
}>;

/** Creation saves the fact before attachment CAS; retain its exact document even on conflict. */
export function readMemoryCreationReceipt(result: ActionExecuteResult): MemoryCreationReceipt | null {
  if (!result.ok) return null;
  const parsed = MemoryMutationResultV1Schema.safeParse(result.result);
  return parsed.success && parsed.data.ref && parsed.data.attachment
    ? { ref: parsed.data.ref, attachment: parsed.data.attachment, factId: parsed.data.factId,
      ...(parsed.data.attachmentFailure ? { attachmentFailure: parsed.data.attachmentFailure } : {}) }
    : null;
}

export type MemoryDocumentRevision = Readonly<{
  headerVersion: number;
  bodyVersion: number;
}>;

/** One reviewed memory document (and optionally one of its topics) on one Home. */
export type MemoryDocumentTarget = Readonly<{
  ref: PromptDocArtifactRefV1;
  serverId: string;
  /** The Account that admitted this reviewed document; a replacement cannot inherit its intent. */
  accountId: string;
  isCurrent: () => boolean;
  expectedRevision: MemoryDocumentRevision;
  topic?: string;
}>;

/** A Session whose own default memory target the host resolves (Bot, Project, else Account memory). */
export type MemorySessionTarget = Readonly<{
  sessionId: string;
  serverId: string;
  expectedMetadataRevision: number;
}>;

export type MemoryActionOutcome =
  | 'applied'
  | 'review'
  | 'pending'
  | 'conflict'
  | 'saved_unattached'
  | 'refused';

/** An Action receipt as the memory surfaces report it; a conflict means "the document moved". */
export function readMemoryActionOutcome(
  result: ActionExecuteResult,
): MemoryActionOutcome {
  if (!result.ok)
    return result.errorCode === 'conflict' || result.errorCode === 'version_mismatch' ? 'conflict' : 'refused';
  if (readMemoryDuplicateReview(result)) return 'review';
  if (result.result && typeof result.result === 'object' && 'ok' in result.result && result.result.ok === false) return 'refused';
  if (readMemoryCreationReceipt(result)?.attachment === 'conflict') return 'saved_unattached';
  return ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result)
    .success
    ? 'pending'
    : 'applied';
}

/** Typed candidate data for the same save sheet; a review never acknowledges a persisted fact. */
export function readMemoryDuplicateReview(result: ActionExecuteResult) {
  if (!result.ok) return null;
  const review = MemoryDuplicateChoiceRequiredV1Schema.safeParse(result.result);
  return review.success ? review.data : null;
}

async function execute(
  actionId:
    | 'memory.read'
    | 'memory.remember'
    | 'memory.decision.save'
    | 'memory.update'
    | 'memory.forget',
  input: Readonly<Record<string, unknown>>,
  serverId: string,
  signal?: AbortSignal,
  expectedAccountId?: string,
): Promise<ActionExecuteResult> {
  const { createDefaultActionExecutor } =
    await import('@/sync/ops/actions/defaultActionExecutor');
  return createDefaultActionExecutor().execute(actionId, input, {
    serverId,
    surface: 'ui',
    authority: 'present_user',
    ...(expectedAccountId === undefined ? {} : { expectedAccountId }),
    ...(signal ? { signal } : {}),
  });
}

function documentInput(target: MemoryDocumentTarget) {
  return {
    ref: { ...target.ref, serverId: target.ref.serverId ?? target.serverId },
    expectedRevision: target.expectedRevision,
    ...(target.topic === undefined ? {} : { topic: target.topic }),
  };
}

export type MemoryFactDraft = Readonly<{ text: string; expiresAtMs?: number; duplicateChoice?: MemoryDuplicateChoiceV1 }>;
export type MemoryScopedFactDraft = MemoryFactDraft & Readonly<{
  topic?: string;
  /** Preserve the reviewed document when replaying a choice through its original Session or scope. */
  reviewedTarget?: Readonly<{ ref: PromptDocArtifactRefV1; expectedRevision: MemoryDocumentRevision }> | null;
}>;

/** Message menus and C1's answered lasting questions seed the same reviewed save input. */
export type MemoryDecisionDraft = MemoryFactDraft & Readonly<{
  reason: string;
  sourceMessageRef: CoordinationMessageRefV1;
}>;
export type MemoryScopedDecisionDraft = MemoryScopedFactDraft & MemoryDecisionDraft;

export type MemoryDecisionTarget = Readonly<{
  target: MemoryScopeTargetV1;
  ref: PromptDocArtifactRefV1 | null;
  /** Project naming stays at the existing workspace label owner; Account copy belongs to the sheet. */
  workspaceRef: WorkspaceRefV1 | null;
  label: string | null;
}>;

/** Finite chooser read through the existing Project catalog, scope admission and batched Artifact headers. */
export async function readMemoryDecisionTargets(serverId: string, signal?: AbortSignal) {
  const [{ captureLazyActionAccountContext }, { readUiMemoryDecisionTargetContexts }, { withUiPromptLibraryArtifactReader }] = await Promise.all([
    import('@/sync/ops/actions/actionAccountContext'), import('@/sync/ops/actions/readUiMemoryInheritedContext'), import('./promptLibraryArtifactStore'),
  ]);
  const account = await captureLazyActionAccountContext(serverId, signal);
  try {
    const context = { serverId: account.serverId, surface: 'ui' as const, authority: 'present_user' as const, signal };
    const scopes = await readUiMemoryDecisionTargetContexts(account, context);
    let coverage = scopes.coverage;
    const rows = scopes.targets.map(row => ({ row, docs: row.context.entries.filter(entry => entry.ref.kind === 'doc') }));
    const headerResults = await withUiPromptLibraryArtifactReader(reader =>
      reader.readArtifactHeaders(rows.flatMap(({ docs }) => docs.map(entry => entry.ref))),
    { serverId: account.serverId, signal, accountContext: account });
    account.assertCurrent(); signal?.throwIfAborted();
    let nextHeader = 0;
    const projected = rows.map(({ row, docs }) => {
      const headers = docs.map(() => {
        const result = headerResults[nextHeader++];
        return result?.status === 'fulfilled' ? result.value : null;
      });
      const index = headers.findIndex(header => header?.header?.kind === 'memory_doc.v1');
      if (index < 0 && headers.some(header => !header?.header)) { coverage = 'partial'; return null; }
      if (index >= 0 && (headers[index]?.access === 'view' || !headers[index]?.access)) return null;
      const ref: PromptDocArtifactRefV1 | null = index < 0 ? null : { kind: 'doc', artifactId: docs[index]!.ref.artifactId,
        serverId: docs[index]!.ref.serverId ?? account.serverId };
      const selection = selectMemoryTargetV1({ isBot: false, botRef: null,
        project: { status: 'ready', ref: row.target.scope === 'project' ? ref : null },
        account: { status: 'ready', ref: row.target.scope === 'account' ? ref : null } });
      return { target: row.target, ref: selection.ref, workspaceRef: row.workspaceRef, label: row.label } satisfies MemoryDecisionTarget;
    });
    return { targets: projected.filter((row): row is MemoryDecisionTarget => row !== null),
      coverage };
  } finally { account.dispose(); }
}

export function createQuestionMemoryDocumentActions(run: typeof execute = execute) {
  return {
    read: (target: Pick<MemoryDocumentTarget, 'ref' | 'serverId' | 'accountId'>, signal?: AbortSignal) =>
      run('memory.read', { ref: { ...target.ref, serverId: target.ref.serverId ?? target.serverId } },
        target.serverId, signal, target.accountId),
    saveDecisionInSession: (
      target: Omit<MemorySessionTarget, 'expectedMetadataRevision'> & Readonly<{
        expectedMetadataRevision?: number;
        accountId?: string;
      }>,
      draft: MemoryScopedDecisionDraft & Readonly<{ expectedMemoryScope?: 'bot' }>,
      signal?: AbortSignal,
    ) => run('memory.decision.save', {
      sessionRef: { serverId: target.serverId, sessionId: target.sessionId },
      expectedMetadataRevision: target.expectedMetadataRevision,
      ...draft,
    }, target.serverId, signal, target.accountId),
    update: (
      target: MemoryDocumentTarget,
      input: Readonly<{ factId: string; text: string; expiresAtMs?: number | null; duplicateChoice?: MemoryDuplicateChoiceV1 }>,
      signal?: AbortSignal,
    ) =>
      run(
        'memory.update',
        { ...documentInput(target), ...input },
        target.serverId,
        signal,
        target.accountId,
      ),
  };
}

/**
 * The memory surfaces' only writers: the public `memory.*` and Session context Actions. Work, the
 * Context pages and the topic page never write an Artifact body or Session metadata themselves.
 */
export const memoryDocumentActions = {
  ...createQuestionMemoryDocumentActions(),
  saveDecisionInScope: (
    target: MemoryScopeTargetV1,
    draft: MemoryScopedDecisionDraft,
    serverId: string,
    signal?: AbortSignal,
  ) => execute('memory.decision.save', { ...target, ...draft }, target.scope === 'project' ? target.projectRef.serverId : serverId, signal),
  saveDecision: (
    target: MemoryDocumentTarget,
    draft: MemoryDecisionDraft,
    signal?: AbortSignal,
  ) => execute('memory.decision.save', { ...documentInput(target), ...draft }, target.serverId, signal, target.accountId),
  /** Account and Project Context use the same lazy memory Action without a Session. */
  rememberInScope: (
    target: MemoryScopeTargetV1,
    draft: MemoryScopedFactDraft,
    serverId: string,
    signal?: AbortSignal,
  ) => execute('memory.remember', { ...target, ...draft }, target.scope === 'project' ? target.projectRef.serverId : serverId, signal),
  remember: (
    target: MemoryDocumentTarget,
    draft: MemoryFactDraft,
    signal?: AbortSignal,
  ) =>
    execute(
      'memory.remember',
      { ...documentInput(target), ...draft },
      target.serverId,
      signal,
      target.accountId,
    ),
  /** No document is attached yet: the host picks (and lazily creates) the Session's own target. */
  rememberInSession: (
    target: MemorySessionTarget,
    draft: MemoryScopedFactDraft,
    signal?: AbortSignal,
  ) =>
    execute(
      'memory.remember',
      {
        sessionRef: { serverId: target.serverId, sessionId: target.sessionId },
        expectedMetadataRevision: target.expectedMetadataRevision,
        ...draft,
      },
      target.serverId,
      signal,
    ),
  restore: (
    target: MemoryDocumentTarget,
    factId: string,
    restoreTopic?: string,
    signal?: AbortSignal,
    duplicateChoice?: MemoryDuplicateChoiceV1,
  ) =>
    execute(
      'memory.update',
      {
        ...documentInput(target),
        topic: MEMORY_ARCHIVE_TOPIC_TITLE_V1,
        factId,
        restore: true,
        ...(restoreTopic === undefined ? {} : { restoreTopic }),
        ...(duplicateChoice === undefined ? {} : { duplicateChoice }),
      },
      target.serverId,
      signal,
      target.accountId,
    ),
  /**
   * Undo with the document's page closed: nobody is there to compare versions or similar facts, so the exact
   * archived fact returns to the current version beside whatever was saved since.
   */
  restoreToCurrent: async (
    target: MemoryDocumentTarget,
    factId: string,
    restoreTopic?: string,
  ): Promise<ActionExecuteResult> => {
    const read = await execute('memory.read', {
      ref: documentInput(target).ref, topic: MEMORY_ARCHIVE_TOPIC_TITLE_V1,
    }, target.serverId, undefined, target.accountId);
    if (!read.ok) return read;
    const { revision: expectedRevision } = MemoryDocReadResultV1Schema.parse(read.result);
    return memoryDocumentActions.restore({ ...target, expectedRevision }, factId, restoreTopic, undefined,
      { kind: 'keep_both', expectedRevision });
  },
  forget: (
    target: MemoryDocumentTarget,
    factId: string,
    signal?: AbortSignal,
  ) =>
    execute(
      'memory.forget',
      { ...documentInput(target), factId },
      target.serverId,
      signal,
      target.accountId,
    ),
};
