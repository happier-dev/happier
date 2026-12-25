import type { AgentAcpRuntimeOptions } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentSessionModeDescriptor } from '@happier-dev/agents';
import type { SessionModeState } from '@/agent/acp/sessionSettings/sessionSettingsState';

type PermissionModeMapping = NonNullable<AgentAcpRuntimeOptions['definition']>['permissionModeMapping'];

/**
 * The modes the permission mapping selects. When the Agent's descriptor doesn't say which of its ids are Modes,
 * these are levels of asking and belong to the permission mode alone: never offered, and Build when chosen.
 */
export function readApprovalLevelModeIds(
  descriptor: AgentSessionModeDescriptor | null, mapping: PermissionModeMapping,
): readonly string[] {
  if (!mapping || descriptor?.agentModeIds || descriptor?.modePermissionModes) return [];
  return Object.entries(mapping).flatMap(([intent, modes]) => intent === 'plan' ? [] : modes ?? []);
}

/** Fixed ids retain their existing contract; candidates require Session advertisement. */
export function resolvePermissionMode(
  selection: string | readonly string[] | null | undefined,
  modes: SessionModeState | null,
): string | null | undefined {
  if (selection === null || selection === undefined || typeof selection === 'string') {
    return selection;
  }
  return selection.find(candidate => modes?.availableModes.some(mode => mode.id === candidate));
}
