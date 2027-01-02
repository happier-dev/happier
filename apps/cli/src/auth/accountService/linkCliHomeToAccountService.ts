import tweetnacl from 'tweetnacl';
import { readChosenHomeName, readHomeAddressLabel } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import { publishAccountServiceHomeLink } from '@happier-dev/cli-common/accountService';
import { HomeCarrierPolicyError } from '@happier-dev/cli-common/homeEnrollment';
import { resolveHappyHomeDirFromEnvironment } from '@happier-dev/cli-common/agents';
import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { ACCOUNT_DIRECTORY_HOMES_HTTP_PATH_V1, ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1, AccountDirectoryHomesResponseV1Schema, ACCOUNT_DIRECTORY_ERROR_CODES_V1, AccountDirectoryHomeLabelV1Schema, AccountDirectoryHomePutRequestV1Schema, AccountDirectoryHomePutResponseV1Schema, AccountDirectoryLinkDeleteRequestV1Schema, AccountDirectoryLinkDeleteResponseV1Schema, AccountDirectoryLinkPutRequestV1Schema, AccountDirectoryLinkPutResponseV1Schema, AccountDirectoryMeResponseV1Schema, AccountDirectoryRouteErrorResponseV1Schema, buildAccountDirectoryHomeHttpPathV1, buildAccountDirectoryLinkHttpPathV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { OrganizationPolicyActionError } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { AccountDirectoryCapabilitiesSchema } from '@happier-dev/protocol/features/payload/capabilities/accountDirectoryCapabilities';
import { ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';

import { openCliPrivateLabelForAccount, prepareCliPrivateLabel } from '@/api/privateLabels';
import { admitCliReportedAccountMode, CliAccountModeDowngradeUnverifiedError } from '@/api/client/accountModeAdmission';

import { TerminalAuthEnrollmentVerificationError } from '@/auth/terminalAuthEnrollmentClient';
import { acquireTerminalAuthEnrollmentRuntime } from '@/auth/terminalAuthEnrollmentRuntime';
import { readStoredCredentialsForServerId } from '@/persistence';
import { getActiveServerProfile, getServerProfile, type ServerProfile } from '@/server/serverProfiles';
import { resolveSavedCliHomeEnrollmentSelection } from '@/server/homeTarget';
import { observeServerProfileHomeConnection } from '@/server/profileObservation';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';
import { createAccountServiceTransportFetch, fetchWithConfiguredHomeTransport, prepareConfiguredManagedCertificateForUrl } from '@/utils/proxy/resolveHomeTransportForUrl';

import { AccountServiceContentKeyMissingError, isAccountServiceContentKeyMissing } from './accountServiceContentKey';
import { fetchExactCliAccountServiceFeatures, readAdvertisedAccountServiceKeyLogin } from './cliAccountServiceFeatures';
import {
  createCliAccountServiceSessionOwner,
  matchesCliAccountServiceAuthority,
  type CliAccountServiceRestrictedCredential,
  type CliAccountServiceSelectionAuthority,
} from './cliAccountServiceSession';
import { renewAccountServiceCredential } from './renewAccountServiceCredential';

export type CliHomeLinkUnavailableReason =
  | 'home_profile_unavailable'
  | 'home_credentials_unavailable'
  | 'account_service_credentials_unavailable'
  | 'home_transport_unavailable';

export type CliHomeLinkResult =
  | Readonly<{ kind: 'linked'; homeServerIdentityId: string }>
  | Readonly<{ kind: 'relink_required'; homeServerIdentityId: string }>
  | Readonly<{
      kind: 'unavailable';
      reason: CliHomeLinkUnavailableReason;
      /** The selected sign-in service, when one is selected but not signed in. */
      selectedEndpoint?: string;
    }>
  | Readonly<{ kind: 'cancelled' }>
  | Readonly<{
      kind: 'failed';
      refusal?: AccountServiceContentKeyMissingError | CliAccountModeDowngradeUnverifiedError | CredentialRequestRedirectError;
    }>;

export type CliHomeUnlinkResult =
  | Readonly<{ kind: 'unlinked'; homeServerIdentityId: string; issuerServerIdentityId: string }>
  | Readonly<{ kind: 'unavailable'; reason: CliHomeLinkUnavailableReason }>
  | Readonly<{ kind: 'cancelled' | 'failed' }>;

class CliHomeRelinkConflictError extends Error {}
class CliHomeTransportUnavailableError extends Error {}

function endpointUrl(endpoint: string, path: string): string {
  return `${endpoint.replace(/\/+$/u, '')}${path}`;
}

/** The exact-authority Home profile a link operation may act on; null fails closed. */
async function resolveExactHomeProfile(homeServerIdentityId: string | undefined): Promise<Readonly<{
  profile: ServerProfile;
  descriptor: NonNullable<ServerProfile['homeConnectionDescriptor']>;
}> | null> {
  let profile: ServerProfile;
  try {
    profile = homeServerIdentityId
      ? await getServerProfile(homeServerIdentityId)
      : await getActiveServerProfile();
  } catch {
    return null;
  }
  const descriptor = profile.homeConnectionDescriptor;
  if (!descriptor || profile.homeConnectionDescriptorAuthority !== 'exact') return null;
  return { profile, descriptor };
}

async function parsedRequest<T>(input: Readonly<{
  url: string;
  token: string;
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } };
  init?: RequestInit;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}>): Promise<T> {
  const headers = new Headers(input.init?.headers);
  headers.set('Accept', 'application/json');
  headers.set('Authorization', `Bearer ${input.token}`);
  const response = await fetchWithCredentialRedirectRefusal(input.url, { ...input.init, headers, signal: input.signal }, input.fetchImpl);
  if (!response.ok) {
    if (response.status === 409) {
      const payload: unknown = await response.json().catch(() => null);
      const parsed = AccountDirectoryRouteErrorResponseV1Schema.safeParse(payload);
      if (parsed.success && parsed.data.error === ACCOUNT_DIRECTORY_ERROR_CODES_V1.invalidRequest) {
        throw new CliHomeRelinkConflictError();
      }
    }
    throw new Error(`Home-link request failed (${response.status})`);
  }
  const parsed = input.schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new Error('Invalid Home-link response');
  return parsed.data;
}

function withDirectoryHomeProfile<T>(profile: ServerProfile, request: () => Promise<T>): Promise<T> {
  return runWithServerHttpBaseUrl({ serverId: profile.id, serverApiUrl: profile.serverUrl }, request);
}

async function acquireDirectoryHomeRuntime(profile: ServerProfile, signal?: AbortSignal) {
  const enrollment = await resolveSavedCliHomeEnrollmentSelection(profile);
  const acquired = await acquireTerminalAuthEnrollmentRuntime({ ...enrollment, credentialUse: 'stored_home_sign_in' }, undefined, signal);
  if (!acquired.ok && (acquired.error instanceof CredentialRequestRedirectError
      || acquired.error instanceof HomeClientCertificateUnavailableError
      || (acquired.error instanceof HomeCarrierPolicyError && acquired.error.code === 'identity_mismatch'))) {
    throw acquired.error;
  }
  return acquired;
}

type CliHomeLinkInput = Readonly<{
  homeServerIdentityId?: string;
  relink: boolean;
  signal?: AbortSignal;
  expectedAccountServiceSelection?: CliAccountServiceSelectionAuthority;
}>;

export async function linkCliHomeToAccountService(input: CliHomeLinkInput): Promise<CliHomeLinkResult> {
  try {
    return await publishCliHomeLink(input);
  } catch (error) {
    if (error instanceof CredentialRequestRedirectError) {
      return { kind: 'failed', refusal: error };
    }
    throw error;
  }
}

async function publishCliHomeLink(input: CliHomeLinkInput): Promise<CliHomeLinkResult> {
  const linked = await resolveExactHomeProfile(input.homeServerIdentityId);
  if (!linked) return { kind: 'unavailable', reason: 'home_profile_unavailable' };
  const { profile, descriptor } = linked;

  const session = createCliAccountServiceSessionOwner({
    happyHomeDir: resolveHappyHomeDirFromEnvironment(process.env),
  });
  let selection: CliAccountServiceSelectionAuthority | null;
  try {
    selection = await session.readSelection();
  } catch {
    return { kind: 'failed' };
  }
  if (!selection) return { kind: 'unavailable', reason: 'account_service_credentials_unavailable' };
  if (
    input.expectedAccountServiceSelection
    && !matchesCliAccountServiceAuthority(selection, input.expectedAccountServiceSelection)
  ) {
    return { kind: 'failed' };
  }
  await prepareConfiguredManagedCertificateForUrl(selection.endpoint, 'accountService', { signal: input.signal });
  const accountServiceFetch = createAccountServiceTransportFetch({ endpoint: selection.endpoint });
  let accountServiceCredential: CliAccountServiceRestrictedCredential | null;
  try {
    accountServiceCredential = await session.readCredential(selection);
  } catch {
    return { kind: 'failed' };
  }
  if (!accountServiceCredential) {
    return { kind: 'unavailable', reason: 'account_service_credentials_unavailable', selectedEndpoint: selection.endpoint };
  }

  // The issuer must confirm the saved authority and Directory role before sign-in is used.
  const snapshot = await fetchExactCliAccountServiceFeatures({
    serverUrl: selection.endpoint,
    fetchImpl: accountServiceFetch,
    signal: input.signal,
  });
  if (snapshot.status !== 'ready') return { kind: 'failed' };
  const { accountDirectory, server, serverIdentity } = snapshot.features.capabilities;
  const capability = AccountDirectoryCapabilitiesSchema.safeParse(accountDirectory);
  if (!capability.success || !capability.data.homeDirectory || !matchesCliAccountServiceAuthority(selection, {
    endpoint: selection.endpoint,
    serverIdentityId: serverIdentity.serverIdentityId,
    canonicalServerUrl: server.canonicalServerUrl,
  })) {
    return { kind: 'failed' };
  }

  const renewal = await renewAccountServiceCredential({
    requestOrigin: selection.endpoint,
    fetchImpl: createAccountServiceTransportFetch({ endpoint: selection.endpoint, recheck: true }),
    credential: accountServiceCredential,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (renewal.kind === 'cancelled') return { kind: 'cancelled' };
  if (renewal.kind === 'unavailable') {
    return { kind: 'unavailable', reason: 'account_service_credentials_unavailable', selectedEndpoint: selection.endpoint };
  }
  if (renewal.kind === 'rejected') {
    await session.settleCredentialRefresh({ service: selection, previous: accountServiceCredential, credential: null });
    return { kind: 'unavailable', reason: 'account_service_credentials_unavailable', selectedEndpoint: selection.endpoint };
  }
  if (renewal.credential !== accountServiceCredential) {
    const saved = await session.settleCredentialRefresh({
      service: selection, previous: accountServiceCredential, credential: renewal.credential,
    });
    if (!saved) return { kind: 'unavailable', reason: 'account_service_credentials_unavailable', selectedEndpoint: selection.endpoint };
    accountServiceCredential = renewal.credential;
  }

  const chosenName = readChosenHomeName(profile.name, [
    profile.serverUrl, profile.localServerUrl, profile.keptApplicationUrl, descriptor.canonicalServerUrl,
  ]);
  const address = descriptor.canonicalServerUrl;
  const fallbackLabel = AccountDirectoryHomeLabelV1Schema.safeParse(address).success ? address : readHomeAddressLabel(address);
  let labelToPublish: string | null = chosenName ?? fallbackLabel;
  let publishedDescriptor = descriptor;
  const result = await publishAccountServiceHomeLink({
    home: {
      homeServerIdentityId: descriptor.homeServerIdentityId,
      canonicalServerUrl: descriptor.canonicalServerUrl,
      label: chosenName ?? fallbackLabel,
      connectionDescriptor: descriptor,
    },
    issuerServerIdentityId: selection.serverIdentityId,
    issuerSigningKeyId: capability.data.homeLoginAssertion.keyId,
    issuerSigningPublicKeyBase64Url: capability.data.homeLoginAssertion.publicKeyBase64Url,
    relink: input.relink,
    shouldCancel: () => input.signal?.aborted === true,
    adapters: {
      readHomeCredential: async () => await readStoredCredentialsForServerId(profile.id),
      readAccountServiceCredential: async (identity) => identity === selection.serverIdentityId
        ? accountServiceCredential
        : null,
      readAccountSubject: async (credential) => {
        const me = await parsedRequest({
          url: endpointUrl(selection.endpoint, ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1),
          token: credential.token,
          schema: AccountDirectoryMeResponseV1Schema,
          fetchImpl: accountServiceFetch,
          signal: input.signal,
        });
        const encryptionMode = await admitCliReportedAccountMode(me.encryptionMode, {
          scope: 'account_service',
          encryption: credential.accountContentPrivateKey ?? null,
        });
        if (!chosenName) {
          const directory = await parsedRequest({
            url: endpointUrl(selection.endpoint, ACCOUNT_DIRECTORY_HOMES_HTTP_PATH_V1),
            token: credential.token,
            schema: AccountDirectoryHomesResponseV1Schema,
            fetchImpl: accountServiceFetch,
            signal: input.signal,
          });
          const saved = directory.homes.find(home => home.homeServerIdentityId === descriptor.homeServerIdentityId);
          if (saved?.label) {
            const machineKey = credential.accountContentPrivateKey;
            labelToPublish = await openCliPrivateLabelForAccount({
              binding: { entity: 'account_directory_home', field: 'label', id: saved.homeServerIdentityId },
              label: saved.label,
              readPolicy: { kind: 'account-owned', contentEncryptionMode: encryptionMode },
              credentials: {
                token: credential.token,
                encryption: machineKey ? {
                  type: 'dataKey',
                  machineKey,
                  publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey,
                  contentRoot: credential.accountContentRoot,
                } : null,
              },
            });
          }
        }
        if (labelToPublish !== null && isAccountServiceContentKeyMissing(encryptionMode, credential)) {
          throw new AccountServiceContentKeyMissingError(
            selection.endpoint,
            readAdvertisedAccountServiceKeyLogin(snapshot.features),
          );
        }
        return { accountId: me.accountId, encryptionMode };
      },
      publishLinkToHome: async ({ credential, issuerSubjectId, relink }) => withDirectoryHomeProfile(profile, async () => {
        const acquired = await acquireDirectoryHomeRuntime(profile, input.signal);
        if (!acquired.ok) throw new CliHomeTransportUnavailableError();
        try {
          if (acquired.keptStoredSignIn) {
            const observed = await observeServerProfileHomeConnection({
              profileId: profile.id, serverUrl: acquired.runtime.runtimeOrigin, token: credential.token,
              redirect: acquired.runtime.featuresRedirect, signal: input.signal,
            });
            const exactDescriptor = observed.profile.homeConnectionDescriptor;
            if (observed.profile.homeConnectionDescriptorAuthority === 'exact' && exactDescriptor) {
              if (exactDescriptor.homeServerIdentityId !== descriptor.homeServerIdentityId) {
                throw new TerminalAuthEnrollmentVerificationError(
                  'HOME_AUTHORITY_MISMATCH', 'Authenticated Home identity does not match the selected Home',
                );
              }
              publishedDescriptor = exactDescriptor;
            }
          }
          const body = AccountDirectoryLinkPutRequestV1Schema.parse({
            v: 1,
            issuerServerIdentityId: selection.serverIdentityId,
            issuerSubjectId,
            issuerSigningKeyId: capability.data.homeLoginAssertion.keyId,
            issuerSigningPublicKeyBase64Url: capability.data.homeLoginAssertion.publicKeyBase64Url,
            relink,
          });
          await parsedRequest({
            url: endpointUrl(acquired.runtime.runtimeOrigin, buildAccountDirectoryLinkHttpPathV1(selection.serverIdentityId)),
            token: credential.token,
            schema: AccountDirectoryLinkPutResponseV1Schema,
            init: { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
            signal: input.signal,
            fetchImpl: fetchWithConfiguredHomeTransport,
          });
        } finally {
          await acquired.close().catch(() => undefined);
        }
      }),
      publishHomeToAccountService: async ({ home, credential, issuer }) => {
        if (labelToPublish === null) return;
        const label = await prepareCliPrivateLabel({
          endpoint: selection.endpoint,
          certificateScope: 'accountService',
          token: credential.token,
          accountId: issuer.accountId,
          readXWingPublicKey: async () => {
            if (!credential.accountContentRoot) return null;
            const { deriveAccountXWingDraft11PublicKey } = await import('@happier-dev/protocol/crypto/xWingDraft11');
            return deriveAccountXWingDraft11PublicKey(credential.accountContentRoot);
          },
          homeId: selection.serverIdentityId,
          accountMode: issuer.encryptionMode,
          recipientCensusPath: issuer.encryptionMode === 'e2ee'
            ? ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH : ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH,
          binding: {
            entity: 'account_directory_home',
            field: 'label',
            id: home.homeServerIdentityId,
          },
          value: AccountDirectoryHomeLabelV1Schema.parse(labelToPublish),
        });
        const body = AccountDirectoryHomePutRequestV1Schema.parse({
          v: 1,
          label,
          connectionDescriptor: publishedDescriptor,
        });
        await parsedRequest({
          url: endpointUrl(selection.endpoint, buildAccountDirectoryHomeHttpPathV1(home.homeServerIdentityId)),
          token: credential.token,
          schema: AccountDirectoryHomePutResponseV1Schema,
          fetchImpl: accountServiceFetch,
          init: { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
        });
      },
    },
  });
  if (result.kind === 'linked') return result;
  if (result.kind === 'cancelled') return { kind: 'cancelled' };
  if (result.kind === 'unavailable') return { kind: 'unavailable', reason: result.reason };
  if (result.error instanceof HomeClientCertificateUnavailableError || result.error instanceof CredentialRequestRedirectError
    || result.error instanceof OrganizationPolicyActionError || result.error instanceof TerminalAuthEnrollmentVerificationError
    || (result.error instanceof HomeCarrierPolicyError && result.error.code === 'identity_mismatch')) {
    throw result.error;
  }
  if (result.error instanceof CliAccountModeDowngradeUnverifiedError || result.error instanceof AccountServiceContentKeyMissingError) {
    return { kind: 'failed', refusal: result.error };
  }
  if (result.error instanceof CliHomeRelinkConflictError && !input.relink) {
    return { kind: 'relink_required', homeServerIdentityId: descriptor.homeServerIdentityId };
  }
  if (input.signal?.aborted) return { kind: 'cancelled' };
  if (result.error instanceof CliHomeTransportUnavailableError) {
    return { kind: 'unavailable', reason: 'home_transport_unavailable' };
  }
  return { kind: 'failed' };
}

/**
 * Stops the selected Account Service from signing in to this Home: deletes the Home's pinned trust
 * link with the Home's own credential only. Future delegated assertions from that service are
 * refused; Home credentials it already issued stay valid until revoked on the Home, and the
 * service's Directory row is left in place. Only the selected service identity is read — no
 * Account Service credential or feature probe is needed.
 */
export async function unlinkCliHomeFromAccountService(input: Readonly<{
  homeServerIdentityId?: string;
  signal?: AbortSignal;
}>): Promise<CliHomeUnlinkResult> {
  const linked = await resolveExactHomeProfile(input.homeServerIdentityId);
  if (!linked) return { kind: 'unavailable', reason: 'home_profile_unavailable' };

  const session = createCliAccountServiceSessionOwner({
    happyHomeDir: resolveHappyHomeDirFromEnvironment(process.env),
  });
  let selection: CliAccountServiceSelectionAuthority | null;
  try {
    selection = await session.readSelection();
  } catch {
    return { kind: 'failed' };
  }
  if (!selection) return { kind: 'unavailable', reason: 'account_service_credentials_unavailable' };

  const homeCredential = await readStoredCredentialsForServerId(linked.profile.id);
  if (!homeCredential) return { kind: 'unavailable', reason: 'home_credentials_unavailable' };
  if (input.signal?.aborted) return { kind: 'cancelled' };

  return withDirectoryHomeProfile(linked.profile, async () => {
    const acquired = await acquireDirectoryHomeRuntime(linked.profile, input.signal);
    if (!acquired.ok) return { kind: 'unavailable', reason: 'home_transport_unavailable' };
    try {
      await parsedRequest({
        url: endpointUrl(acquired.runtime.runtimeOrigin, buildAccountDirectoryLinkHttpPathV1(selection.serverIdentityId)),
        token: homeCredential.token,
        schema: AccountDirectoryLinkDeleteResponseV1Schema,
        init: {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(AccountDirectoryLinkDeleteRequestV1Schema.parse({ v: 1 })),
        },
        signal: input.signal,
        fetchImpl: fetchWithConfiguredHomeTransport,
      });
      return {
        kind: 'unlinked',
        homeServerIdentityId: linked.descriptor.homeServerIdentityId,
        issuerServerIdentityId: selection.serverIdentityId,
      };
    } catch (error) {
      if (error instanceof CredentialRequestRedirectError) throw error;
      return input.signal?.aborted ? { kind: 'cancelled' } : { kind: 'failed' };
    } finally {
      await acquired.close().catch(() => undefined);
    }
  });
}
