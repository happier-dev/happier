import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { z } from 'zod';
import { DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 } from './deploymentVersionRefusalsV1.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { CanvasArtifactRefV1Schema, CanvasDesignIdV1Schema } from '../artifacts/artifactCollaborationV1.js';
import { ArtifactRevisionV1Schema } from '../artifacts/artifactRevisionV1.js';
import { DeploymentPageEditPayloadV1Schema, DeploymentPageEventRulePayloadV1Schema,
    DeploymentPageTargetV1Schema } from './deploymentPageEditsV1.js';
import { DeploymentPageVersionDraftV1Schema } from './deploymentPageFilesV1.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import {
    DeploymentVersionVisitorFactsV1Schema, DeploymentVersionVisitorSelectionV1Schema,
    deploymentVersionVisitorSelectionEntryV1, type DeploymentVersionVisitorSelectionV1,
} from './telemetryAnalyticsV1.js';
export type { DeploymentVersionVisitorSelectionV1 } from './telemetryAnalyticsV1.js';
import { AnalyticsVersionComparisonGapV1Schema, AnalyticsVersionComparisonLimitV1Schema,
    AnalyticsVersionComparisonLimitJudgmentV1Schema, DeploymentVersionFlagStepComparisonV1Schema } from './telemetryAnalyticsV1.js';
import { AnalyticsBoundVersionComparisonV1Schema, AnalyticsVersionComparisonMeasureKindV1Schema, AnalyticsVersionComparisonMeasureV1Schema, AnalyticsVersionComparisonOperandsV1Schema, AnalyticsVersionComparisonResultV1Schema,
    type VersionComparisonInputV1, type VersionComparisonOperandsV1 } from './telemetryAnalyticsV1.js';

const identifier = z.string().min(1);
// Flag keys and audience group IDs and names fit MySQL's utf8mb4 VARCHAR(191).
const storedText = identifier.refine(value => Array.from(value).length <= 191, 'Expected at most 191 characters');
const audienceGroup = z.object({ id: storedText, name: storedText }).strict();
const time = z.number().int().nonnegative();
const revision = z.number().int().positive();
const percent = z.number().min(0).max(100);

export const DeploymentVersionValueV1Schema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('branch'), name: identifier }).strict(),
    z.object({ kind: z.literal('text'), text: z.string() }).strict(),
    z.object({ kind: z.literal('number'), number: z.number().finite() }).strict(),
    z.object({ kind: z.literal('page'), address: z.url({ protocol: /^https?$/ }) }).strict(),
]);
export type DeploymentVersionValueV1 = z.infer<typeof DeploymentVersionValueV1Schema>;

const groupIds = z.array(storedText).min(1);
const deploymentVersionRuleScope = z.union([
    z.strictObject({ groupIds }),
    z.strictObject({ visitors: DeploymentVersionVisitorSelectionV1Schema }),
]);
const deploymentVersionRuleWithin = z.strictObject({ scopes: z.array(deploymentVersionRuleScope).min(1) });
const ruleFields = {
    id: identifier, versionId: identifier, off: z.boolean(), kept: z.literal(true).optional(),
    within: deploymentVersionRuleWithin.optional(),
};
export const DeploymentVersionRuleV1Schema = z.discriminatedUnion('kind', [
    z.object({ ...ruleFields, kind: z.literal('team') }).strict(),
    z.object({ ...ruleFields, kind: z.literal('everyone') }).strict(),
    z.object({ ...ruleFields, kind: z.literal('share'), percent,
        within: deploymentVersionRuleWithin.extend({ shareBucketId: identifier.optional() }).optional(),
    }).strict(),
    z.object({ ...ruleFields, kind: z.literal('person'), personIds: z.array(identifier).min(1) }).strict(),
    z.object({ ...ruleFields, kind: z.literal('group'), groupIds }).strict(),
    z.strictObject({ ...ruleFields, kind: z.literal('visitors'), visitors: DeploymentVersionVisitorSelectionV1Schema }),
]);
export type DeploymentVersionRuleV1 = z.infer<typeof DeploymentVersionRuleV1Schema>;

export function deploymentVersionRuleGroupIdsV1(rule: DeploymentVersionRuleV1): string[] {
    return [...(rule.kind === 'group' ? rule.groupIds : []),
        ...(rule.within?.scopes.flatMap(scope => 'groupIds' in scope ? scope.groupIds : []) ?? [])];
}

export function deploymentVersionOriginalRuleV1(originalVersionId: string): DeploymentVersionRuleV1 {
    return { id: originalVersionId, versionId: originalVersionId, kind: 'everyone', off: false };
}

const shares = z.array(z.object({ versionId: identifier, percent }).strict()).min(2)
    .refine(items => Math.abs(items.reduce((total, item) => total + item.percent, 0) - 100) < 1e-9 &&
        new Set(items.map(item => item.versionId)).size === items.length, 'Version shares must be distinct and total 100%');
const testTiming = { newVisitorsUntilMs: time.nullable(), resultOnMs: time.nullable(), endsAtMs: time.optional() };
export function deploymentVersionOuterEndIsValidV1(resultOnMs: number | null, endsAtMs: number | undefined): boolean {
    return endsAtMs === undefined || (resultOnMs !== null && endsAtMs >= resultOnMs);
}
export const deploymentVersionTestScopeFieldsV1 = {
    participation: z.number().int().min(1).max(99).optional(),
    groupIds: groupIds.optional(),
    visitors: z.optional(DeploymentVersionVisitorSelectionV1Schema),
};
export function deploymentVersionTestScopeIsValidV1(scope: { groupIds?: unknown; visitors?: unknown }): boolean {
    return scope.groupIds === undefined || scope.visitors === undefined;
}
export const DeploymentVersionTestScopeV1Schema = z.strictObject(deploymentVersionTestScopeFieldsV1)
    .refine(deploymentVersionTestScopeIsValidV1, 'Choose one visitor audience');
export type DeploymentVersionTestScopeV1 = z.infer<typeof DeploymentVersionTestScopeV1Schema>;

export const DeploymentVersionTestV1Schema = z.object({
    ...deploymentVersionTestScopeFieldsV1,
    id: identifier, ruleId: identifier, shares, allocationRevision: revision, round: revision,
    startedAtMs: time, ...testTiming, state: z.enum(['running', 'stopped', 'kept', 'finished']),
    enrollmentPaused: z.literal(true).optional(),
    continuedShareRuleId: identifier.optional(),
    fallbackVersionId: identifier.optional(),
    startOperandsDigest: z.hash('sha256').optional(),
    reweightedFromAllocationRevision: revision.optional(),
    endedAtMs: time.nullable(), keptVersionId: identifier.nullable(),
}).strict().refine(deploymentVersionTestScopeIsValidV1, 'Choose one visitor audience');

const origin = z.url({ protocol: /^https?$/ }).refine(value => new URL(value).origin === value, 'Expected a canonical HTTP origin');
export const DeploymentVersionPublicationV1Schema = z.object({
    versions: z.array(z.object({ id: identifier, value: DeploymentVersionValueV1Schema }).strict()).min(1),
    originalVersionId: identifier,
    rules: z.array(DeploymentVersionRuleV1Schema),
    allowedOrigins: z.array(origin),
}).strict();
export const DeploymentVersionServingV1Schema = DeploymentVersionPublicationV1Schema.extend({
    test: DeploymentVersionTestV1Schema.nullable(),
});
export type DeploymentVersionServingV1 = z.infer<typeof DeploymentVersionServingV1Schema>;

function ordinaryVersionForRule(serving: Pick<DeploymentVersionServingV1, 'originalVersionId'>, rule: DeploymentVersionRuleV1): string {
    return rule.off ? serving.originalVersionId : rule.versionId;
}

export function resolveDeploymentVersionTestRuleV1(serving: Pick<DeploymentVersionServingV1, 'originalVersionId' | 'rules'>,
    ruleId?: string,
    shares?: readonly Readonly<{ versionId: string }>[],
): Readonly<{ ruleId: string; baselineVersionId: string }> | null {
    const rule = ruleId === undefined ? serving.rules[0] : serving.rules.find(rule => rule.id === ruleId);
    if (!rule) return null;
    // A version only some visitors have hasn't replaced the original: a test that holds both compares with the original.
    const reachesEverybody = !rule.within && (rule.kind === 'everyone' || (rule.kind === 'share' && rule.percent === 100));
    const comparesOriginal = !reachesEverybody && shares?.some(({ versionId }) => versionId === serving.originalVersionId);
    return { ruleId: rule.id, baselineVersionId: comparesOriginal ? serving.originalVersionId : ordinaryVersionForRule(serving, rule) };
}

export function resolveDeploymentVersionTestFallbackV1(
    serving: Pick<DeploymentVersionServingV1, 'rules' | 'originalVersionId' | 'test'>,
    ruleId: string,
): string {
    const rule = serving.rules.find(rule => rule.id === ruleId);
    const test = serving.test;
    if (rule && !rule.off && (rule.kept || (rule.versionId !== serving.originalVersionId && test?.ruleId === ruleId
        && ((test.state === 'kept' && !test.groupIds && !test.visitors && test.keptVersionId === rule.versionId)
            || test.fallbackVersionId === rule.versionId)))) return rule.versionId;
    return serving.originalVersionId;
}

export function resolveDeploymentVersionContinuedShareV1(
    serving: Pick<DeploymentVersionServingV1, 'originalVersionId' | 'rules'>,
    ruleId: string,
    testShares: readonly NonNullable<DeploymentVersionServingV1['test']>['shares'][number][],
) {
    const { originalVersionId, rules } = serving;
    const baseline = rules.find(rule => rule.kind === 'everyone');
    if (!baseline || baseline.within || baseline.id !== ruleId || ordinaryVersionForRule(serving, baseline) !== originalVersionId
        || testShares.length !== 2 || !testShares.some(share => share.versionId === originalVersionId)) return undefined;
    const [share, other] = rules.filter(rule => rule.kind === 'share');
    if (share && !other && !share.within && !share.off && share.versionId !== originalVersionId
        && testShares.some(side => side.versionId === share.versionId)) return share;
    return undefined;
}

export const DeploymentVersionPinV1Schema = z.object({
    testId: identifier, visitorId: identifier, versionId: identifier, allocationRevision: revision, untilMs: time.nullable(),
    round: revision.optional(),
}).strict();
export type DeploymentVersionPinV1 = z.infer<typeof DeploymentVersionPinV1Schema>;
export const DeploymentVersionAssignmentV1Schema = DeploymentVersionPinV1Schema.extend({ round: revision });
export type DeploymentVersionAssignmentV1 = z.infer<typeof DeploymentVersionAssignmentV1Schema>;
export const DeploymentVersionAnswerInputV1Schema = z.object({
    path: z.string().startsWith('/'), consent: z.enum(['allowed', 'refused', 'unknown']),
    facts: z.optional(DeploymentVersionVisitorFactsV1Schema),
    visitorId: identifier.optional(), pins: z.array(DeploymentVersionPinV1Schema).default([]),
}).strict();
export type DeploymentVersionAnswerInputV1 = z.infer<typeof DeploymentVersionAnswerInputV1Schema>;
export const DeploymentVersionAudienceFactsV1Schema = z.object({
    personId: identifier.optional(),
    groups: z.array(audienceGroup).default([]),
}).strict();
export type DeploymentVersionAudienceFactsV1 = z.infer<typeof DeploymentVersionAudienceFactsV1Schema>;
export const DeploymentVersionTrustedAnswerInputV1Schema = DeploymentVersionAnswerInputV1Schema.extend({
    audience: DeploymentVersionAudienceFactsV1Schema,
});
export const DeploymentVersionDecisionReasonV1Schema = z.enum(['off', 'team', 'person', 'group', 'visitors', 'share', 'everyone', 'test', 'noRule']);
export type DeploymentVersionDecisionReasonV1 = z.infer<typeof DeploymentVersionDecisionReasonV1Schema>;

const answerVersion = z.object({
    key: storedText, revision, versionId: identifier, value: DeploymentVersionValueV1Schema,
    assignment: DeploymentVersionAssignmentV1Schema.optional(),
    retainedPin: DeploymentVersionPinV1Schema.optional(),
}).strict();
export const DeploymentVersionAnswerV1Schema = z.object({
    visitorId: identifier.optional(), versions: z.array(answerVersion),
}).strict();
export type DeploymentVersionAnswerV1 = z.infer<typeof DeploymentVersionAnswerV1Schema>;

const contentRef = z.object({ artifactId: identifier, headerVersion: revision, bodyVersion: revision }).strict();
export const DeploymentVersionDraftDesignLinkV1Schema = z.object({
    versionId: identifier, ref: CanvasArtifactRefV1Schema, revision: ArtifactRevisionV1Schema, buildNumber: revision.optional(),
    frameId: z.optional(CanvasDesignIdV1Schema),
}).strict();
export type DeploymentVersionDraftDesignLinkV1 = z.infer<typeof DeploymentVersionDraftDesignLinkV1Schema>;

const draftNamedLink = z.object({ id: identifier, title: z.string().optional() }).strict();
export const DeploymentVersionDraftLinksV1Schema = z.object({
    session: draftNamedLink.optional(),
    pullRequest: z.object({ url: z.url({ protocol: /^https?$/i }), providerId: identifier }).strict().optional(),
    designs: z.array(DeploymentVersionDraftDesignLinkV1Schema)
        .refine(designs => new Set(designs.map(design => design.versionId)).size === designs.length, 'Save one Design per version').optional(),
    release: draftNamedLink.optional(),
}).strict();
export type DeploymentVersionDraftLinksV1 = z.infer<typeof DeploymentVersionDraftLinksV1Schema>;

export const DeploymentVersionPageEventV1Schema = z.object({
    versionId: identifier, ruleId: identifier, name: identifier, meaning: z.string().nullable(),
    address: z.url({ protocol: /^https?$/ }), pathIndex: time,
}).strict();
export type DeploymentVersionPageEventV1 = z.infer<typeof DeploymentVersionPageEventV1Schema>;

export const deploymentVersionCountedMeasureIdV1 = {
    goal: 'goal',
    exploratory: (index: number) => `exploratory:${index}`,
    limit: (index: number) => `limit:${index}`,
} as const;

export const deploymentVersionCountedMeasureUnitV1 = {
    rate: 'rate',
    frequency: 'count',
    amount: 'amount',
    latency: 'ms',
} as const;
const currencyCode = /^[A-Z]{3}$/;

/** An amount may name its currency. No other unit is free, so nobody's own words stand in a counted plan. */
export function isDeploymentVersionCountedMeasureUnitV1({ kind, unit }: Readonly<{ kind: keyof typeof deploymentVersionCountedMeasureUnitV1; unit: string }>): boolean {
    return unit === deploymentVersionCountedMeasureUnitV1[kind] || (kind === 'amount' && currencyCode.test(unit));
}

const comparisonDecision = z.enum(['manual', 'automatic']);
const pageEditorEntry = z.strictObject({
    id: identifier,
    by: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('person'), accountId: identifier.optional() }),
        z.strictObject({ kind: z.literal('agent'), sessionId: identifier, agentId: identifier, turnId: identifier }),
    ]),
    hidden: z.boolean(),
    device: z.enum(['both', 'computers', 'phones']),
    allMatches: z.boolean().optional(),
    allTarget: z.optional(DeploymentPageTargetV1Schema),
    partKind: z.enum(['heading', 'text', 'link', 'image', 'button', 'box', 'form']).nullable(),
    partName: z.string().nullable(),
    payload: z.union([
        DeploymentPageEditPayloadV1Schema,
        z.strictObject({ kind: z.literal('css'), text: z.string() }),
        z.strictObject({ kind: z.literal('script'), start: z.string(), cleanup: z.string() }),
        z.strictObject({ kind: z.literal('event'), rule: DeploymentPageEventRulePayloadV1Schema }),
    ]),
});
export const DEPLOYMENT_PAGE_EDITOR_VERSION_IDS_V1 = ['a', 'b', 'c', 'd'] as const;
export const PageEditorDraftPromptContextV1Schema = z.strictObject({
    serverId: identifier, projectSourceId: identifier, environmentId: identifier, key: storedText,
    versionId: z.enum(DEPLOYMENT_PAGE_EDITOR_VERSION_IDS_V1).nullable(), revision: revision.nullable(),
});
export type PageEditorDraftPromptContextV1 = z.infer<typeof PageEditorDraftPromptContextV1Schema>;

const pageEditorVersion = z.strictObject({
    id: z.enum(DEPLOYMENT_PAGE_EDITOR_VERSION_IDS_V1), name: z.string().optional(), entries: z.array(pageEditorEntry),
});
const pageEditorDraft = z.strictObject({
    pageAddress: z.url({ protocol: /^https?$/ }),
    where: z.union([z.literal('thisPage'), z.strictObject({ pattern: z.string() })]),
    versions: z.array(pageEditorVersion),
});
export const DeploymentVersionDraftV1Schema = z.object({
    title: z.string().nullable(), sentence: z.string().nullable(),
    choices: z.array(z.object({ id: identifier, name: z.string(), sentence: z.string().nullable() }).strict()),
    links: DeploymentVersionDraftLinksV1Schema.optional(),
    pages: z.array(DeploymentPageVersionDraftV1Schema).optional(),
    pageEvents: z.array(DeploymentVersionPageEventV1Schema).optional(),
    pageAddress: z.url({ protocol: /^https?$/ }).optional(),
    testReading: z.strictObject({
        decision: comparisonDecision,
        allocationRevision: revision.optional(),
        comparison: asProtocolZod(AnalyticsVersionComparisonOperandsV1Schema),
        measures: z.record(identifier, z.strictObject({
            title: z.string(),
            kind: asProtocolZod(AnalyticsVersionComparisonMeasureKindV1Schema),
        })).optional(),
    }).optional(),
    // Authoring metadata stays in the private draft. Serving receives only the sealed files.
    pageEditor: pageEditorDraft.optional(),
}).strict();
export type DeploymentVersionDraftV1 = z.infer<typeof DeploymentVersionDraftV1Schema>;
const pageEditorActionDraft = pageEditorDraft.extend({
    versions: z.array(pageEditorVersion.extend({
        entries: z.array(pageEditorEntry.extend({
            by: pageEditorEntry.shape.by.optional().describe('Omit for edits saved by an Agent. The host sets the calling Agent as author.'),
        })),
    })),
});
const writeFields = { serverId: identifier, environmentId: identifier, key: storedText, expectedRevision: revision };
const deploymentVersionOriginBinding = z.union([
    z.strictObject({ origin, domainId: identifier }),
    z.strictObject({ origin, deploymentId: identifier.describe('The active provider deployment reporting this built-in address.') }),
]);
export type DeploymentVersionOriginBindingV1 = z.infer<typeof deploymentVersionOriginBinding>;
const publicationFields = {
    expectedRevision: revision.nullable(),
    serving: DeploymentVersionPublicationV1Schema,
    originDomains: z.array(deploymentVersionOriginBinding).optional(),
    pageFiles: z.array(DeploymentPageVersionDraftV1Schema).optional(),
};
const startPublication = z.strictObject(publicationFields);
export type DeploymentVersionStartPublicationV1 = z.infer<typeof startPublication>;
export type DeploymentVersionSaveInputV1 = z.infer<typeof DeploymentVersionSaveInputV1Schema>;
export const DeploymentVersionSaveActionInputV1Schema = z.object({
    ...writeFields, ...publicationFields, serving: publicationFields.serving.optional(),
    content: contentRef.optional(), draft: DeploymentVersionDraftV1Schema.extend({ pageEditor: pageEditorActionDraft.optional() }).optional(),
    keepOnPurpose: z.boolean().optional(),
}).strict().refine(value => !value.content || !value.draft, 'Use either a draft or an Artifact revision')
    .refine(value => !!(value.serving || value.content || value.draft || value.keepOnPurpose !== undefined), 'Supply published values, a preference or a private draft')
    .refine(value => !value.pageFiles || !!value.serving, 'Page files require a publication');
export type DeploymentVersionSaveActionInputV1 = z.infer<typeof DeploymentVersionSaveActionInputV1Schema>;
export const DeploymentVersionSaveInputV1Schema = DeploymentVersionSaveActionInputV1Schema.safeExtend({
    draft: DeploymentVersionDraftV1Schema.optional(),
});
export const DeploymentVersionHostedCountedPlanV1Schema = z.strictObject({
    decision: comparisonDecision, comparison: asProtocolZod(AnalyticsBoundVersionComparisonV1Schema),
});
const startCountedPlan = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('hosted'), decision: comparisonDecision, comparison: asProtocolZod(AnalyticsVersionComparisonOperandsV1Schema), content: contentRef.optional() }),
    z.strictObject({ kind: z.literal('collector'), content: contentRef }),
]);
export const DeploymentVersionCountedResultsV1Schema = z.array(z.strictObject({
    result: asProtocolZod(AnalyticsVersionComparisonResultV1Schema),
    interruptedPeriod: z.strictObject({ fromMs: time, toMs: time }).optional(),
    mainGoal: z.optional(asProtocolZod(AnalyticsVersionComparisonMeasureV1Schema)),
    operands: z.optional(asProtocolZod(AnalyticsBoundVersionComparisonV1Schema)),
    choice: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('ask') }),
        z.strictObject({ kind: z.literal('record') }),
        z.strictObject({ kind: z.literal('keep'), versionId: identifier }),
    ]),
}));
export type DeploymentVersionCountedResultV1 = z.infer<typeof DeploymentVersionCountedResultsV1Schema>[number];
const firstRoundDuration = z.strictObject({
    enrollmentMs: time.positive(), readingDelayMs: time, totalMs: time.positive(),
}).refine(({ enrollmentMs, readingDelayMs, totalMs }) => enrollmentMs + readingDelayMs <= totalMs);

export const DeploymentVersionStartInputV1Schema = z.object({
    ...writeFields, shares, ...testTiming, ...deploymentVersionTestScopeFieldsV1, ruleId: identifier.optional(), counted: startCountedPlan.optional(),
    publication: startPublication.optional(),
    content: contentRef.optional(),
    startsAtMs: time.optional(),
    firstRoundDuration: firstRoundDuration.optional(),
}).strict().refine(deploymentVersionTestScopeIsValidV1, 'Choose one visitor audience')
    .refine(({ newVisitorsUntilMs, resultOnMs, endsAtMs, startsAtMs, firstRoundDuration }) => firstRoundDuration
    ? newVisitorsUntilMs === null && resultOnMs === null && endsAtMs === undefined && startsAtMs === undefined
    : deploymentVersionOuterEndIsValidV1(resultOnMs, endsAtMs))
    .refine(({ content, counted, publication }) => !content || (!counted && !!publication),
        'Use a private content reference with an uncounted publication');
export const DeploymentVersionPauseInputV1Schema = z.object({ ...writeFields, enrollmentPaused: z.boolean() }).strict();
export const DeploymentVersionStopInputV1Schema = z.object({ ...writeFields, allocationRevision: revision.optional() }).strict();
export const DeploymentVersionKeepInputV1Schema = z.object({ ...writeFields, versionId: identifier }).strict();
export const DeploymentVersionTurnOffInputV1Schema = z.object(writeFields).strict();
const stepPercents = z.array(percent).min(1)
    .refine(items => items.every((value, index) => index === 0 || value > items[index - 1]!), 'Expected strictly increasing percents');
const versionStepFields = { ruleId: identifier, versionId: identifier, percents: stepPercents };
const stepGuardFields = {
    measure: AnalyticsVersionComparisonLimitV1Schema.shape.measure,
    permittedWorsening: AnalyticsVersionComparisonLimitV1Schema.shape.permittedWorsening,
};
const stepGuards = z.array(AnalyticsVersionComparisonLimitV1Schema)
    .refine(guards => new Set(guards.map(({ measure }) => measure.id)).size === guards.length);
const stepSettings = { ...versionStepFields, guards: stepGuards.optional() };
const versionStepsInput = z.union([
    z.strictObject({ ...stepSettings, advance: z.literal('manual').optional() }),
    z.strictObject({ ...stepSettings, advance: z.literal('automatic'), dueAtMs: time }),
]);
export type DeploymentVersionStepsInputV1 = z.infer<typeof versionStepsInput>;

export const DeploymentVersionStepGuardReadingV1Schema = z.strictObject({
    measure: stepGuardFields.measure,
    judgment: AnalyticsVersionComparisonLimitJudgmentV1Schema,
    original: z.strictObject({ versionId: identifier, value: z.number().nullable(), people: z.number().int().nonnegative() }),
    challenger: z.strictObject({ versionId: identifier, value: z.number().nullable(), people: z.number().int().nonnegative() }),
});
export type DeploymentVersionStepGuardReadingV1 = z.infer<typeof DeploymentVersionStepGuardReadingV1Schema>;

const stepHold = z.enum([DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1, 'no_reading', 'uncertain', 'evidence_gap',
    'evidence_unavailable', 'restored']);
const stepReading = {
    lookedAtMs: time.nullable(),
    nextLookAtMs: time.nullable(),
    readings: z.array(DeploymentVersionStepGuardReadingV1Schema),
    hold: stepHold.nullable(),
};
const versionStepAudience = z.union([
    z.strictObject({ kind: z.literal('share'), versionId: identifier, percent }),
    z.strictObject({ kind: z.literal('everyone'), versionId: identifier }),
    z.strictObject({ kind: z.literal('off'), versionId: identifier, percent: percent.optional() }),
    z.strictObject({ kind: z.literal('off') }),
]);
export type DeploymentVersionStepAudienceV1 = z.infer<typeof versionStepAudience>;
export const DeploymentVersionStoredStepsV1Schema = z.strictObject({
    ...stepSettings, previous: z.array(versionStepAudience),
    collectorGaps: z.array(AnalyticsVersionComparisonGapV1Schema).optional(),
    advance: z.enum(['manual', 'automatic']).optional(), dueAtMs: time.optional(), requesterAccountId: identifier.optional(),
    look: z.strictObject({
        ...stepReading, publishedRevision: revision, publishedAtMs: time,
        rule: DeploymentVersionRuleV1Schema, baselineVersionId: identifier,
        gaps: z.array(AnalyticsVersionComparisonGapV1Schema),
    }).optional(),
});
export type DeploymentVersionStoredStepsV1 = z.infer<typeof DeploymentVersionStoredStepsV1Schema>;
export const DeploymentVersionStepsViewV1Schema = z.strictObject({
    ...versionStepFields, advance: z.enum(['manual', 'automatic']), activeIndex: z.number().int().nonnegative().nullable(),
    restore: versionStepAudience.nullable(), hold: stepHold.nullable(), dueAtMs: time.optional(),
    comparison: z.optional(DeploymentVersionFlagStepComparisonV1Schema),
    guards: z.array(z.strictObject({
        ...stepGuardFields,
        last: DeploymentVersionStepGuardReadingV1Schema.nullable(),
    })).optional(),
    lookedAtMs: time.nullable().optional(), nextLookAtMs: time.nullable().optional(),
});
export type DeploymentVersionStepsViewV1 = z.infer<typeof DeploymentVersionStepsViewV1Schema>;
/** How long a step waits before it goes on by itself, unless somebody set another time. */
export const DEPLOYMENT_VERSION_STEP_WAIT_MS_V1 = 24 * 60 * 60_000;
export const DeploymentVersionMoveStepInputV1Schema = z.strictObject({
    ...writeFields, expectedRevision: revision, direction: z.enum(['back', 'on']),
});
export const DeploymentVersionSetAudienceInputV1Schema = z.strictObject({
    ...writeFields, rules: z.array(DeploymentVersionRuleV1Schema), steps: versionStepsInput.optional(),
    copyFromEnvironmentId: identifier.optional(),
});
export const DeploymentVersionWriteResultV1Schema = z.object({
    environmentId: identifier, key: storedText, revision,
    testId: identifier.optional(), round: revision.optional(), allocationRevision: revision.optional(),
    endsAtMs: time.optional(), readingAt: z.iso.datetime().optional(),
}).strict();
export const DeploymentVersionStartResultV1Schema = DeploymentVersionWriteResultV1Schema.extend({
    testId: identifier, round: revision, allocationRevision: revision,
});
export const DeploymentVersionAskInputV1Schema = z.object({ serverId: identifier, environmentId: identifier, key: storedText }).strict();
export const DeploymentVersionAskResultV1Schema = z.object({ status: z.enum(['asked', 'alreadyAsked']) }).strict();
export const DeploymentVersionListInputV1Schema = z.object({
    serverId: identifier, projectSourceId: identifier, includeAskable: z.literal(true).optional(),
    includeCountedDetails: z.literal(true).optional(), includeSteps: z.literal(true).optional(),
    includeStepGuards: z.literal(true).optional(),
    includeAskedBy: z.literal(true).optional(),
}).strict();

const deploymentVersionRestrictedAudience = z.strictObject({
    rule: DeploymentVersionRuleV1Schema,
    groups: z.array(audienceGroup),
});

export const DeploymentVersionAudienceViewV1Schema = z.object({
    us: z.boolean().default(false),
    people: z.array(z.object({ id: identifier, name: z.string().nullable() }).strict()),
    groups: z.array(audienceGroup), share: percent,
    visitors: z.array(DeploymentVersionVisitorSelectionV1Schema).optional(),
    restricted: z.array(deploymentVersionRestrictedAudience).optional(),
}).strict();

export function projectDeploymentVersionAudiencesV1(
    publication: Pick<DeploymentVersionServingV1, 'rules' | 'originalVersionId'>,
    names: ReadonlyMap<string, string>,
) {
    // A scoped rule that serves the original can override a changed version for part of its audience.
    const changes = publication.rules.filter(rule => rule.versionId !== publication.originalVersionId);
    const on = changes.filter(rule => !rule.off);
    const off = publication.rules.filter(rule => rule.versionId === publication.originalVersionId ? rule.within !== undefined : rule.off);
    return {
        audience: projectDeploymentVersionAudience(on, names),
        offFor: off.length ? projectDeploymentVersionAudience(off, names) : null,
    };
}

/** A group is known by its ID alone, until the site has sent its name. */
export function projectDeploymentVersionAudienceGroupsV1(ids: Iterable<string>, names: ReadonlyMap<string, string>): Array<{ id: string; name: string }> {
    return Array.from(new Set(ids), id => ({ id, name: names.get(id) ?? id }));
}

function projectDeploymentVersionAudience(
    rules: readonly DeploymentVersionRuleV1[],
    names: ReadonlyMap<string, string>,
): z.infer<typeof DeploymentVersionAudienceViewV1Schema> {
    const people = new Set<string>();
    const groups = new Set<string>();
    const visitors: DeploymentVersionVisitorSelectionV1[] = [];
    const restricted: z.infer<typeof deploymentVersionRestrictedAudience>[] = [];
    let us = false;
    let share: number | undefined;
    let everyone = false;
    for (const rule of rules) {
        if (rule.within) {
            restricted.push({ rule, groups: projectDeploymentVersionAudienceGroupsV1(deploymentVersionRuleGroupIdsV1(rule), names) });
            continue;
        }
        if (rule.kind === 'team') us = true;
        if (rule.kind === 'person') for (const id of rule.personIds) people.add(id);
        if (rule.kind === 'group') for (const id of rule.groupIds) groups.add(id);
        if (rule.kind === 'visitors') visitors.push(rule.visitors);
        if (rule.kind === 'everyone') everyone = true;
        if (rule.kind === 'share') share ??= rule.percent;
    }
    return { us, people: [...people].map(id => ({ id, name: null })),
        groups: projectDeploymentVersionAudienceGroupsV1(groups, names), ...(visitors.length ? { visitors } : {}),
        ...(restricted.length ? { restricted } : {}), share: share ?? (everyone ? 100 : 0) };
}

export { DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 } from './deploymentVersionRefusalsV1.js';

const deploymentVersionListAddress = {
    environmentId: identifier, environmentName: identifier, production: z.boolean(), key: storedText,
};
export const DeploymentVersionCountedCloseRefusalV1Schema = z.enum([
    'hosted_analytics_writes_pending',
    'hosted_analytics_not_configured',
    'analytics_store_unavailable',
    'deployment_version_evidence_changed',
    'cloud_occurrence_superseded',
]);
export type DeploymentVersionCountedCloseRefusalV1 = z.infer<typeof DeploymentVersionCountedCloseRefusalV1Schema>;

export const DeploymentVersionAskerV1Schema = z.enum(['website', 'phone', 'server']);
export type DeploymentVersionAskerV1 = z.infer<typeof DeploymentVersionAskerV1Schema>;

export const DeploymentVersionReadableItemV1Schema = z.object({
    ...deploymentVersionListAddress, mayChange: z.literal(true),
    revision, serving: DeploymentVersionServingV1Schema.nullable(), content: contentRef.nullable(),
    changedAtMs: time,
    latestPublication: z.object({ revision, accountId: identifier.nullable(), publishedAtMs: time }).strict().nullable().optional(),
    lastAskedOnDay: z.string().nullable(),
    askedBy: z.array(DeploymentVersionAskerV1Schema).optional(),
    changedByName: z.string().nullable().optional(), keptOnPurpose: z.boolean().optional(),
    audience: DeploymentVersionAudienceViewV1Schema.optional(), offFor: DeploymentVersionAudienceViewV1Schema.nullable().optional(),
    countedPlan: DeploymentVersionHostedCountedPlanV1Schema.optional(),
    steps: DeploymentVersionStepsViewV1Schema.optional(),
    countedResults: DeploymentVersionCountedResultsV1Schema.optional(),
    countedClosePending: z.literal(true).optional(),
    countedCloseUnavailable: z.literal(true).optional(),
    countedCloseRefusal: DeploymentVersionCountedCloseRefusalV1Schema.optional(),
    testGroups: z.array(audienceGroup).optional(),
}).strict();
export type DeploymentVersionReadableItemV1 = z.infer<typeof DeploymentVersionReadableItemV1Schema>;

export const DeploymentVersionUnreadableItemV1Schema = z.object({
    environmentId: identifier, mayChange: z.literal(false),
    askable: z.array(z.object({ key: storedText, asked: z.literal(true).optional() }).strict()).optional(),
}).strict();
export type DeploymentVersionUnreadableItemV1 = z.infer<typeof DeploymentVersionUnreadableItemV1Schema>;

export const DeploymentVersionListResultV1Schema = z.object({
    supportsSteps: z.literal(true).optional(),
    items: z.array(z.discriminatedUnion('mayChange', [DeploymentVersionReadableItemV1Schema, DeploymentVersionUnreadableItemV1Schema])),
}).strict();

export function deploymentVersionTargetsExistV1(serving: DeploymentVersionServingV1): boolean {
    const versions = new Set(serving.versions.map(version => version.id));
    const rules = new Set(serving.rules.map(rule => rule.id));
    return versions.size === serving.versions.length && rules.size === serving.rules.length
        && versions.has(serving.originalVersionId) && serving.rules.every(rule => versions.has(rule.versionId))
        && (!serving.test || (rules.has(serving.test.ruleId) && serving.test.shares.every(share => versions.has(share.versionId))
            && (!serving.test.keptVersionId || versions.has(serving.test.keptVersionId))));
}

function draw(parts: readonly (string | number)[]): number {
    let hash = 0x811c9dc5;
    const seed = JSON.stringify(parts);
    for (let index = 0; index < seed.length; index += 1) {
        hash = Math.imul(hash ^ seed.charCodeAt(index), 0x01000193);
    }
    hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
    hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
    return ((hash ^ (hash >>> 16)) >>> 0) / 0x1_0000_0000 * 100;
}

function drawDeploymentVersionShare(key: string, ruleId: string, visitorId: string): number {
    return draw([key, 'rule', ruleId, visitorId]);
}

export type DeploymentVersionDecisionAudienceV1 = DeploymentVersionAudienceFactsV1 & Readonly<{ team?: boolean }>;

const rulePriority = { team: 0, person: 1, group: 2, visitors: 2, share: 3, everyone: 4 } as const;

export function deploymentVersionOuterEndReachedV1(test: Pick<NonNullable<DeploymentVersionServingV1['test']>, 'endsAtMs'>, nowMs: number): boolean {
    return test.endsAtMs !== undefined && nowMs >= test.endsAtMs;
}

export function deploymentVersionReadingReachedV1(test: NonNullable<DeploymentVersionServingV1['test']>, nowMs: number): boolean {
    return test.state === 'finished' || (test.resultOnMs !== null && nowMs >= test.resultOnMs);
}

export function deploymentVersionEnrollmentClosedV1(test: NonNullable<DeploymentVersionServingV1['test']>, nowMs: number): boolean {
    return deploymentVersionReadingReachedV1(test, nowMs)
        || (test.newVisitorsUntilMs !== null && nowMs >= test.newVisitorsUntilMs);
}

export function decideDeploymentVersionV1(
    row: { key: string; revision: number; serving: DeploymentVersionServingV1 },
    visitor: DeploymentVersionAnswerInputV1,
    nowMs: number,
    audience?: DeploymentVersionDecisionAudienceV1,
) {
    const { key, revision: rowRevision, serving } = row;
    const { test: storedTest, originalVersionId } = serving;
    const visitorId = !audience?.team && visitor.consent === 'allowed' ? visitor.visitorId : undefined;
    let test = storedTest && nowMs >= storedTest.startedAtMs
        && (storedTest.state === 'running' || storedTest.state === 'finished') ? storedTest : undefined;
    const matchingGroup = (ids: readonly string[]) => audience?.groups.find(group => ids.includes(group.id));
    const matchesVisitors = (selection: NonNullable<DeploymentVersionTestScopeV1['visitors']>) => {
        const [dimension, value] = deploymentVersionVisitorSelectionEntryV1(selection);
        return (dimension === 'device' || visitor.consent === 'allowed') && visitor.facts?.[dimension] === value;
    };
    // Whoever the test isn't for gets what they would without it, also after its end.
    if (test && ((test.visitors && !matchesVisitors(test.visitors)) || (test.groupIds && !matchingGroup(test.groupIds))
        || (test.participation !== undefined && (visitorId === undefined || draw([key, 'takesPart', test.id, visitorId]) >= test.participation)))) {
        test = undefined;
    }
    const continuedShareRuleId = visitorId === undefined ? undefined : test?.continuedShareRuleId;
    let rule: DeploymentVersionRuleV1 | undefined;
    function selected(versionId: string, reason: DeploymentVersionDecisionReasonV1, groupName: string | null = null,
        assignment?: DeploymentVersionAssignmentV1, retainedPin?: DeploymentVersionPinV1) {
        const version = serving.versions.find(candidate => candidate.id === versionId);
        return version ? {
            key, revision: rowRevision, versionId, value: version.value,
            ...(assignment ? { assignment } : {}), ...(retainedPin ? { retainedPin } : {}), reason, groupName,
            ...(rule?.within ? { ruleId: rule.id } : {}),
        } : undefined;
    }
    let groupName: string | null = null;
    for (const candidate of serving.rules) {
        if (candidate.id === continuedShareRuleId) continue;
        if (rule && rulePriority[rule.kind] <= rulePriority[candidate.kind]) continue;
        if (candidate.within?.scopes.some(scope => 'groupIds' in scope
            ? !matchingGroup(scope.groupIds) : !matchesVisitors(scope.visitors))) continue;
        const group = candidate.kind === 'group' ? matchingGroup(candidate.groupIds) : undefined;
        const matches = candidate.kind === 'team' ? audience?.team === true
            : candidate.kind === 'person' ? audience?.personId && candidate.personIds.includes(audience.personId)
            : candidate.kind === 'group' ? group !== undefined
            : candidate.kind === 'visitors' ? matchesVisitors(candidate.visitors)
            : candidate.kind === 'share' ? candidate.percent === 100
                || (visitorId !== undefined && drawDeploymentVersionShare(key, candidate.within?.shareBucketId ?? candidate.id, visitorId) < candidate.percent)
            : true;
        if (!matches) continue;
        rule = candidate;
        groupName = group?.name ?? (candidate.kind === 'visitors' ? deploymentVersionVisitorSelectionEntryV1(candidate.visitors)[1] : null);
        if (candidate.kind === 'team') break;
    }
    if (!rule) return selected(originalVersionId, 'noRule');
    const ordinary = ordinaryVersionForRule(serving, rule);
    const reason = rule.off ? 'off' : rule.kind;
    // Without consent nobody takes part, so the test's dates don't change what they see either.
    if (!test || test.ruleId !== rule.id || visitorId === undefined) return selected(ordinary, reason, groupName);
    const readingReached = deploymentVersionReadingReachedV1(test, nowMs);
    const untilMs = test.endsAtMs ?? test.resultOnMs;
    if (deploymentVersionOuterEndReachedV1(test, nowMs)
        || (readingReached && test.endsAtMs === undefined)) {
        return selected(test.fallbackVersionId ?? originalVersionId, 'test', groupName);
    }

    const testVisitorId = computeCanonicalDomainSeparatedDigest('happier-deployment-test-visitor-v1', [test.id, visitorId]);
    const belongsToVisitor = (pin: DeploymentVersionPinV1) =>
        pin.testId === test.id && (pin.visitorId === testVisitorId || pin.visitorId === visitorId);
    const firstAllocation = test.reweightedFromAllocationRevision;
    const retained = firstAllocation === undefined ? undefined : visitor.pins.find(pin =>
        belongsToVisitor(pin)
        && pin.allocationRevision >= firstAllocation && pin.allocationRevision < test.allocationRevision);
    if (retained) {
        const versionId = test.shares.some(share => share.versionId === retained.versionId && share.percent > 0)
            ? retained.versionId : (test.fallbackVersionId ?? originalVersionId);
        return selected(versionId, 'test', groupName, undefined, { ...retained, untilMs });
    }

    let versionId: string | undefined;
    if (continuedShareRuleId !== undefined) {
        const challenger = test.shares.find(share => share.versionId !== originalVersionId);
        const bucket = drawDeploymentVersionShare(key, continuedShareRuleId, visitorId);
        versionId = challenger && bucket < challenger.percent ? challenger.versionId : originalVersionId;
    } else {
        let bucket = draw([key, 'test', test.id, test.allocationRevision, visitorId]);
        versionId = test.shares.find(share => {
            bucket -= share.percent;
            return bucket < 0;
        })?.versionId;
    }
    if (!versionId) return selected(ordinary, reason, groupName);
    const pin = visitor.pins.find(pin => belongsToVisitor(pin)
        && pin.allocationRevision === test.allocationRevision && pin.versionId === versionId);
    if (readingReached && pin) return selected(versionId, 'test', groupName, undefined, { ...pin, untilMs });
    if (!pin && (test.enrollmentPaused || deploymentVersionEnrollmentClosedV1(test, nowMs))) {
        return selected(test.fallbackVersionId ?? originalVersionId, 'test', groupName);
    }
    return selected(versionId, 'test', groupName, {
        testId: test.id, visitorId: pin?.visitorId ?? testVisitorId, versionId, round: test.round,
        allocationRevision: test.allocationRevision, untilMs,
    });
}

export const DEPLOYMENT_VERSION_ANSWER_HTTP_PATH_V1 = '/v1/deployments/environments/:environmentId/versions/answer';
export const DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1 = '/v1/deployments/versions/list';
export const DEPLOYMENT_VERSION_ASK_HTTP_PATH_V1 = '/v1/deployments/environments/:environmentId/versions/ask';

export const DeploymentVersionAudienceChoicesV1Schema = z.object({
    groups: z.array(audienceGroup),
}).strict();
export const DeploymentVersionExplanationInputV1Schema = z.object({
    serverId: identifier, key: storedText, path: DeploymentVersionAnswerInputV1Schema.shape.path,
    team: z.boolean().optional(), personId: identifier.optional(), visitorId: identifier.optional(), groupIds: z.array(storedText).optional(),
}).strict();
export const DeploymentVersionExplanationV1Schema = z.object({
    versionId: identifier, reason: DeploymentVersionDecisionReasonV1Schema, groupName: storedText.nullable(), ruleId: identifier.optional(),
    ruleRevision: z.number().int().positive(), ranAtMs: z.number().int(),
}).strict();

export const DEPLOYMENT_VERSION_AUDIENCE_CHOICES_HTTP_PATH_V1 = '/v1/deployments/environments/:environmentId/versions/audience-choices';
export const DEPLOYMENT_VERSION_EXPLANATION_HTTP_PATH_V1 = '/v1/deployments/environments/:environmentId/versions/explanation';

export const DEPLOYMENT_VERSION_NOTICE_PREFERENCES_HTTP_PATH_V1 = '/v1/deployments/environments/:environmentId/versions/notice-preferences';
export const DeploymentVersionNoticeChoicesV1Schema = z.strictObject({
    answer: z.boolean(), worse: z.boolean(), few: z.boolean(),
});
export const DeploymentVersionNoticePreferencesInputV1Schema = z.strictObject({
    serverId: identifier, environmentId: identifier, key: storedText, testId: identifier,
    choices: DeploymentVersionNoticeChoicesV1Schema.optional(),
});
export const DeploymentVersionNoticePreferencesResultV1Schema = z.strictObject({
    ok: z.literal(true), choices: DeploymentVersionNoticeChoicesV1Schema.nullable(),
});

export const DEPLOYMENT_VERSION_HISTORY_HTTP_PATH_V1 = '/v1/deployments/environments/:environmentId/versions/history';
export const DeploymentVersionHistoryInputV1Schema = z.strictObject({
    serverId: identifier, key: storedText, includeSteps: z.literal(true).optional(), includeStepGuards: z.literal(true).optional(),
});
export const DeploymentVersionStepHistoryKindV1Schema = z.enum(['stepAdvanced', 'stepRestored', 'stepsEnded', 'stepGuardRestored']);
export type DeploymentVersionStepHistoryKindV1 = z.infer<typeof DeploymentVersionStepHistoryKindV1Schema>;
export const DeploymentVersionHistoryKindV1Schema = z.enum([
    'created', 'started', 'paused', 'resumed', 'stopped', 'audience', 'turnedOff', 'kept', 'value', 'other',
]);
export type DeploymentVersionHistoryKindV1 = z.infer<typeof DeploymentVersionHistoryKindV1Schema>;
export const DeploymentVersionHistoryResultV1Schema = z.object({
    items: z.array(z.object({ id: identifier, atMs: time, byName: z.string().nullable(),
        kind: DeploymentVersionHistoryKindV1Schema, audience: DeploymentVersionAudienceViewV1Schema.nullable(),
        stepKind: DeploymentVersionStepHistoryKindV1Schema.optional(),
        guardReading: DeploymentVersionStepGuardReadingV1Schema.optional(),
        testScope: DeploymentVersionTestScopeV1Schema.optional() }).strict()),
}).strict();

export const DEPLOYMENT_VERSION_ONLY_US_OPEN_HTTP_PATH_V1 = '/v1/deployments/environments/:environmentId/versions/only-us/open';
export const DEPLOYMENT_VERSION_ONLY_US_EXCHANGE_HTTP_PATH_V1 = '/v1/deployments/environments/:environmentId/versions/only-us/exchange';
export const DEPLOYMENT_VERSION_ONLY_US_FRAGMENT_V1 = 'happier-only-us';
export const DeploymentVersionOnlyUsOpenInputV1Schema = z.object({ url: z.url({ protocol: /^https?$/ }) }).strict();
export const DeploymentVersionOnlyUsOpenResultV1Schema = DeploymentVersionOnlyUsOpenInputV1Schema;
export const DeploymentVersionOnlyUsOpenResultV1AnswerSchema: typeof DeploymentVersionOnlyUsOpenResultV1Schema =
  createAnswerReadSchema(DeploymentVersionOnlyUsOpenResultV1Schema);
export const DeploymentVersionOnlyUsExchangeInputV1Schema = z.object({ code: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();
export const DeploymentVersionOnlyUsExchangeResultV1Schema = z.object({ proof: identifier }).strict();
export const DeploymentVersionBrowserAnswerInputV1Schema = DeploymentVersionAnswerInputV1Schema.extend({
    teamProof: identifier.optional(),
});

export function deploymentVersionStartAllocationRevisionV1(expectedRevision: number): number {
    return expectedRevision + 1;
}

export function bindDeploymentVersionComparisonV1(comparison: VersionComparisonOperandsV1,
    admitted: Readonly<{ testId: string; round: number; allocationRevision: number; startedAtMs: number;
        newVisitorsUntilMs: number; resultOnMs: number }>,
): VersionComparisonInputV1 {
    const { testId, round, allocationRevision, startedAtMs, newVisitorsUntilMs, resultOnMs } = admitted;
    return { ...comparison, testId, round, allocationRevision, enrollmentStartsAt: startedAtMs,
        enrollmentEndsAt: newVisitorsUntilMs, evidenceEndsAt: resultOnMs, state: 'running', mode: 'concurrent', gaps: [] };
}
