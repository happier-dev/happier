import * as React from 'react';
import { MMKV } from 'react-native-mmkv';

import {
  readStorageScopeFromEnv,
  scopedStorageId,
} from '@/utils/system/storageScope';

import {
  WORKFLOW_STEP_IO_DEFAULT_PANE_WIDTHS,
  type WorkflowStepIoPaneWidths,
} from './workflowStepIoLayout';

/**
 * The Step I/O overlay's Input and Output widths as the person last dragged them (Plan D `OD-D3`: remembered widths).
 * Observed view geometry on this device only: never Account settings, never the definition. A double-click on a
 * divider forgets the remembered width and the default returns.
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
let snapshot: WorkflowStepIoPaneWidths | null = null;

function positive(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

export function readWorkflowStepIoPaneWidths(): WorkflowStepIoPaneWidths {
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
  const input = positive(
    value.input,
    WORKFLOW_STEP_IO_DEFAULT_PANE_WIDTHS.input,
  );
  const output = positive(
    value.output,
    WORKFLOW_STEP_IO_DEFAULT_PANE_WIDTHS.output,
  );
  snapshot =
    input === WORKFLOW_STEP_IO_DEFAULT_PANE_WIDTHS.input &&
    output === WORKFLOW_STEP_IO_DEFAULT_PANE_WIDTHS.output
      ? WORKFLOW_STEP_IO_DEFAULT_PANE_WIDTHS
      : { input, output };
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
  const current = readWorkflowStepIoPaneWidths();
  const next = { input: Math.round(widths.input), output: Math.round(widths.output) };
  if (current.input === next.input && current.output === next.output) return;
  snapshot = next;
  try {
    store()?.set(KEY, JSON.stringify(snapshot));
  } catch {
    // The width still applies for this visit; it just is not remembered.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useWorkflowStepIoPaneWidths(): WorkflowStepIoPaneWidths {
  return React.useSyncExternalStore(
    subscribe,
    readWorkflowStepIoPaneWidths,
    readWorkflowStepIoPaneWidths,
  );
}
