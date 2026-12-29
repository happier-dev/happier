import { isPluginActionApprovalRequestCreated, type ActionApprovalRequestCreatedResult } from '@happier-dev/plugin-sdk/actions';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { SessionInputHandoffResultV1Schema } from '@happier-dev/plugin-sdk/sessions';
import type { ArtifactRevisionV1, CanvasNodeRefV1 } from '@happier-dev/plugin-sdk/resources';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { z } from 'zod/v4';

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
const EMPTY = { strokes: [], note: '', view: null, failure: null, approvalPending: null } satisfies MarkupDraft;

type MarkupEdit = 'clear' | Readonly<{ stroke: DesignMarkupStroke; view?: MarkupDraft['view'] }>
  | Readonly<{ set: Partial<Omit<MarkupDraft, 'strokes'>> }>;

function applyEdit(draft: MarkupDraft, edit: MarkupEdit): MarkupDraft {
  if (edit === 'clear') return EMPTY;
  return 'stroke' in edit ? { ...draft, strokes: [...draft.strokes, edit.stroke], view: edit.view ?? draft.view } : { ...draft, ...edit.set };
}

function persistMarkupEdit(device: DesignDraftDevice, scene: string, edit: MarkupEdit) {
  const mutation = edit === 'clear' ? { set: EMPTY } : 'stroke' in edit ? {
    ...(edit.view ? { set: { view: projectNativeJsonValueForTransport(edit.view) } } : {}),
    append: { field: 'strokes', items: [{ points: edit.stroke.points.map(point => [...point]), width: edit.stroke.width,
      ...(edit.stroke.color === undefined ? {} : { color: edit.stroke.color }) }] },
  } : { set: projectNativeJsonValueForTransport(edit.set) as Record<string, JsonValue> };
  return device.request({ operation: 'update', scope: 'plugin', key: markupKey(device, scene), initial: EMPTY, ...mutation });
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
  if (result.status !== 'ready') throw new Error(say('plugins.design.ui.theMarkupCouldNotBe', 'The markup could not be sent.'));
  const stored = MarkupDraftSchema.safeParse(result.value);
  if (!stored.success) return EMPTY;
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

/** The in-view projection of the plugin's device draft. Only a completed stroke is persisted. */
export function createDesignMarkupDrafts(device: DesignDraftDevice | undefined, onSaveFailure: () => void) {
  type SceneDraft = { value: MarkupDraft; duringRead?: MarkupEdit[] };
  const scenes = new Map<string, SceneDraft>();
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach(listener => listener());

  function open(scene: string): SceneDraft {
    const seen = scenes.get(scene);
    if (seen) return seen;
    const entry: SceneDraft = { value: EMPTY };
    scenes.set(scene, entry);
    if (device) {
      entry.duringRead = [];
      const finish = (value: MarkupDraft) => {
        entry.value = (entry.duringRead ?? []).reduce(applyEdit, value);
        entry.duringRead = undefined;
        changed();
      };
      void readDesignMarkupDraft(device, scene).then(finish, () => finish(EMPTY));
    }
    return entry;
  }

  function projectEdit(entry: SceneDraft, edit: MarkupEdit) {
    entry.duringRead?.push(edit);
    entry.value = applyEdit(entry.value, edit);
    changed();
  }

  function editDraft(scene: string, edit: MarkupEdit) {
    projectEdit(open(scene), edit);
    if (!device) return;
    void persistMarkupEdit(device, scene, edit).then(result => {
      if (result.status !== 'ready') onSaveFailure();
    }, onSaveFailure);
  }

  return {
    open,
    get: (scene: string) => scenes.get(scene)?.value ?? EMPTY,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async adoptPendingHandoff(scene: string) {
      if (!device) return false;
      const stored = await readDesignMarkupDraft(device, scene).catch(() => undefined);
      if (!stored?.approvalPending) return false;
      const entry = open(scene);
      entry.value = { ...entry.value, approvalPending: stored.approvalPending, failure: stored.failure };
      changed();
      return true;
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
      const isCurrent = () => !signal.aborted && entry.value.approvalPending === receipt;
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
