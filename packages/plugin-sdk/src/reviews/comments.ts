/** @moduleRealm any */
export { readReviewFindingDecisionV1 } from '@happier-dev/protocol/reviews/reviewTriageStatus';
import { createReviewFindingMessageHashV1 } from '@happier-dev/protocol/reviews/comments/findingIdentity';

import type {
    ReviewCommentAnchorV1,
    ReviewCommentEvidenceV1,
    ReviewCommentFingerprintV1,
    ReviewCommentLinkedIssueIdentityV1,
    ReviewCommentSnapshotV1,
    ReviewCommentV1,
    ReviewCommentClaimPublicationDispatchRequestV1,
    ReviewCommentClaimPublicationDispatchResponseV1,
    ReviewCommentPublicationCorrelationV1,
    ReviewCommentPublicationEntryV1,
    ReviewCommentPublicationEntryResultV1,
    ReviewCommentPublicationPlanV1,
    ReviewCommentPublicationMarkerMatchV1,
    ReviewCommentPublicationResultV1,
    ReviewCommentPublicationRoutingV1,
    ReviewCommentPublicationTargetV1,
    ReviewCommentPublicationVerdictV1,
    ReviewCommentPublicationVerdictResultV1,
} from '@happier-dev/protocol';
import { projectZodProtocolSchema } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import { ReviewFindingSeveritySchema } from '@happier-dev/protocol/reviews/ReviewFinding';
import { createReviewCommentLinkedIssueIdV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { ReviewCommentPublicationVerdictV1Schema, ReviewCommentPublicationTargetV1Schema, ReviewCommentPublicationEntryV1Schema, ReviewCommentPublicationResultV1Schema, ReviewCommentPublicationPlanV1Schema, buildReviewCommentPublicationEntryV1, createReviewCommentPublicationSettlementRequestV1, formatReviewCommentPublicationMarkerV1, hasReviewCommentPublicationMarkerV1, matchReviewCommentPublicationMarkerV1, parseReviewCommentPublicationPlanV1, preflightReviewCommentPublicationRoutingV1, reviewCommentPublicationEntryIsDiffLessV1, reviewCommentPublicationTargetMatchesV1 as canonicalReviewCommentPublicationTargetMatchesV1, validateReviewCommentPublicationClaimAgainstPlanV1, validateReviewCommentPublicationResultAgainstPlanV1 } from '@happier-dev/protocol/reviews/comments/actions';

import { redactBugReportSensitiveText } from '../diagnostics.js';
import type { PluginContributionIdentity } from '../manifest.js';
import {
    defineProtocolArray,
    defineProtocolLiteral,
    defineProtocolObject,
    defineProtocolString,
    defineProtocolUnion,
    type ProtocolComposableSchema,
} from '../protocol/protocolFacade.js';

export type ReviewCommentPublicationTargetExpectationV1 = (
    | Readonly<{ configuredAccountId: string }>
    | Readonly<{ nativeService: PluginContributionIdentity }>
) & Readonly<{
    providerId: string;
    sourceId: string;
    localRef: Readonly<{
        kindId: string;
        collisionScope: string;
        entryId: string;
    }>;
    subtarget: ReviewCommentPublicationTargetV1['subtarget'];
}>;

const nonEmptyPublicationString = defineProtocolString({ minLength: 1 });
const publicationTarget = projectZodProtocolSchema(ReviewCommentPublicationTargetV1Schema);
export const ReviewFindingSeverityProtocolSchema = projectZodProtocolSchema(ReviewFindingSeveritySchema);
const publicationEntry = projectZodProtocolSchema(ReviewCommentPublicationEntryV1Schema);
const publicationVerdictKind = projectZodProtocolSchema(ReviewCommentPublicationVerdictV1Schema.shape.kind);
const publicationPlanTarget = {
    target: publicationTarget,
} as const;
const publicationUnversionedPlan = {
    ...publicationPlanTarget,
    baseRevision: defineProtocolLiteral(null),
    headRevision: defineProtocolLiteral(null),
} as const;

/**
 * Builds the shared PR-review plan around a provider's exact revision syntax.
 * Reviews remains the sole owner of target, entry, verdict, and
 * at-least-one-effect structure. A provider may additionally narrow the verdict
 * vocabulary to the subset its remote contract can publish honestly; omitting
 * that argument preserves the complete canonical vocabulary.
 */
export function defineReviewCommentRevisionedPublicationPlanV1ProtocolSchema<
    TVerdictKindSchema extends ProtocolComposableSchema<string, string> = typeof publicationVerdictKind,
>(
    revisionSchema: ProtocolComposableSchema<string, string>,
    verdictKindSchema?: TVerdictKindSchema,
) {
    const admittedVerdictKindSchema = (verdictKindSchema ?? publicationVerdictKind) as TVerdictKindSchema;
    const admittedPublicationVerdict = defineProtocolObject({
        kind: admittedVerdictKindSchema,
        body: nonEmptyPublicationString,
    }, { policy: 'closed' });
    const revisionedPlan = {
        ...publicationPlanTarget,
        baseRevision: revisionSchema,
        headRevision: revisionSchema,
    } as const;
    return defineProtocolUnion([
        defineProtocolObject({
            ...revisionedPlan,
            entries: defineProtocolArray(publicationEntry, { minItems: 1 }),
            verdict: defineProtocolUnion([defineProtocolLiteral(null), admittedPublicationVerdict]),
        }, { policy: 'closed' }),
        defineProtocolObject({
            ...revisionedPlan,
            entries: defineProtocolArray(publicationEntry),
            verdict: admittedPublicationVerdict,
        }, { policy: 'closed' }),
    ]);
}

/** Exact one-comment/no-verdict PR publication for standalone comment Actions. */
export function defineReviewCommentRevisionedSingleEntryPublicationPlanV1ProtocolSchema(
    revisionSchema: ProtocolComposableSchema<string, string>,
) {
    return defineProtocolObject({
        ...publicationPlanTarget,
        baseRevision: revisionSchema,
        headRevision: revisionSchema,
        entries: defineProtocolArray(publicationEntry, { minItems: 1, maxItems: 1 }),
        verdict: defineProtocolLiteral(null),
    }, { policy: 'closed' });
}

/** Generic concrete-revision variant for hosts without a narrower SCM syntax. */
export const ReviewCommentRevisionedPublicationPlanV1ProtocolSchema =
    defineReviewCommentRevisionedPublicationPlanV1ProtocolSchema(nonEmptyPublicationString);

/** Manifest-authoring projection for issue comments and replies without synthetic SCM revisions. */
export const ReviewCommentUnversionedPublicationPlanV1ProtocolSchema = defineProtocolObject({
    ...publicationUnversionedPlan,
    entries: defineProtocolArray(publicationEntry, { minItems: 1 }),
    verdict: defineProtocolLiteral(null),
}, { policy: 'closed' });

/** Exact one-comment/no-verdict publication for standalone issue/reply Actions. */
export const ReviewCommentUnversionedSingleEntryPublicationPlanV1ProtocolSchema = defineProtocolObject({
    ...publicationUnversionedPlan,
    entries: defineProtocolArray(publicationEntry, { minItems: 1, maxItems: 1 }),
    verdict: defineProtocolLiteral(null),
}, { policy: 'closed' });

/** Canonical union used by generic Reviews transport and storage owners. */
export const ReviewCommentPublicationPlanV1ProtocolSchema = projectZodProtocolSchema(ReviewCommentPublicationPlanV1Schema);

/** Canonical manifest-authoring projection for exact-cardinality publication outcomes. */
export const ReviewCommentPublicationResultV1ProtocolSchema = projectZodProtocolSchema(ReviewCommentPublicationResultV1Schema);

export type ReviewCommentSensitiveTextRedactionOptions = Readonly<{
    redactedValues?: readonly (string | null | undefined)[];
}>;

export type CreateReviewCommentFingerprintInput = Readonly<{
    ruleId?: string | null;
    fileSha?: string | null;
    anchor?: ReviewCommentAnchorV1 | null;
    message: string;
    engineId?: string | null;
}>;

// `author`, `tokenCount`, `tokenizer` and a numeric `maxTokens` are ordinary code, not credentials.
const SENSITIVE_ASSIGNMENT_PATTERN = /\b([A-Z0-9_]*(?:API_?KEY|SECRET|TOKEN(?!_?COUNT|I[SZ]ER|S\s*=\s*\d+(?![^\s,;]))|PASSWORD|CREDENTIAL|AUTH(?!OR(?!I[SZ])))[A-Z0-9_]*)\s*=\s*([^\s,;]+)/gi;
// The shared filter reads the other options; of these four it leaves a plain word after a space (`--password hunter`).
const SENSITIVE_FLAG_PATTERN = /(^|[\s,;])(--(?:(?:credential|auth)(?:=|\s+)|(?:api-?key|secret|token|password)\s+))([^\s,;]+)/gi;

function normalizeOptionalText(value: string | null | undefined): string | undefined {
    const normalized = String(value ?? '').trim();
    return normalized ? normalized : undefined;
}

function lineRangeFromAnchor(
    anchor: ReviewCommentAnchorV1 | null | undefined,
): ReviewCommentFingerprintV1['lineRange'] | undefined {
    if (!anchor) return undefined;
    if (anchor.kind === 'line') {
        return { startLine: anchor.line, endLine: anchor.line };
    }
    if (anchor.kind === 'range') {
        return { startLine: anchor.startLine, endLine: anchor.endLine };
    }
    return undefined;
}

export function redactReviewCommentSensitiveText(
    input: string,
    options: ReviewCommentSensitiveTextRedactionOptions = {},
): string {
    let out = redactBugReportSensitiveText(String(input ?? ''));
    for (const raw of options.redactedValues ?? []) {
        const secret = String(raw ?? '').trim();
        if (!secret || !out.includes(secret)) continue;
        out = out.replaceAll(secret, '[REDACTED]');
    }
    return out
        .replace(SENSITIVE_ASSIGNMENT_PATTERN, '$1=[REDACTED]')
        .replace(SENSITIVE_FLAG_PATTERN, '$1$2[REDACTED]');
}

export function createReviewCommentFingerprintV1(
    input: CreateReviewCommentFingerprintInput,
): ReviewCommentFingerprintV1 {
    const ruleId = normalizeOptionalText(input.ruleId);
    const fileSha = normalizeOptionalText(input.fileSha);
    const engineId = normalizeOptionalText(input.engineId);
    const lineRange = lineRangeFromAnchor(input.anchor);
    return {
        ...(ruleId ? { ruleId } : {}),
        ...(fileSha ? { fileSha } : {}),
        ...(lineRange ? { lineRange } : {}),
        normalizedMessageHash: createReviewFindingMessageHashV1(redactReviewCommentSensitiveText(input.message)),
        ...(engineId ? { engineId } : {}),
    };
}

export type {
    ReviewCommentAnchorV1,
    ReviewCommentEvidenceV1,
    ReviewCommentFingerprintV1,
    ReviewCommentLinkedIssueIdentityV1,
    ReviewCommentSnapshotV1,
    ReviewCommentV1,
    ReviewCommentClaimPublicationDispatchRequestV1,
    ReviewCommentClaimPublicationDispatchResponseV1,
    ReviewCommentPublicationCorrelationV1,
    ReviewCommentPublicationEntryV1,
    ReviewCommentPublicationEntryResultV1,
    ReviewCommentPublicationPlanV1,
    ReviewCommentPublicationMarkerMatchV1,
    ReviewCommentPublicationResultV1,
    ReviewCommentPublicationRoutingV1,
    ReviewCommentPublicationTargetV1,
    ReviewCommentPublicationVerdictV1,
    ReviewCommentPublicationVerdictResultV1,
};

export type CreateReviewCommentFingerprintInputV1 = CreateReviewCommentFingerprintInput;
export type ReviewCommentSensitiveTextRedactionOptionsV1 = ReviewCommentSensitiveTextRedactionOptions;

export { createReviewCommentFingerprintV1 as createReviewCommentFingerprint };
export { createReviewCommentLinkedIssueIdV1 };
export { buildReviewCommentPublicationEntryV1 };
export {
    buildReviewPublicationSummaryV1,
    FORGE_REVIEW_PUBLICATION_ACTIONS_V1,
    indexReviewCommentPublicationMarkersV1,
    serializeReviewPublicationSummaryForForgeV1,
    type ReviewPublicationSummaryInputV1,
    type ReviewPublicationSummaryPartsV1,
} from '@happier-dev/protocol/reviews/comments/actions';
export { createReviewCommentPublicationSettlementRequestV1 };
export { validateReviewCommentPublicationClaimAgainstPlanV1 };
export { validateReviewCommentPublicationResultAgainstPlanV1 };
export { parseReviewCommentPublicationPlanV1 };
export { preflightReviewCommentPublicationRoutingV1 };
export { reviewCommentPublicationEntryIsDiffLessV1 };
export { formatReviewCommentPublicationMarkerV1 };
export { hasReviewCommentPublicationMarkerV1 };
export { matchReviewCommentPublicationMarkerV1 };
export const reviewCommentPublicationTargetMatchesV1: (
    target: ReviewCommentPublicationTargetV1,
    expected: ReviewCommentPublicationTargetExpectationV1,
) => boolean = canonicalReviewCommentPublicationTargetMatchesV1;
