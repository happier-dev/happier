import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { z } from 'zod/v4';

import type { DesignMarkupStroke } from './designEditorParts.js';

export type DesignDraftDevice = Readonly<{
  request: NonNullable<PluginUiHostApi['deviceState']>;
  key: string;
}>;

const MarkupDraftSchema = z.object({
  strokes: z.array(z.object({ points: z.array(z.tuple([z.number(), z.number()])), width: z.number().positive(), color: z.string().optional() })),
  note: z.string(),
  failure: z.string().nullable(),
  approvalPending: z.boolean(),
});

type MarkupDraft = Readonly<{
  strokes: readonly DesignMarkupStroke[];
  note: string;
  failure: string | null;
  approvalPending: boolean;
}>;
const EMPTY = { strokes: [], note: '', failure: null, approvalPending: false } satisfies MarkupDraft;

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
        finish(stored.success ? stored.data : EMPTY);
      }, () => finish(EMPTY));
    }
    return entry;
  }

  return {
    open,
    get: (scene: string) => scenes.get(scene)?.value ?? EMPTY,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    edit(scene: string, edit: MarkupEdit) {
      const entry = open(scene);
      entry.duringRead?.push(edit);
      entry.value = applyEdit(entry.value, edit);
      changed();
      if (!device) return;
      const mutation = edit === 'clear' ? { set: EMPTY } : 'stroke' in edit ? {
        append: { field: 'strokes', items: [{ points: edit.stroke.points.map(point => [...point]), width: edit.stroke.width,
          ...(edit.stroke.color === undefined ? {} : { color: edit.stroke.color }) }] },
      } : edit;
      void device.request({ operation: 'update', scope: 'plugin', key: keyOf(scene), initial: EMPTY, ...mutation }).then(result => {
        if (result.status !== 'ready') onSaveFailure();
      }, onSaveFailure);
    },
  };
}
