import * as React from 'react';
import { MMKV } from 'react-native-mmkv';

import {
  readStorageScopeFromEnv,
  scopedStorageId,
} from '@/utils/system/storageScope';

import {
  WORKFLOW_STEP_IO_DEFAULT_PANE_WIDTHS,
  type WorkflowStepIoPaneSize,
  type WorkflowStepIoPaneWidths,
} from './workflowStepIoLayout';

/**
 * An open step's pane as the person last dragged it: its height and side edges, and the Input and Output widths in it.
 * Observed view geometry on this device only: never Account settings, never the definition. A double-click on a
 * divider or an edge forgets that one and its default returns.
 */
const KEY = 'step-io-panes:v1';
let storage: MMKV | null = null;
function store(): MMKV | null {
  if (storage) return storage;
  try {
    storage = new MMKV({
      id: scopedStorageId('workflow-editor-view', readStorageScopeFromEnv()),
    });
  } catch {
    storage = null;
  }
  return storage;
}

const listeners = new Set<() => void>();
type Remembered = WorkflowStepIoPaneWidths & WorkflowStepIoPaneSize;
let snapshot: Remembered | null = null;

function positive<Fallback>(value: unknown, fallback: Fallback): number | Fallback {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

export function readWorkflowStepIoPaneWidths(): Remembered {
  if (snapshot !== null) return snapshot;
  let parsed: unknown = null;
  try {
    const raw = store()?.getString(KEY);
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  const value =
    typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : {};
  snapshot = {
    input: positive(value.input, WORKFLOW_STEP_IO_DEFAULT_PANE_WIDTHS.input),
    output: positive(value.output, WORKFLOW_STEP_IO_DEFAULT_PANE_WIDTHS.output),
    height: positive(value.height, null),
    left: positive(value.left, null),
    right: positive(value.right, null),
  };
  return snapshot;
}

/** Records one side's width (or, `null`, returns it to the default) once per gesture. */
export function rememberWorkflowStepIoPaneWidth(
  side: keyof WorkflowStepIoPaneWidths,
  widthPx: number | null,
): void {
  const current = readWorkflowStepIoPaneWidths();
  const next =
    widthPx === null
      ? WORKFLOW_STEP_IO_DEFAULT_PANE_WIDTHS[side]
      : widthPx;
  rememberWorkflowStepIoPaneWidths({ ...current, [side]: next });
}

/** Records the drawn pair so a later fit keeps the stationary divider where it was released. */
export function rememberWorkflowStepIoPaneWidths(widths: WorkflowStepIoPaneWidths): void {
  remember({ input: Math.round(widths.input), output: Math.round(widths.output) });
}

/** Records the pane's height, or both side edges as drawn (`null` returns one to its default), once per gesture. */
export function rememberWorkflowStepIoPaneSize(size: Pick<WorkflowStepIoPaneSize, 'height'> | Pick<WorkflowStepIoPaneSize, 'left' | 'right'>): void {
  remember(size);
}

function remember(change: Partial<Remembered>): void {
  const current = readWorkflowStepIoPaneWidths();
  const next = { ...current, ...change };
  if ((Object.keys(next) as (keyof Remembered)[]).every((key) => next[key] === current[key])) return;
  snapshot = next;
  try {
    store()?.set(KEY, JSON.stringify(snapshot));
  } catch {
    // The size still applies for this visit; it just is not remembered.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useWorkflowStepIoPaneWidths(): Remembered {
  return React.useSyncExternalStore(
    subscribe,
    readWorkflowStepIoPaneWidths,
    readWorkflowStepIoPaneWidths,
  );
}
