import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { REVIEW_COMMENT_MUTATION_ACTION_IDS_V1 } from '../../actions/actionIds.js';
import type { RecoverySelectedResealHistory } from '../../auth/recoveryHistoryV1.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { projectNativeJsonValueForTransport } from '../../json/strictJsonValue.js';

import {
  isAccountScopedBlobCiphertextForKind,
  openAccountScopedBlobCiphertext,
  sealAccountScopedBlobCiphertext,
  type AccountScopedContentCryptoMaterial,
  type AdmittedAccountWritePolicy,
} from '../../crypto/accountScopedCipher.js';
import {
  StoredJsonContentEnvelopeSchema,
  type StoredJsonContentEnvelope,
} from '../../storage/storedJsonContentEnvelope.js';
import {
  REVIEW_FINDING_CHECKS_EXTENSION_V1,
  REVIEW_FINDING_REVIEWER_CHECK_EXTENSION_V1,
  ReviewCommentActorRefV1Schema,
  ReviewCommentAnchorV1Schema,
  ReviewCommentBodyContentV1Schema,
  ReviewCommentDispositionV1Schema,
  ReviewCommentEditV1Schema,
  ReviewCommentEvidenceV1Schema,
  ReviewCommentEventV1Schema,
  ReviewCommentEventPayloadV1Schema,
  ReviewCommentEventKindV1Schema,
  ReviewCommentFingerprintV1Schema,
  ReviewCommentLinkedRefV1Schema,
  ReviewCommentMetadataV1Schema,
  ReviewCommentSnapshotContentV1Schema,
  ReviewCommentSnapshotV1Schema,
  ReviewCommentStateV1Schema,
  ReviewCommentScopeV1Schema,
  validateReviewCommentScopeV1,
  ReviewCommentSuggestedFixV1Schema,
  ReviewCommentTombstoneV1Schema,
  ReviewCommentTransitionV1Schema,
  ReviewCommentV1Schema,
  type ReviewCommentEventV1,
  type ReviewCommentV1,
  type ReviewCommentWorkspaceV1,
} from './v1.js';

const ReviewCommentAnchorKindV1Schema = lazyZodSchema(() => z.union(
  ReviewCommentAnchorV1Schema._zod.def.options.map(anchor => anchor.shape.kind),
));

export const ReviewCommentAnchorIndexV1Schema = lazyZodSchema(() => z.strictObject({
  kind: ReviewCommentAnchorKindV1Schema,
  filePath: z.optional(z.string().check(z.minLength(1))),
  folderPath: z.optional(z.string().check(z.minLength(1))),
}));
export type ReviewCommentAnchorIndexV1 = z.infer<typeof ReviewCommentAnchorIndexV1Schema>;

const ReviewCommentStructuralEditV1Schema = lazyZodSchema(() => z.pick(ReviewCommentEditV1Schema, {
  editId: true,
  editedAt: true,
  editedBy: true,
}));

const ReviewCommentStructuralTransitionV1Schema = lazyZodSchema(() => z.omit(ReviewCommentTransitionV1Schema, {
  reason: true,
  evidence: true,
}));

const ReviewCommentStructuralTombstoneV1Schema = lazyZodSchema(() => z.omit(ReviewCommentTombstoneV1Schema, {
  reason: true,
}));

export const ReviewCommentStructuralV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  id: z.string().check(z.minLength(1)),
  accountId: z.string().check(z.minLength(1)),
  ...ReviewCommentScopeV1Schema.shape,
  roundOrdinal: ReviewCommentV1Schema.shape.roundOrdinal,
  appearances: ReviewCommentV1Schema.shape.appearances,
  published: ReviewCommentV1Schema.shape.published,
  workspaceId: z.optional(z.string().check(z.minLength(1))),
  sessionId: z.optional(z.string().check(z.minLength(1))),
  runId: z.optional(z.string().check(z.minLength(1))),
  engineId: z.optional(z.string().check(z.minLength(1))),
  findingId: z.optional(z.string().check(z.minLength(1))),
  findingIdentity: ReviewCommentV1Schema.shape.findingIdentity,
  findingSeverity: ReviewCommentV1Schema.shape.findingSeverity,
  reviewedFingerprint: ReviewCommentV1Schema.shape.reviewedFingerprint,
  anchorIndex: ReviewCommentAnchorIndexV1Schema,
  bodyVersion: z.number().check(z.int(), z.positive()),
  editHistory: z.array(ReviewCommentStructuralEditV1Schema),
  author: ReviewCommentActorRefV1Schema,
  state: ReviewCommentStateV1Schema,
  reviewTriageStatus: ReviewCommentV1Schema.shape.reviewTriageStatus,
  flags: z.strictObject({
    stale: z.optional(z.boolean()),
    outdated: z.optional(z.boolean()),
    muted: z.optional(z.boolean()),
    redacted: z.optional(z.boolean()),
    disputed: z.optional(z.boolean()),
  }),
  dispositions: z.record(z.string().check(z.minLength(1)), ReviewCommentDispositionV1Schema),
  parentCommentId: z.optional(z.string().check(z.minLength(1))),
  threadId: z.string().check(z.minLength(1)),
  transitionHistory: z.array(ReviewCommentStructuralTransitionV1Schema),
  tombstone: z.optional(ReviewCommentStructuralTombstoneV1Schema),
  fingerprintIndex: z.optional(z.strictObject({
    normalizedMessageHash: z.string().check(z.minLength(1)),
  })),
  createdAt: z.number().check(z.int(), z.nonnegative()),
  updatedAt: z.number().check(z.int(), z.nonnegative()),
  serverRevision: z.number().check(z.int(), z.positive()),
}).check(z.superRefine(validateReviewCommentScopeV1)));
export type ReviewCommentStructuralV1 = z.infer<typeof ReviewCommentStructuralV1Schema>;

export const REVIEW_COMMENT_RESOURCE_COMMITMENT_DOMAIN_V1 = 'happier:review-comment-resource-commitment:v1';

/** Borrowed from the admitted Artifact; the comment author supplies neither its mode nor its key. */
export type ReviewCommentResourceCryptoV1 = Readonly<{
  reviewId: string;
  mode: 'plain' | 'e2ee';
  open(envelope: StoredJsonContentEnvelope): Promise<unknown>;
  seal(value: unknown): Promise<StoredJsonContentEnvelope>;
  commitment(purpose: 'effect' | 'create-equivalence' | 'list-filters', canonicalInput: string): string;
}>;

export const ReviewCommentSensitiveContentV1Schema = lazyZodSchema(() => z.strictObject({
  scopeAttribution: ReviewCommentV1Schema.shape.scopeAttribution,
  dispositionNotes: ReviewCommentV1Schema.shape.dispositionNotes,
  extensions: ReviewCommentV1Schema.shape.extensions,
  finding: ReviewCommentV1Schema.shape.finding,
  anchor: ReviewCommentAnchorV1Schema,
  snapshot: ReviewCommentSnapshotV1Schema,
  body: z.string(),
  edits: z.array((<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ReviewCommentEditV1Schema, {
    previousBody: z.string(),
    nextBody: z.string().check(z.minLength(1)),
  }))),
  evidence: z.optional(z.array(ReviewCommentEvidenceV1Schema)),
  transitions: z.array(ReviewCommentTransitionV1Schema),
  tombstone: z.optional(ReviewCommentTombstoneV1Schema),
  fingerprint: z.optional(ReviewCommentFingerprintV1Schema),
  linkedRefs: z.optional(z.array(ReviewCommentLinkedRefV1Schema)),
  suggestedFix: z.optional(ReviewCommentSuggestedFixV1Schema),
  metadata: z.optional(ReviewCommentMetadataV1Schema),
}));
export type ReviewCommentSensitiveContentV1 = z.infer<typeof ReviewCommentSensitiveContentV1Schema>;

export const ReviewCommentLegacySplitSensitiveSourceV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  layout: z.literal('legacy_split_v1'),
  sourceMode: z.enum(['plain', 'e2ee']),
  anchor: ReviewCommentAnchorV1Schema,
  snapshotEnvelope: StoredJsonContentEnvelopeSchema,
  bodyEnvelope: StoredJsonContentEnvelopeSchema,
  edits: z.array(ReviewCommentEditV1Schema),
  evidence: z.optional(z.array(ReviewCommentEvidenceV1Schema)),
  transitions: z.array(ReviewCommentTransitionV1Schema),
  tombstone: z.optional(ReviewCommentTombstoneV1Schema),
  fingerprint: z.optional(ReviewCommentFingerprintV1Schema),
  linkedRefs: z.optional(z.array(ReviewCommentLinkedRefV1Schema)),
  suggestedFix: z.optional(ReviewCommentSuggestedFixV1Schema),
  metadata: z.optional(ReviewCommentMetadataV1Schema),
}).check(z.superRefine((value, ctx) => {
  const expectedKind = value.sourceMode === 'e2ee' ? 'encrypted' : 'plain';
  if (value.snapshotEnvelope.t !== expectedKind) {
    ctx.addIssue({
      code: "custom",
      path: ['snapshotEnvelope'],
      message: 'Legacy Review Comment snapshot source must match source mode',
    });
  }
  if (value.bodyEnvelope.t !== expectedKind) {
    ctx.addIssue({
      code: "custom",
      path: ['bodyEnvelope'],
      message: 'Legacy Review Comment body source must match source mode',
    });
  }
  value.edits.forEach((edit, editIndex) => {
    (['previousBody', 'nextBody'] as const).forEach((field) => {
      const body = edit[field];
      const envelope = StoredJsonContentEnvelopeSchema.safeParse(body);
      const matches = value.sourceMode === 'plain'
        ? typeof body === 'string'
          || (envelope.success && envelope.data.t === 'plain')
        : envelope.success && envelope.data.t === 'encrypted';
      if (!matches) {
        ctx.addIssue({
          code: "custom",
          path: ['edits', editIndex, field],
          message: `Legacy Review Comment ${field} source must match source mode`,
        });
      }
    });
  });
})));
export type ReviewCommentLegacySplitSensitiveSourceV1 = z.infer<
  typeof ReviewCommentLegacySplitSensitiveSourceV1Schema
>;

export const ReviewCommentSensitiveMigrationSourceV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    v: z.literal(1),
    layout: z.literal('canonical_v1'),
    envelope: StoredJsonContentEnvelopeSchema,
  }),
  ReviewCommentLegacySplitSensitiveSourceV1Schema,
]));
export type ReviewCommentSensitiveMigrationSourceV1 = z.infer<
  typeof ReviewCommentSensitiveMigrationSourceV1Schema
>;

export const ReviewCommentSensitiveBindingV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  accountId: z.string().check(z.minLength(1)),
  ...ReviewCommentScopeV1Schema.shape,
  commentId: z.string().check(z.minLength(1)),
  serverRevision: z.number().check(z.int(), z.positive()),
  bodyVersion: z.number().check(z.int(), z.positive()),
}).check(z.superRefine(validateReviewCommentScopeV1)));
export type ReviewCommentSensitiveBindingV1 = z.infer<typeof ReviewCommentSensitiveBindingV1Schema>;

export const ReviewCommentSensitivePayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  binding: ReviewCommentSensitiveBindingV1Schema,
  content: ReviewCommentSensitiveContentV1Schema,
}));
export type ReviewCommentSensitivePayloadV1 = z.infer<typeof ReviewCommentSensitivePayloadV1Schema>;

export type ReviewCommentSplitV1 = Readonly<{
  structural: ReviewCommentStructuralV1;
  sensitive: ReviewCommentSensitiveContentV1;
}>;

export type ReviewCommentOpenResultV1 =
  | Readonly<{ status: 'available'; comment: ReviewCommentV1 }>
  | Readonly<{
      status: 'locked';
      reason:
        | 'encryption_material_unavailable'
        | 'content_unreadable'
        | 'content_binding_mismatch'
        | 'encryption_mode_mismatch';
      structural: ReviewCommentStructuralV1;
      envelope: StoredJsonContentEnvelope;
    }>;

export type ReviewCommentLockedReasonV1 = Extract<ReviewCommentOpenResultV1, { status: 'locked' }>['reason'];

export const StoredReviewCommentV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  structural: ReviewCommentStructuralV1Schema,
  sensitiveEnvelope: StoredJsonContentEnvelopeSchema,
}));
export type StoredReviewCommentV1 = z.infer<typeof StoredReviewCommentV1Schema>;

function anchorIndex(anchor: ReviewCommentV1['anchor']): ReviewCommentAnchorIndexV1 {
  return ReviewCommentAnchorIndexV1Schema.parse({
    kind: anchor.kind,
  });
}

function sensitiveBinding(structural: ReviewCommentStructuralV1): ReviewCommentSensitiveBindingV1 {
  return {
    v: 1,
    accountId: structural.accountId,
    ...(structural.reviewId === undefined ? {} : { reviewId: structural.reviewId }),
    projectId: structural.projectId,
    ...(structural.workspace === undefined ? {} : { workspace: structural.workspace }),
    commentId: structural.id,
    serverRevision: structural.serverRevision,
    bodyVersion: structural.bodyVersion,
  };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(',')}}`;
}

function exactJson(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

export function splitReviewCommentV1(commentInput: ReviewCommentV1): ReviewCommentSplitV1 {
  const comment = ReviewCommentV1Schema.parse(commentInput);
  return {
    structural: {
      v: 1,
      id: comment.id,
      accountId: comment.accountId,
      reviewId: comment.reviewId,
      roundOrdinal: comment.roundOrdinal,
      appearances: comment.appearances,
      projectId: comment.projectId,
      workspace: comment.workspace,
      workspaceId: comment.workspaceId,
      sessionId: comment.sessionId,
      runId: comment.runId,
      engineId: comment.engineId,
      findingId: comment.findingId,
      findingIdentity: comment.findingIdentity,
      findingSeverity: comment.findingSeverity,
      reviewedFingerprint: comment.reviewedFingerprint,
      reviewTriageStatus: comment.reviewTriageStatus,
      anchorIndex: anchorIndex(comment.anchor),
      bodyVersion: comment.bodyVersion,
      editHistory: comment.edits.map(({ editId, editedAt, editedBy }) => ({
        editId,
        editedAt,
        editedBy,
      })),
      author: comment.author,
      state: comment.state,
      flags: comment.flags,
      dispositions: comment.dispositions,
      parentCommentId: comment.parentCommentId,
      threadId: comment.threadId,
      transitionHistory: comment.transitions.map((transition) => {
        const { reason: _reason, evidence: _evidence, ...structuralTransition } = transition;
        return structuralTransition;
      }),
      tombstone: comment.tombstone
        ? (({ reason: _reason, ...structuralTombstone }) => structuralTombstone)(comment.tombstone)
        : undefined,
      fingerprintIndex: undefined,
      createdAt: comment.createdAt,
      updatedAt: comment.updatedAt,
      serverRevision: comment.serverRevision,
    },
    sensitive: ReviewCommentSensitiveContentV1Schema.parse({
      anchor: comment.anchor,
      snapshot: comment.snapshot,
      body: comment.body,
      edits: comment.edits,
      evidence: comment.evidence,
      dispositionNotes: comment.dispositionNotes,
      transitions: comment.transitions,
      tombstone: comment.tombstone,
      fingerprint: comment.fingerprint,
      linkedRefs: comment.linkedRefs,
      suggestedFix: comment.suggestedFix,
      metadata: comment.metadata,
      scopeAttribution: comment.scopeAttribution,
      extensions: comment.extensions,
      finding: comment.finding,
    }),
  };
}

function reconstructComment(
  structural: ReviewCommentStructuralV1,
  sensitive: ReviewCommentSensitiveContentV1,
): ReviewCommentV1 | null {
  if (structural.anchorIndex.kind !== sensitive.anchor.kind) return null;
  if (structural.anchorIndex.filePath !== undefined && (!('filePath' in sensitive.anchor) || sensitive.anchor.filePath !== structural.anchorIndex.filePath)) return null;
  if (structural.anchorIndex.folderPath !== undefined && (!('folderPath' in sensitive.anchor) || sensitive.anchor.folderPath !== structural.anchorIndex.folderPath)) return null;
  if (structural.fingerprintIndex !== undefined && sensitive.fingerprint?.normalizedMessageHash !== structural.fingerprintIndex.normalizedMessageHash) return null;
  if (structural.editHistory.length !== sensitive.edits.length
    || sensitive.edits.some(({ editId, editedAt, editedBy }, index) => !exactJson(
      { editId, editedAt, editedBy }, structural.editHistory[index],
    ))) return null;
  if (structural.transitionHistory.length !== sensitive.transitions.length
    || sensitive.transitions.some(({ reason: _reason, evidence: _evidence, ...transition }, index) => !exactJson(
      transition, structural.transitionHistory[index],
    ))) return null;
  const tombstone = sensitive.tombstone === undefined ? undefined
    : (({ reason: _reason, ...metadata }) => metadata)(sensitive.tombstone);
  if (!exactJson(tombstone, structural.tombstone)) return null;
  let extensions = sensitive.extensions;
  if (extensions && (structural.flags.redacted || tombstone?.redacted)) {
    // Older writers kept unknown extensions when redacting a comment.
    const { [REVIEW_FINDING_CHECKS_EXTENSION_V1]: _checks,
      [REVIEW_FINDING_REVIEWER_CHECK_EXTENSION_V1]: _reviewerCheck, ...unrelated } = extensions;
    extensions = Object.keys(unrelated).length > 0 ? unrelated : undefined;
  }
  const parsed = ReviewCommentV1Schema.safeParse({
    v: 1,
    id: structural.id,
    accountId: structural.accountId,
    ...(structural.reviewId === undefined ? {} : { reviewId: structural.reviewId }),
    ...(structural.roundOrdinal === undefined ? {} : { roundOrdinal: structural.roundOrdinal }),
    ...(structural.appearances === undefined ? {} : { appearances: structural.appearances }),
    ...(structural.published === undefined ? {} : { published: structural.published }),
    ...(structural.projectId === undefined ? {} : { projectId: structural.projectId }),
    ...(structural.workspace === undefined ? {} : { workspace: structural.workspace }),
    ...(structural.workspaceId === undefined ? {} : { workspaceId: structural.workspaceId }),
    ...(structural.sessionId === undefined ? {} : { sessionId: structural.sessionId }),
    ...(structural.runId === undefined ? {} : { runId: structural.runId }),
    ...(structural.engineId === undefined ? {} : { engineId: structural.engineId }),
    ...(structural.findingId === undefined ? {} : { findingId: structural.findingId }),
    ...(structural.findingIdentity === undefined ? {} : { findingIdentity: structural.findingIdentity }),
    ...(structural.findingSeverity === undefined ? {} : { findingSeverity: structural.findingSeverity }),
    ...(structural.reviewedFingerprint === undefined ? {} : { reviewedFingerprint: structural.reviewedFingerprint }),
    anchor: sensitive.anchor,
    snapshot: sensitive.snapshot,
    body: sensitive.body,
    bodyVersion: structural.bodyVersion,
    edits: sensitive.edits,
    author: structural.author,
    state: structural.state,
    ...(structural.reviewTriageStatus === undefined ? {} : { reviewTriageStatus: structural.reviewTriageStatus }),
    flags: structural.flags,
    dispositions: structural.dispositions,
    ...(sensitive.dispositionNotes === undefined ? {} : { dispositionNotes: sensitive.dispositionNotes }),
    ...(structural.parentCommentId === undefined ? {} : { parentCommentId: structural.parentCommentId }),
    threadId: structural.threadId,
    ...(sensitive.evidence === undefined ? {} : { evidence: sensitive.evidence }),
    transitions: sensitive.transitions,
    ...(sensitive.tombstone === undefined ? {} : { tombstone: sensitive.tombstone }),
    ...(sensitive.fingerprint === undefined ? {} : { fingerprint: sensitive.fingerprint }),
    ...(sensitive.linkedRefs === undefined ? {} : { linkedRefs: sensitive.linkedRefs }),
    ...(sensitive.suggestedFix === undefined ? {} : { suggestedFix: sensitive.suggestedFix }),
    ...(sensitive.metadata === undefined ? {} : { metadata: sensitive.metadata }),
    ...(sensitive.scopeAttribution === undefined ? {} : { scopeAttribution: sensitive.scopeAttribution }),
    ...(extensions === undefined ? {} : { extensions }),
    ...(sensitive.finding === undefined ? {} : { finding: sensitive.finding }),
    createdAt: structural.createdAt,
    updatedAt: structural.updatedAt,
    serverRevision: structural.serverRevision,
  });
  if (!parsed.success) return null;
  return parsed.data;
}

export function sealReviewCommentSensitiveEnvelopeV1(params: Readonly<{
  structural: ReviewCommentStructuralV1;
  sensitive: ReviewCommentSensitiveContentV1;
}> & (
  | Readonly<{ mode: 'plain' }>
  | Readonly<{
      mode: 'e2ee';
      writePolicy: AdmittedAccountWritePolicy;
      material: AccountScopedContentCryptoMaterial;
      randomBytes: (length: number) => Uint8Array;
    }>
)): StoredJsonContentEnvelope {
  const structural = ReviewCommentStructuralV1Schema.parse(params.structural);
  const sensitive = ReviewCommentSensitiveContentV1Schema.parse(params.sensitive);
  if (!reconstructComment(structural, sensitive)) {
    throw new Error('Review Comment structural and sensitive content do not match');
  }
  const payload: ReviewCommentSensitivePayloadV1 = {
    v: 1,
    binding: sensitiveBinding(structural),
    content: sensitive,
  };
  if (params.mode === 'plain') {
    return StoredJsonContentEnvelopeSchema.parse({ t: 'plain', v: payload });
  }
  return StoredJsonContentEnvelopeSchema.parse({
    t: 'encrypted',
    c: sealAccountScopedBlobCiphertext({
      writePolicy: params.writePolicy,
      kind: 'review_comment_sensitive',
      material: params.material,
      payload,
      randomBytes: params.randomBytes,
    }),
  });
}

export function openReviewCommentSensitiveEnvelopeV1(params: Readonly<{
  structural: ReviewCommentStructuralV1;
  envelope: StoredJsonContentEnvelope;
  mode: 'plain' | 'e2ee';
  material?: AccountScopedContentCryptoMaterial;
  predecessorHistory?: RecoverySelectedResealHistory | null;
}>): ReviewCommentOpenResultV1 {
  const structural = createStoredReadSchema(ReviewCommentStructuralV1Schema).parse(params.structural);
  const envelope = StoredJsonContentEnvelopeSchema.parse(params.envelope);
  return openParsedSensitiveEnvelope({ ...params, structural, envelope });
}

function openParsedSensitiveEnvelope(params: Readonly<{
  structural: ReviewCommentStructuralV1;
  envelope: StoredJsonContentEnvelope;
  mode: 'plain' | 'e2ee';
  material?: AccountScopedContentCryptoMaterial;
  predecessorHistory?: RecoverySelectedResealHistory | null;
}>): ReviewCommentOpenResultV1 {
  const { structural, envelope } = params;
  if (
    (params.mode === 'plain' && envelope.t !== 'plain')
    || (params.mode === 'e2ee' && envelope.t !== 'encrypted')
  ) {
    return { status: 'locked', reason: 'encryption_mode_mismatch', structural, envelope };
  }
  let rawPayload: unknown;
  if (envelope.t === 'plain') {
    rawPayload = envelope.v;
  } else {
    if (!params.material) {
      return {
        status: 'locked',
        reason: 'encryption_material_unavailable',
        structural,
        envelope,
      };
    }
    const opened = openAccountScopedBlobCiphertext({
      kind: 'review_comment_sensitive',
      material: params.material,
      ciphertext: envelope.c,
      predecessorHistory: params.predecessorHistory,
    });
    if (!opened) {
      return { status: 'locked', reason: 'content_unreadable', structural, envelope };
    }
    rawPayload = opened.value;
  }
  const payload = createStoredReadSchema(ReviewCommentSensitivePayloadV1Schema).safeParse(rawPayload);
  if (!payload.success) {
    return { status: 'locked', reason: 'content_unreadable', structural, envelope };
  }
  if (!exactJson(payload.data.binding, sensitiveBinding(structural))) {
    return { status: 'locked', reason: 'content_binding_mismatch', structural, envelope };
  }
  const comment = reconstructComment(structural, payload.data.content);
  if (!comment) {
    return { status: 'locked', reason: 'content_binding_mismatch', structural, envelope };
  }
  return { status: 'available', comment };
}

export function openStoredReviewCommentV1(params: Readonly<{
  stored: StoredReviewCommentV1;
  mode: 'plain' | 'e2ee';
  material?: AccountScopedContentCryptoMaterial;
  predecessorHistory?: RecoverySelectedResealHistory | null;
}>): ReviewCommentOpenResultV1 {
  const stored = createStoredReadSchema(StoredReviewCommentV1Schema).parse({
    ...params.stored,
    sensitiveEnvelope: StoredJsonContentEnvelopeSchema.parse(params.stored.sensitiveEnvelope),
  });
  return openParsedSensitiveEnvelope({
    structural: stored.structural,
    envelope: stored.sensitiveEnvelope,
    mode: params.mode,
    material: params.material,
    predecessorHistory: params.predecessorHistory,
  });
}

export type ReviewCommentMigrationSourceOpenResultV1 =
  | Readonly<{ status: 'available'; comment: ReviewCommentV1 }>
  | Readonly<{
      status: 'locked';
      reason:
        | 'encryption_material_unavailable'
        | 'content_unreadable'
        | 'content_binding_mismatch';
      structural: ReviewCommentStructuralV1;
      source: ReviewCommentSensitiveMigrationSourceV1;
    }>;

async function openLegacyReviewCommentBodyValue(params: Readonly<{
  value: unknown;
  sourceMode: 'plain' | 'e2ee';
  openLegacyCiphertext?: (ciphertext: string) => Promise<unknown | null>;
}>): Promise<string | null> {
  if (typeof params.value === 'string') {
    return params.sourceMode === 'plain' ? params.value : null;
  }
  const envelope = StoredJsonContentEnvelopeSchema.safeParse(params.value);
  if (!envelope.success) return null;
  if (params.sourceMode === 'plain') {
    return envelope.data.t === 'plain' && typeof envelope.data.v === 'string'
      ? envelope.data.v
      : null;
  }
  if (envelope.data.t !== 'encrypted' || !params.openLegacyCiphertext) {
    return null;
  }
  const opened = await params.openLegacyCiphertext(envelope.data.c);
  return typeof opened === 'string' ? opened : null;
}

export async function openReviewCommentSensitiveMigrationSourceV1(
  params: Readonly<{
    structural: ReviewCommentStructuralV1;
    source: ReviewCommentSensitiveMigrationSourceV1;
    material?: AccountScopedContentCryptoMaterial;
    predecessorHistory?: RecoverySelectedResealHistory | null;
    openLegacyCiphertext?: (ciphertext: string) => Promise<unknown | null>;
  }>,
): Promise<ReviewCommentMigrationSourceOpenResultV1> {
  const structural = createStoredReadSchema(ReviewCommentStructuralV1Schema).parse(params.structural);
  // Representation envelopes are still closed even when projecting stored content.
  if (params.source.layout === 'canonical_v1') StoredJsonContentEnvelopeSchema.parse(params.source.envelope);
  else {
    StoredJsonContentEnvelopeSchema.parse(params.source.snapshotEnvelope);
    StoredJsonContentEnvelopeSchema.parse(params.source.bodyEnvelope);
  }
  const source = createStoredReadSchema(ReviewCommentSensitiveMigrationSourceV1Schema).parse(params.source);
  if (source.layout === 'canonical_v1') {
    const opened = openParsedSensitiveEnvelope({
      structural,
      envelope: source.envelope,
      mode: source.envelope.t === 'encrypted' ? 'e2ee' : 'plain',
      material: params.material,
      predecessorHistory: params.predecessorHistory,
    });
    if (opened.status === 'available') return opened;
    return {
      status: 'locked',
      reason: opened.reason === 'encryption_mode_mismatch'
        ? 'content_unreadable'
        : opened.reason,
      structural,
      source,
    };
  }

  let snapshot: unknown;
  let body: unknown;
  if (source.sourceMode === 'plain') {
    if (
      source.snapshotEnvelope.t !== 'plain'
      || source.bodyEnvelope.t !== 'plain'
    ) {
      return { status: 'locked', reason: 'content_unreadable', structural, source };
    }
    snapshot = source.snapshotEnvelope.v;
    body = source.bodyEnvelope.v;
  } else {
    if (!params.openLegacyCiphertext) {
      return {
        status: 'locked',
        reason: 'encryption_material_unavailable',
        structural,
        source,
      };
    }
    if (
      source.snapshotEnvelope.t !== 'encrypted'
      || source.bodyEnvelope.t !== 'encrypted'
    ) {
      return { status: 'locked', reason: 'content_unreadable', structural, source };
    }
    [snapshot, body] = await Promise.all([
      params.openLegacyCiphertext(source.snapshotEnvelope.c),
      params.openLegacyCiphertext(source.bodyEnvelope.c),
    ]);
    if (snapshot === null || body === null) {
      return { status: 'locked', reason: 'content_unreadable', structural, source };
    }
  }

  const edits = [];
  for (const edit of source.edits) {
    const [previousBody, nextBody] = await Promise.all([
      openLegacyReviewCommentBodyValue({
        value: edit.previousBody,
        sourceMode: source.sourceMode,
        openLegacyCiphertext: params.openLegacyCiphertext,
      }),
      openLegacyReviewCommentBodyValue({
        value: edit.nextBody,
        sourceMode: source.sourceMode,
        openLegacyCiphertext: params.openLegacyCiphertext,
      }),
    ]);
    if (previousBody === null || nextBody === null) {
      return { status: 'locked', reason: 'content_unreadable', structural, source };
    }
    edits.push({ ...edit, previousBody, nextBody });
  }

  const sensitive = createStoredReadSchema(ReviewCommentSensitiveContentV1Schema).safeParse({
    anchor: source.anchor,
    snapshot,
    body,
    edits,
    evidence: source.evidence,
    transitions: source.transitions,
    tombstone: source.tombstone,
    fingerprint: source.fingerprint,
    linkedRefs: source.linkedRefs,
    suggestedFix: source.suggestedFix,
    metadata: source.metadata,
  });
  if (!sensitive.success) {
    return { status: 'locked', reason: 'content_unreadable', structural, source };
  }
  const comment = reconstructComment(structural, sensitive.data);
  return comment
    ? { status: 'available', comment }
    : { status: 'locked', reason: 'content_binding_mismatch', structural, source };
}

export const ReviewCommentMutationActionIdV1Schema = lazyZodSchema(() => z.enum(REVIEW_COMMENT_MUTATION_ACTION_IDS_V1));
export type ReviewCommentMutationActionIdV1 = z.infer<typeof ReviewCommentMutationActionIdV1Schema>;

const ReviewCommentEventRequestTargetV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('create') }),
  z.strictObject({ kind: z.literal('comment'), commentId: z.string().check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('parent'), parentCommentId: z.string().check(z.minLength(1)) }),
  z.strictObject({
    kind: z.literal('bulk'),
    commentIds: z.array(z.string().check(z.minLength(1))).check(z.minLength(1)),
  }),
]));

const ReviewCommentEventExpectedCurrentnessV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('create') }),
  z.strictObject({
    kind: z.literal('comment'),
    expectedServerRevision: z.number().check(z.int(), z.positive()),
  }),
  z.strictObject({
    kind: z.literal('edit'),
    expectedServerRevision: z.number().check(z.int(), z.positive()),
    expectedBodyVersion: z.number().check(z.int(), z.positive()),
  }),
  z.strictObject({
    kind: z.literal('transition'),
    expectedServerRevision: z.number().check(z.int(), z.positive()),
    expectedState: ReviewCommentStateV1Schema,
  }),
  z.strictObject({
    kind: z.literal('reply'),
    expectedParentServerRevision: z.number().check(z.int(), z.positive()),
  }),
  z.strictObject({
    kind: z.literal('bulk_transition'),
    expectedState: ReviewCommentStateV1Schema,
    expectedServerRevisions: z.record(z.string().check(z.minLength(1)), z.number().check(z.int(), z.positive())),
  }),
]));

export const ReviewCommentEventRequestBindingV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  accountId: z.string().check(z.minLength(1)),
  ...ReviewCommentScopeV1Schema.shape,
  actionId: ReviewCommentMutationActionIdV1Schema,
  eventKind: ReviewCommentEventKindV1Schema,
  actor: ReviewCommentActorRefV1Schema,
  clientMutationId: z.string().check(z.minLength(1)),
  target: ReviewCommentEventRequestTargetV1Schema,
  expectedCurrentness: ReviewCommentEventExpectedCurrentnessV1Schema,
}).check(z.superRefine(validateReviewCommentScopeV1)));
export type ReviewCommentEventRequestBindingV1 = z.infer<
  typeof ReviewCommentEventRequestBindingV1Schema
>;

const actionEventKind = {
  'reviews.comments.create': 'created',
  'reviews.comments.transition': 'transitioned',
  'reviews.comments.edit': 'edited',
  'reviews.comments.reply': 'replied',
  'reviews.comments.redact': 'redacted',
  'reviews.comments.setDisposition': 'disposition_set',
  'reviews.comments.attachEvidence': 'evidence_attached',
  'reviews.comments.bulkTransition': 'transitioned',
} as const;

function requiredBindingString(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`review_comment_event_request_binding_missing:${key}`);
  }
  return value;
}

function requiredBindingPositiveInteger(input: Record<string, unknown>, key: string): number {
  const value = input[key];
  if (!Number.isInteger(value) || (value as number) <= 0) {
    throw new Error(`review_comment_event_request_binding_missing:${key}`);
  }
  return value as number;
}

export function buildReviewCommentEventRequestBindingV1(params: Readonly<{
  accountId: string;
  reviewId?: string;
  projectId?: string;
  workspace?: ReviewCommentWorkspaceV1;
  actor: z.input<typeof ReviewCommentActorRefV1Schema>;
  actionId: z.input<typeof ReviewCommentMutationActionIdV1Schema>;
  input: Record<string, unknown>;
}>): ReviewCommentEventRequestBindingV1 {
  const actionId = ReviewCommentMutationActionIdV1Schema.parse(params.actionId);
  const clientMutationId = requiredBindingString(params.input, 'clientMutationId');
  let target: z.input<typeof ReviewCommentEventRequestTargetV1Schema>;
  let expectedCurrentness: z.input<typeof ReviewCommentEventExpectedCurrentnessV1Schema>;
  if (actionId === 'reviews.comments.create') {
    target = { kind: 'create' };
    expectedCurrentness = { kind: 'create' };
  } else if (actionId === 'reviews.comments.reply') {
    target = { kind: 'parent', parentCommentId: requiredBindingString(params.input, 'parentCommentId') };
    expectedCurrentness = {
      kind: 'reply',
      expectedParentServerRevision: requiredBindingPositiveInteger(params.input, 'expectedParentServerRevision'),
    };
  } else if (actionId === 'reviews.comments.bulkTransition') {
    const commentIds = z.array(z.string().check(z.minLength(1))).check(z.minLength(1)).parse(params.input.commentIds);
    target = { kind: 'bulk', commentIds };
    expectedCurrentness = {
      kind: 'bulk_transition',
      expectedState: ReviewCommentStateV1Schema.parse(params.input.expectedState),
      expectedServerRevisions: z.record(z.string().check(z.minLength(1)), z.number().check(z.int(), z.positive()))
        .parse(params.input.expectedServerRevisions),
    };
  } else {
    target = { kind: 'comment', commentId: requiredBindingString(params.input, 'commentId') };
    const expectedServerRevision = requiredBindingPositiveInteger(params.input, 'expectedServerRevision');
    if (actionId === 'reviews.comments.edit') {
      expectedCurrentness = {
        kind: 'edit',
        expectedServerRevision,
        expectedBodyVersion: requiredBindingPositiveInteger(params.input, 'expectedBodyVersion'),
      };
    } else if (actionId === 'reviews.comments.transition') {
      expectedCurrentness = {
        kind: 'transition',
        expectedServerRevision,
        expectedState: ReviewCommentStateV1Schema.parse(params.input.expectedState),
      };
    } else {
      expectedCurrentness = { kind: 'comment', expectedServerRevision };
    }
  }
  return ReviewCommentEventRequestBindingV1Schema.parse({
    v: 1,
    accountId: params.accountId,
    ...(params.reviewId === undefined && typeof params.input.reviewId !== 'string'
      ? {} : { reviewId: params.reviewId ?? params.input.reviewId }),
    ...(params.projectId === undefined ? {} : { projectId: params.projectId }),
    ...(params.workspace === undefined ? {} : { workspace: params.workspace }),
    actionId,
    eventKind: actionEventKind[actionId],
    actor: params.actor,
    clientMutationId,
    target,
    expectedCurrentness,
  });
}

export const ReviewCommentEventSensitivePayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  requestBinding: ReviewCommentEventRequestBindingV1Schema,
  binding: z.optional(ReviewCommentEventSensitiveBindingV1Schema),
  details: ReviewCommentEventPayloadV1Schema,
}));
export type ReviewCommentEventSensitivePayloadV1 = z.infer<typeof ReviewCommentEventSensitivePayloadV1Schema>;

export const ReviewCommentEventSensitiveBindingV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  eventId: z.string().check(z.minLength(1)),
  commentId: z.string().check(z.minLength(1)),
  accountId: z.string().check(z.minLength(1)),
  ...ReviewCommentScopeV1Schema.shape,
  eventKind: ReviewCommentEventKindV1Schema,
  actor: ReviewCommentActorRefV1Schema,
  createdAt: z.number().check(z.int(), z.nonnegative()),
  serverRevision: z.number().check(z.int(), z.positive()),
  bulkActionId: z.optional(z.string().check(z.minLength(1))),
  clientMutationId: z.optional(z.string().check(z.minLength(1))),
  authorDeviceId: z.optional(z.string().check(z.minLength(1))),
  clientLamport: z.optional(z.number().check(z.int(), z.nonnegative())),
  requestBinding: ReviewCommentEventRequestBindingV1Schema,
}).check(z.superRefine(validateReviewCommentScopeV1)));
export type ReviewCommentEventSensitiveBindingV1 = z.infer<typeof ReviewCommentEventSensitiveBindingV1Schema>;

export const BoundReviewCommentEventSensitiveEnvelopeV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  binding: ReviewCommentEventSensitiveBindingV1Schema,
  sensitive: StoredJsonContentEnvelopeSchema,
}));
export type BoundReviewCommentEventSensitiveEnvelopeV1 = z.infer<
  typeof BoundReviewCommentEventSensitiveEnvelopeV1Schema
>;

export type ReviewCommentEventOpenResultV1 =
  | Readonly<{ status: 'available'; event: ReviewCommentEventV1 }>
  | Readonly<{
      status: 'locked';
      reason:
        | 'event_binding_mismatch'
        | 'encryption_material_unavailable'
        | 'content_unreadable'
        | 'encryption_mode_mismatch';
      event: ReviewCommentEventV1;
      bound: BoundReviewCommentEventSensitiveEnvelopeV1;
    }>;

function eventClientMutationId(event: ReviewCommentEventV1): string | undefined {
  const value = event.event.clientMutationId;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function eventBinding(
  event: ReviewCommentEventV1,
  requestBinding: ReviewCommentEventRequestBindingV1,
): ReviewCommentEventSensitiveBindingV1 {
  const clientMutationId = eventClientMutationId(event);
  // Account conversion signs this binding as strict JSON: leave absent facts out, never undefined.
  return ReviewCommentEventSensitiveBindingV1Schema.parse({
    v: 1,
    eventId: event.eventId,
    commentId: event.commentId,
    accountId: event.accountId,
    ...(event.reviewId === undefined ? {} : { reviewId: event.reviewId }),
    ...(event.projectId === undefined ? {} : { projectId: event.projectId }),
    ...(event.workspace === undefined ? {} : { workspace: event.workspace }),
    eventKind: event.eventKind,
    actor: event.actor,
    createdAt: event.createdAt,
    serverRevision: event.serverRevision,
    ...(event.bulkActionId === undefined ? {} : { bulkActionId: event.bulkActionId }),
    ...(clientMutationId === undefined ? {} : { clientMutationId }),
    ...(event.authorDeviceId === undefined ? {} : { authorDeviceId: event.authorDeviceId }),
    ...(event.clientLamport === undefined ? {} : { clientLamport: event.clientLamport }),
    requestBinding,
  });
}

export function reviewCommentEventSensitiveBindingMatchesV1(params: Readonly<{
  event: ReviewCommentEventV1;
  bound: BoundReviewCommentEventSensitiveEnvelopeV1;
}>): boolean {
  const bound = BoundReviewCommentEventSensitiveEnvelopeV1Schema.safeParse(params.bound);
  return bound.success && exactJson(
    bound.data.binding,
    eventBinding(params.event, bound.data.binding.requestBinding),
  );
}

export function sealReviewCommentEventSensitiveEnvelopeV1(params: Readonly<{
  payload: ReviewCommentEventSensitivePayloadV1;
}> & (
  | Readonly<{ mode: 'plain' }>
  | Readonly<{
      mode: 'e2ee';
      writePolicy: AdmittedAccountWritePolicy;
      material: AccountScopedContentCryptoMaterial;
      randomBytes: (length: number) => Uint8Array;
    }>
)): StoredJsonContentEnvelope {
  const payload = ReviewCommentEventSensitivePayloadV1Schema.parse(params.payload);
  if (params.mode === 'plain') {
    return StoredJsonContentEnvelopeSchema.parse({ t: 'plain', v: payload });
  }
  return StoredJsonContentEnvelopeSchema.parse({
    t: 'encrypted',
    c: sealAccountScopedBlobCiphertext({
      writePolicy: params.writePolicy,
      kind: 'review_comment_event_sensitive',
      material: params.material,
      payload,
      randomBytes: params.randomBytes,
    }),
  });
}

export function buildReviewCommentEventSensitivePayloadV1(params: Readonly<{
  event: ReviewCommentEventV1;
  requestBinding: ReviewCommentEventRequestBindingV1;
  details: ReviewCommentEventV1['event'];
}>): ReviewCommentEventSensitivePayloadV1 {
  return ReviewCommentEventSensitivePayloadV1Schema.parse({
    v: 1,
    requestBinding: params.requestBinding,
    ...(params.event.reviewId === undefined ? {} : { binding: eventBinding(params.event, params.requestBinding) }),
    details: params.details,
  });
}

export function reviewCommentMutationInputWithoutEventEnvelopeV1(
  input: Readonly<Record<string, unknown>>,
): ReviewCommentEventV1['event'] {
  const { eventEnvelope: _eventEnvelope, ...logicalInput } = input;
  return ReviewCommentEventPayloadV1Schema.parse(projectNativeJsonValueForTransport(logicalInput));
}

/** The scope a request itself named. A comment can hold more (its Project and folder), which its caller need not know. */
export function readReviewCommentRequestScopeV1(input: Readonly<Record<string, unknown>>) {
  return lazyZodSchema(() => ReviewCommentScopeV1Schema.check(z.superRefine(validateReviewCommentScopeV1))).parse({
    reviewId: input.reviewId,
    projectId: input.projectId,
    workspace: input.workspace,
  });
}

export function buildReviewCommentMutationEventEnvelopeV1(params: Readonly<{
  accountId: string;
  event?: ReviewCommentEventV1;
  actor: z.input<typeof ReviewCommentActorRefV1Schema>;
  actionId: z.input<typeof ReviewCommentMutationActionIdV1Schema>;
  input: Record<string, unknown>;
}> & (
  | Readonly<{ mode: 'plain' }>
  | Readonly<{
      mode: 'e2ee';
      writePolicy: AdmittedAccountWritePolicy;
      material: AccountScopedContentCryptoMaterial;
      randomBytes: (length: number) => Uint8Array;
    }>
)): StoredJsonContentEnvelope {
  const requestBinding = buildReviewCommentEventRequestBindingV1({
    accountId: params.accountId,
    ...readReviewCommentRequestScopeV1(params.input),
    actor: params.actor,
    actionId: params.actionId,
    input: params.input,
  });
  const details = reviewCommentMutationInputWithoutEventEnvelopeV1(params.input);
  const payload = ReviewCommentEventSensitivePayloadV1Schema.parse({
    v: 1,
    requestBinding,
    ...(params.event?.reviewId === undefined ? {} : { binding: eventBinding(params.event, requestBinding) }),
    details,
  });
  return params.mode === 'plain'
    ? sealReviewCommentEventSensitiveEnvelopeV1({ payload, mode: 'plain' })
    : sealReviewCommentEventSensitiveEnvelopeV1({
        payload,
        mode: 'e2ee',
        writePolicy: params.writePolicy,
        material: params.material,
        randomBytes: params.randomBytes,
      });
}

/** Plain mutations share the event binding; encrypted CRUD uses the prepared-record transport. */
export function buildReviewCommentPlainMutationTransportInputV1(
  params: Extract<Parameters<typeof buildReviewCommentMutationEventEnvelopeV1>[0], { mode: 'plain' }>,
): Record<string, unknown> {
  return {
    ...params.input,
    eventEnvelope: buildReviewCommentMutationEventEnvelopeV1(params),
  };
}

export function bindReviewCommentEventSensitiveEnvelopeV1(params: Readonly<{
  event: ReviewCommentEventV1;
  requestBinding: ReviewCommentEventRequestBindingV1;
  sensitive: StoredJsonContentEnvelope;
}>): BoundReviewCommentEventSensitiveEnvelopeV1 {
  return BoundReviewCommentEventSensitiveEnvelopeV1Schema.parse({
    v: 1,
    binding: eventBinding(
      params.event,
      ReviewCommentEventRequestBindingV1Schema.parse(params.requestBinding),
    ),
    sensitive: params.sensitive,
  });
}

export function openReviewCommentEventSensitiveEnvelopeV1(params: Readonly<{
  event: ReviewCommentEventV1;
  bound: BoundReviewCommentEventSensitiveEnvelopeV1;
  mode: 'plain' | 'e2ee';
  material?: AccountScopedContentCryptoMaterial;
  predecessorHistory?: RecoverySelectedResealHistory | null;
}>): ReviewCommentEventOpenResultV1 {
  const event = params.event;
  const bound = BoundReviewCommentEventSensitiveEnvelopeV1Schema.parse(params.bound);
  if (!reviewCommentEventSensitiveBindingMatchesV1({ event, bound })) {
    return { status: 'locked', reason: 'event_binding_mismatch', event, bound };
  }
  if (
    (params.mode === 'plain' && bound.sensitive.t !== 'plain')
    || (params.mode === 'e2ee' && bound.sensitive.t !== 'encrypted')
  ) {
    return { status: 'locked', reason: 'encryption_mode_mismatch', event, bound };
  }
  let rawPayload: unknown;
  if (bound.sensitive.t === 'plain') {
    rawPayload = bound.sensitive.v;
  } else {
    if (!params.material) {
      return { status: 'locked', reason: 'encryption_material_unavailable', event, bound };
    }
    const opened = openAccountScopedBlobCiphertext({
      kind: 'review_comment_event_sensitive',
      material: params.material,
      ciphertext: bound.sensitive.c,
      predecessorHistory: params.predecessorHistory,
    });
    if (!opened) {
      return { status: 'locked', reason: 'content_unreadable', event, bound };
    }
    rawPayload = opened.value;
  }
  const payload = createStoredReadSchema(ReviewCommentEventSensitivePayloadV1Schema).safeParse(rawPayload);
  if (!payload.success) {
    return { status: 'locked', reason: 'content_unreadable', event, bound };
  }
  if (!exactJson(payload.data.requestBinding, bound.binding.requestBinding)
    || (event.reviewId !== undefined && !exactJson(payload.data.binding, bound.binding))) {
    return { status: 'locked', reason: 'event_binding_mismatch', event, bound };
  }
  return {
    status: 'available',
    event: {
      ...event,
      event: payload.data.details,
    },
  };
}

export const ReviewCommentEventSensitiveMigrationLayoutV1Schema = lazyZodSchema(() => z.enum([
  'canonical_v1',
  'legacy_split_v1',
]));
export type ReviewCommentEventSensitiveMigrationLayoutV1 = z.infer<
  typeof ReviewCommentEventSensitiveMigrationLayoutV1Schema
>;

export function classifyReviewCommentEventSensitiveMigrationLayoutV1(
  envelopeInput: StoredJsonContentEnvelope,
): ReviewCommentEventSensitiveMigrationLayoutV1 {
  const envelope = StoredJsonContentEnvelopeSchema.parse(envelopeInput);
  if (envelope.t === 'plain') {
    return createStoredReadSchema(ReviewCommentEventSensitivePayloadV1Schema).safeParse(envelope.v).success
      ? 'canonical_v1'
      : 'legacy_split_v1';
  }
  return isAccountScopedBlobCiphertextForKind({
    kind: 'review_comment_event_sensitive',
    ciphertext: envelope.c,
  })
    ? 'canonical_v1'
    : 'legacy_split_v1';
}

export const ReviewCommentAccountEncryptionMigrationInventoryEventV1Schema = lazyZodSchema(() => z.strictObject({
  event: ReviewCommentEventV1Schema,
  sensitiveEnvelope: BoundReviewCommentEventSensitiveEnvelopeV1Schema,
  sourceLayout: ReviewCommentEventSensitiveMigrationLayoutV1Schema,
}));
export type ReviewCommentAccountEncryptionMigrationInventoryEventV1 = z.infer<
  typeof ReviewCommentAccountEncryptionMigrationInventoryEventV1Schema
>;

export const ReviewCommentAccountEncryptionMigrationInventoryItemV1Schema = lazyZodSchema(() => z.strictObject({
  structural: ReviewCommentStructuralV1Schema,
  sensitiveSource: ReviewCommentSensitiveMigrationSourceV1Schema,
  events: z.array(ReviewCommentAccountEncryptionMigrationInventoryEventV1Schema),
}));
export type ReviewCommentAccountEncryptionMigrationInventoryItemV1 = z.infer<
  typeof ReviewCommentAccountEncryptionMigrationInventoryItemV1Schema
>;

export const ReviewCommentAccountEncryptionMigrationInventoryResponseV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  items: z.array(ReviewCommentAccountEncryptionMigrationInventoryItemV1Schema),
}));
export type ReviewCommentAccountEncryptionMigrationInventoryResponseV1 = z.infer<
  typeof ReviewCommentAccountEncryptionMigrationInventoryResponseV1Schema
>;
