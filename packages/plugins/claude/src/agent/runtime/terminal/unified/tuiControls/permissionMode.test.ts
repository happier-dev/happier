import { describe, expect, it } from 'vitest';

import { createFakeControlPort, type FakeControlPort } from './fakeControlPort.js';
import {
  applyPermissionModeControl,
  resolveTargetModeMarker,
  type PermissionModeContext,
} from './permissionMode.js';
import { DEFAULT_CLAUDE_TUI_CONTROL_TIMINGS } from './types.js';
import type { ControlRuntime } from './controlRuntime.js';

function runtimeFor(port: FakeControlPort): ControlRuntime {
  return { port, wait: async () => undefined, timings: DEFAULT_CLAUDE_TUI_CONTROL_TIMINGS, nowMs: () => 0 };
}

function ctxFor(port: FakeControlPort): PermissionModeContext {
  return { runtime: runtimeFor(port), maxAttempts: 6 };
}

const DEFAULT = ['╭─────╮', '│ >   │', '╰─────╯', '  ? for shortcuts'].join('\n');
const ACCEPT = ['╭─────╮', '│ >   │', '╰─────╯', '  ⏵⏵ accept edits on (shift+tab to cycle)'].join('\n');
const PLAN = ['╭─────╮', '│ >   │', '╰─────╯', '  ⏸ plan mode on (shift+tab to cycle)'].join('\n');
const AUTO = ['╭─────╮', '│ >   │', '╰─────╯', '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\n');
const GENERATING = ['● working', '✶ Forging… (10s · esc to interrupt)'].join('\n');

describe('resolveTargetModeMarker', () => {
  it('maps canonical and aliased permission modes to cycle markers', () => {
    expect(resolveTargetModeMarker({ permissionMode: 'acceptEdits' })).toEqual({ kind: 'cyclable', marker: 'acceptEdits' });
    expect(resolveTargetModeMarker({ permissionMode: 'safe-yolo' })).toEqual({ kind: 'cyclable', marker: 'auto' });
    expect(resolveTargetModeMarker({ permissionMode: 'yolo' })).toEqual({ kind: 'cyclable', marker: 'bypassPermissions' });
    expect(resolveTargetModeMarker({ agentModeId: 'plan', permissionMode: 'default' })).toEqual({ kind: 'cyclable', marker: 'plan' });
  });

  it('gives agentModeId=plan precedence over the permission mode, and leaving plan falls back to it (incident cmq9hemcs)', () => {
    // Entering plan: plan wins even when the session-control permission mode is safe-yolo.
    expect(resolveTargetModeMarker({ agentModeId: 'plan', permissionMode: 'safe-yolo' })).toEqual({ kind: 'cyclable', marker: 'plan' });
    // Leaving plan: the cleared agent mode hands control back to the permission mode.
    expect(resolveTargetModeMarker({ agentModeId: null, permissionMode: 'safe-yolo' })).toEqual({ kind: 'cyclable', marker: 'auto' });
  });

  it('keeps native dontAsk launch-only and maps read-only through the canonical plan policy', () => {
    expect(resolveTargetModeMarker({ permissionMode: 'dontAsk' }).kind).toBe('launch_only');
    expect(resolveTargetModeMarker({ permissionMode: 'read-only' })).toEqual({ kind: 'cyclable', marker: 'plan' });
  });
});

describe('applyPermissionModeControl — verified ShiftTab cycling (B11)', () => {
  it.each(['safe-yolo', 'default'])('waits for a visible mode footer before applying %s, then recovers', async (permissionMode) => {
    // Claude Code 2.1.289, 142x10 tmux pane: the custom statusline fits but the
    // permission footer is clipped, even while acceptEdits is actually active.
    const cropped = ['────────────────────', '❯ ', '────────────────────', '  Opus 5.5'].join('\n');
    const port = createFakeControlPort({ captures: [cropped, ACCEPT] });

    expect(await applyPermissionModeControl(ctxFor(port), { permissionMode })).toMatchObject({
      kind: 'scheduled', reason: 'permission_mode_not_visible',
    });
    expect(port.sentKeys).toEqual([]);
    expect(await applyPermissionModeControl(ctxFor(port), { permissionMode: 'acceptEdits' })).toMatchObject({
      kind: 'already_effective', effective: 'acceptEdits',
    });
    expect(port.sentKeys).toEqual([]);
  });

  it.each(['a draft', '/effort low'])('keeps waiting to change modes while the composer contains %s', async (draft) => {
    const port = createFakeControlPort({ captures: [DEFAULT.replace('>   ', `> ${draft} `), DEFAULT, ACCEPT] });

    expect(await applyPermissionModeControl(ctxFor(port), { permissionMode: 'acceptEdits' })).toMatchObject({
      kind: 'scheduled', reason: 'user_draft',
    });
    expect(port.sentKeys).toEqual([]);

    expect(await applyPermissionModeControl(ctxFor(port), { permissionMode: 'acceptEdits' })).toMatchObject({
      kind: 'applied', effective: 'acceptEdits',
    });
    expect(port.sentKeys).toEqual(['ShiftTab']);
  });

  it.each([
    { screen: ['Do you trust the files in this folder?', '❯ 1. Yes', '  2. No', '  ? for shortcuts'].join('\n'), reason: 'trust_prompt' },
    { screen: DEFAULT.replace('>   ', '> a draft ').replace('? for shortcuts', 'Opus 5.6'), reason: 'user_draft' },
  ])('does not verify Ask first from a screen without a mode-bearing composer ($reason)', async ({ screen, reason }) => {
    const port = createFakeControlPort({ captures: [screen] });

    expect(await applyPermissionModeControl(ctxFor(port), { agentModeId: 'ask-first' })).toMatchObject({
      kind: 'scheduled', timing: 'queued_until_safe_window', reason,
    });
    expect(port.sentKeys).toEqual([]);
  });

  it('does not infer default or continue cycling when the footer disappears after a press', async () => {
    const cropped = ['────────────────────', '❯ ', '────────────────────', '  Opus 5.5'].join('\n');
    const port = createFakeControlPort({ captures: [DEFAULT, cropped] });

    expect(await applyPermissionModeControl(ctxFor(port), { permissionMode: 'acceptEdits' })).toMatchObject({
      kind: 'scheduled', reason: 'delivered_unverified',
    });
    expect(port.sentKeys).toEqual(['ShiftTab']);
  });
  it.each(['capture', 'key', 'throw'])('keeps the mode choice pending after a %s failure mid-cycle', async (failure) => {
    const port = createFakeControlPort({ captures: failure === 'capture' ? [DEFAULT, ACCEPT, PLAN] : [DEFAULT, ACCEPT, ACCEPT, PLAN] });
    let captureAttempts = 0;
    let pressAttempts = 0;
    const context = ctxFor({
      ...port,
      async captureScreen() {
        captureAttempts += 1;
        if (failure === 'capture' && captureAttempts === 2) return { status: 'failed', reason: 'capture unavailable' };
        return port.captureScreen();
      },
      async sendSpecialKey(key) {
        pressAttempts += 1;
        if (pressAttempts === 2 && failure === 'key') return { status: 'failed', reason: 'key unavailable' };
        if (pressAttempts === 2 && failure === 'throw') throw new Error('terminal unavailable');
        return port.sendSpecialKey(key);
      },
    });

    const first = await applyPermissionModeControl(context, { permissionMode: 'plan' });
    expect(first).toMatchObject({ kind: 'scheduled', timing: 'queued_until_safe_window' });
    expect(port.sentKeys).toEqual(['ShiftTab']);
    if (first.kind !== 'scheduled') throw new Error('Expected the mode choice to be pending');

    const resumed = await applyPermissionModeControl(
      { ...context, pendingCycle: first.modeCycle },
      { permissionMode: 'plan' },
    );
    expect(resumed).toMatchObject({ kind: 'applied', effective: 'plan' });
    expect(port.sentKeys).toEqual(['ShiftTab', 'ShiftTab']);
  });

  it('keeps the mode choice pending when the retry capture throws', async () => {
    const port = createFakeControlPort({ captures: [DEFAULT, ACCEPT, PLAN] });
    let captures = 0;
    const context = ctxFor({
      ...port,
      async captureScreen() {
        captures += 1;
        if (captures === 2) return { status: 'failed', reason: 'capture unavailable' };
        if (captures === 3) throw new Error('terminal unavailable');
        return port.captureScreen();
      },
    });
    const desired = { permissionMode: 'plan' };

    const first = await applyPermissionModeControl(context, desired);
    if (first.kind !== 'scheduled') throw new Error('Expected the mode choice to be pending');
    const retry = await applyPermissionModeControl({ ...context, pendingCycle: first.modeCycle }, desired);
    if (retry.kind !== 'scheduled') throw new Error('Expected the mode choice to remain pending');
    const resumed = await applyPermissionModeControl({ ...context, pendingCycle: retry.modeCycle }, desired);
    expect(resumed).toMatchObject({ kind: 'applied', effective: 'plan' });
    expect(port.sentKeys).toEqual(['ShiftTab', 'ShiftTab']);
  });

  it('cycles with raw ShiftTab until the target marker, verifying after each press (B4)', async () => {
    const port = createFakeControlPort({ captures: [DEFAULT, ACCEPT, PLAN] });

    const result = await applyPermissionModeControl(ctxFor(port), { permissionMode: 'plan' });

    expect(result).toMatchObject({ kind: 'applied', effective: 'plan' });
    expect(port.sentKeys).toEqual(['ShiftTab', 'ShiftTab']);
    // Never uses /permissions (it is an editor, not a mode setter) — B3.
    expect(port.sentLiteral).toHaveLength(0);
  });

  it('short-circuits when already in the target mode without pressing any key', async () => {
    const port = createFakeControlPort({ captures: [PLAN] });
    const result = await applyPermissionModeControl(ctxFor(port), { agentModeId: 'plan', permissionMode: 'default' });
    expect(result.kind).toBe('already_effective');
    expect(port.sentKeys).toHaveLength(0);
  });

  it.each([
    { permissionMode: 'auto', reason: 'auto_not_reachable' },
    { permissionMode: 'yolo', reason: 'bypassPermissions_not_reachable' },
  ])('leaves $permissionMode unapplied when it is absent from the native cycle (B5)', async ({ permissionMode, reason }) => {
    // Auto can be model/account-gated; bypass is absent unless enabled at launch.
    // Neither case may report a successful change after cycling back to default.
    const port = createFakeControlPort({ captures: [DEFAULT, ACCEPT, PLAN, DEFAULT] });

    const result = await applyPermissionModeControl(ctxFor(port), { permissionMode });

    expect(result).toEqual({ kind: 'unreachable', reason });
    expect(port.sentLiteral).toHaveLength(0);
    // Bounded: it stops once it cycles back to a previously seen marker.
    expect(port.sentKeys.length).toBeLessThanOrEqual(6);
  });

  it('honors a bounded attempt limit even if the marker never repeats', async () => {
    const port = createFakeControlPort({ captures: [DEFAULT, ACCEPT, PLAN, AUTO] });
    const result = await applyPermissionModeControl({ runtime: runtimeFor(port), maxAttempts: 2 }, { permissionMode: 'bypassPermissions' });
    expect(result.kind).toBe('unreachable');
    expect(port.sentKeys.length).toBeLessThanOrEqual(2);
  });

  it('treats dontAsk as requires_restart and sends no keys', async () => {
    const port = createFakeControlPort({ captures: [DEFAULT] });
    const result = await applyPermissionModeControl(ctxFor(port), { permissionMode: 'dontAsk' });
    expect(result.kind).toBe('requires_restart');
    expect(port.sentKeys).toHaveLength(0);
  });

  it('queues until a safe window when Claude is generating', async () => {
    const port = createFakeControlPort({ captures: [GENERATING] });
    const result = await applyPermissionModeControl(ctxFor(port), { permissionMode: 'acceptEdits' });
    expect(result).toMatchObject({ kind: 'scheduled', timing: 'queued_until_safe_window', reason: 'unsafe_window' });
    expect(port.sentKeys).toHaveLength(0);
  });

  it('reports the exact blocker reason when a known prompt blocks the default mode-cycle window', async () => {
    const GENERATING_PERMISSION_PROMPT = [
      '✶ Forging… (10s · esc to interrupt)',
      'Do you want to proceed?',
      '❯ 1. Yes',
      '  2. No',
      '  ? for shortcuts',
    ].join('\n');
    const port = createFakeControlPort({ captures: [GENERATING_PERMISSION_PROMPT] });
    const result = await applyPermissionModeControl(ctxFor(port), { permissionMode: 'acceptEdits' });
    expect(result).toMatchObject({
      kind: 'scheduled',
      timing: 'queued_until_safe_window',
      reason: 'permission_prompt',
    });
    expect(port.sentKeys).toHaveLength(0);
  });
});

describe('applyPermissionModeControl — in_flight_steer window (lane Q, probe Q-A)', () => {
  // Probe Q-A (2.1.173): raw ShiftTab registers LIVE during generation and the footer marker
  // renders mid-generation, so verified cycling is safe in the steer-safe generating window.
  const GENERATING_DEFAULT = ['● working', '✶ Forging… (10s · esc to interrupt)', '╭─────╮', '│ >   │', '╰─────╯', '  ⏸ manual'].join('\n');
  const GENERATING_ACCEPT = [
    '● working',
    '✶ Forging… (12s · esc to interrupt)',
    '╭─────╮', '│ >   │', '╰─────╯',
    '  ⏵⏵ accept edits on (shift+tab to cycle)',
  ].join('\n');
  const GENERATING_PERMISSION_PROMPT_DEFAULT = [
    '✶ Forging… (10s · esc to interrupt)',
    'Do you want to proceed?',
    '1. Yes',
    '  ? for shortcuts',
  ].join('\n');
  it('cycles and verifies the marker mid-generation when the steer window is allowed', async () => {
    const port = createFakeControlPort({ captures: [GENERATING_DEFAULT, GENERATING_ACCEPT] });

    const result = await applyPermissionModeControl(
      { ...ctxFor(port), window: 'in_flight_steer' },
      { permissionMode: 'acceptEdits' },
    );

    expect(result).toMatchObject({ kind: 'applied', effective: 'acceptEdits', timing: 'current_window' });
    expect(port.sentKeys).toEqual(['ShiftTab']);
  });

  it('defers mode cycling while a permission prompt replaces the composer', async () => {
    const port = createFakeControlPort({
      captures: [GENERATING_PERMISSION_PROMPT_DEFAULT, GENERATING_DEFAULT, GENERATING_ACCEPT],
    });
    const context = { ...ctxFor(port), window: 'in_flight_steer' } as const;

    expect(await applyPermissionModeControl(context, { permissionMode: 'acceptEdits' })).toMatchObject({
      kind: 'scheduled', reason: 'permission_mode_not_visible',
    });
    expect(port.sentKeys).toEqual([]);

    expect(await applyPermissionModeControl(context, { permissionMode: 'acceptEdits' })).toMatchObject({
      kind: 'applied', effective: 'acceptEdits',
    });
    expect(port.sentKeys).toEqual(['ShiftTab']);
  });

  it('recognizes the current Default mode even when generation prevents cycling', async () => {
    const port = createFakeControlPort({ captures: [GENERATING_DEFAULT.replace('manual', 'manual mode on')] });

    expect(await applyPermissionModeControl(ctxFor(port), { permissionMode: 'default' })).toEqual({
      kind: 'already_effective', effective: 'default',
    });
    expect(port.sentKeys).toEqual([]);
  });

  it('default window keeps deferring on generating screens (no behavior change)', async () => {
    const port = createFakeControlPort({ captures: [GENERATING_DEFAULT] });

    const result = await applyPermissionModeControl(ctxFor(port), { permissionMode: 'acceptEdits' });

    expect(result).toMatchObject({ kind: 'scheduled', timing: 'queued_until_safe_window' });
    expect(port.sentKeys).toHaveLength(0);
  });

  it('keeps non-permission prompt blockers deferred in the mode-cycle window with exact reasons', async () => {
    const GENERATING_TRUST_PROMPT = [
      '✶ Forging… (10s · esc to interrupt)',
      'Do you trust the files in this folder?',
      '1. Yes',
    ].join('\n');
    const port = createFakeControlPort({ captures: [GENERATING_TRUST_PROMPT] });

    const result = await applyPermissionModeControl(
      { ...ctxFor(port), window: 'in_flight_steer' },
      { permissionMode: 'acceptEdits' },
    );

    expect(result).toMatchObject({
      kind: 'scheduled',
      timing: 'queued_until_safe_window',
      reason: 'trust_prompt',
    });
    expect(port.sentKeys).toHaveLength(0);
  });
});
