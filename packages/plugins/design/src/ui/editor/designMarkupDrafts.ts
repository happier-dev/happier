import { CanvasEditProposeInputV1Schema, isPluginActionApprovalRequestCreated, type ActionApprovalRequestCreatedResult } from '@happier-dev/plugin-sdk/actions';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { ActionSessionAddressV1Schema, SessionInputHandoffResultV1Schema, type ActionSessionAddressV1 } from '@happier-dev/plugin-sdk/sessions';
import type { ArtifactRevisionV1, CanvasNodeRefV1 } from '@happier-dev/plugin-sdk/resources';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { z } from 'zod';

import { designMarkupApprovalInbox, readDesignHandoff, type DesignHandoff } from '../designMessages.js';
import type { DesignMarkupStroke } from './designEditorParts.js';
import { say } from '../designText.js';

export type DesignDraftDevice = Readonly<{
  request: NonNullable<PluginUiHostApi['deviceState']>;
  key: string;
}>;

export function designMarkupDraftKey(serverId: string, kind: 'artifact' | 'repo', recordId: string, revision?: ArtifactRevisionV1): string {
  return `designMarkup:${JSON.stringify([serverId, kind, recordId, ...(revision ? [revision.headerVersion, revision.bodyVersion] : [])])}`;
}

/** The focused frame in Panel Details and its card are the same pinned drawing surface. */
export function designPanelMarkupScene(frameId: string): string {
  return JSON.stringify([frameId]);
}

function markupKey(device: DesignDraftDevice, scene: string): string {
  return `${device.key}:${scene}`;
}

export function designFeedbackDraftKey(ref: CanvasNodeRefV1['ref'] | Readonly<{ serverId: string; checkoutId: string }>): string {
  const identity = 'artifactId' in ref ? [ref.serverId, ref.artifactId] : [ref.serverId, 'repo', ref.checkoutId];
  return `designFeedback:${JSON.stringify(identity)}`;
}

const ProposalAskSubmissionSchema = z.object({
  text: z.string(),
  target: CanvasEditProposeInputV1Schema.shape.target,
  receipt: z.custom<ActionApprovalRequestCreatedResult>(isPluginActionApprovalRequestCreated),
  destination: z.custom<ActionSessionAddressV1>(address => ActionSessionAddressV1Schema.safeParse(address).success),
});
export type DesignProposalAskSubmission = z.infer<typeof ProposalAskSubmissionSchema>;
const ProposalAskDraftsSchema = z.record(z.string(), z.union([z.string(), ProposalAskSubmissionSchema]));
export type DesignProposalAskDrafts = z.infer<typeof ProposalAskDraftsSchema>;

export function designProposalAskText(drafts: DesignProposalAskDrafts | undefined, proposalId: string): string {
  const text = drafts?.[proposalId];
  return typeof text === 'string' ? text : '';
}

export function designProposalAskSubmissionKey(proposalId: string): string {
  // A text edit and a receipt update write separate fields on the same draft.
  return JSON.stringify([proposalId, 'approval']);
}

function proposalAskDraftKey(device: DesignDraftDevice) {
  return `${device.key}:proposalAsk`;
}

export async function readDesignProposalAskDrafts(device: DesignDraftDevice) {
  const result = await device.request({ operation: 'read', key: proposalAskDraftKey(device) });
  if (result.status !== 'ready') throw new Error('Design draft unavailable');
  return ProposalAskDraftsSchema.safeParse(result.value).data;
}

export function writeDesignProposalAskDraft(device: DesignDraftDevice, proposalId: string, text: string) {
  return updateDesignProposalAskDraft(device, text ? { set: { [proposalId]: text } } : { unset: [proposalId] });
}

export function writeDesignProposalAskSubmission(device: DesignDraftDevice, proposalId: string, submission: DesignProposalAskSubmission) {
  return updateDesignProposalAskDraft(device, { set: { [designProposalAskSubmissionKey(proposalId)]: submission } });
}

export async function settleDesignProposalAskSubmission(device: DesignDraftDevice, proposalId: string,
  submission: DesignProposalAskSubmission, delivered: boolean) {
  const key = designProposalAskSubmissionKey(proposalId);
  const drafts = await readDesignProposalAskDrafts(device);
  const current = drafts?.[key];
  if (!current || typeof current === 'string' || current.receipt.artifactId !== submission.receipt.artifactId) return;
  const answered = delivered && designProposalAskText(drafts, proposalId) === submission.text;
  await updateDesignProposalAskDraft(device, { unset: answered ? [key, proposalId] : [key] });
}

async function updateDesignProposalAskDraft(device: DesignDraftDevice, update: { set?: Record<string, JsonValue>; unset?: string[] }) {
  const result = await device.request({ operation: 'update', key: proposalAskDraftKey(device), initial: {}, ...update });
  if (result.status !== 'ready') throw new Error('Design draft unavailable');
}

export type DesignFeedbackDraftDevice = DesignDraftDevice & Readonly<{
  keyForThread(threadId: string): string;
}>;

export function designFeedbackDraftTarget(
  device: DesignDraftDevice,
  target: Readonly<{ frameId: string; nodeId: string }> | null,
  openingThreadId: string | null,
): DesignFeedbackDraftDevice {
  const keyForThread = (threadId: string | null) => `${device.key}:${JSON.stringify([target?.frameId, target?.nodeId, threadId])}`;
  return { request: device.request, key: keyForThread(openingThreadId), keyForThread };
}

const MarkupViewSchema = z.object({
  modeOverride: z.string().nullable(),
  appearance: z.enum(['light', 'dark']).optional(),
});

const MarkupDraftSchema = z.object({
  strokes: z.array(z.object({ points: z.array(z.tuple([z.number(), z.number()])), width: z.number().positive(), color: z.string().optional() })),
  note: z.string(),
  view: MarkupViewSchema.nullable().optional(),
  failure: z.union([z.string(), z.object({
    message: z.string(),
    cause: z.custom<NonNullable<DesignHandoff['failure']>>(cause =>
      SessionInputHandoffResultV1Schema.safeParse({ kind: 'failed', phase: 'compose', failure: cause }).success),
  })]).nullable(),
  approvalPending: z.union([z.custom<ActionApprovalRequestCreatedResult>(isPluginActionApprovalRequestCreated), z.boolean(), z.null()]),
});

type MarkupDraft = Readonly<{
  strokes: readonly DesignMarkupStroke[];
  note: string;
  view: z.infer<typeof MarkupViewSchema> | null;
  failure: string | Readonly<{ message: string; cause: NonNullable<DesignHandoff['failure']> }> | null;
  approvalPending: ActionApprovalRequestCreatedResult | null;
}>;
export const EMPTY_DESIGN_MARKUP_DRAFT = { strokes: [], note: '', view: null, failure: null, approvalPending: null } satisfies MarkupDraft;

type MarkupEdit = 'clear' | Readonly<{ stroke: DesignMarkupStroke; view?: MarkupDraft['view'] }>
  | Readonly<{ set: Partial<Omit<MarkupDraft, 'strokes'>> }>;

function applyEdit(draft: MarkupDraft, edit: MarkupEdit): MarkupDraft {
  if (edit === 'clear') return EMPTY_DESIGN_MARKUP_DRAFT;
  return 'stroke' in edit ? { ...draft, strokes: [...draft.strokes, edit.stroke], view: edit.view ?? draft.view } : { ...draft, ...edit.set };
}

function persistMarkupEdit(device: DesignDraftDevice, scene: string, edit: MarkupEdit) {
  const mutation = edit === 'clear' ? { set: EMPTY_DESIGN_MARKUP_DRAFT } : 'stroke' in edit ? {
    ...(edit.view ? { set: { view: projectNativeJsonValueForTransport(edit.view) } } : {}),
    append: { field: 'strokes', items: [{ points: edit.stroke.points.map(point => [...point]), width: edit.stroke.width,
      ...(edit.stroke.color === undefined ? {} : { color: edit.stroke.color }) }] },
  } : { set: projectNativeJsonValueForTransport(edit.set) as Record<string, JsonValue> };
  return device.request({ operation: 'update', scope: 'plugin', key: markupKey(device, scene), initial: EMPTY_DESIGN_MARKUP_DRAFT, ...mutation });
}

function markupHandoffEdit(result: DesignHandoff): MarkupEdit {
  return { set: { approvalPending: result.approvalPending ?? null,
    failure: result.delivered || result.approvalPending ? null
      : result.failure ? { cause: result.failure, message: result.outcome } : result.outcome } };
}

export function sameDesignMarkupDrawing(left: MarkupDraft, right: MarkupDraft) {
  return left.note === right.note && JSON.stringify(left.strokes) === JSON.stringify(right.strokes)
    && JSON.stringify(left.view) === JSON.stringify(right.view);
}

export async function readDesignMarkupDraft(device: DesignDraftDevice, scene: string): Promise<MarkupDraft> {
  const result = await device.request({ operation: 'read', scope: 'plugin', key: markupKey(device, scene) });
  if (result.status === 'ready' && result.value === null) return EMPTY_DESIGN_MARKUP_DRAFT;
  const stored = MarkupDraftSchema.safeParse(result.status === 'ready' ? result.value : undefined);
  if (!stored.success) throw new Error(say('plugins.design.ui.theMarkupCouldNotBe', 'The markup could not be sent.'));
  const { approvalPending, ...draft } = stored.data;
  return { ...draft, view: draft.view ?? null, approvalPending: typeof approvalPending === 'object' ? approvalPending : null,
    // Earlier drafts recorded a lock without its Ask identity. Retain the
    // marks and give the person a safe recovery with an Inbox check.
    failure: approvalPending === true ? say('plugins.design.ui.checkInboxForTheEarlier', 'Check Inbox for the earlier request before retrying.') : draft.failure };
}

/** Apply an initial handoff answer only to the drawing allowed to receive it. */
export async function reconcileDesignMarkupHandoff(device: DesignDraftDevice | undefined, scene: string,
  submitted: MarkupDraft, handoff: DesignHandoff, beforeSend: MarkupDraft = submitted) {
  const current = device && await readDesignMarkupDraft(device, scene).catch(() => undefined);
  const matchesSubmitted = current !== undefined && sameDesignMarkupDrawing(current, submitted);
  if (current && (current.approvalPending || (!matchesSubmitted && !sameDesignMarkupDrawing(current, beforeSend)))) {
    return { draft: current, matched: false, saveFailed: false };
  }
  const edit = markupHandoffEdit(handoff);
  const draft = applyEdit(submitted, edit);
  // The card can send an attached drawing while Details has a different drawing already saved.
  if (!device || !matchesSubmitted) return { draft, matched: true, saveFailed: Boolean(device && !current) };
  const saved = await persistMarkupEdit(device, scene, edit).catch(() => undefined);
  return { draft, matched: true, saveFailed: saved?.status !== 'ready' };
}

type MarkupApprovalObservation = Readonly<{ settled: boolean; handoff: DesignHandoff }>;

export async function reconcileDesignMarkupApproval(device: DesignDraftDevice, scene: string,
  receipt: ActionApprovalRequestCreatedResult, observation: MarkupApprovalObservation | undefined, signal: AbortSignal) {
  signal.throwIfAborted();
  const draft = await readDesignMarkupDraft(device, scene);
  signal.throwIfAborted();
  if (draft.approvalPending?.artifactId !== receipt.artifactId) return { draft, matched: false };
  const edit = observation?.settled ? markupHandoffEdit(observation.handoff) : { set: { failure: observationFailure(observation) } };
  const saved = await persistMarkupEdit(device, scene, edit).catch(() => undefined);
  return { draft: applyEdit(draft, edit), matched: true, saveFailed: saved?.status !== 'ready' };
}

function observationFailure(observation?: MarkupApprovalObservation): MarkupDraft['failure'] {
  const cause = observation?.handoff.failure;
  const message = designMarkupApprovalInbox(observation?.handoff.outcome);
  return cause ? { cause, message } : message;
}

export type MarkupDraftRead = Readonly<{ status: 'ready'; draft: MarkupDraft }>
  | Readonly<{ status: 'loading' | 'unavailable'; draft?: MarkupDraft }>;

const LOADING = { status: 'loading' } satisfies MarkupDraftRead;
const LOCAL = { status: 'ready', draft: EMPTY_DESIGN_MARKUP_DRAFT } satisfies MarkupDraftRead;

/** The in-view projection of the plugin's device draft. Only a completed stroke is persisted. */
export function createDesignMarkupDrafts(device: DesignDraftDevice | undefined, onSaveFailure: () => void) {
  type SceneDraft = { value: MarkupDraftRead };
  const scenes = new Map<string, SceneDraft>();
  const listeners = new Set<() => void>();
  const initial = device ? LOADING : LOCAL;

  function publish(entry: SceneDraft, value: MarkupDraftRead) {
    entry.value = value;
    listeners.forEach(listener => listener());
  }

  function publishRead(entry: SceneDraft, stored: MarkupDraft) {
    const local = entry.value.draft;
    // A pre-send read and its retry only update the receipt on a drawing already edited in this view.
    const draft = local && stored.approvalPending
      ? { ...local, approvalPending: stored.approvalPending, failure: stored.failure }
      : local ?? stored;
    publish(entry, { status: 'ready', draft });
  }

  function read(scene: string, entry: SceneDraft, device: DesignDraftDevice) {
    void readDesignMarkupDraft(device, scene).then(
      stored => publishRead(entry, stored),
      () => publish(entry, { status: 'unavailable', draft: entry.value.draft }),
    );
  }

  function open(scene: string): SceneDraft {
    const seen = scenes.get(scene);
    if (seen) return seen;
    const entry: SceneDraft = { value: initial };
    scenes.set(scene, entry);
    if (device) read(scene, entry, device);
    return entry;
  }

  function projectEdit(entry: SceneDraft, edit: MarkupEdit) {
    if (entry.value.draft) publish(entry, { ...entry.value, draft: applyEdit(entry.value.draft, edit) });
  }

  function editDraft(scene: string, edit: MarkupEdit) {
    const entry = open(scene);
    if (entry.value.status !== 'ready') return;
    if (edit === 'clear' && device) {
      const previous = entry.value.draft;
      publish(entry, { status: 'loading', draft: previous });
      const finish = (saved: boolean) => {
        const draft = saved ? EMPTY_DESIGN_MARKUP_DRAFT : entry.value.draft ?? previous;
        publish(entry, { status: 'ready', draft });
        if (!saved) onSaveFailure();
      };
      void persistMarkupEdit(device, scene, edit).then(result => finish(result.status === 'ready'), () => finish(false));
      return;
    }
    projectEdit(entry, edit);
    if (!device) return;
    void persistMarkupEdit(device, scene, edit).then(result => {
      if (result.status !== 'ready') onSaveFailure();
    }, onSaveFailure);
  }

  return {
    open,
    get: (scene: string): MarkupDraftRead => scenes.get(scene)?.value ?? initial,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    retry(scene: string) {
      const entry = open(scene);
      if (!device || entry.value.status !== 'unavailable') return;
      publish(entry, { ...entry.value, status: 'loading' });
      read(scene, entry, device);
    },
    async prepareHandoff(scene: string) {
      const entry = open(scene);
      if (entry.value.status !== 'ready' || entry.value.draft.approvalPending) return false;
      if (!device) return true;
      const stored = await readDesignMarkupDraft(device, scene).catch(() => undefined);
      if (!stored) {
        publish(entry, { status: 'unavailable', draft: entry.value.draft });
        return false;
      }
      if (!stored.approvalPending) return true;
      publishRead(entry, stored);
      return false;
    },
    async recordHandoff(scene: string, submitted: MarkupDraft, handoff: DesignHandoff, presentOutcome?: (message: string) => void) {
      const { draft, matched, saveFailed } = await reconcileDesignMarkupHandoff(device, scene, submitted, handoff);
      if (saveFailed) onSaveFailure();
      projectEdit(open(scene), { set: { approvalPending: draft.approvalPending, failure: draft.failure } });
      if (!matched && draft.approvalPending) presentOutcome?.(readDesignHandoff(draft.approvalPending).outcome);
    },
    async settleApproval(scene: string, receipt: ActionApprovalRequestCreatedResult,
      observation: MarkupApprovalObservation | undefined, signal: AbortSignal,
      presentOutcome?: (message: string) => void) {
      const entry = open(scene);
      const isCurrent = () => !signal.aborted && entry.value.draft?.approvalPending === receipt;
      if (!isCurrent()) return;
      if (!device) {
        editDraft(scene, observation?.settled ? markupHandoffEdit(observation.handoff)
          : { set: { failure: observationFailure(observation) } });
        if (observation?.settled) presentOutcome?.(observation.handoff.outcome);
        return;
      }
      const result = await reconcileDesignMarkupApproval(device, scene, receipt, observation, signal).catch(() => undefined);
      if (!isCurrent()) return;
      if (result?.saveFailed) onSaveFailure();
      const set = !result ? { failure: observationFailure() }
        : { approvalPending: result.draft.approvalPending, failure: result.draft.failure };
      // The result only owns approval fields. Keep strokes and notes edited in this view.
      projectEdit(entry, { set });
      if (result?.matched && !result.saveFailed && observation?.settled) presentOutcome?.(observation.handoff.outcome);
    },
    edit: editDraft,
  };
}
