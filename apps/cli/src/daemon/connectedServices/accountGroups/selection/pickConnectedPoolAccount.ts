import { isConnectedServiceCredentialHealthStatusReconnectRequired } from '@happier-dev/protocol/connect/connected-service-schemas';
import type { PickPoolAccount } from '@happier-dev/cli-common/connectedAccounts';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol';

import { buildQualifiedConnectedAccountAuthGroupSwitchState } from '../switching/buildConnectedServiceAuthGroupSwitchState';
import { selectConnectedServiceAuthGroupCandidate, type ConnectedServiceAuthGroupCandidateSelection } from './selectConnectedServiceAuthGroupCandidate';

/** Prefer the usable active account, then use the pool's policy for this use without moving the pool. */
export function pickConnectedPoolAccount(use: Readonly<{
  modelId?: string;
  ownedOnly?: boolean;
  admitsAccount?(account: QualifiedConnectedAccountRef): boolean;
  retainsAccount?(account: QualifiedConnectedAccountRef): boolean;
  excludesAccount?(account: QualifiedConnectedAccountRef): boolean;
  onNoAdmittedAccount?(): void;
  onPoolExhausted?(selection: ConnectedServiceAuthGroupCandidateSelection): void;
}>): PickPoolAccount {
  const pick: PickPoolAccount = async ({ group, accounts }, accepts) => {
    const { service } = group.ref;
    const state = buildQualifiedConnectedAccountAuthGroupSwitchState({ group, profiles: accounts });
    const profiles = new Map(accounts.map(profile => [profile.ref.accountId, profile]));
    const activeProfile = group.activeConnectedAccountId ? profiles.get(group.activeConnectedAccountId) : undefined;
    const signedOut = activeProfile && isConnectedServiceCredentialHealthStatusReconnectRequired(activeProfile.status) ? activeProfile.ref : null;
    const eligible = state.members.filter(({ profileId, enabled }) => enabled && profiles.has(profileId)
      && (use.admitsAccount?.({ service, accountId: profileId }) ?? true));
    if (!eligible.length) use.onNoAdmittedAccount?.();
    const members = eligible.filter(({ profileId }) => !use.excludesAccount?.({ service, accountId: profileId }));
    const { retainsAccount } = use;
    if (retainsAccount) {
      const retained = members.find(({ profileId }) => retainsAccount({ service, accountId: profileId }));
      return retained ? profiles.get(retained.profileId)!.ref : null;
    }
    if (signedOut && members.length === 1 && members[0]?.profileId === signedOut.accountId) return signedOut;
    const selection = selectConnectedServiceAuthGroupCandidate({
      modelId: use.modelId, nowMs: Date.now(), activeProfileId: group.activeConnectedAccountId,
      allowCurrentProfileRetry: true,
      // A manually selected pool uses its own priority order when the active account cannot serve.
      policy: state.policy.strategy === 'manual' ? { ...state.policy, strategy: 'priority' } : state.policy,
      members, memberStatesByProfileId: state.memberStatesByProfileId,
    });
    if (!selection.selected) use.onPoolExhausted?.(selection);
    const ordered = selection.decisionTrace.orderedEligibleCandidates;
    const active = ordered.find(member => member.profileId === group.activeConnectedAccountId);
    for (const member of active ? [active, ...ordered.filter(member => member !== active)] : ordered) {
      const profile = profiles.get(member.profileId)!;
      if (!accepts || await accepts(profile)) return profile.ref;
    }
    return null;
  };
  return Object.assign(pick, { modelId: use.modelId, ownedOnly: use.ownedOnly });
}
