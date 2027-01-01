import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import {
  readBuiltInLegacyConnectedAccountServiceKeyIngress,
  readBuiltInLegacyConnectedServiceIdForQualifiedService,
} from '@happier-dev/protocol/connect/connected-service-bindings';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ConnectedAccountServiceKey, QualifiedConnectedAccountGroupV4 } from '@happier-dev/protocol';
import { fetchAccountProfile } from '@/api/accountProfile';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { RequesterSessionRuntimeContext } from '../../../sessionEncryption/requesterSessionCredentials';

import { readActiveTeamCredentialGroupMember } from '../switching/buildConnectedServiceAuthGroupSwitchState';
import type { ConnectedServiceProjectedAuthGroup } from './reconcileConnectedServiceAuthGroupGenerations';

export function projectQualifiedConnectedServiceAuthGroup(
  group: QualifiedConnectedAccountGroupV4,
): ConnectedServiceProjectedAuthGroup {
  const activeTeamMember = readActiveTeamCredentialGroupMember(group);
  return {
    serviceId: buildQualifiedPluginContributionKey(group.ref.service),
    groupId: group.ref.groupId,
    activeProfileId: group.activeConnectedAccountId,
    ...(activeTeamMember ? { activeTeamCredentialMemberKey: activeTeamMember.memberKey } : {}),
    generation: group.generation,
  };
}

export type ConnectedServiceProjectionSnapshot = Readonly<{
  qualifiedGroups: readonly QualifiedConnectedAccountGroupV4[];
  isQualifiedAccountConnected: (serviceId: string, accountId: string) => boolean;
  /** Legacy V2 compatibility projection for scalar runtime bindings. */
  projectsService: (serviceId: ConnectedAccountServiceKey) => boolean;
  groups: readonly ConnectedServiceProjectedAuthGroup[];
  credentialRevisions: ReadonlyArray<Readonly<{
    serviceId: ConnectedAccountServiceKey;
    profileId: string;
    credentialRevision: string;
  }>>;
  resolveCredentialRevision: (serviceId: ConnectedAccountServiceKey, profileId: string) => string | null;
  resolveCredentialPresence: (
    serviceId: ConnectedAccountServiceKey,
    profileId: string,
  ) => ConnectedServiceProjectedCredentialPresence;
}>;

export type ConnectedServiceProjectedCredentialPresence =
  | Readonly<{ status: 'absent' }>
  | Readonly<{ status: 'legacy_unfenced' }>
  | Readonly<{ status: 'present'; credentialRevision: string }>;

/** The existing daemon profile read; requester selection uses the daemon's one custody resolver. */
export async function fetchConnectedServiceProjectionForSession(input: Readonly<{
  token: string;
  sessionId?: string;
  withSessionAccountContext?: <T>(sessionId: string | null, operation: (context: RequesterSessionRuntimeContext | null) => Promise<T>) => Promise<T>;
  assertSessionAccountCurrent?: (sessionId: string, context: RequesterSessionRuntimeContext | null) => Promise<void>;
  signal?: AbortSignal;
}>): Promise<Readonly<{ snapshot: ConnectedServiceProjectionSnapshot; requester: boolean }>> {
  input.signal?.throwIfAborted();
  const readProjection = async (context: RequesterSessionRuntimeContext | null) => {
    const assertCurrent = async () => {
      input.signal?.throwIfAborted();
      if (input.sessionId && input.assertSessionAccountCurrent) {
        await input.assertSessionAccountCurrent(input.sessionId, context);
      } else if (context && !await context.isCurrent()) {
        throw new Error('requester_session_not_current');
      }
    };
    await assertCurrent();
    const read = () => fetchAccountProfile({ token: context?.bootstrap.credentials.token ?? input.token,
      ...(input.signal ? { signal: input.signal } : {}) });
    const profile = await (context ? runWithServerHttpBaseUrl(context.bootstrap.serverHttpBaseUrl, read) : read());
    await assertCurrent();
    return { snapshot: parseConnectedServiceProjectionSnapshot(profile), requester: context !== null };
  };
  if (input.sessionId) {
    if (!input.withSessionAccountContext) throw new Error('requester_session_not_current');
    return await input.withSessionAccountContext(input.sessionId, readProjection);
  }
  return await readProjection(null);
}

/**
 * Publishes server-observed credential truth before applying it to runtime consumers.
 * Application failure is reported to the caller but never rolls the observed projection back.
 */
export async function publishObservedConnectedServiceProjectionThenApply<T>(
  input: Readonly<{
    projection: ConnectedServiceProjectionSnapshot;
    publishObserved(projection: ConnectedServiceProjectionSnapshot): void;
    applyToRuntime(projection: ConnectedServiceProjectionSnapshot): Promise<T>;
  }>,
): Promise<T> {
  input.publishObserved(input.projection);
  return await input.applyToRuntime(input.projection);
}

function credentialScopeKey(serviceId: ConnectedAccountServiceKey, profileId: string): string {
  return `${serviceId}\0${profileId}`;
}

/**
 * Scalar reconciliation uses V2 for compatibility and the qualified profile entry for
 * mixed pools. Services without a legacy projection use scoped qualified reconciliation.
 */
export function parseConnectedServiceProjectionSnapshot(input: Readonly<{
  connectedServicesV2: unknown;
  connectedServiceCredentialRevisionsV1: unknown;
  connectedAccountsV4?: unknown;
  connectedAccountGroupsV4?: unknown;
}>): ConnectedServiceProjectionSnapshot {
  const profile = AccountProfileSchema.parse({
    id: 'connected-service-projection',
    connectedServicesV2: input.connectedServicesV2,
    connectedServiceCredentialRevisionsV1: input.connectedServiceCredentialRevisionsV1,
    connectedAccountsV4: input.connectedAccountsV4,
    connectedAccountGroupsV4: input.connectedAccountGroupsV4,
  });
  const revisions = new Map(profile.connectedServiceCredentialRevisionsV1.flatMap((entry) => {
    const serviceId = readBuiltInLegacyConnectedAccountServiceKeyIngress(entry.serviceId);
    return serviceId
      ? [[credentialScopeKey(serviceId, entry.profileId), entry.credentialRevision] as const]
      : [];
  }));
  const presentCredentialScopes = new Set(profile.connectedServicesV2.flatMap((service) => (
    service.profiles.flatMap((credentialProfile) => {
      const serviceId = readBuiltInLegacyConnectedAccountServiceKeyIngress(service.serviceId);
      return serviceId ? [credentialScopeKey(serviceId, credentialProfile.profileId)] : [];
    })
  )));
  const legacyGroups = profile.connectedServicesV2.flatMap((service) => {
    const serviceId = readBuiltInLegacyConnectedAccountServiceKeyIngress(service.serviceId);
    return serviceId
      ? service.groups.map((group) => ({
          serviceId,
          groupId: group.groupId,
          activeProfileId: group.activeProfileId,
          generation: group.generation,
        }))
      : [];
  });
  const mixedGroups = profile.connectedAccountGroupsV4.flatMap((group) => {
    if (!readBuiltInLegacyConnectedServiceIdForQualifiedService(group.ref.service)
      || !group.members.some(member => 'teamCredential' in member)) return [];
    return [projectQualifiedConnectedServiceAuthGroup(group)];
  });
  const connectedAccounts = new Set(profile.connectedAccountsV4.flatMap(account =>
    account.status === 'connected' && account.revisionSemantics === 'revisioned'
      ? [credentialScopeKey(buildQualifiedPluginContributionKey(account.ref.service), account.ref.accountId)] : []));
  return {
    qualifiedGroups: profile.connectedAccountGroupsV4,
    isQualifiedAccountConnected: (serviceId, accountId) => connectedAccounts.has(credentialScopeKey(serviceId, accountId)),
    projectsService: (serviceId) => {
      const service = parseQualifiedPluginContributionKey(serviceId);
      return service !== null && readBuiltInLegacyConnectedServiceIdForQualifiedService(service) !== null;
    },
    groups: [...legacyGroups, ...mixedGroups],
    credentialRevisions: profile.connectedServiceCredentialRevisionsV1.flatMap((entry) => {
      const serviceId = readBuiltInLegacyConnectedAccountServiceKeyIngress(entry.serviceId);
      return serviceId ? [{ ...entry, serviceId }] : [];
    }),
    resolveCredentialRevision: (serviceId, profileId) => revisions.get(credentialScopeKey(serviceId, profileId)) ?? null,
    resolveCredentialPresence: (serviceId, profileId) => {
      const key = credentialScopeKey(serviceId, profileId);
      if (!presentCredentialScopes.has(key)) return { status: 'absent' };
      const credentialRevision = revisions.get(key);
      return credentialRevision
        ? { status: 'present', credentialRevision }
        : { status: 'legacy_unfenced' };
    },
  };
}
