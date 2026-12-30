import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import type { StoredCredentials } from '@/persistence';
import { resolveServerProfileHomeIdentityId, type getServerProfile } from '@/server/serverProfiles';
import { configuration } from '@/configuration';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveServerProfileApiUrl } from '@/configuration/serverSelection';
import { ACTION_CLI_SERVER_ID_FLAG } from './parseCommandInput';

export { ACTION_CLI_SERVER_ID_FLAG } from './parseCommandInput';

export type ActionCliCredentialTargetDeps = Readonly<{
  readCredentialsFn: () => Promise<StoredCredentials | null>;
  readCredentialsForServerIdFn: (serverId: string) => Promise<StoredCredentials | null>;
  getServerProfileFn: typeof getServerProfile;
}>;

export type ActionCliFixedServerTarget = Readonly<{
  /** Device-local routing/credential profile; portable Home records use serverIdentityId. */
  serverId: string;
  /** Stable identity observed from the exact Home endpoint; never inferred from the profile id. */
  serverIdentityId?: string;
  serverApiUrl: string;
}>;

/** Reads one CLI Action Home selector without treating bytes after `--` as options. */
export function readActionCliServerId(argv: readonly string[], acceptsServerId: boolean): string | null {
  if (!acceptsServerId) return null;
  let selected: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? '';
    if (token === '--') break;
    let value: string | null = null;
    if (token === ACTION_CLI_SERVER_ID_FLAG) {
      const next = argv[index + 1];
      if (typeof next !== 'string' || next.startsWith('--')) {
        throw Object.assign(new Error(`Option ${ACTION_CLI_SERVER_ID_FLAG} requires a value.`), { code: 'invalid_arguments' });
      }
      value = next.trim();
      index += 1;
    } else if (token.startsWith(`${ACTION_CLI_SERVER_ID_FLAG}=`)) {
      value = token.slice(ACTION_CLI_SERVER_ID_FLAG.length + 1).trim();
    }
    if (value === null) continue;
    if (!value) {
      throw Object.assign(new Error(`Option ${ACTION_CLI_SERVER_ID_FLAG} requires a value.`), { code: 'invalid_arguments' });
    }
    if (selected !== null) {
      throw Object.assign(new Error(`Provide ${ACTION_CLI_SERVER_ID_FLAG} once.`), { code: 'invalid_arguments' });
    }
    selected = value;
  }
  return selected;
}

/**
 * Resolves credentials and endpoint as one qualified Home target. Callers may
 * parse argv differently, but none may pair an explicit URL with ambient Home
 * identity or independently reinterpret exact profile identity.
 */
export async function resolveActionCliCredentialTarget(params: Readonly<{
  requestedServerId: string | null;
  requireServerIdentityId?: boolean;
  signal?: AbortSignal;
  deps: ActionCliCredentialTargetDeps;
}>): Promise<Readonly<{
  credentials: StoredCredentials | null;
  fixedServer: ActionCliFixedServerTarget | null;
  currentServer?: ActionCliFixedServerTarget;
  serverIdentityId?: string;
  /** Portable endpoint for exported commands, not a device-local connection override. */
  canonicalServerUrl?: string;
}>> {
  const readProfile = (id: string) => params.deps.getServerProfileFn(id, { includeVerifiedHomeIdentity: true });
  const renewCredentials = async (serverId: string, serverHttpBaseUrl: string, credentials: StoredCredentials | null) => {
    if (!credentials?.refreshCredential) return credentials;
    const { renewCredentialForActionInvocation } = await import('@/auth/refreshStoredCredentials');
    return await renewCredentialForActionInvocation(serverId, credentials, { serverHttpBaseUrl, signal: params.signal });
  };
  const readAmbientCredentials = async () => {
    const currentServer = { serverId: configuration.activeServerId, serverApiUrl: resolveServerHttpBaseUrl() };
    const credentials = await renewCredentials(currentServer.serverId, currentServer.serverApiUrl, await params.deps.readCredentialsFn());
    return { credentials, currentServer };
  };
  const prepareProfile = async (profile: Awaited<ReturnType<typeof readProfile>> | null, credentials: StoredCredentials | null) => {
    if (!profile || !credentials || profile.homeConnectionDescriptorAuthority === 'exact' && profile.homeConnectionDescriptor) {
      const identity = profile?.verifiedHomeIdentityId === undefined && profile
        ? await resolveServerProfileHomeIdentityId(profile.id)
        : profile?.verifiedHomeIdentityId;
      return { profile, serverIdentityId: identity ?? undefined };
    }
    // URL-only profiles can authenticate a Home even while its descriptor is
    // withheld. Keep that identity invocation-scoped at the observation owner.
    const { observeServerProfileHomeConnection } = await import('@/server/profileObservation');
    const observation = await observeServerProfileHomeConnection({ profileId: profile.id,
      serverUrl: profile.localServerUrl ?? profile.serverUrl, token: credentials.token,
    }).catch(() => null);
    if (!observation) return { profile, serverIdentityId: undefined };
    return { profile: observation.profile, serverIdentityId: observation.serverIdentityId };
  };
  if (params.requestedServerId === null) {
    const ambient = await readAmbientCredentials();
    if (!ambient.credentials) return { credentials: null, fixedServer: null };
    const { serverIdentityId } = await prepareProfile(await readProfile(ambient.currentServer.serverId).catch(() => null), ambient.credentials);
    return { ...ambient, fixedServer: null, ...(serverIdentityId ? { serverIdentityId } : {}) };
  }
  const selectedProfile = await readProfile(params.requestedServerId).catch((error: unknown) => {
    // An environment-selected Home may have no saved profile (no daemon has run
    // in this CLI home yet). Its exact active ID still names that Home.
    if (params.requestedServerId === configuration.activeServerId && error instanceof Error
      && 'code' in error && error.code === 'invalid_arguments') return null;
    throw error;
  });
  if (!selectedProfile) {
    const ambient = await readAmbientCredentials();
    if (!ambient.credentials) return { credentials: null, fixedServer: null };
    if (!params.requireServerIdentityId) return { ...ambient, fixedServer: null };
    // URL-selected Homes need the same authenticated identity as saved Homes.
    const { observeAuthenticatedHomeConnection } = await import('@/server/profileObservation');
    const observedHome = await observeAuthenticatedHomeConnection({
      serverUrl: ambient.currentServer.serverApiUrl,
      token: ambient.credentials.token,
      signal: params.signal,
    }).catch(() => null);
    const serverIdentityId = observedHome?.serverIdentityId;
    if (!serverIdentityId) {
      throw Object.assign(new Error('The active Home has no verified server identity.'), { code: 'server_identity_unavailable' });
    }
    return { ...ambient, fixedServer: null, serverIdentityId };
  }
  const exactDescriptor = selectedProfile.homeConnectionDescriptorAuthority === 'exact'
    ? selectedProfile.homeConnectionDescriptor : undefined;
  const serverApiUrl = resolveServerProfileApiUrl(selectedProfile, exactDescriptor
    ? resolveHomeTargetFromDescriptor({ descriptor: exactDescriptor, authority: 'saved_profile', profile: selectedProfile })
    : undefined);
  const target = { serverId: selectedProfile.id, serverApiUrl };
  const { credentials, prepared } = await runWithServerHttpBaseUrl(target, async () => {
    const credentials = await renewCredentials(
      target.serverId, target.serverApiUrl, await params.deps.readCredentialsForServerIdFn(target.serverId),
    );
    return { credentials, prepared: await prepareProfile(selectedProfile, credentials) };
  });
  const profile = prepared.profile ?? selectedProfile;
  const serverIdentityId = prepared.serverIdentityId;
  if (params.requireServerIdentityId && !serverIdentityId) {
    throw Object.assign(
      new Error(`Saved Home "${profile.id}" has no verified server identity. Re-add or refresh it before retrying.`),
      { code: 'server_identity_unavailable' },
    );
  }
  return {
    credentials,
    canonicalServerUrl: profile.homeConnectionDescriptor?.canonicalServerUrl ?? profile.serverUrl,
    ...(serverIdentityId ? { serverIdentityId } : {}),
    fixedServer: {
      // Descriptor adoption may rejoin another profile for the same Home. Keep
      // credentials and daemon transport paired with the selected local scope.
      ...target,
      ...(serverIdentityId ? { serverIdentityId } : {}),
    },
  };
}
