import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getOrganizationPolicySessionDefaults } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { loadManagedSessionDefaultsContextV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import { projectStoredAccountLeveledSettingsV1, type LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { readSessionBirthSettingHoldV1, resolveLeveledSettingV1, type LeveledSettingDecisionV1, type LeveledSettingNearerLayerV1, type ManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createCliManagedSessionDefaultsContextLoader } from '@/session/creation/cliManagedSessionDefaultsContext';
import type { ExecutionRunManagerStartParams } from './executionRunTypes';

export function readHelperQuietReportIntervalMs(value: LeveledSettingValueV1<'coordinationHelperQuietReport'>): number | null {
  const { afterMinutes } = value;
  return afterMinutes === null ? null : afterMinutes * 60_000;
}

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

export async function resolveAttachedRunQuietInterval(input: Readonly<{
  current: ExecutionRunManagerStartParams;
  projectKey: string | null | undefined;
  operation?: SavedSecretOperationContextV1;
  snapshot?: ActiveAccountSettingsSnapshot | null;
  nearer: readonly LeveledSettingNearerLayerV1[];
  /** The lead Session's own read, for a Run of the lead's own Account in the lead's Project. */
  readLeadDefaults?: () => Promise<ManagedSessionDefaultsContext | undefined>;
}>): Promise<number | null> {
  const { current, operation, projectKey, snapshot } = input;
  const credentials = current.promptCredentials;
  const scope = credentials?.requesterSessionCredentialScope;
  const accountId = credentials ? readAccountIdFromToken(credentials.token) : undefined;
  const authorization = current.requesterExecutionAuthorization;
  const account = operation?.settingsWithheld ? null : operation?.readSnapshot() ?? snapshot;
  const settings = projectStoredAccountLeveledSettingsV1(account?.source === 'none' ? undefined : account?.rawSettings);
  const policyDefaults = getOrganizationPolicySessionDefaults(configuration.organizationPolicy);
  const lead = current.projectContext ? undefined : await input.readLeadDefaults?.();
  if (lead) return readAdmittedHelperQuietInterval(resolveLeveledSettingV1({ ...lead, policyDefaults,
    memberDefaults: settings ? { settings } : null, id: 'coordinationHelperQuietReport', nearer: input.nearer }));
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
  // Private choices this computer was never given don't take part, as at a Session's own start. A read that fails still stops the start.
  return readAdmittedHelperQuietInterval(resolveLeveledSettingV1({ ...context, id: 'coordinationHelperQuietReport', nearer: input.nearer }));
}
