import { describe, expect, it } from 'vitest';

import type { Metadata } from '@happier-dev/session-core/state';
import { serializeSessionModeActionOptions } from '@/sync/ops/actions/sessionModeActionSupport';

import {
  computeSessionModePickerControl,
  getSessionModePickerOptions,
  resolveRequestedSessionModeIdForMetadata,
} from './sessionModeControl';

function createMetadata(overrides: Partial<Metadata> = {}): Metadata {
  return {
    path: '/tmp',
    host: 'h',
    ...overrides,
  };
}

describe('sessionModeControl', () => {
  it('uses bundled modes across routing and qualified IDs without borrowing another contribution’s modes', () => {
    const metadata = createMetadata({
      sessionModesV2: { v: 2, agentId: 'opencode', updatedAt: 1, currentModeId: 'build',
        availableModes: [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }] },
      sessionModeOverrideV1: { v: 1, updatedAt: 2, modeId: 'plan' },
    });
    expect(computeSessionModePickerControl({ agentId: 'happier.agent.opencode/opencode', metadata }))
      .toMatchObject({ currentModeId: 'build', requestedModeId: 'plan', isPending: true });
    expect(computeSessionModePickerControl({ agentId: 'acme.agent/opencode', metadata })).toBeNull();
  });

  it('keeps CodeBuddy native Default separate from clearing its permission override after custom runtime publication', () => {
    const native = [{ id: 'default', name: 'Native default' }];
    expect(getSessionModePickerOptions(native, 'codebuddy').map(option => option.id)).toEqual(['', 'default']);
    expect(getSessionModePickerOptions(native, 'droid').map(option => option.id)).toEqual(['default']);
  });

  it('hides a saved Kimi Plan once the advertised workflow only offers Build', () => {
    const metadata = createMetadata({ sessionModeOverrideV1: { v: 1, updatedAt: 2, modeId: 'plan' } });
    expect(computeSessionModePickerControl({ agentId: 'kimi', metadata })).toMatchObject({
      requestedModeId: 'plan', isPending: true,
    });

    metadata.sessionModesV2 = { v: 2, agentId: 'kimi', updatedAt: 3, currentModeId: 'default', availableModes: [
      { id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' },
    ] };
    const supportedModes = computeSessionModePickerControl({ agentId: 'kimi', metadata });
    expect(serializeSessionModeActionOptions(supportedModes).map(option => option.value)).toEqual(['', 'plan']);

    metadata.sessionModesV2 = { ...metadata.sessionModesV2, updatedAt: 4, availableModes: [{ id: 'default', name: 'Default' }] };
    expect(computeSessionModePickerControl({ agentId: 'kimi', metadata })).toBeNull();
  });

  it('does not reinterpret a different Agent mode catalog as an explicit override before catalog arrival', () => {
    const metadata = createMetadata({
      sessionModesV1: {
        v: 1, agentId: 'opencode', updatedAt: 2, currentModeId: 'build',
        availableModes: [{ id: 'build', name: 'Build' }],
      },
      sessionModeOverrideV1: { v: 1, updatedAt: 1, modeId: 'build' },
    });
    expect(computeSessionModePickerControl({ agentId: 'codebuddy', metadata })).toBeNull();
    const ownStaticModes = computeSessionModePickerControl({ agentId: 'claude', metadata });
    expect(ownStaticModes).toMatchObject({ currentModeId: 'default', effectiveModeId: 'default',
      requestedModeId: null, isExplicitOverride: false });
    expect(ownStaticModes?.options.map(mode => mode.id)).toContain('plan');
  });
  it.each(['antigravity', 'acp:fixture', 'opencode'])('infers legacy Plan only when %s advertises it, while preserving explicit intent', (agentId) => {
    const metadata = createMetadata({
      permissionMode: 'plan',
      sessionModesV2: { v: 2, agentId, updatedAt: 1, currentModeId: 'default', availableModes: [
        { id: 'default', name: 'Default' }, { id: 'auto_edit', name: 'Auto edit' },
      ] },
    });
    expect(computeSessionModePickerControl({ agentId, metadata })).toMatchObject({
      requestedModeId: null, effectiveModeId: 'default', isPending: false,
    });
    metadata.sessionModesV2 = { ...metadata.sessionModesV2!, availableModes: [
      ...metadata.sessionModesV2!.availableModes, { id: 'plan', name: 'Plan' },
    ] };
    expect(computeSessionModePickerControl({ agentId, metadata })).toMatchObject({ requestedModeId: 'plan', isPending: true });
    metadata.sessionModesV2 = { ...metadata.sessionModesV2, availableModes: metadata.sessionModesV2.availableModes.filter((mode) => mode.id !== 'plan') };
    metadata.sessionModeOverrideV1 = { v: 1, updatedAt: 2, modeId: 'plan' };
    expect(computeSessionModePickerControl({ agentId, metadata })).toMatchObject({ requestedModeId: 'plan', effectiveModeId: 'plan', isPending: true });
    metadata.sessionModeOverrideV1 = { v: 1, updatedAt: 3, modeId: null };
    metadata.sessionModesV2 = {
      ...metadata.sessionModesV2!,
      availableModes: [...metadata.sessionModesV2!.availableModes, { id: 'plan', name: 'Plan' }],
    };
    expect(computeSessionModePickerControl({ agentId, metadata })).toMatchObject({
      requestedModeId: null, effectiveModeId: 'default', isPending: false,
    });
  });
  it('keeps known native choices selectable when current is unknown, without accepting desired state or stale V1 current', () => {
    const metadata = createMetadata({
      sessionModesV2: { v: 2, agentId: 'opencode', updatedAt: 3, currentModeId: null, availableModes: [{ id: 'plan', name: 'Plan' }] },
      sessionModesV1: { v: 1, agentId: 'opencode', updatedAt: 1, currentModeId: 'build', availableModes: [{ id: 'build', name: 'Build' }] },
    });
    expect(computeSessionModePickerControl({ agentId: 'opencode', metadata })).toMatchObject({
      options: [{ id: 'plan', name: 'Plan' }], currentModeId: null, effectiveModeId: null, isPending: false,
    });
    metadata.sessionModeOverrideV1 = { v: 1, updatedAt: 4, modeId: 'plan' };
    expect(computeSessionModePickerControl({ agentId: 'opencode', metadata })).toMatchObject({ currentModeId: null, requestedModeId: 'plan', effectiveModeId: 'plan', isPending: true });
    metadata.sessionModesV2 = { ...metadata.sessionModesV2!, availableModes: [] };
    expect(computeSessionModePickerControl({ agentId: 'opencode', metadata })).toMatchObject({
      options: [{ id: 'plan', name: 'plan' }],
      currentModeId: null,
      requestedModeId: 'plan',
      effectiveModeId: 'plan',
      isExplicitOverride: true,
      isPending: true,
    });
  });

  it('keeps an explicit non-default override reversible before a mode catalog arrives', () => {
    const control = computeSessionModePickerControl({
      agentId: 'opencode',
      metadata: createMetadata({
        sessionModeOverrideV1: { v: 1, updatedAt: 2, modeId: 'plan' },
      }),
    });

    expect(control).toMatchObject({
      requestedModeId: 'plan',
      effectiveModeId: 'plan',
      isExplicitOverride: true,
    });
    expect(getSessionModePickerOptions(control?.options ?? [], 'opencode').map((option) => option.id))
      .toEqual(['default', 'plan']);
  });
  it('computeSessionModePickerControl returns ACP modes and effective selection', () => {
    const metadata = createMetadata({
      sessionModesV1: {
        v: 1,
        agentId: 'opencode',
        updatedAt: 1,
        currentModeId: 'build',
        availableModes: [
          { id: 'build', name: 'Build', description: 'Do the work' },
          { id: 'plan', name: 'Plan', description: 'Think first' },
        ],
      },
    });

    const res = computeSessionModePickerControl({ agentId: 'opencode', metadata });
    expect(res).not.toBeNull();
    expect(res?.currentModeId).toBe('build');
    expect(res?.effectiveModeId).toBe('build');
    expect(res?.options.map((option) => option.id)).toEqual(['build', 'plan']);
  });

  it('projects producer-declared modes for an external Agent', () => {
    const metadata = createMetadata({
      sessionModesV1: {
        v: 1,
        agentId: 'acme.agent',
        updatedAt: 1,
        currentModeId: 'build',
        availableModes: [{ id: 'build', name: 'Build' }, { id: 'review', name: 'Review' }],
      },
    });

    expect(computeSessionModePickerControl({ agentId: 'acme.agent', metadata })).toMatchObject({
      currentModeId: 'build',
      options: [{ id: 'build', name: 'Build' }, { id: 'review', name: 'Review' }],
    });
  });

  it('computeSessionModePickerControl marks pending when requested override differs from current (ACP)', () => {
    const metadata = createMetadata({
      sessionModesV1: {
        v: 1,
        agentId: 'opencode',
        updatedAt: 1,
        currentModeId: 'build',
        availableModes: [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }],
      },
      sessionModeOverrideV1: { v: 1, updatedAt: 2, modeId: 'plan' },
    });

    const res = computeSessionModePickerControl({ agentId: 'opencode', metadata });
    expect(res?.effectiveModeId).toBe('plan');
    expect(res?.isPending).toBe(true);
    expect(res?.requestedModeId).toBe('plan');
  });

  it('computeSessionModePickerControl supports static modes (Claude)', () => {
    const metadata = createMetadata();
    const res = computeSessionModePickerControl({ agentId: 'claude', metadata });
    expect(res).not.toBeNull();
    expect(res?.currentModeId).toBe('default');
    expect(res?.effectiveModeId).toBe('default');
    expect(res?.options.map((o) => o.id)).toContain('plan');
  });

  it('computeSessionModePickerControl treats legacy permissionMode=plan as requested plan mode', () => {
    const metadata = createMetadata({ permissionMode: 'plan', permissionModeUpdatedAt: 10 } as any);
    const res = computeSessionModePickerControl({ agentId: 'claude', metadata });
    expect(res?.requestedModeId).toBe('plan');
    expect(res?.effectiveModeId).toBe('plan');
    metadata.sessionModeOverrideV1 = { v: 1, updatedAt: 11, modeId: null };
    expect(computeSessionModePickerControl({ agentId: 'claude', metadata })).toMatchObject({
      requestedModeId: null, effectiveModeId: 'default', isPending: false,
    });
  });

  it('falls back to legacy ACP metadata keys when canonical keys are absent', () => {
    const metadata = createMetadata({
      acpSessionModesV1: {
        v: 1,
        agentId: 'opencode',
        updatedAt: 1,
        currentModeId: 'build',
        availableModes: [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }],
      },
      acpSessionModeOverrideV1: { v: 1, updatedAt: 2, modeId: 'plan' },
    });

    const res = computeSessionModePickerControl({ agentId: 'opencode', metadata });
    expect(res?.effectiveModeId).toBe('plan');
  });

  it('uses the newest session-mode override alias when canonical and legacy diverge', () => {
    const metadata = createMetadata({
      sessionModesV1: {
        v: 1,
        agentId: 'opencode',
        updatedAt: 1,
        currentModeId: 'build',
        availableModes: [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }],
      },
      sessionModeOverrideV1: { v: 1, updatedAt: 2, modeId: 'build' },
      acpSessionModeOverrideV1: { v: 1, updatedAt: 3, modeId: 'plan' },
    });

    const res = computeSessionModePickerControl({ agentId: 'opencode', metadata });
    expect(res?.effectiveModeId).toBe('plan');
    expect(res?.requestedModeId).toBe('plan');
  });

  it('computeSessionModePickerControl returns Codex app-server modes from generic session metadata', () => {
    const metadata = createMetadata({
      sessionModesV1: {
        v: 1,
        agentId: 'codex',
        updatedAt: 1,
        currentModeId: 'default',
        availableModes: [
          { id: 'default', name: 'Default' },
          { id: 'plan', name: 'Plan', description: 'Think first' },
        ],
      },
      sessionModeOverrideV1: { v: 1, updatedAt: 2, modeId: 'plan' },
    });

    const res = computeSessionModePickerControl({ agentId: 'codex', metadata });
    expect(res).not.toBeNull();
    expect(res?.effectiveModeId).toBe('plan');
    expect(res?.isPending).toBe(true);
    expect(res?.options.map((option) => option.id)).toEqual(['default', 'plan']);
  });

  it('publishes the real default mode id when the provider exposes default as an actual option', () => {
    const metadata = createMetadata({
      sessionModesV1: {
        v: 1,
        agentId: 'codex',
        updatedAt: 1,
        currentModeId: 'plan',
        availableModes: [
          { id: 'default', name: 'Default' },
          { id: 'plan', name: 'Plan' },
        ],
      },
    });

    const control = computeSessionModePickerControl({ agentId: 'codex', metadata });
    expect(resolveRequestedSessionModeIdForMetadata(control, 'default')).toBe('default');
    expect(serializeSessionModeActionOptions(control).map((option) => option.value)).toEqual(['default', 'plan']);
  });

  it('offers mapped permission restoration separately from a provider native default', () => {
    const control = computeSessionModePickerControl({
      agentId: 'devin',
      metadata: createMetadata({
        sessionModesV2: {
          v: 2, agentId: 'devin', updatedAt: 1, currentModeId: 'plan',
          availableModes: [{ id: 'default', name: 'Provider default' }, { id: 'plan', name: 'Plan' }],
        },
      }),
    });
    expect(serializeSessionModeActionOptions(control).map((option) => option.value)).toEqual(['', 'default', 'plan']);
  });

  it('treats default as a clear sentinel when the provider does not expose a real default option', () => {
    const metadata = createMetadata({
      sessionModesV1: {
        v: 1,
        agentId: 'opencode',
        updatedAt: 1,
        currentModeId: 'build',
        availableModes: [
          { id: 'build', name: 'Build' },
          { id: 'plan', name: 'Plan' },
        ],
      },
    });

    const control = computeSessionModePickerControl({ agentId: 'opencode', metadata });
    expect(resolveRequestedSessionModeIdForMetadata(control, 'default')).toBe('');
  });
});
