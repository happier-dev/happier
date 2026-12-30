import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { PUSH_NOTIFICATION_BUNDLED_SOUND_FILES } from '../../push/pushNotificationActions.js';
import type { AttentionPreviewBehavior } from '../../account/settings/attentionDeliveryPolicy.js';
import { EncryptedPushContentV1Schema } from '../../push/encryptedPushContentSchemaV1.js';
import type { ActivitySurfaceItemKind } from '../../account/settings/accountSettings.js';
import {
  readSessionPresentationStateWorkStatusV1,
  readSessionStatusLabelKeyV1,
  SESSION_STATUS_LABEL_KEYS_V1,
  SESSION_WORK_STATUS_BUCKETS_V1,
  SESSION_WORK_STATUS_TONES_V1,
  SessionAwarenessPresentationStateV1Schema,
} from '../../sessions/awareness/presentationV1.js';
import type { NativePermissionChoicesV1, NativePermissionChoiceAvailabilityV1 } from '../../sessions/permissions/nativeChoicesV1.js';
import type { ReviewFindingSeverity } from '../../reviews/reviewFindingClassification.js';
import type { WorkflowRunStepProgressV1 } from '../../workflows/workflowProgressV1.js';
import type { ExecutionRunPublicState } from '../../execution/runs/responseSchemas.js';
import {
  LiveActivityRemoteTargetKindSchema,
  LiveActivityRemoteTransportModeSchema,
  LiveActivityRemoteUpdateEventSchema,
  type LiveActivityRemoteTargetKind,
  type LiveActivityRemoteTransportMode,
  type LiveActivityRemoteUpdateEvent,
} from './remoteUpdateKinds.js';
export {
  LiveActivityRemoteTargetKindSchema,
  LiveActivityRemoteTransportModeSchema,
  LiveActivityRemoteUpdateEventSchema,
  type LiveActivityRemoteTargetKind,
  type LiveActivityRemoteTransportMode,
  type LiveActivityRemoteUpdateEvent,
} from './remoteUpdateKinds.js';
import { buildAgentRequestSemanticSummary, describeAgentRequestSubject, formatAgentRequestAskHeadline, type AgentRequestSemanticSummary } from '../agentRequestSummary.js';

export const HAPPIER_FOCUS_LIVE_ACTIVITY_NAME = 'HappierFocusLiveActivity';

export const LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES = 4096;
export const LIVE_ACTIVITY_ALERT_TITLE_MAX_LENGTH = 120;
export const LIVE_ACTIVITY_ALERT_BODY_MAX_LENGTH = 240;

export const HAPPIER_FOCUS_LIVE_ACTIVITY_LABELS = {
  title: 'Happier',
  openLabel: 'Open',
  inboxLabel: 'Inbox',
  attentionLabel: 'Attention',
} as const;

export const LIVE_ACTIVITY_ASK_TARGET_PREFIX = 'live-activity-ask:';

export function createLiveActivityAskTarget(
  sessionTarget: string, requestId: string, choiceId: string | null, requestCreatedAt?: number,
): string {
  const target = requestCreatedAt === undefined
    ? [sessionTarget, requestId, choiceId]
    : [sessionTarget, requestId, choiceId, requestCreatedAt];
  return LIVE_ACTIVITY_ASK_TARGET_PREFIX + encodeURIComponent(JSON.stringify(target));
}

const LiveActivityAskSchema = lazyZodSchema(() => z.strictObject({
  kind: z.enum(['permission', 'question']),
  requestId: z.string(),
  sinceMs: z.nullable(TimestampMsSchema),
  summary: z.nullable(z.string()),
  choices: z.readonly(z.array(z.strictObject({
    id: z.string(),
    kind: z.enum(['approve', 'deny']),
    labelKey: z.enum(['liveActivity.allowOnce', 'liveActivity.deny']),
    primary: z.boolean(),
    target: z.string(),
  }))),
  replyTarget: z.nullable(z.string()),
}));
export type LiveActivityAsk = z.infer<typeof LiveActivityAskSchema>;

type LiveActivityPermissionChoice = Readonly<{
  id: string;
  decision?: NativePermissionChoicesV1['choices'][number]['decision'];
  scope?: NativePermissionChoicesV1['choices'][number]['scope'];
  availability?: NativePermissionChoiceAvailabilityV1;
}>;

export function selectLiveActivityPermissionChoices<T extends LiveActivityPermissionChoice>(offers: readonly T[]): T[] {
  return offers.filter(choice => choice.availability?.allowed !== false
    && (choice.decision === 'denied' || (choice.decision !== 'abort' && choice.scope === 'once')));
}

/** Compact actions offer only an occurrence grant and a refusal, using the producer's operands. */
export function projectLiveActivityAsk(input: Readonly<{
  sessionId: string;
  serverId?: string | null;
  kind: LiveActivityAsk['kind'];
  requestId: string;
  sinceMs: number | null;
  summary?: string | null;
  tool?: Readonly<{ name: string; input: unknown }>;
  semanticSummary?: AgentRequestSemanticSummary;
  permissionChoices?: readonly LiveActivityPermissionChoice[];
}>): LiveActivityAsk {
  const { kind, requestId, sinceMs } = input;
  const details = input.semanticSummary ?? (input.tool && buildAgentRequestSemanticSummary({
    kind: kind === 'question' ? 'user_action' : 'permission',
    toolName: input.tool.name,
    toolInput: input.tool.input,
  }));
  const summary = (kind === 'question' ? details?.firstQuestionText
    : details && describeAgentRequestSubject(details)) ?? input.summary ?? null;
  const sessionTarget = createActivityLiveSessionTarget(input.sessionId, input.serverId);
  const choices: LiveActivityAsk['choices'][number][] = [];
  let pickedPrimary = false;
  if (kind === 'permission') {
    for (const choice of selectLiveActivityPermissionChoices(input.permissionChoices ?? [])) {
      const deny = choice.decision === 'denied';
      const primary: boolean = !deny && !pickedPrimary;
      if (primary) pickedPrimary = true;
      choices.push({
        id: choice.id,
        kind: deny ? 'deny' : 'approve',
        labelKey: deny ? 'liveActivity.deny' : 'liveActivity.allowOnce',
        primary,
        target: createLiveActivityAskTarget(sessionTarget, requestId, choice.id, sinceMs ?? undefined),
      });
    }
    // Transcript choices and raw offers may arrive ordered differently.
    choices.sort((a, b) => Number(b.kind === 'approve') - Number(a.kind === 'approve'));
  }
  return {
    kind, requestId, sinceMs, summary, choices,
    replyTarget: kind === 'question' ? createLiveActivityAskTarget(sessionTarget, requestId, null) : null,
  };
}

export function createActivityLiveSessionTarget(sessionId: string, serverId?: string | null): string {
  const target = `open-session:${encodeURIComponent(sessionId)}`;
  const home = serverId?.trim();
  return home ? `${target}?serverId=${encodeURIComponent(home)}` : target;
}

export function encodeHappierFocusLiveActivityContent(content: unknown): { name: string; props: string } {
  return { name: HAPPIER_FOCUS_LIVE_ACTIVITY_NAME, props: JSON.stringify(content) };
}

export const HappierFocusLiveActivityAttentionStateSchema = SessionAwarenessPresentationStateV1Schema;
export type HappierFocusLiveActivityAttentionState =
  z.infer<typeof HappierFocusLiveActivityAttentionStateSchema>;

export function countLiveActivityContentBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

export function truncateLiveActivityText(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  if (maxLength <= 0) return '';
  let prefix = value.slice(0, maxLength - 1);
  if (/[\uD800-\uDBFF]$/.test(prefix)) prefix = prefix.slice(0, -1);
  return `${prefix}…`;
}

type FittableActivityContent = Readonly<{
  title: string;
  subtitle: string | null;
  previewText: string | null;
  statusText: string | null;
  askHeadline?: string;
  ask?: Readonly<{ summary: string | null }> | null;
}>;

const fittableTextFields = ['title', 'subtitle', 'previewText', 'statusText', 'askHeadline'] as const;

function projectFittableActivityText<T extends FittableActivityContent>(state: T, length: number): T {
  const next = { ...state };
  for (const field of fittableTextFields) {
    const value = state[field];
    if (typeof value === 'string') Object.assign(next, { [field]: truncateLiveActivityText(value, length) });
  }
  if (state.ask?.summary != null) {
    Object.assign(next, { ask: { ...state.ask, summary: truncateLiveActivityText(state.ask.summary, length) } });
  }
  return next;
}

/** Fits display text to the actual transport encoding, preserving routing and action identities. */
export function fitLiveActivityContent<T extends FittableActivityContent>(
  state: T,
  encode: (value: T) => unknown = value => value,
): T | null {
  const bytes = (value: T) => countLiveActivityContentBytes(encode(value));
  if (bytes(state) <= LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES) return state;
  const project = (length: number) => projectFittableActivityText(state, length);
  let low = 0;
  let high = Math.max(state.ask?.summary?.length ?? 0, ...fittableTextFields.map(field => state[field]?.length ?? 0));
  const minimum = project(low);
  if (bytes(minimum) > LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES) return null;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (bytes(project(middle)) <= LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES) low = middle;
    else high = middle - 1;
  }
  return project(low);
}

export type LocalActivityItemTemplate = 'status' | 'progress' | 'needs_you';

/** On-device presentation facts shared by the Activity, widget and desktop adapters. */
export type LocalActivityPresentationFacts = Readonly<{
  askHeadline?: string;
  askSinceMs?: number;
  decisionsAllowed?: boolean;
  executionRun?: LocalActivityExecutionRunForm;
  otherItems?: readonly Readonly<{
    kind: 'session' | LocalActivityItemDescriptor['kind'];
    glyph: ActivitySurfaceItemKind | 'execution_run';
    form: LocalActivityItemTemplate;
  }>[];
}>;

export function projectLocalActivityAskFacts(
  input: Readonly<{
    sinceMs: number | null;
    semanticSummary?: AgentRequestSemanticSummary;
  }>,
  ceiling: AttentionPreviewBehavior,
  allowActions: boolean,
): Pick<LocalActivityPresentationFacts, 'askHeadline' | 'askSinceMs' | 'decisionsAllowed'> {
  const includePreview = ceiling === 'include_preview';
  const askHeadline = includePreview && input.semanticSummary
    ? formatAgentRequestAskHeadline(input.semanticSummary) : null;
  return {
    ...(askHeadline && { askHeadline }),
    ...(input.sinceMs !== null && { askSinceMs: input.sinceMs }),
    decisionsAllowed: includePreview && allowActions,
  };
}

export type LocalActivityExecutionRunForm = Readonly<{
  parent?: Readonly<{ kind: 'session' | 'execution_run' | 'workflow_run'; id: string; serverId: string }>;
  subagentCount?: number;
  waiting?: boolean;
  stalled?: boolean;
  lastProgressAt?: number;
  children?: readonly Readonly<{ state: 'running' | 'done' | 'waiting' | 'stalled' }>[];
}>;

/** Use observed state and live attention from the Run owner. */
export function projectExecutionRunActivityForm(
  parent: NonNullable<LocalActivityExecutionRunForm['parent']>,
  runs: readonly Pick<ExecutionRunPublicState, 'status' | 'attention'>[],
): LocalActivityExecutionRunForm {
  const children = runs.map(run => ({ state: run.status !== 'running' ? 'done' : run.attention ? 'waiting' : 'running' } as const));
  return { parent, subagentCount: children.length, waiting: children.some(child => child.state === 'waiting'), children };
}

export type LocalActivityItemForm = Readonly<{
  workflow?: Readonly<{
    /** Array positions and indices use the Run summary's zero-based step order. */
    stepNames?: readonly (string | null)[];
    currentStepIndex?: number;
    heldStepIndex?: number;
    failedStepIndex?: number;
  }>;
  review?: Readonly<{
    findingsBySeverity?: Readonly<Partial<Record<ReviewFindingSeverity, number>>>;
    blockingCount?: number;
    verdictOwed: boolean;
    result?: 'reported' | 'settled';
  }>;
  triage?: Readonly<{
    outstanding?: number;
    partial?: true;
    sourceLabel?: string;
    headTitle?: string;
    tailTitles?: readonly string[];
  }>;
  executionRun?: LocalActivityExecutionRunForm;
}>;

export type LocalActivityItemDescriptor = Readonly<{
  kind: 'workflow_run' | 'execution_run' | 'account_notice';
  template: LocalActivityItemTemplate;
  openTarget: string;
  /** When the owning Run or notice began, in epoch milliseconds. */
  sinceMs?: number;
  progress?: Readonly<{ completed: number; total: number }>;
}> & LocalActivityItemForm;

/** Normalize observed destinations into the authored rail order once. */
export function projectWorkflowActivityForm(
  progress: WorkflowRunStepProgressV1 | null | undefined,
  heldInvocationId: string | undefined,
): Readonly<{ workflow?: LocalActivityItemForm['workflow']; runningStepName?: string }> {
  if (!progress) return {};
  const names: (string | null)[] = [];
  let running: { index?: number; name?: string } | null = null;
  let multipleRunning = false;
  let heldStepIndex: number | undefined;
  let failedStepIndex: number | undefined;
  for (const destination of progress.destinations ?? []) {
    if (destination.sourceKey !== '$root') continue;
    const name = destination.name?.trim() || undefined;
    const ordinal = destination.ordinal;
    const index = ordinal !== undefined && ordinal <= progress.total ? ordinal - 1 : undefined;
    const observation = destination.observation;
    if (observation?.lifecycle === 'running') {
      if (running) multipleRunning = true;
      else running = { index, name };
    }
    if (index === undefined) continue;
    if (name) names[index] = name;
    if (heldInvocationId && observation?.recordId === heldInvocationId) heldStepIndex = index;
    if (observation?.lifecycle === 'failed') failedStepIndex = Math.min(failedStepIndex ?? index, index);
  }
  const current = multipleRunning ? null : running;
  const currentStepIndex = heldStepIndex ?? current?.index;
  const workflow = {
    ...(names.length && { stepNames: Array.from(names, name => name ?? null) }),
    ...(currentStepIndex !== undefined && { currentStepIndex }),
    ...(heldStepIndex !== undefined && { heldStepIndex }),
    ...(failedStepIndex !== undefined && { failedStepIndex }),
  };
  return {
    ...(Object.keys(workflow).length ? { workflow } : {}),
    ...(current?.name && { runningStepName: current.name }),
  };
}

/** Redact authored labels while retaining the structure of each work item. */
export function projectLocalActivityItemForm(
  { workflow, review, triage, executionRun }: LocalActivityItemForm,
  ceiling: AttentionPreviewBehavior,
): LocalActivityItemForm {
  const { parent: _parent, ...executionMeasures } = executionRun ?? {};
  const showTitle = ceiling !== 'status_only';
  const { stepNames: _stepNames, ...workflowStructure } = workflow ?? {};
  const { sourceLabel: _sourceLabel, headTitle: _headTitle, tailTitles: _tailTitles, ...triageStructure } = triage ?? {};
  return {
    ...(workflow && { workflow: showTitle ? workflow : workflowStructure }),
    ...(review && { review }),
    ...(triage && { triage: showTitle ? triage : triageStructure }),
    ...(executionRun && { executionRun: ceiling === 'status_only' ? executionMeasures : executionRun }),
  };
}

function fitLocalActivityContent<T extends FittableActivityContent & LocalActivityPresentationFacts & Readonly<{
  item?: LocalActivityItemDescriptor;
}>>(content: T): T | null {
  const encode = encodeHappierFocusLiveActivityContent;
  const fullForm = fitLiveActivityContent(content, encode);
  if (fullForm) return fullForm;
  const workflow = content.item?.workflow;
  const triage = content.item?.triage;
  const hasTriageLabels = triage?.sourceLabel || triage?.headTitle || triage?.tailTitles?.length;
  const childDetails = content.item?.executionRun;
  const hasOptionalDetail = content.executionRun?.children?.length || workflow?.stepNames
    || hasTriageLabels || childDetails?.children?.length;
  const compact = hasOptionalDetail ? {
    ...content,
    ...(content.executionRun?.children?.length && { executionRun: { ...content.executionRun, children: undefined } }),
    ...(content.item && (workflow?.stepNames || hasTriageLabels || childDetails?.children?.length) && { item: {
      ...content.item,
      ...(workflow?.stepNames && { workflow: { ...workflow, stepNames: undefined } }),
      ...(hasTriageLabels && { triage: { ...triage, sourceLabel: undefined, headTitle: undefined, tailTitles: undefined } }),
      ...(childDetails?.children?.length && { executionRun: { ...childDetails, children: undefined } }),
    } }),
  } : content;
  const fitted = hasOptionalDetail ? fitLiveActivityContent(compact, encode) : null;
  if (fitted || !content.otherItems?.length) return fitted;

  // Work out what fits with the minimum display text, then fit text once.
  const minimal = projectFittableActivityText(compact, 0);
  let low = 0;
  let high = content.otherItems.length;
  while (low < high) {
    const count = Math.ceil((low + high) / 2);
    const candidate = { ...minimal, otherItems: content.otherItems.slice(0, count) };
    if (countLiveActivityContentBytes(encode(candidate)) <= LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES) {
      low = count;
    } else {
      high = count - 1;
    }
  }
  return fitLiveActivityContent({ ...compact, otherItems: low > 0 ? content.otherItems.slice(0, low) : undefined }, encode);
}

/** Only the two presentation fields owned by the item source can enter a work-item preview. */
export function projectActivityItemPreview(
  item: Readonly<{ title: string; subtitle: string | null }>,
  ceiling: AttentionPreviewBehavior,
): Readonly<{ title: string | null; subtitle: string | null }> {
  return {
    title: ceiling === 'status_only' ? null : item.title,
    subtitle: ceiling === 'include_preview' ? item.subtitle : null,
  };
}

/** Local ActivityKit state uses the same encoder and size budget as Session state. */
export function projectLocalActivityItemContent<T extends FittableActivityContent & LocalActivityPresentationFacts & Readonly<{
  item: LocalActivityItemDescriptor;
  previewText: null;
}>>(content: T) {
  return fitLocalActivityContent(content);
}

function addPayloadSizeIssue(
  value: unknown,
  ctx: z.core.$RefinementCtx,
): void {
  if (countLiveActivityContentBytes(value) <= LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES) return;

  ctx.addIssue({
    code: "custom",
    message: 'Live Activity content state exceeds the ActivityKit payload budget',
  });
}

const TimestampMsSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));

export const HappierFocusLiveActivityContentStateV1Schema = lazyZodSchema(() => z.strictObject({
    version: z.literal(1),
    generatedAt: TimestampMsSchema,
    staleAt: TimestampMsSchema,
    sessionId: z.string().check(z.trim(), z.minLength(1)),
    title: z.string(),
    subtitle: z.nullable(z.string()),
    previewText: z.nullable(z.string()),
    statusText: z.nullable(z.string()),
    statusLabelKey: z.optional(z.enum(Object.values(SESSION_STATUS_LABEL_KEYS_V1))),
    attentionState: HappierFocusLiveActivityAttentionStateSchema,
    defaultTarget: z.string().check(z.trim(), z.minLength(1)),
    sessionTarget: z.string().check(z.trim(), z.minLength(1)),
    overflowCount: z.nullable(z.number().check(z.int(), z.nonnegative())),
    totalAttentionCount: z.nullable(z.number().check(z.int(), z.nonnegative())),
    allowActionButtons: z.boolean(),
    work: z.optional(z.strictObject({
      bucket: z.enum(SESSION_WORK_STATUS_BUCKETS_V1),
      tone: z.enum(SESSION_WORK_STATUS_TONES_V1),
    })),
    turnStartedAtMs: z.optional(z.nullable(TimestampMsSchema)),
    ask: z.optional(z.nullable(LiveActivityAskSchema)),
    // Older 0.3 writers supplied this flag. Native permission intents always require authentication.
    requiresUnlock: z.optional(z.literal(true)),
    titleKey: z.optional(z.literal('liveActivity.state')),
    // Older 0.3 senders supplied pretranslated copy.
    labels: z.optional(z.strictObject({
      title: z.string(),
      openLabel: z.string(),
      inboxLabel: z.string(),
      attentionLabel: z.string(),
    })),
  }).check(z.superRefine(addPayloadSizeIssue)));
export type HappierFocusLiveActivityContentStateV1 =
  z.infer<typeof HappierFocusLiveActivityContentStateV1Schema>;

type LiveActivityDisplay = Pick<HappierFocusLiveActivityContentStateV1,
  'generatedAt' | 'staleAt' | 'sessionId' | 'title' | 'subtitle' | 'previewText' | 'statusText' | 'attentionState'>;
type LiveActivityContentContext = Pick<HappierFocusLiveActivityContentStateV1,
  'overflowCount' | 'totalAttentionCount' | 'allowActionButtons'>;

function restrictLiveActivityContentPreview<T extends LiveActivityDisplay & Pick<HappierFocusLiveActivityContentStateV1,
  'ask' | 'allowActionButtons' | 'titleKey' | 'labels'>>(
  content: T,
  ceiling: AttentionPreviewBehavior | undefined,
  contextSubtitle: string | null,
  statusOnlyWord?: string,
) {
  if (!ceiling || ceiling === 'include_preview') return content;
  const statusOnly = ceiling === 'status_only';
  return {
    ...content,
    ...(statusOnly && (content.labels
      ? { title: liveActivityGenericStatus(content.attentionState) }
      : { title: '', titleKey: 'liveActivity.state' as const })),
    subtitle: contextSubtitle,
    previewText: null,
    statusText: statusOnly ? statusOnlyWord ?? null : null,
    allowActionButtons: false,
    ask: null,
  };
}

/** Assembles the render contract after the caller supplies the display facts it owns. */
export function projectHappierFocusLiveActivityContent<
  TDisplay extends LiveActivityDisplay & LocalActivityPresentationFacts & Partial<Pick<HappierFocusLiveActivityContentStateV1,
    'work' | 'turnStartedAtMs' | 'ask' | 'titleKey' | 'statusLabelKey'>>,
  TContext extends Partial<LiveActivityContentContext>,
>(
  display: TDisplay,
  context: TContext & Readonly<{
    serverId?: string | null;
    openInbox?: boolean;
    previewCeiling?: AttentionPreviewBehavior;
    contextSubtitle?: string | null;
    question?: boolean;
    /** An on-device, already localized owner word that has no static key. */
    statusOnlyWord?: string;
  }>,
) {
  const sessionTarget = createActivityLiveSessionTarget(display.sessionId, context.serverId);
  const { bucket, tone } = readSessionPresentationStateWorkStatusV1(display.attentionState);
  const statusLabelKey = display.statusLabelKey ?? (display.statusText == null
    ? readSessionStatusLabelKeyV1(display.attentionState, context.question ?? (display.ask?.kind === 'question'))
    : undefined);
  const content = {
    ...display,
    ...(statusLabelKey && { statusLabelKey }),
    work: display.work ?? { bucket, tone },
    turnStartedAtMs: display.turnStartedAtMs ?? null,
    ask: display.ask ?? null,
    version: 1 as const,
    sessionTarget,
    defaultTarget: context.openInbox ? 'open-inbox' : sessionTarget,
    overflowCount: context.overflowCount ?? null,
    totalAttentionCount: context.totalAttentionCount ?? null,
    allowActionButtons: context.allowActionButtons ?? false,
  };
  return fitLocalActivityContent(
    restrictLiveActivityContentPreview(content, context.previewCeiling, context.contextSubtitle ?? null, context.statusOnlyWord),
  );
}

export const LiveActivityRemoteUpdateActivityKeySchema = lazyZodSchema(() => z.strictObject({
    serverId: z.string().check(z.trim(), z.minLength(1)),
    sessionId: z.string().check(z.trim(), z.minLength(1)),
    activityName: z.literal(HAPPIER_FOCUS_LIVE_ACTIVITY_NAME),
  }));
export type LiveActivityRemoteUpdateActivityKey =
  z.infer<typeof LiveActivityRemoteUpdateActivityKeySchema>;

const LiveActivityRemoteUpdateRequestBaseV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    requestId: z.string().check(z.trim(), z.minLength(1), z.maxLength(128)),
    createdAt: TimestampMsSchema,
    transportMode: LiveActivityRemoteTransportModeSchema,
    activityKey: LiveActivityRemoteUpdateActivityKeySchema,
    snapshotFingerprint: z.string().check(z.trim(), z.minLength(1), z.maxLength(512)),
  }));

const LiveActivityInterruptiveAlertV1Schema = lazyZodSchema(() => z.strictObject({
    title: z.string().check(z.trim(), z.minLength(1), z.maxLength(LIVE_ACTIVITY_ALERT_TITLE_MAX_LENGTH)),
    body: z.string().check(z.trim(), z.minLength(1), z.maxLength(LIVE_ACTIVITY_ALERT_BODY_MAX_LENGTH)),
    sound: z.optional(z.enum([
      'default',
      ...Object.values(PUSH_NOTIFICATION_BUNDLED_SOUND_FILES).map(sound => sound.expoSoundName),
    ])),
  }));
export type LiveActivityInterruptiveAlertV1 =
  z.infer<typeof LiveActivityInterruptiveAlertV1Schema>;

const LiveActivityRemoteUpdateRequestUpdateV1Schema =
  lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(LiveActivityRemoteUpdateRequestBaseV1Schema, {
    event: z.literal('update'),
    requestCleared: z.optional(z.literal(true)),
    contentState: HappierFocusLiveActivityContentStateV1Schema,
    interruptiveAlert: z.optional(LiveActivityInterruptiveAlertV1Schema),
    /** The full state, sealed for the app's wake handler while `contentState` stays status-only. */
    encryptedContentStateV1: z.optional(EncryptedPushContentV1Schema),
  })));

const LiveActivityRemoteUpdateRequestEndV1Schema =
  lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(LiveActivityRemoteUpdateRequestBaseV1Schema, {
    event: z.literal('end'),
    contentState: z.optional(HappierFocusLiveActivityContentStateV1Schema),
    dismissalAt: z.optional(TimestampMsSchema),
  })));

export const LiveActivityRemoteUpdateResponseV1Schema = lazyZodSchema(() => z.object({
  success: z.literal(true),
  deliveries: z.array(z.looseObject({
    targetId: z.string(),
    status: z.enum(['sent', 'sent_best_effort', 'coalesced', 'throttled', 'failed']),
    code: z.optional(z.string()),
    reason: z.optional(z.string()),
    classification: z.optional(z.object({ action: z.string(), reason: z.optional(z.string()) })),
  })),
}));
export type LiveActivityRemoteUpdateResponseV1 = z.infer<typeof LiveActivityRemoteUpdateResponseV1Schema>;

export const LiveActivityRemoteUpdateRequestV1Schema = lazyZodSchema(() => z
  .discriminatedUnion('event', [
    LiveActivityRemoteUpdateRequestUpdateV1Schema,
    LiveActivityRemoteUpdateRequestEndV1Schema,
  ]).check(z.superRefine((request, ctx) => {
    if (!request.contentState) return;
    if (request.contentState.sessionId !== request.activityKey.sessionId) {
      ctx.addIssue({
        code: "custom",
        path: ['contentState', 'sessionId'],
        message: 'Live Activity content state session must match the activity key',
      });
    }

    if (request.contentState.staleAt <= request.createdAt) {
      ctx.addIssue({
        code: "custom",
        path: ['contentState', 'staleAt'],
        message: 'Live Activity content state must remain fresh after request creation',
      });
    }
  })));
export type LiveActivityRemoteUpdateRequestV1 =
  z.infer<typeof LiveActivityRemoteUpdateRequestV1Schema>;

function liveActivityGenericStatus(attentionState: HappierFocusLiveActivityAttentionState): string {
  const { bucket } = readSessionPresentationStateWorkStatusV1(attentionState);
  if (bucket === 'needs_you') return 'A Session needs you';
  if (bucket === 'working') return 'Working';
  return HAPPIER_FOCUS_LIVE_ACTIVITY_LABELS.title;
}

/** The Home applies the registered device ceiling before any remote transport sees content. */
export function projectLiveActivityRemoteUpdateForPreview(
  request: LiveActivityRemoteUpdateRequestV1,
  ceiling: AttentionPreviewBehavior,
): LiveActivityRemoteUpdateRequestV1 {
  if (ceiling === 'include_preview' || !request.contentState) return request;
  if (request.event === 'update' && request.encryptedContentStateV1) {
    // A device below full preview never receives the sealed full state.
    const { encryptedContentStateV1: _sealed, ...withoutSealed } = request;
    return projectLiveActivityRemoteUpdateForPreview(withoutSealed, ceiling);
  }
  const { contentState } = request;
  const sessionTarget = createActivityLiveSessionTarget(request.activityKey.sessionId, request.activityKey.serverId);
  const projected = restrictLiveActivityContentPreview({
    ...contentState,
    defaultTarget: ceiling === 'status_only' ? sessionTarget : 'open-inbox',
    sessionTarget,
  }, ceiling, null);
  if (request.event === 'end') return { ...request, contentState: projected };
  return {
    ...request,
    contentState: projected,
    ...(request.interruptiveAlert && {
      interruptiveAlert: {
        title: HAPPIER_FOCUS_LIVE_ACTIVITY_LABELS.title,
        body: liveActivityGenericStatus(contentState.attentionState),
        sound: request.interruptiveAlert.sound,
      },
    }),
  };
}
