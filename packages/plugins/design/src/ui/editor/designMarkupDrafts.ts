import { isPluginActionApprovalRequestCreated, type ActionApprovalRequestCreatedResult } from '@happier-dev/plugin-sdk/actions';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { SessionInputHandoffResultV1Schema } from '@happier-dev/plugin-sdk/sessions';
import type { CanvasNodeRefV1 } from '@happier-dev/plugin-sdk/resources';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { z } from 'zod/v4';

import { DESIGN_MARKUP_APPROVAL_INBOX, type DesignHandoff } from '../designMessages.js';
import type { DesignMarkupStroke } from './designEditorParts.js';
import { say } from '../designText.js';

export type DesignDraftDevice = Readonly<{
  request: NonNullable<PluginUiHostApi['deviceState']>;
  key: string;
}>;

export function designFeedbackDraftKey(ref: CanvasNodeRefV1['ref']): string {
  return `designFeedback:${JSON.stringify([ref.serverId, ref.artifactId])}`;
}

export type DesignFeedbackDraftDevice = DesignDraftDevice & Readonly<{
  keyForThread(threadId: string): string;
}>;

export function designFeedbackDraftTarget(
  device: DesignDraftDevice,
  target: Readonly<{ frameId: string; nodeId: string }>,
  openingThreadId: string | null,
): DesignFeedbackDraftDevice {
  const keyForThread = (threadId: string | null) => `${device.key}:${JSON.stringify([target.frameId, target.nodeId, threadId])}`;
  return { request: device.request, key: keyForThread(openingThreadId), keyForThread };
}

const MarkupDraftSchema = z.object({
  strokes: z.array(z.object({ points: z.array(z.tuple([z.number(), z.number()])), width: z.number().positive(), color: z.string().optional() })),
  note: z.string(),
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
  failure: string | Readonly<{ message: string; cause: NonNullable<DesignHandoff['failure']> }> | null;
  approvalPending: ActionApprovalRequestCreatedResult | null;
}>;
const EMPTY = { strokes: [], note: '', failure: null, approvalPending: null } satisfies MarkupDraft;

type MarkupEdit = 'clear' | Readonly<{ stroke: DesignMarkupStroke }>
  | Readonly<{ set: Partial<Omit<MarkupDraft, 'strokes'>> }>;

function applyEdit(draft: MarkupDraft, edit: MarkupEdit): MarkupDraft {
  if (edit === 'clear') return EMPTY;
  return 'stroke' in edit ? { ...draft, strokes: [...draft.strokes, edit.stroke] } : { ...draft, ...edit.set };
}

/** The in-view projection of the plugin's device draft. Only a completed stroke is persisted. */
export function createDesignMarkupDrafts(device: DesignDraftDevice | undefined, onSaveFailure: () => void) {
  type SceneDraft = { value: MarkupDraft; duringRead?: MarkupEdit[] };
  const scenes = new Map<string, SceneDraft>();
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach(listener => listener());
  const keyOf = (scene: string) => `${device?.key}:${scene}`;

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
      void device.request({ operation: 'read', scope: 'plugin', key: keyOf(scene) }).then(result => {
        const stored = MarkupDraftSchema.safeParse(result.status === 'ready' ? result.value : null);
        if (!stored.success) { finish(EMPTY); return; }
        const { approvalPending, ...draft } = stored.data;
        finish({ ...draft, approvalPending: typeof approvalPending === 'object' ? approvalPending : null,
          // Earlier drafts recorded a lock without its Ask identity. Retain the
          // marks and give the person a safe recovery with an Inbox check.
          failure: approvalPending === true ? say('plugins.design.ui.checkInboxForTheEarlier', 'Check Inbox for the earlier request before retrying.') : draft.failure });
      }, () => finish(EMPTY));
    }
    return entry;
  }

  function editDraft(scene: string, edit: MarkupEdit) {
    const entry = open(scene);
    entry.duringRead?.push(edit);
    entry.value = applyEdit(entry.value, edit);
    changed();
    if (!device) return;
    const mutation = edit === 'clear' ? { set: EMPTY } : 'stroke' in edit ? {
      append: { field: 'strokes', items: [{ points: edit.stroke.points.map(point => [...point]), width: edit.stroke.width,
        ...(edit.stroke.color === undefined ? {} : { color: edit.stroke.color }) }] },
    } : { set: projectNativeJsonValueForTransport(edit.set) as Record<string, JsonValue> };
    void device.request({ operation: 'update', scope: 'plugin', key: keyOf(scene), initial: EMPTY, ...mutation }).then(result => {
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
    recordHandoff(scene: string, result: DesignHandoff) {
      editDraft(scene, { set: { approvalPending: result.approvalPending ?? null,
        failure: result.delivered || result.approvalPending ? null
          : result.failure ? { cause: result.failure, message: result.outcome } : result.outcome } });
    },
    recordObservationFailure(scene: string, cause?: DesignHandoff['failure'], outcome?: string) {
      const message = outcome && outcome !== DESIGN_MARKUP_APPROVAL_INBOX
        ? `${outcome} ${DESIGN_MARKUP_APPROVAL_INBOX}` : DESIGN_MARKUP_APPROVAL_INBOX;
      editDraft(scene, { set: { failure: cause ? { cause, message } : message } });
    },
    edit: editDraft,
  };
}
