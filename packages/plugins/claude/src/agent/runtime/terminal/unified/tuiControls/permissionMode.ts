import {
  captureFailureToResult,
  captureScreenState,
  sendResultToFailure,
  type ControlRuntime,
} from './controlRuntime.js';
import type { ControlAttemptResult } from './outcome.js';
import {
  isSafeWindowForModeCycle,
  resolveClaudeScreenInFlightSteerVeto,
  resolveClaudeScreenModeCycleVeto,
  type ClaudeScreenState,
  type ClaudeTuiModeMarker,
} from '../screenState.js';
import type { ClaudeTuiControlTelemetrySink } from './telemetry.js';
import { CLAUDE_NATIVE_PERMISSION_MODES } from '../../../../permissionModes.js';
import { mapToClaudePermissionMode, readClaudeSessionPermissionModeOverride } from '../../../permissionMode.js';

/**
 * Permission/plan mode control via verified raw ShiftTab cycling.
 *
 * NEVER uses `/permissions` (it is a permission-rule editor, not a mode setter). The cycle order
 * and reachable set are dynamic (probe P-E: `auto` is model/account-gated; `default` has no marker),
 * so the controller verifies the status marker after EVERY press and stops once it reaches the target,
 * cycles back to an already-seen marker, or exhausts a bounded attempt limit — it never counts presses.
 */
export type PermissionModeDesired = Readonly<{
  permissionMode?: string | undefined;
  agentModeId?: string | null | undefined;
}>;

/**
 * Mode-cycle window policy (probe Q-A on 2.1.173):
 * - `'idle'` (default): only an interactive non-generating composer is safe — unchanged behavior.
 * - `'in_flight_steer'`: additionally allows the steer-safe GENERATING window (probe-proven: raw
 *   ShiftTab registers live mid-generation/tool-execution, the footer marker renders and verifies,
 *   and output is not corrupted). Dialogs/pickers/drafts/unknown screens still defer.
 */
export type PermissionModeCycleWindow = 'idle' | 'in_flight_steer';

export type PendingPermissionModeCycle = Readonly<{
  target: ClaudeTuiModeMarker;
  visited: ReadonlySet<ClaudeTuiModeMarker>;
  awaitingChangeFrom: ClaudeTuiModeMarker;
}>;

function awaitPermissionModePaint(modeCycle: PendingPermissionModeCycle): ControlAttemptResult {
  return { kind: 'scheduled', timing: 'queued_until_safe_window', reason: 'delivered_unverified', modeCycle };
}

export type PermissionModeContext = Readonly<{
  runtime: ControlRuntime;
  telemetry?: ClaudeTuiControlTelemetrySink | undefined;
  maxAttempts?: number | undefined;
  window?: PermissionModeCycleWindow | undefined;
  pendingCycle?: PendingPermissionModeCycle | undefined;
}>;

export type TargetModeResolution =
  | Readonly<{ kind: 'cyclable'; marker: ClaudeTuiModeMarker }>
  | Readonly<{ kind: 'launch_only'; mode: string }>;

const DEFAULT_MAX_ATTEMPTS = 6;

function resolveModeCycleWindowVeto(
  state: ClaudeScreenState,
  window: PermissionModeCycleWindow | undefined,
): string | null {
  return window === 'in_flight_steer'
    ? resolveClaudeScreenModeCycleVeto(state)
    : resolveClaudeScreenInFlightSteerVeto(state);
}

function resolveModeCycleBlockedReason(
  state: ClaudeScreenState,
  window: PermissionModeCycleWindow | undefined,
): string {
  return resolveModeCycleWindowVeto(state, window) ?? 'unsafe_window';
}

export function resolveTargetModeMarker(desired: PermissionModeDesired): TargetModeResolution {
  const override = readClaudeSessionPermissionModeOverride(desired.agentModeId);
  if (override !== null) return { kind: 'cyclable', marker: override };

  const permissionMode = typeof desired.permissionMode === 'string'
    && Object.hasOwn(CLAUDE_NATIVE_PERMISSION_MODES, desired.permissionMode)
    ? mapToClaudePermissionMode(desired.permissionMode)
    : desired.permissionMode;
  switch (permissionMode) {
    case 'default':
      return { kind: 'cyclable', marker: 'default' };
    case 'acceptEdits':
      return { kind: 'cyclable', marker: 'acceptEdits' };
    case 'plan':
      return { kind: 'cyclable', marker: 'plan' };
    case 'auto':
      return { kind: 'cyclable', marker: 'auto' };
    case 'bypassPermissions':
      return { kind: 'cyclable', marker: 'bypassPermissions' };
    case 'dontAsk':
      return { kind: 'launch_only', mode: permissionMode };
    default:
      return { kind: 'launch_only', mode: desired.permissionMode ?? 'unknown' };
  }
}

export async function applyPermissionModeControl(
  ctx: PermissionModeContext,
  desired: PermissionModeDesired,
): Promise<ControlAttemptResult> {
  const target = resolveTargetModeMarker(desired);
  if (target.kind === 'launch_only') {
    return { kind: 'requires_restart', reason: `mode_not_cycle_reachable:${target.mode}` };
  }

  const { port, wait, timings } = ctx.runtime;
  const maxAttempts = Math.max(1, ctx.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const isSafeWindow = (screen: ClaudeScreenState): boolean =>
    isSafeWindowForModeCycle(screen)
    || (ctx.window === 'in_flight_steer'
      && screen.generating
      && resolveClaudeScreenModeCycleVeto(screen) === null);

  let cycle = ctx.pendingCycle;
  let initial;
  try {
    initial = await captureScreenState(port);
  } catch (error) {
    if (cycle) return awaitPermissionModePaint(cycle);
    throw error;
  }
  if (initial.kind !== 'state') {
    return cycle && initial.kind === 'capture_failed'
      ? awaitPermissionModePaint(cycle)
      : captureFailureToResult(initial);
  }

  let state = initial.state;
  // A repeated footer immediately after Shift+Tab does not prove a cycle or a lost key.
  // Resume on the next readiness observation of a changed footer, without repeating that press.
  if (cycle && (state.modeMarker === null || state.modeMarker === cycle.awaitingChangeFrom)) {
    return awaitPermissionModePaint(cycle);
  }
  // A complete matching footer needs no Shift+Tab or safe window for sending it.
  if (state.completeModeMarker === target.marker) {
    return { kind: 'already_effective', effective: target.marker };
  }
  if (!isSafeWindow(state)) {
    return {
      kind: 'scheduled',
      timing: 'queued_until_safe_window',
      reason: resolveModeCycleBlockedReason(state, ctx.window),
      modeCycle: cycle,
    };
  }

  if (state.modeMarker === null) {
    return { kind: 'scheduled', timing: 'queued_until_safe_window', reason: 'permission_mode_not_visible' };
  }
  if (state.modeMarker === target.marker) {
    return { kind: 'already_effective', effective: target.marker };
  }

  const visited = new Set(cycle?.target === target.marker ? cycle.visited : undefined);
  while (true) {
    const marker: ClaudeTuiModeMarker | null = state.modeMarker;
    if (marker === null) {
      return { kind: 'scheduled', timing: 'queued_until_safe_window', reason: 'permission_mode_not_visible' };
    }
    if (marker === target.marker) {
      return { kind: 'applied', effective: target.marker, timing: 'current_window' };
    }
    if (visited.has(marker)) {
      ctx.telemetry?.emit({
        name: 'unified.control.verification_mismatch',
        properties: { key: 'permissionMode', expected: target.marker, observed: marker },
      });
      return { kind: 'unreachable', reason: `${target.marker}_not_reachable` };
    }
    if (visited.size >= maxAttempts) {
      return { kind: 'unreachable', reason: `${target.marker}_not_reached_within_${maxAttempts}_attempts` };
    }

    if (!isSafeWindow(state)) {
      return {
        kind: 'scheduled',
        timing: 'queued_until_safe_window',
        reason: resolveModeCycleWindowVeto(state, ctx.window) ?? 'safe_window_lost',
        modeCycle: cycle,
      };
    }

    let captured;
    try {
      const sendFailure = sendResultToFailure(await port.sendSpecialKey('ShiftTab'));
      if (sendFailure) return cycle ? awaitPermissionModePaint(cycle) : sendFailure;

      visited.add(marker);
      cycle = { target: target.marker, visited, awaitingChangeFrom: marker };
      await wait(timings.modeCycleSettleMs);
      captured = await captureScreenState(port);
    } catch (error) {
      if (cycle) return awaitPermissionModePaint(cycle);
      throw error;
    }
    if (captured.kind !== 'state') {
      return captured.kind === 'capture_failed' ? awaitPermissionModePaint(cycle) : captureFailureToResult(captured);
    }
    state = captured.state;

    if (state.modeMarker === null || state.modeMarker === marker) {
      return awaitPermissionModePaint(cycle);
    }
  }
}
