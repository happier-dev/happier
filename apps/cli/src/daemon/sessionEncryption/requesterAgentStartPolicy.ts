import type { AccountSettings, MachineReachV1 } from '@happier-dev/protocol';
import type { BoundSessionHelperAdmissionV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import type { RequesterSessionRuntimeContext } from './requesterSessionCredentials';

export type RequesterAgentStartPolicyV1 = Readonly<Pick<AccountSettings,
  'workDepthLimit' | 'sessionAgentStartAllowListsV1' | 'sessionAgentSpawnPolicyV1'> & { machineDriveReach?: MachineReachV1 }>;

export type BoundSessionAgentStartPolicyV1 = RequesterAgentStartPolicyV1 | Readonly<{
  sessionHelperAdmissionV1: BoundSessionHelperAdmissionV1;
  machineDriveReach?: MachineReachV1;
}>;

/** 0.2 kept its limit to this computer in the Account settings. It holds until the App's upgrade moves it to the Home. */
export function withMachineDriveReach(policy: RequesterAgentStartPolicyV1, homeRule: MachineReachV1): RequesterAgentStartPolicyV1 {
  const kept = policy.sessionAgentSpawnPolicyV1.machineReach;
  return { ...policy, machineDriveReach: kept.kind === 'own_machine' ? kept : homeRule };
}

export function projectRequesterAgentStartPolicyV1(settings: AccountSettings): RequesterAgentStartPolicyV1 {
  return { workDepthLimit: settings.workDepthLimit,
    sessionAgentStartAllowListsV1: settings.sessionAgentStartAllowListsV1,
    sessionAgentSpawnPolicyV1: settings.sessionAgentSpawnPolicyV1 };
}

/** Read start policy from the admitted Account without demanding unrelated catalogs. */
export async function readRequesterAgentStartPolicyV1(input: Readonly<{
  runtime: RequesterSessionRuntimeContext;
  minSettingsVersion?: number;
  signal?: AbortSignal;
}>): Promise<RequesterAgentStartPolicyV1 | null> {
  const { runtime, signal } = input;
  if (!await runtime.bootstrap.refreshAccountSettings(input.minSettingsVersion, signal)
    || !await runtime.isCurrent(signal)) return null;
  return projectRequesterAgentStartPolicyV1(runtime.readAccountSettingsSnapshot().settings);
}
