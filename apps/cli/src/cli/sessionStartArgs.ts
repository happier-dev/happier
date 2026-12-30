import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import type { PermissionMode } from '@/api/types';
import type {
  SecretReferenceOverlayV1,
} from '@happier-dev/protocol';
import type { AgentSessionModeDescriptor } from '@happier-dev/agents/sessionModes';
import type { CredentialProvenance } from '@/persistence';

import { partitionProviderSessionArgs } from '@/cli/providerSessionArgPartition';

export type ParsedSessionStartArgs = {
  startedBy: 'daemon' | 'terminal' | undefined;
  permissionMode: PermissionMode | undefined;
  permissionModeUpdatedAt: number | undefined;
  sessionModeId: string | undefined;
  sessionModeUpdatedAt: number | undefined;
  modelId: string | undefined;
  providerConnectionId: string | undefined;
  modelUpdatedAt: number | undefined;
  modelSelection: SessionModelSelection | undefined;
  /** One-shot, value-free Saved Secret reference override for this launch. */
  secretReferenceOverlay: SecretReferenceOverlayV1 | undefined;
};

export function parseSessionStartArgs(args: string[]): ParsedSessionStartArgs {
  const firstArg = args[0];
  const parsed = partitionProviderSessionArgs({
    args,
    providerSubcommand: typeof firstArg === 'string' && !firstArg.startsWith('-') ? firstArg : null,
  });

  return {
    startedBy: parsed.startedBy,
    permissionMode: parsed.permissionMode,
    permissionModeUpdatedAt: parsed.permissionModeUpdatedAt,
    sessionModeId: parsed.sessionModeId,
    sessionModeUpdatedAt: parsed.sessionModeUpdatedAt,
    modelId: parsed.modelId,
    providerConnectionId: parsed.providerConnectionId,
    modelUpdatedAt: parsed.modelUpdatedAt,
    modelSelection: parsed.modelSelection,
    secretReferenceOverlay: parsed.secretReferenceOverlay,
  };
}

export function readOptionalFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  const value = args[idx + 1];
  if (!value || value.startsWith('-')) return undefined;
  return value;
}

export function readOptionalFlagValueFromAliases(args: string[], flags: readonly string[]): string | undefined {
  let resolved: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!flags.includes(arg)) continue;
    const value = args[i + 1];
    if (!value || value.startsWith('-')) continue;
    resolved = value;
  }
  return resolved;
}

// Marks authored `session create` argv in the local Action executor context.
export const sessionCreateCliPlanFlag = Symbol('sessionCreateCliPlanFlag');

type SessionStartModeArgs = Pick<ParsedSessionStartArgs,
  'permissionMode' | 'permissionModeUpdatedAt' | 'sessionModeId' | 'sessionModeUpdatedAt'>;
type SessionStartAuthority = Readonly<{
  credentialProvenance?: CredentialProvenance | undefined;
  agentShell?: boolean;
  hasRequesterSessionCredentialScope?: boolean;
  startedBy?: ParsedSessionStartArgs['startedBy'];
  existingSessionId?: string;
  resume?: string | boolean | undefined;
  nativeFork?: boolean;
}>;

export function applyDeprecatedSessionStartAliasesForAgent(
  params: SessionStartModeArgs & SessionStartAuthority & {
    descriptor?: Pick<AgentSessionModeDescriptor, 'planModeId'> | null;
  },
): SessionStartModeArgs {
  const { permissionMode, permissionModeUpdatedAt, sessionModeId, sessionModeUpdatedAt } = params;
  const planModeId = params.descriptor?.planModeId;
  if (permissionMode !== 'plan' || !planModeId || (sessionModeId && sessionModeId !== planModeId)
    || params.credentialProvenance !== 'stored_session'
    || params.agentShell || params.hasRequesterSessionCredentialScope
    || params.startedBy === 'daemon' || params.existingSessionId || params.resume || params.nativeFork) {
    return { permissionMode, permissionModeUpdatedAt, sessionModeId, sessionModeUpdatedAt };
  }
  return {
    permissionMode: undefined,
    permissionModeUpdatedAt: undefined,
    sessionModeId: sessionModeId ?? planModeId,
    sessionModeUpdatedAt: sessionModeUpdatedAt ?? (sessionModeId ? undefined : permissionModeUpdatedAt),
  };
}
