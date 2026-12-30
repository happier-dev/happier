import { createHttpStatusError, isAuthenticationStatus } from '@/api/client/httpStatusError';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { readConfiguredHomeGatewayRefusal } from '@/utils/proxy/resolveHomeTransportForUrl';
import { readSavedHttpHomeIdentityId, saveHttpHomeIdentityId } from '@/persistence';
import { adoptServerProfileHomeConnectionDescriptor, getServerProfile, type ServerProfile } from './serverProfiles';

type HomeObservationParams = Readonly<{
  serverUrl: string;
  token: string;
  redirect?: 'error';
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  readGatewayRefusal?: true;
}>;

type ObservationParams = HomeObservationParams & Readonly<{ profileId: string }>;

type DescriptorOutcome = 'unavailable' | 'updated' | 'unchanged' | 'stale';

export type ServerProfileHomeObservation = Readonly<{
  profile: ServerProfile;
  descriptorOutcome: DescriptorOutcome;
  /** Authenticated endpoint identity for this invocation. */
  serverIdentityId?: string;
}>;

/** Observes invocation-scoped Home identity and checks any published descriptor. */
export async function observeAuthenticatedHomeConnection(params: HomeObservationParams, expectedIdentityId?: string) {
  const [featuresClient, enrollment] = await Promise.all([
    import('@/features/serverFeaturesClient'),
    import('@/auth/terminalAuthEnrollmentClient'),
  ]);
  const snapshot = await featuresClient.observeServerFeaturesSnapshot({
    serverUrl: params.serverUrl, token: params.token, signal: params.signal, redirect: params.redirect,
    ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
    ...(params.readGatewayRefusal ? { readHomeRefusal: true } : {}),
  });
  if (params.readGatewayRefusal && snapshot.status === 'error' && snapshot.httpStatus !== undefined) {
    if (snapshot.homeRefusalCode && isAuthenticationStatus(snapshot.httpStatus)
      && readRestrictedMachineCredentialScope(params.token) === undefined) {
      throw createHttpStatusError(snapshot.httpStatus, `Happier Home refused this request: ${snapshot.homeRefusalCode}`, snapshot.homeRefusalCode);
    }
    if (!snapshot.homeRefused) {
      const refusal = readConfiguredHomeGatewayRefusal(params.serverUrl, snapshot.httpStatus);
      if (refusal) throw refusal;
    }
  }
  const serverIdentityId = snapshot.status === 'ready' && snapshot.provenance === 'authenticated'
    ? featuresClient.readServerIdentityIdFromFeaturesSnapshot(snapshot) ?? undefined : undefined;
  if (serverIdentityId && expectedIdentityId && serverIdentityId !== expectedIdentityId) {
    throw new enrollment.TerminalAuthEnrollmentVerificationError(
      'HOME_AUTHORITY_MISMATCH', 'Authenticated Home identity does not match the selected Home',
    );
  }
  const observation = enrollment.resolveAuthenticatedExactHomeConnectionDescriptorObservation({
    snapshot, expectedHomeServerIdentityId: expectedIdentityId ?? serverIdentityId ?? '',
  });
  return { observation, serverIdentityId };
}

/** Observes one authenticated Home, independently of optional descriptor publication. */
export async function observeServerProfileHomeConnection(params: ObservationParams): Promise<ServerProfileHomeObservation> {
  const profile = await getServerProfile(params.profileId);
  const { observation, serverIdentityId } = await observeAuthenticatedHomeConnection(
    params, profile.homeConnectionDescriptor?.homeServerIdentityId
      ?? readSavedHttpHomeIdentityId(profile.id, params.serverUrl) ?? undefined,
  );
  // This Home accepted the saved sign-in, so later connections to this plain http address expect it.
  // A descriptor adopted by another profile of the same Home leaves this one without its own.
  const saveAcceptedHome = async () => {
    if (serverIdentityId) await saveHttpHomeIdentityId({ serverId: profile.id, serverUrl: params.serverUrl, homeServerIdentityId: serverIdentityId });
  };
  if (observation.kind !== 'available') {
    await saveAcceptedHome();
    return { profile, descriptorOutcome: 'unavailable', ...(serverIdentityId ? { serverIdentityId } : {}) };
  }
  const adopted = await adoptServerProfileHomeConnectionDescriptor({
    descriptor: observation.descriptor, expectedProfileId: profile.id, observation: 'exact',
  });
  await saveAcceptedHome();
  return { profile: adopted.profile, descriptorOutcome: adopted.outcome, ...(serverIdentityId ? { serverIdentityId } : {}) };
}

/** Preserves the descriptor-only refresh contract used by daemon enrollment. */
export async function refreshServerProfileHomeConnectionDescriptor(params: ObservationParams): Promise<DescriptorOutcome> {
  return (await observeServerProfileHomeConnection(params)).descriptorOutcome;
}
