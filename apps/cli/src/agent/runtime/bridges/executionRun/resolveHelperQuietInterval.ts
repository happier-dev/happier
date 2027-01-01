import { ActionExecuteFailureSchema, createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getOrganizationPolicySessionDefaults } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { loadManagedSessionDefaultsContextV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import { projectStoredAccountLeveledSettingsV1, type LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { readHelperQuietReportIntervalMs, readSessionBirthSettingHoldV1, resolveLeveledSettingV1, type LeveledSettingDecisionV1, type LeveledSettingNearerLayerV1, type ManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createCliManagedSessionDefaultsContextLoader } from '@/session/creation/cliManagedSessionDefaultsContext';
import type { ExecutionRunManagerStartParams } from './executionRunTypes';

export function readAdmittedHelperQuietInterval(
  decision: LeveledSettingDecisionV1<LeveledSettingValueV1<'coordinationHelperQuietReport'>>,
): number | null {
  if (decision.status === 'unavailable') throw createActionExecuteFailureError(decision.failure);
  if (decision.status === 'repair_required') throw createActionExecuteFailureError({
    ok: false, errorCode: 'settings_repair_required', error: 'Quiet helper reports setting requires repair',
    effectAttempted: false, details: { source: decision.source },
  });
  return readHelperQuietReportIntervalMs(decision.value);
}

export function readSessionBirthHelperQuietInterval(
  decision: Parameters<typeof readAdmittedHelperQuietInterval>[0],
): number | null {
  return readSessionBirthSettingHoldV1(decision) ? null : readAdmittedHelperQuietInterval(decision);
}

/** The levels of a Run whose settings can't be read here. This computer knows its company's choices; a Team that may
 * have fixed one was never read, so nothing nearer may answer for it. */
export function unreadRunManagedDefaults(error: unknown, signal?: AbortSignal): ManagedSessionDefaultsContext {
  signal?.throwIfAborted();
  return {
    policyDefaults: getOrganizationPolicySessionDefaults(configuration.organizationPolicy),
    readFailures: { team: ActionExecuteFailureSchema.parse(parseActionExecuteFailure(error)
      ?? { ok: false, errorCode: 'defaults_unavailable', error: 'defaults_unavailable', effectAttempted: false }) },
  };
}

export async function loadAttachedRunManagedDefaults(input: Readonly<{
  current: ExecutionRunManagerStartParams;
  projectKey: string | null | undefined;
  operation?: SavedSecretOperationContextV1;
  snapshot?: ActiveAccountSettingsSnapshot | null;
  /** The lead Session's own read, for a Run of the lead's own Account in the lead's Project. */
  readLeadDefaults?: () => Promise<ManagedSessionDefaultsContext | undefined>;
}>): Promise<ManagedSessionDefaultsContext> {
  const { current, operation, projectKey, snapshot } = input;
  const credentials = current.promptCredentials;
  const scope = credentials?.requesterSessionCredentialScope;
  const accountId = credentials ? readAccountIdFromToken(credentials.token) : undefined;
  const authorization = current.requesterExecutionAuthorization;
  const account = operation?.settingsWithheld ? null : operation?.readSnapshot() ?? snapshot;
  const settings = projectStoredAccountLeveledSettingsV1(account?.source === 'none' ? undefined : account?.rawSettings);
  const policyDefaults = getOrganizationPolicySessionDefaults(configuration.organizationPolicy);
  // Only what a choice needs is held when the lead's settings can't be read; the Run itself starts.
  const lead = current.projectContext ? undefined : await input.readLeadDefaults?.().catch((error: unknown) => unreadRunManagedDefaults(error, current.signal));
  if (lead) return { ...lead, policyDefaults, memberDefaults: settings ? { settings } : null };
  const projectRef = current.projectContext?.projectRef ?? (projectKey && scope ? { serverId: scope.serverId, projectKey } : undefined);
  const loader = credentials && scope ? createCliManagedSessionDefaultsContextLoader({
    credentials, serverId: scope.serverId, serverHttpBaseUrl: scope.serverHttpBaseUrl,
    serverIdentityId: authorization?.binding.serverIdentityId,
    context: { surface: 'cli', externalActionExecutionAuthorization: authorization },
    ...(accountId && operation && operation.credentials.token === credentials.token ? { sessionCustody: {
      serverId: scope.serverId, accountId, serverHttpBaseUrl: scope.serverHttpBaseUrl,
      isCurrent: () => operation.isCurrent(current.signal),
    } } : {}),
    signal: current.signal,
  }) : undefined;
  const { context }: { context: ManagedSessionDefaultsContext } = loader ? await loadManagedSessionDefaultsContextV1({
    ...current.projectContext, projectRef, policyDefaults, memberDefaults: settings ? { settings } : null,
  }, loader) : { context: { policyDefaults, memberDefaults: settings ? { settings } : null } };
  return context;
}
