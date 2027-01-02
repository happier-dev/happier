import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { createHomeEnrollmentTokenRecipient } from '@happier-dev/protocol/crypto/homeEnrollmentTokenRecipient';
import { ACCOUNT_DIRECTORY_ERROR_CODES_V1 } from '@happier-dev/protocol/auth/accountDirectory';
import { ACCOUNT_DIRECTORY_HOMES_HTTP_PATH_V1, ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1, AccountDirectoryHomesResponseV1Schema, AccountDirectoryMeResponseV1Schema, AccountDirectoryRouteErrorResponseV1Schema, type AccountDirectoryMeResponseV1, HomeLoginAssertionResponseV1Schema, HomeLoginCredentialPayloadV1Schema, HomeLoginRedemptionResultV1Schema, HOME_LOGIN_HTTP_PATH_V1, buildAccountDirectoryHomeLoginAssertionHttpPathV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { AccountDirectoryCapabilitiesSchema } from '@happier-dev/protocol/features/payload/capabilities/accountDirectoryCapabilities';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { RestrictedMachineRecoveryKeySignInError } from '@/auth/assertRecoveryKeySignInAllowed';
import { isPrivateHttpHomeApplicationUrl } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import { normalizeAuthMethodId } from '@happier-dev/protocol/auth/providers';
import { presentNewRecoveryKey } from '@/auth/presentNewRecoveryKey';
import { normalizeServerIdentityIdCapability } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';
import { OpenedAccountDirectoryHomeEntryV1Schema, type OpenedAccountDirectoryHomeEntryV1 } from '@happier-dev/protocol/auth/openedAccountDirectoryHome';
import type { AccountDirectoryHomeEntryV1, HomeConnectionDescriptorV1, HomeSignInServicePolicyV1 } from '@happier-dev/protocol';
import {
  observeAccountServiceHomeApproval,
  openDirectoryHomeLoginToken,
  runAccountServiceDirectoryJourney,
  selectAccountServiceAuthenticationMethod,
  type AccountContinuationIntent,
  type AccountServiceDirectoryJourneyResult,
  type AccountServiceHomeApproval,
  type AccountServiceHomeEnrollmentAdapters,
  type AccountServiceHomeEnrollmentResult,
} from '@happier-dev/cli-common/accountService';
import {
  projectAuthenticationMethodCatalog,
  projectAuthenticationMethodCatalogFromAuthEntry,
  type ProjectedAuthenticationCatalog,
} from '@happier-dev/cli-common/authentication/authMethodCatalog';
import {
  CredentialRequestRedirectError,
  fetchWithCredentialRedirectRefusal,
  resolveHomeTargetFromDescriptor,
  type HomeTargetInput,
} from '@happier-dev/cli-common/homeTarget';
import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import { normalizeAccountServiceEndpoint } from '@happier-dev/protocol/auth/accountServiceEndpoint';
import { HomeClientCertificateUnavailableError, readHomeHttpsOrigin } from '@/server/homeClientCertificateFiles';
import { createAccountServiceTransportFetch, fetchWithConfiguredHomeTransport, prepareConfiguredManagedCertificateForUrl } from '@/utils/proxy/resolveHomeTransportForUrl';
import { resolveHappyHomeDirFromEnvironment } from '@happier-dev/cli-common/agents';
import { createStepPrinter } from '@happier-dev/cli-common/output';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { confirmAccountSignInLogout } from '@/api/accountSignInLogout';
import { openCliPrivateLabelForAccount } from '@/api/privateLabels';
import { confirmSignInRemoval } from '@/cli/commands/auth/confirmSignInRemoval';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';
import { bindStoredCredentialRecoveryHistory, withStoredCredentialRecoveryHistory } from '@/api/client/storedCredentialRecoveryHistory';
import { clearRecoverySelectedResealHistory, type RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { promptInput, promptSecretInput } from '@/terminal/prompts/promptInput';
import { promptMultipleChoice } from '@/terminal/prompts/promptMultipleChoice';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readServerAdvertisedUrls } from '@/server/serverCapabilities';
import { readAccountEncryptionModeOnce } from '@/api/client/accountEncryptionMode';
import { admitCliReportedAccountMode, CliAccountModeDowngradeUnverifiedError } from '@/api/client/accountModeAdmission';
import { acquireTerminalAuthEnrollmentRuntime, closeTerminalAuthEnrollmentRuntime } from '@/auth/terminalAuthEnrollmentRuntime';
import {
  KeptHomeEnrollmentDestinationError,
  verifyTerminalAuthEnrollmentFirstContact,
  verifyTerminalAuthEnrollmentRuntime,
} from '@/auth/terminalAuthEnrollmentClient';
import {
  adoptServerProfileHomeConnectionDescriptor,
  useServerProfile,
} from '@/server/serverProfiles';
import {
  readStoredCredentialCustodyForServerId,
  writeStoredCredentialsForServerId,
  type AccountEncryptionCredentials,
} from '@/persistence';
import { runWithServerProfileSelection } from '@/server/serverSelection';
import { resolveCliHomeEnrollmentSelection, resolveCliHomeTarget, type CliKeptHomeEnrollment } from '@/server/homeTarget';
import { hasUsableAccountSettingsEncryptionMaterial } from '@/settings/accountSettings/accountSettingsEncryptionMaterial';
import { fetchExactCliAccountServiceFeatures, projectAccountServiceKeyMethods } from './cliAccountServiceFeatures';
import {
  createCliAccountServiceSessionOwner,
  matchesCliAccountServiceAuthority,
  type CliAccountServiceSelection,
  type CliAccountServiceSelectionAuthority,
} from './cliAccountServiceSession';
import { isAccountServiceContentKeyMissing } from './accountServiceContentKey';
import { renewAccountServiceCredential } from './renewAccountServiceCredential';
import {
  runCliAccountServiceHomeEntry,
  type CliAccountServiceAuthenticationOutcome,
  type CliAccountServiceDirectoryAttemptOutcome,
  type CliAccountServiceHomeEntryOutcome,
  type CliAccountServiceHomeEntryPorts,
  type CliAccountServiceRequestedMethod,
} from './cliAccountServiceHomeEntry';
import {
  authenticateCliAccountService,
  parseCliAccountServiceRecoveryKey,
  type CliAccountServiceRecoveryKey,
} from './cliAccountServiceAuth';
import { configuration } from '@/configuration';
import { readAccountIdFromToken, sameAccountSignIn } from '@/cloud/decodeJwtPayload';
import { assertOrganizationPolicyEndpointAllowed, getOrganizationPolicySignInMethodPreference } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { fetchCliHomeAuthEntry } from './cliAuthEntryClient';
import { resolveCliAccountServiceSetupTarget } from './cliAccountServiceSetupTarget';

type CliHomeEnrollmentTransport = Extract<
  Awaited<ReturnType<typeof acquireTerminalAuthEnrollmentRuntime>>,
  { ok: true }
>;
type DirectoryHomeEnrollmentTransport = CliHomeEnrollmentTransport & Readonly<{ profileId: string }>;
type CliHomeEnrollmentCredential = ReturnType<typeof HomeLoginCredentialPayloadV1Schema.parse>;
type CliHomeEnrollmentCommit = Readonly<{
  profileId: string;
  material: 'ready' | 'missing' | 'invalid';
  machineRegistered: boolean;
}>;
type CliHomeSignInRefusal = Extract<CliAccountServiceHomeEntryOutcome, { kind: 'cancelled' | 'invalid_arguments' }>;
type CliHomeEnrollmentCommitResult = CliHomeEnrollmentCommit | CliHomeSignInRefusal;
type CliHomeEnrollmentAdapters = AccountServiceHomeEnrollmentAdapters<
  Uint8Array,
  DirectoryHomeEnrollmentTransport,
  CliHomeEnrollmentCredential,
  CliHomeEnrollmentCommitResult
>;

export type CliAccountServiceSetupEntryInput = Readonly<{
  /** Explicit override. When absent, the persisted selection remains authoritative. */
  endpoint?: string;
  expectedServerIdentityId?: string;
  promptInputFn?: typeof promptInput;
  promptSecretInputFn?: typeof promptSecretInput;
  signal?: AbortSignal;
  timeoutMs?: number;
  context?:
    | Readonly<{ kind: 'explicit'; target: HomeTargetInput; policy?: HomeSignInServicePolicyV1 }>
    | Readonly<{ kind: 'selected'; target: Extract<HomeTargetInput, { kind: 'saved_profile' }>; policy?: HomeSignInServicePolicyV1 }>
    | Readonly<{ kind: 'none' }>;
  intent?: Exclude<AccountContinuationIntent, Readonly<{ kind: 'refresh' }>>;
  deviceSelection?: Readonly<{ endpoint: string; expectedServerIdentityId?: string }>;
  builtInNoTargetDefault?: Readonly<{ endpoint: string; expectedServerIdentityId?: string }>;
  continueMachineAndService?: CliAccountServiceHomeEntryPorts['continueMachineAndService'];
  onPrivateHomeKeySignup?: (signup: PrivateHomeKeySignup) => void;
  onHomeAdvertisedWebappUrl?: (webappUrl: string) => void;
  /** Setup has already offered the service and the person chose a Home directly. */
  directHomeOnly?: true;
  leaveHomeFocusUnchanged?: true;
  /**
   * `sign_in` commits the service credential and reports content access.
   * It leaves the active Home unchanged.
   */
  stopAfter?: 'sign_in';
  recoverContentKey?: true;
  output?: 'stderr';
}>;

/** The private HTTP Home the person named, when it lets a new person create an encrypted Account with a key. */
export type PrivateHomeKeySignup = Readonly<{
  serverApiUrl: string;
  serverIdentityId: string;
  /** The Home's own address, which it signs its challenge for; the person may have named another one. */
  canonicalServerUrl?: string;
}>;

export type CliAccountServiceSetupEntryOutcome =
  | CliAccountServiceHomeEntryOutcome
  | Readonly<{ kind: 'signed_in'; endpoint: string; contentKeyStatus?: 'missing'; keyLoginAvailable?: boolean }>
  | Readonly<{ kind: 'recovery_key_unavailable' }>
  | Readonly<{ kind: 'account_service_sign_in_required'; endpoint: string }>;

function endpointUrl(endpoint: string, path: string): string {
  return `${endpoint.replace(/\/+$/u, '')}${path}`;
}

/**
 * Cross the private-label boundary exactly once, before cli-common receives
 * Directory homes. A missing or unreadable label leaves the address usable.
 */
async function openAccountDirectoryHomes(input: Readonly<{
  homes: readonly AccountDirectoryHomeEntryV1[];
  accountContentEncryptionMode: 'plain' | 'e2ee';
  credentials: Readonly<{ token: string; encryption: AccountEncryptionCredentials | null }>;
  signal?: AbortSignal;
}>): Promise<readonly OpenedAccountDirectoryHomeEntryV1[]> {
  input.signal?.throwIfAborted();
  const homes = await Promise.all(input.homes.map(async (home) => {
    if (home.label === null) return OpenedAccountDirectoryHomeEntryV1Schema.parse(home);
    const label = await openCliPrivateLabelForAccount({
      binding: {
        entity: 'account_directory_home',
        field: 'label',
        id: home.homeServerIdentityId,
      },
      label: home.label,
      readPolicy: { kind: 'account-owned', contentEncryptionMode: input.accountContentEncryptionMode },
      credentials: input.credentials,
    });
    return OpenedAccountDirectoryHomeEntryV1Schema.parse({ ...home, label });
  }));
  input.signal?.throwIfAborted();
  return homes;
}

function readCommittedMaterialStageError(error: unknown): Readonly<{
  profileId: string;
  retryMaterial: (signal?: AbortSignal) => Promise<CliHomeEnrollmentCommit>;
}> | null {
  if (typeof error !== 'object' || error === null) return null;
  if (!('stage' in error) || error.stage !== 'material') return null;
  if (!('homeCredentialCommitted' in error) || error.homeCredentialCommitted !== true) return null;
  if (!('profileId' in error) || typeof error.profileId !== 'string' || !error.profileId.trim()) return null;
  if (!('retryMaterial' in error) || typeof error.retryMaterial !== 'function') return null;
  return {
    profileId: error.profileId,
    retryMaterial: error.retryMaterial as (signal?: AbortSignal) => Promise<CliHomeEnrollmentCommit>,
  };
}

async function jsonRequest(url: string, init: RequestInit, fetchImpl?: typeof fetch): Promise<unknown> {
  const response = await fetchWithCredentialRedirectRefusal(url, init, fetchImpl);
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  return await response.json();
}

type StoredAccountServiceCredentialValidation =
  | Readonly<{ kind: 'valid'; subject: AccountDirectoryMeResponseV1 }>
  | Readonly<{ kind: 'rejected' }>
  | Readonly<{ kind: 'account_service_unavailable' }>
  | Readonly<{ kind: 'cancelled' }>;

async function validateStoredAccountServiceCredential(input: Readonly<{
  requestOrigin: string;
  credential: Readonly<{ token: string }>;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}>): Promise<StoredAccountServiceCredentialValidation> {
  if (input.signal?.aborted) return { kind: 'cancelled' };
  try {
    const response = await fetchWithCredentialRedirectRefusal(endpointUrl(input.requestOrigin, ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1), {
      headers: { Authorization: `Bearer ${input.credential.token}` },
      signal: input.signal,
    }, input.fetchImpl);
    if (response.ok || response.status === 401 || response.status === 403) {
      const body: unknown = await response.json().catch(() => null);
      if (input.signal?.aborted) return { kind: 'cancelled' };
      if (response.ok) {
        const subject = AccountDirectoryMeResponseV1Schema.safeParse(body);
        if (subject.success) return { kind: 'valid', subject: subject.data };
      } else if (response.status === 401) {
        const refusal = AccountDirectoryRouteErrorResponseV1Schema.safeParse(body);
        if (refusal.success && refusal.data.error === ACCOUNT_DIRECTORY_ERROR_CODES_V1.invalidToken) {
          return { kind: 'rejected' };
        }
      } else if (body && typeof body === 'object' && 'error' in body) {
        // Match the Account eligibility prehandler's response bodies before clearing a saved sign-in.
        const fields = Object.keys(body).length;
        if ((body.error === 'not-eligible' && fields === 1)
          || (body.error === 'provider-required' && fields === 2 && 'provider' in body && typeof body.provider === 'string')) {
          return { kind: 'rejected' };
        }
      }
    }
    return { kind: 'account_service_unavailable' };
  } catch (error) {
    if (error instanceof CredentialRequestRedirectError || error instanceof HomeClientCertificateUnavailableError) throw error;
    return input.signal?.aborted
      ? { kind: 'cancelled' }
      : { kind: 'account_service_unavailable' };
  }
}

type CertificateMethod = Extract<CliAccountServiceRequestedMethod, { kind: 'certificate' }>;
type PublishedMethods = ReturnType<typeof discoverMethods>;

function discoverMethods(
  catalog: ProjectedAuthenticationCatalog,
  entry: Extract<Awaited<ReturnType<typeof fetchCliHomeAuthEntry>>, { kind: 'ready' }>['projection'] | null,
  canUseCertificate: boolean,
) {
  const projection = entry?.state === 'ready' ? entry : null;
  const certificateMethods = canUseCertificate && projection
    ? catalog.methods.flatMap((method, methodIndex) => method.id === 'mtls'
      ? method.enabledActions.flatMap((published, actionIndex) => {
        if (published.id !== 'login' && published.id !== 'provision') return [];
        const row = projection.actions.find(action => action.methodId === 'mtls' && action.origin === 'home'
          && action.action === published.id && action.mode === published.mode);
        if (!row) return [];
        const mode = row.mode === 'either'
          ? row.action === 'provision' && row.recommendedProvisionMode !== 'plain' ? 'keyed' : 'keyless'
          : row.mode;
        const requested: CertificateMethod = { kind: 'certificate', action: published.id, mode };
        return [{ ...requested, publishedMode: row.mode, catalogOrder: [methodIndex, actionIndex] as const }];
      })
      : [])
    : [];
  const { keyMethods, keyLoginAvailable } = projectAccountServiceKeyMethods(catalog);
  const oauthMethods = catalog.methods.flatMap((method, methodIndex) => {
    // Native email/password has its own secret-safe CLI command surface. This
    // coordinator cannot execute it, so never treat it as generic OAuth.
    if (method.id === 'key_challenge' || method.id === 'mtls' || method.id === 'email_password') return [];
    return method.enabledActions.flatMap((action, actionIndex) => {
      if (action.id !== 'login' && action.id !== 'provision') return [];
      const mode = action.mode === 'either'
        ? action.id === 'provision' ? 'keyed' : 'keyless'
        : action.mode;
      return [{
        providerId: method.id,
        displayName: method.presentation?.displayName ?? method.id,
        action: action.id,
        mode,
        publishedMode: action.mode,
        catalogOrder: [methodIndex, actionIndex] as const,
      }];
    });
  });
  const oauthProviderIds = [...new Set(oauthMethods.map((method) => method.providerId))];
  const automatic = projection?.autoRedirect;
  let automaticMethod: CliAccountServiceRequestedMethod | undefined;
  if (automatic?.methodId === 'mtls') {
    const certificate = certificateMethods.find(row => row.action === automatic.action && row.publishedMode === automatic.mode);
    if (certificate) automaticMethod = { kind: 'certificate', action: certificate.action, mode: certificate.mode };
  } else if (automatic) {
    const oauth = oauthMethods.find(row => row.providerId === automatic.methodId
      && row.action === automatic.action && row.publishedMode === automatic.mode);
    if (oauth) automaticMethod = { kind: 'provider', providerId: oauth.providerId, action: oauth.action, mode: oauth.mode };
  }
  return {
    advertisedMethods: {
      keyLoginAvailable,
      oauthProviderIds,
      preferredProvisionProviderId: oauthMethods.find((method) => method.action === 'provision')?.providerId ?? null,
    },
    keyMethods,
    oauthMethods,
    certificateMethods,
    automaticMethod,
  };
}

type CliAccountServiceDiscoveryResult =
  | Readonly<{
      kind: 'ready';
      service: CliAccountServiceSelection;
      /** The service endpoint also publishes a Home, i.e. the dual-role deployment. */
      serviceHomeDescriptor?: HomeConnectionDescriptorV1;
      methods: PublishedMethods;
    }>
  | Readonly<{ kind: 'account_service_unavailable' }>
  | Readonly<{ kind: 'identity_mismatch' }>;

async function discoverService(
  input: CliAccountServiceSetupEntryInput & Readonly<{
    endpoint: string;
    requestOrigin: string;
    fetchImpl: typeof fetch;
    expectedAuthority?: CliAccountServiceSelectionAuthority;
    redirect?: 'error';
    selfTarget?: Awaited<ReturnType<typeof resolveCliHomeTarget>>;
    selfRuntime?: CliHomeEnrollmentTransport['runtime'];
  }>,
): Promise<CliAccountServiceDiscoveryResult> {
  const endpoint = input.endpoint.trim().replace(/\/+$/u, '');
  const snapshot = await fetchExactCliAccountServiceFeatures({
    serverUrl: input.requestOrigin, signal: input.signal, timeoutMs: input.timeoutMs, fetchImpl: input.fetchImpl,
  });
  if (snapshot.status !== 'ready') return { kind: 'account_service_unavailable' };
  if (input.selfTarget && input.selfRuntime) {
    try {
      verifyTerminalAuthEnrollmentRuntime({ target: input.selfTarget, runtime: input.selfRuntime, snapshot, phase: 'first_contact' });
    } catch {
      return { kind: 'identity_mismatch' };
    }
  }
  const capability = AccountDirectoryCapabilitiesSchema.safeParse(snapshot.features.capabilities.accountDirectory);
  const serverIdentityId = normalizeServerIdentityIdCapability(
    snapshot.features.capabilities.serverIdentity.serverIdentityId,
  );
  const canonicalServerUrl = snapshot.features.capabilities.server.canonicalServerUrl?.replace(/\/+$/u, '');
  if (!capability.success || !capability.data.homeDirectory || !serverIdentityId || !canonicalServerUrl) {
    return { kind: 'account_service_unavailable' };
  }
  const authority = { endpoint, serverIdentityId, canonicalServerUrl };
  const matchesExpectedAuthority = input.expectedAuthority
    ? matchesCliAccountServiceAuthority(input.expectedAuthority, authority)
    : !input.expectedServerIdentityId || input.expectedServerIdentityId === serverIdentityId;
  if (!matchesExpectedAuthority) return { kind: 'identity_mismatch' };
  const entry = await fetchCliHomeAuthEntry({
    serverUrl: input.requestOrigin,
    purpose: 'account_service',
    redirect: input.redirect,
    fetchImpl: input.fetchImpl,
    signal: input.signal,
    timeoutMs: input.timeoutMs,
  });
  const catalog = entry.kind === 'ready' && entry.projection.state === 'ready'
    ? projectAuthenticationMethodCatalogFromAuthEntry(entry.projection)
    : entry.kind === 'unsupported'
      ? projectAuthenticationMethodCatalog(snapshot.features)
      : null;
  if (!catalog) return { kind: 'account_service_unavailable' };
  const canUseCertificate = readHomeHttpsOrigin(endpoint) !== null
    && normalizeAccountServiceEndpoint(input.requestOrigin) === endpoint;
  const methods = discoverMethods(catalog, entry.kind === 'ready' ? entry.projection : null, canUseCertificate);
  return {
    kind: 'ready',
    service: { ...authority, advertisedMethods: methods.advertisedMethods },
    serviceHomeDescriptor: snapshot.features.homeConnectionDescriptor,
    methods,
  };
}

async function chooseMethod(
  service: CliAccountServiceSelection,
  { keyMethods, oauthMethods, certificateMethods }: PublishedMethods,
  input: CliAccountServiceSetupEntryInput,
  preferredSignInMethod?: string,
): Promise<Readonly<{ method: CliAccountServiceRequestedMethod; key?: CliAccountServiceRecoveryKey }> | null> {
  const presentedMethods = [
    ...oauthMethods.map((method, index) => ({ kind: 'oauth' as const, method, displayIndex: index + 1 })),
    ...keyMethods.map((method) => ({ kind: 'key' as const, method })),
    ...certificateMethods.map((method, index) => {
      const short = method.action === 'login' ? 'c' : `c${index + 1}`;
      const id = `certificate:${method.action}:${method.mode}`;
      const label = method.action === 'login' ? 'Sign in with a certificate'
        : `New here? Use a certificate (${method.mode === 'keyed' ? 'with end-to-end encryption' : 'without encryption'})`;
      return { kind: 'certificate' as const, method, short, id, label };
    }),
  ].sort((left, right) => left.method.catalogOrder[0] - right.method.catalogOrder[0]
    || left.method.catalogOrder[1] - right.method.catalogOrder[1]);
  const choices = [
    ...presentedMethods.map((entry) => entry.kind === 'oauth'
      ? {
          id: `provider:${entry.method.providerId}:${entry.method.action}:${entry.method.mode}`,
          keys: [String(entry.displayIndex), ...(oauthMethods.findIndex((candidate) => candidate.providerId === entry.method.providerId) === entry.displayIndex - 1
            ? [entry.method.providerId]
            : [])],
          short: String(entry.displayIndex),
        }
      : entry.kind === 'certificate'
        ? { id: entry.id, keys: [entry.short], short: entry.short }
        : {
          id: `key:${entry.method.action}:keyed`,
          keys: entry.method.action === 'login' ? ['k', 'key'] : ['n', 'new'],
          short: entry.method.action === 'login' ? 'k' : 'n',
        }),
    { id: 'cancel', keys: ['x', 'cancel'], short: 'x' },
  ];
  if (choices.length === 1) return null;
  const promptInputFn = input.promptInputFn;
  if (!promptInputFn) return null;
  const preferenceLabel = (methodId: string): string => preferredSignInMethod === normalizeAuthMethodId(methodId)
    ? ' (suggested by your organization)'
    : '';
  const selected = await promptMultipleChoice(
    [
      'How would you like to find your Homes?',
      ...presentedMethods.map((entry) => entry.kind === 'oauth'
        ? entry.method.action === 'provision'
          ? `  ${entry.displayIndex}) New here? Continue with ${entry.method.displayName} (${entry.method.mode === 'keyed' ? 'with end-to-end encryption' : 'without encryption'})`
          : `  ${entry.displayIndex}) Continue with ${entry.method.displayName}${preferenceLabel(entry.method.providerId)}`
        : entry.kind === 'certificate'
          ? `  ${entry.short}) ${entry.label}`
          : entry.method.action === 'login'
          ? `  k) Use an account key${preferenceLabel('key_challenge')}`
          : '  n) New here? Create an account key'),
      '  x) Cancel',
    ].join('\n'),
    choices,
    { defaultId: choices[0]!.id, maxAttempts: 3, promptInputFn },
  );
  if (selected === 'cancel') return null;
  const exactCertificate = presentedMethods.find(row => row.kind === 'certificate' && row.id === selected);
  if (exactCertificate?.kind === 'certificate') {
    const { action, mode } = exactCertificate.method;
    return { method: { kind: 'certificate', action, mode } };
  }
  const exactKeyMethod = keyMethods.find((method) => selected === `key:${method.action}:keyed`) ?? null;
  const exactOauthMethod = exactKeyMethod
    ? null
    : oauthMethods.find((method) => selected
      === `provider:${method.providerId}:${method.action}:${method.mode}`) ?? null;
  if (exactKeyMethod?.action === 'provision') {
    return { method: { kind: 'key', action: 'provision', mode: 'keyed' } };
  }
  const methodSelection = selectAccountServiceAuthenticationMethod({
    advertised: service.advertisedMethods,
    requested: exactKeyMethod
      ? { kind: 'key' }
      : { kind: 'oauth', providerId: exactOauthMethod?.providerId },
  });
  if (methodSelection.kind !== 'selected') return null;
  if (methodSelection.method.kind === 'oauth') {
    return exactOauthMethod
      ? {
          method: {
            kind: 'provider',
            providerId: exactOauthMethod.providerId,
            action: exactOauthMethod.action,
            mode: exactOauthMethod.mode,
          },
        }
      : null;
  }
  return await promptForAccountServiceRecoveryKey(input);
}

async function promptForAccountServiceRecoveryKey(input: CliAccountServiceSetupEntryInput) {
  const raw = await (input.promptSecretInputFn ?? promptSecretInput)('Account key: ', { signal: input.signal });
  const key = parseCliAccountServiceRecoveryKey(raw);
  return key ? { method: { kind: 'key', action: 'login', mode: 'keyed' } as const, key } : null;
}

export async function runCliAccountServiceSetupEntry(
  input: CliAccountServiceSetupEntryInput,
): Promise<CliAccountServiceSetupEntryOutcome> {
  if (input.signal?.aborted) return { kind: 'cancelled' };
  const organizationPolicy = configuration.organizationPolicy;
  if (input.endpoint !== undefined || organizationPolicy.status === 'invalid') {
    assertOrganizationPolicyEndpointAllowed(organizationPolicy, 'accountService', input.endpoint ?? '');
  }
  const session = createCliAccountServiceSessionOwner({ happyHomeDir: resolveHappyHomeDirFromEnvironment(process.env) });
  const context = input.context ?? { kind: 'none' };
  const persistedSelection = input.endpoint === undefined ? await session.readSelection() : null;
  let contextTarget: Awaited<ReturnType<typeof resolveCliHomeTarget>> | null = null;
  const namedPrivateHome = context.kind === 'explicit'
    && context.target.kind === 'https_url'
    && isPrivateHttpHomeApplicationUrl(context.target.url);
  let contextPolicy = context.kind === 'none' ? undefined : context.policy;
  let observedContextHomeIdentity: string | undefined;
  let keptEnrollment: CliKeptHomeEnrollment | null = null;
  const withHomeProfile = <T>(target: NonNullable<typeof contextTarget>, serverApiUrl: string, run: () => T): T =>
    target.profileId ? runWithServerHttpBaseUrl({ serverId: target.profileId, serverApiUrl }, run) : run();
  const acquireContextTransport = (target: NonNullable<typeof contextTarget>) =>
    withHomeProfile(target, target.applicationUrl, () => keptEnrollment?.kind === 'https'
      ? acquireTerminalAuthEnrollmentRuntime(target, target.preferredTransport, input.signal, 'standard_only', keptEnrollment.redirect)
      : acquireTerminalAuthEnrollmentRuntime(target.descriptor ?? target, target.preferredTransport, input.signal));
  let selfTransport: CliHomeEnrollmentTransport | null = null;
  let freshRecoveryKey: Uint8Array | undefined;
  let setupProgress: ReturnType<typeof createStepPrinter> | undefined;
  let recoveredDirectoryHistory: Readonly<{ accountId: string; history: RecoverySelectedResealHistory }> | undefined;
  let selfTarget: Awaited<ReturnType<typeof resolveCliHomeTarget>> | null = null;
  if (context.kind !== 'none') {
    try {
      const selection = await resolveCliHomeEnrollmentSelection(context.target);
      contextTarget = selection.target;
      keptEnrollment = selection.keptEnrollment;
      if (contextPolicy === undefined) {
        const publicOrigin = keptEnrollment?.kind === 'public_only' ? keptEnrollment.applicationUrl : undefined;
        const acquired = publicOrigin ? null : await acquireContextTransport(contextTarget);
        if (acquired && !acquired.ok) {
          if (keptEnrollment && acquired.error instanceof CredentialRequestRedirectError) throw acquired.error;
          return input.signal?.aborted
            ? { kind: 'cancelled' }
            : { kind: 'account_service_unavailable' };
        }
        selfTransport = acquired;
        const origin = publicOrigin ?? acquired?.runtime.runtimeOrigin;
        if (!origin) return { kind: 'account_service_unavailable' };
        const publicFeaturesRedirect = keptEnrollment?.publicFeaturesRedirect;
        const snapshot = acquired?.publicFeaturesSnapshot ?? await withHomeProfile(contextTarget, origin, () => fetchServerFeaturesSnapshot({
          serverUrl: origin,
          redirect: publicFeaturesRedirect,
          signal: input.signal,
          timeoutMs: input.timeoutMs,
        }));
        if (snapshot.status !== 'ready') {
          await acquired?.close();
          selfTransport = null;
          return input.signal?.aborted
            ? { kind: 'cancelled' }
            : { kind: 'account_service_unavailable' };
        }
        observedContextHomeIdentity = verifyTerminalAuthEnrollmentFirstContact({
          target: contextTarget, runtime: acquired?.runtime, snapshot,
        });
        if (input.onHomeAdvertisedWebappUrl) {
          const webappUrl = readServerAdvertisedUrls(snapshot)?.webappUrl;
          if (webappUrl) input.onHomeAdvertisedWebappUrl(webappUrl);
        }
        const redirect = keptEnrollment?.redirect;
        const entry = await withHomeProfile(contextTarget, origin, () => fetchCliHomeAuthEntry({
          serverUrl: origin,
          purpose: 'home',
          redirect,
          signal: input.signal,
          timeoutMs: input.timeoutMs,
        }));
        if (entry.kind === 'ready') {
          contextPolicy = entry.projection.signInService;
          if (namedPrivateHome) {
            const projection = entry.projection;
            const canCreateEncryptedAccount = projection.state === 'ready' && projection.actions.some(action =>
              action.kind === 'authenticate' && action.origin === 'home'
              && action.methodId === 'key_challenge' && action.action === 'provision'
              && action.mode === 'keyed' && action.recommendedProvisionMode === 'e2ee');
            if (canCreateEncryptedAccount) {
              const { canonicalServerUrl } = snapshot.features.capabilities.server;
              input.onPrivateHomeKeySignup?.({
                serverApiUrl: contextTarget.applicationUrl, serverIdentityId: observedContextHomeIdentity,
                ...(canonicalServerUrl ? { canonicalServerUrl } : {}),
              });
            }
          }
        } else if (entry.kind === 'unsupported') {
          contextPolicy = snapshot.features.signInService;
        } else {
          await acquired?.close();
          selfTransport = null;
          return { kind: 'account_service_unavailable' };
        }
        if (contextPolicy?.mode !== 'self') {
          await acquired?.close();
          selfTransport = null;
        }
      }
    } catch (error) {
      if (selfTransport) await selfTransport.close().catch(() => undefined);
      if (error instanceof CredentialRequestRedirectError) throw error;
      return input.signal?.aborted
        ? { kind: 'cancelled' }
        : { kind: 'account_service_unavailable' };
    }
  }
  if (input.directHomeOnly && context.kind !== 'none') {
    if (selfTransport) await selfTransport.close().catch(() => undefined);
    return { kind: 'direct_home_selected' };
  }
  const effectiveService = resolveCliAccountServiceSetupTarget({
    ...input,
    persistedSelection,
    targetContext: context.kind === 'none'
      ? { kind: 'none' }
      : {
          kind: 'home',
          target: context.target,
          selfEndpoint: contextTarget?.canonicalAuthUrl,
          ...(contextPolicy ? { policy: contextPolicy } : {}),
        },
  });
  if (keptEnrollment?.kind === 'public_only' && effectiveService.kind === 'self') {
    return { kind: 'direct_home_selected' };
  }
  if (effectiveService.kind === 'not_offered') {
    if (selfTransport) await selfTransport.close().catch(() => undefined);
    if (namedPrivateHome || contextPolicy?.mode === 'self' || keptEnrollment?.kind === 'public_only') return { kind: 'direct_home_selected' };
    return { kind: context.kind === 'none' ? 'home_unavailable' : 'account_service_unavailable' };
  }
  if (context.kind !== 'none') {
    if (!input.promptInputFn) return { kind: 'cancelled' };
    const selectedEntry = await promptMultipleChoice(
      [
        'How would you like to continue?',
        '  d) Sign in directly to this Home',
        '  s) Use the recommended sign-in service',
        '  x) Cancel',
      ].join('\n'),
      [
        { id: 'direct', keys: ['d', 'direct', ''], short: 'd' },
        { id: 'service', keys: ['s', 'service'], short: 's' },
        { id: 'cancel', keys: ['x', 'cancel'], short: 'x' },
      ] as const,
      { defaultId: 'direct', maxAttempts: 3, promptInputFn: input.promptInputFn },
    );
    if (selectedEntry !== 'service') {
      if (selfTransport) await selfTransport.close().catch(() => undefined);
      return { kind: selectedEntry === 'direct' ? 'direct_home_selected' : 'cancelled' };
    }
  }
  const explicitHomeServerIdentityId = input.intent?.kind === 'enter' && input.intent.target.kind === 'explicit'
    ? input.intent.target.homeServerIdentityId
    : observedContextHomeIdentity ?? contextTarget?.homeServerIdentityId ?? undefined;
  if (context.kind !== 'none' && input.stopAfter !== 'sign_in' && explicitHomeServerIdentityId === undefined) {
    if (selfTransport) await selfTransport.close().catch(() => undefined);
    return { kind: 'home_unavailable' };
  }

  if (effectiveService.kind === 'self') {
    try {
      selfTarget = contextTarget ?? await resolveCliHomeTarget(effectiveService.target);
      if (!selfTransport) {
        const acquired = await acquireContextTransport(selfTarget);
        if (!acquired.ok) {
          return input.signal?.aborted
            ? { kind: 'cancelled' }
            : { kind: 'home_unavailable' };
        }
        selfTransport = acquired;
      }
    } catch {
      return input.signal?.aborted
        ? { kind: 'cancelled' }
        : { kind: 'home_unavailable' };
    }
  }
  const useHomeTransport = effectiveService.kind === 'self';
  if (!useHomeTransport && selfTransport) {
    await selfTransport.close();
    selfTransport = null;
  }
  const requestOrigin = useHomeTransport ? selfTransport!.runtime.runtimeOrigin : effectiveService.endpoint;
  const serviceFetch = (recheck?: boolean): typeof fetch => {
    if (!selfTarget) return createAccountServiceTransportFetch({ endpoint: requestOrigin, recheck });
    const target = selfTarget;
    const fetchAtHome = createAccountServiceTransportFetch({ useHomeTransport: true, recheck });
    return (request, init) => withHomeProfile(target, requestOrigin, () => fetchAtHome(request, init));
  };
  const accountServiceFetch = serviceFetch();
  const accountServiceRenewalFetch = serviceFetch(true);
  const canonicalEndpoint = effectiveService.kind === 'self'
    ? selfTarget!.canonicalAuthUrl
    : effectiveService.endpoint;
  assertOrganizationPolicyEndpointAllowed(organizationPolicy, 'accountService', canonicalEndpoint);
  const expectedAuthority = effectiveService.kind === 'no_target_default'
    && persistedSelection
    && persistedSelection.endpoint === normalizeAccountServiceEndpoint(canonicalEndpoint)
    ? persistedSelection
    : undefined;
  const expectedServerIdentityId = effectiveService.kind === 'self'
    ? selfTarget!.homeServerIdentityId ?? undefined
    : effectiveService.expectedServerIdentityId;
  try {
    const managedServiceTransport = prepareConfiguredManagedCertificateForUrl(requestOrigin, 'accountService', { signal: input.signal });
    await managedServiceTransport;
    const certificateReader = configuration.readHomeClientCertificateForUrl;
    const discovery = await discoverService({
      ...input,
      endpoint: canonicalEndpoint,
      requestOrigin,
      fetchImpl: accountServiceFetch,
      redirect: requestOrigin === keptEnrollment?.applicationUrl ? keptEnrollment.redirect : undefined,
      ...(expectedAuthority ? { expectedAuthority } : {}),
      ...(expectedServerIdentityId ? { expectedServerIdentityId } : {}),
      ...(selfTarget && selfTransport
        ? { selfTarget, selfRuntime: selfTransport.runtime }
        : {}),
    });
  if (discovery.kind !== 'ready') {
    return input.signal?.aborted ? { kind: 'cancelled' } : { kind: discovery.kind };
  }
  const service = discovery.service;
  const serviceHomeAddress = normalizeAccountServiceEndpoint(requestOrigin);
  const serviceHomeProfileId = !useHomeTransport && !managedServiceTransport
    && configuration.readHomeClientCertificateForUrl === certificateReader
    && discovery.serviceHomeDescriptor?.homeServerIdentityId === service.serverIdentityId
    && normalizeAccountServiceEndpoint(resolveDescriptorApplicationOrigin(discovery.serviceHomeDescriptor)) === serviceHomeAddress
    ? certificateReader.exactAccountServiceProfileId(requestOrigin, service.serverIdentityId)
    : undefined;
  const usesTargetDerivedService = context.kind !== 'none' && input.endpoint === undefined;
  const storedCredential = await session.readCredential(service);
  let existingAuthentication: Extract<
    CliAccountServiceAuthenticationOutcome,
    { kind: 'authenticated' }
  > | null = null;
  let storedAccountSubject: AccountDirectoryMeResponseV1 | undefined;
  if (storedCredential) {
    const renewal = await renewAccountServiceCredential({
      requestOrigin,
      credential: storedCredential,
      fetchImpl: accountServiceRenewalFetch,
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
    });
    if (renewal.kind === 'cancelled') return { kind: 'cancelled' };
    if (renewal.kind === 'unavailable') return { kind: 'account_service_unavailable' };
    if (renewal.kind === 'rejected') {
      if (!await session.settleCredentialRefresh({ service, previous: storedCredential, credential: null })) {
        return { kind: 'cancelled' };
      }
    } else {
      const renewedCredential = renewal.credential;
      if (renewedCredential !== storedCredential && !await session.settleCredentialRefresh({
        service, previous: storedCredential, credential: renewedCredential,
      })) return { kind: 'cancelled' };
      const validation = await validateStoredAccountServiceCredential({
        requestOrigin,
        credential: renewedCredential,
        fetchImpl: accountServiceFetch,
        ...(input.signal ? { signal: input.signal } : {}),
      });
      if (validation.kind === 'valid') {
        storedAccountSubject = validation.subject;
        existingAuthentication = {
          kind: 'authenticated',
          target: { endpoint: service.endpoint, serverIdentityId: service.serverIdentityId },
          credential: renewedCredential,
        };
      } else if (validation.kind === 'rejected') {
        if (!await session.settleCredentialRefresh({ service, previous: renewedCredential, credential: null })) {
          return { kind: 'cancelled' };
        }
      } else {
        return { kind: validation.kind };
      }
    }
  }
  const finishSignIn = async (
    credential: NonNullable<typeof existingAuthentication>['credential'],
    subject?: AccountDirectoryMeResponseV1,
  ): Promise<Extract<CliAccountServiceSetupEntryOutcome, { kind: 'signed_in' }>> => {
    if (!subject && !credential.accountContentPrivateKey) {
      // The credential has already been committed. A failed mode read cannot undo sign-in.
      const validation = await validateStoredAccountServiceCredential({
        requestOrigin, credential, fetchImpl: accountServiceFetch, signal: input.signal,
      }).catch((error: unknown) => {
        if (error instanceof HomeClientCertificateUnavailableError) return;
        throw error;
      });
      if (validation?.kind === 'valid') subject = validation.subject;
    }
    return {
      kind: 'signed_in', endpoint: service.endpoint,
      ...(isAccountServiceContentKeyMissing(subject?.encryptionMode, credential)
        ? { contentKeyStatus: 'missing', keyLoginAvailable: service.advertisedMethods.keyLoginAvailable }
        : {}),
    };
  };
  const recoverContentKey = input.stopAfter === 'sign_in' && input.recoverContentKey;
  if (recoverContentKey) {
    if (!service.advertisedMethods.keyLoginAvailable) return { kind: 'recovery_key_unavailable' };
    if (!storedAccountSubject) return { kind: 'account_service_sign_in_required', endpoint: service.endpoint };
    if (!input.promptInputFn) return { kind: 'cancelled' };
  }
  if (input.stopAfter === 'sign_in' && existingAuthentication && !recoverContentKey) {
    return await finishSignIn(existingAuthentication.credential, storedAccountSubject);
  }
  const profileIds = new Map<string, string>();
  const homeLabels = new Map<string, string>();
  const progress = setupProgress = createStepPrinter({ appearance: 'planet', enabled: input.output !== 'stderr' });
  // The animated step printer owns its own terminal rows and redraws over
  // anything written under it. Every message and prompt this entry emits goes
  // through `announce`/`withoutProgress`, which yield the terminal first and
  // resume the current step afterwards.
  let currentStage = input.stopAfter === 'sign_in' ? 'Signing in' : 'Signing in and finding linked Homes';
  const showStage = (label: string): void => {
    currentStage = label;
    progress.start(label);
  };
  const announce = (line: string): void => {
    if (input.output === 'stderr') {
      console.error(line);
      return;
    }
    progress.info(line);
    progress.start(currentStage);
  };
  const withoutProgress = async <T>(run: () => Promise<T>): Promise<T> => {
    progress.pause();
    try {
      return await run();
    } finally {
      progress.start(currentStage);
    }
  };
  showStage(currentStage);
  const openSelectedHome: CliAccountServiceHomeEntryPorts['openSelectedHome'] = async ({ profileId }) => {
    if (input.leaveHomeFocusUnchanged) return { kind: 'opened' };
    try { await useServerProfile(profileId); return { kind: 'opened' }; } catch { return { kind: 'home_unavailable' }; }
  };
  // Enrollment commits the credential and machine registration while its
  // authenticated carrier is still alive. The composing setup command owns
  // the post-focus service/agent continuation. Missing composition must fail
  // closed rather than reporting a Home entry that has not finished setup.
  const continueMachineAndService: CliAccountServiceHomeEntryPorts['continueMachineAndService'] = input.continueMachineAndService
    ?? (async () => ({ kind: 'failed' as const }));

  const target = { endpoint: service.endpoint, expectedServerIdentityId: service.serverIdentityId };
  const recoveryAccountId = recoverContentKey ? storedAccountSubject?.accountId : undefined;
  const authenticateExactMethod: CliAccountServiceHomeEntryPorts['authenticateExactMethod'] = async ({ method, key, signal, timeoutMs }) => {
    const auth = await session.authenticate({
      service,
      timeoutMs: timeoutMs ?? 300_000,
      credentialCustody: usesTargetDerivedService || recoveryAccountId ? 'transient' : 'selected_service',
      ...(signal ? { signal } : {}),
      acquireCredential: async (authSignal) => {
        const result = await authenticateCliAccountService(
          { service, method, ...(key ? { key } : {}), expectedAccountId: recoveryAccountId, signal: authSignal, timeoutMs },
          {
            request: async (path, init) => await fetchWithCredentialRedirectRefusal(endpointUrl(requestOrigin, path), init, accountServiceFetch),
            readPriorCredential: async () => storedCredential,
            takeRecoveryHistory: (accountId, history) => {
              clearRecoverySelectedResealHistory(recoveredDirectoryHistory?.history);
              recoveredDirectoryHistory = { accountId, history };
            },
            write: announce,
            prompt: async (message, options) => {
              progress.pause();
              const answer = await (input.promptInputFn ?? promptInput)(message, options);
              progress.start(currentStage);
              return answer;
            },
          },
        );
        if (result.kind !== 'authenticated') throw Object.assign(new Error(result.kind), { outcome: result.kind });
        if (result.recoveryKey) {
          freshRecoveryKey?.fill(0);
          freshRecoveryKey = result.recoveryKey;
          if (!result.recoveryKeyShown) presentNewRecoveryKey(result.recoveryKey, announce);
        }
        const renewal = await renewAccountServiceCredential({
          requestOrigin,
          credential: result.credential,
          fetchImpl: accountServiceRenewalFetch,
          signal: authSignal,
          ...(timeoutMs ? { timeoutMs } : {}),
        });
        return renewal.kind === 'ready' ? renewal.credential : result.credential;
      },
    });
    if (auth.kind !== 'authenticated') {
      if (auth.kind === 'timed_out') return { kind: 'timed_out' };
      if (auth.kind === 'cancelled') return { kind: 'cancelled' };
      if (auth.error instanceof CredentialRequestRedirectError || auth.error instanceof HomeClientCertificateUnavailableError
        || auth.error instanceof CliAccountModeDowngradeUnverifiedError) throw auth.error;
      const outcome = typeof auth.error === 'object' && auth.error !== null && 'outcome' in auth.error
        ? (auth.error as { outcome?: unknown }).outcome
        : null;
      if (outcome === 'key_required') return { kind: 'key_required', service: target };
      if (outcome === RestrictedMachineRecoveryKeySignInError.code || outcome === 'account-not-found' || outcome === 'signup-disabled') return { kind: outcome };
      if (outcome === 'update_required') return { kind: 'update_required' };
      if (outcome === 'account_service_unavailable') return { kind: 'account_service_unavailable' };
      if (outcome === 'identity_mismatch') return { kind: 'identity_mismatch' };
      if (outcome === 'destination_mismatch') return { kind: 'destination_mismatch' };
      if (outcome === 'cancelled') return { kind: 'cancelled' };
      return { kind: 'failed' };
    }
    return { kind: 'authenticated', target: service, credential: auth.credential };
  };

  const waitOptions = {
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
  };
  const automaticMethod = discovery.methods.automaticMethod;
  if (!existingAuthentication && automaticMethod && input.promptInputFn && !await session.hasDeliberateSignOut(service)) {
    const runAutomatically = automaticMethod.kind !== 'provider' || automaticMethod.action !== 'provision'
      || /^y(?:es)?$/iu.test((await withoutProgress(() => input.promptInputFn!(
        `Allow this sign-in service to create an Account ${automaticMethod.mode === 'keyed' ? 'with end-to-end encryption' : 'without encryption'} if needed [y/N]? `,
        { signal: input.signal },
      ))).trim());
    if (runAutomatically) {
      const result = await authenticateExactMethod({ service: target, method: automaticMethod, ...waitOptions })
        .finally(() => progress.pause());
      if (result.kind === 'authenticated') {
        if (input.stopAfter === 'sign_in') return await finishSignIn(result.credential);
        existingAuthentication = result;
      } else if (input.signal?.aborted || result.kind === 'identity_mismatch' || result.kind === 'destination_mismatch') {
        return result;
      } else {
        announce('Automatic sign-in did not finish. Choose a way to continue.');
      }
    }
  }
  const preferredSignInMethod = getOrganizationPolicySignInMethodPreference(organizationPolicy, 'accountService', service.endpoint);
  const selected = recoverContentKey
    ? await withoutProgress(() => promptForAccountServiceRecoveryKey(input))
    : existingAuthentication
      ? null
      : await withoutProgress(() => chooseMethod(service, discovery.methods, input, preferredSignInMethod));
  const authenticationInput = existingAuthentication && !recoverContentKey ? { existingAuthentication } as const : selected;
  if (!authenticationInput) {
    progress.pause();
    return { kind: 'cancelled' };
  }

  if (input.stopAfter === 'sign_in' && 'method' in authenticationInput) {
    try {
      const signedIn = await authenticateExactMethod({ service: target, ...authenticationInput, ...waitOptions });
      if (signedIn.kind !== 'authenticated') return signedIn;
      if (recoverContentKey && (!existingAuthentication || !await session.settleCredentialRefresh({
        service, previous: existingAuthentication.credential, credential: signedIn.credential,
      }))) return { kind: 'cancelled' };
      return await finishSignIn(signedIn.credential);
    } finally {
      progress.pause();
    }
  }

  return await runCliAccountServiceHomeEntry({
    service: { endpoint: service.endpoint, expectedServerIdentityId: service.serverIdentityId },
    ...authenticationInput,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
  }, {
    authenticateExactMethod,
    runDirectoryJourney: async ({ credential, signal }) => {
      try {
        const accountSubject = storedAccountSubject ?? AccountDirectoryMeResponseV1Schema.parse(await jsonRequest(
          endpointUrl(requestOrigin, ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1),
          { headers: { Authorization: `Bearer ${credential.token}` }, signal },
          accountServiceFetch,
        ));
        const accountContentEncryptionMode = await admitCliReportedAccountMode(accountSubject.encryptionMode, {
          scope: 'account_service',
          encryption: credential.accountContentPrivateKey ?? null,
        });
        const rawDirectory = AccountDirectoryHomesResponseV1Schema.parse(await jsonRequest(
          endpointUrl(requestOrigin, ACCOUNT_DIRECTORY_HOMES_HTTP_PATH_V1),
          { headers: { Authorization: `Bearer ${credential.token}` }, signal },
          accountServiceFetch,
        ));
        const machineKey = credential.accountContentPrivateKey;
        const encryption = machineKey ? {
          type: 'dataKey' as const,
          publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey,
          machineKey,
          contentRoot: credential.accountContentRoot,
        } : null;
        const directoryCredentials = { token: credential.token, encryption };
        const history = recoveredDirectoryHistory;
        recoveredDirectoryHistory = undefined;
        if (history?.accountId === accountSubject.accountId) {
          bindStoredCredentialRecoveryHistory(directoryCredentials, async () => service.serverIdentityId, async () => history.history);
        }
        let homes: Awaited<ReturnType<typeof openAccountDirectoryHomes>>;
        try {
          homes = await withStoredCredentialRecoveryHistory(directoryCredentials, () => openAccountDirectoryHomes({
            homes: rawDirectory.homes,
            accountContentEncryptionMode,
            credentials: directoryCredentials,
            signal,
          }));
        } finally {
          clearRecoverySelectedResealHistory(history?.history);
        }
        if (homes.some((home, index) => home.label === null && rawDirectory.homes[index]?.label != null)) {
          announce("Some Homes are listed by address because their names can't be read here.");
        }
        const directory = { ...rawDirectory, homes };
        const withDirectoryHomeHttp = <T>(transport: DirectoryHomeEnrollmentTransport, run: () => T): T =>
          runWithServerHttpBaseUrl({ serverId: transport.profileId, serverApiUrl: transport.runtime.runtimeOrigin }, run);
        const acquireDirectoryHomeTransport = (
          profileId: string,
          descriptor: HomeConnectionDescriptorV1,
          kept: CliKeptHomeEnrollment | null,
          signal?: AbortSignal,
          preferredTransport?: Parameters<typeof acquireTerminalAuthEnrollmentRuntime>[1],
        ) => runWithServerHttpBaseUrl({
          serverId: profileId,
          serverApiUrl: kept?.applicationUrl ?? resolveDescriptorApplicationOrigin(descriptor) ?? descriptor.canonicalServerUrl,
        }, () => acquireTerminalAuthEnrollmentRuntime(
          kept
            ? {
              target: resolveHomeTargetFromDescriptor({ descriptor, authority: 'trusted_enrollment' }),
              keptEnrollment: kept,
            }
            : descriptor,
          preferredTransport,
          signal,
        ));
        const completeCommittedHomeCredential = async (inputValue: Readonly<{
          homeServerIdentityId: string;
          runtimeOrigin: string;
          profileId: string;
          credential: CliHomeEnrollmentCredential;
          materialConflict: boolean;
          redirect?: 'error';
          signal?: AbortSignal;
        }>): Promise<CliHomeEnrollmentCommit> => runWithServerHttpBaseUrl({
          serverId: inputValue.profileId, serverApiUrl: inputValue.runtimeOrigin,
        }, async () => {
          let mode: Awaited<ReturnType<typeof readAccountEncryptionModeOnce>>;
          try {
            mode = await readAccountEncryptionModeOnce({
              credentials: inputValue.credential,
              request: async () => {
                const response = await fetchWithCredentialRedirectRefusal(endpointUrl(inputValue.runtimeOrigin, '/v1/account/encryption'), {
                  headers: { Authorization: `Bearer ${inputValue.credential.token}` },
                  signal: inputValue.signal,
                }, fetchWithConfiguredHomeTransport);
                return { status: response.status, data: await response.json().catch(() => null) };
              },
            });
          } catch (cause) {
            if (cause instanceof CredentialRequestRedirectError) throw cause;
            throw Object.assign(new Error('Home encryption mode unavailable', { cause }), { stage: 'material' });
          }
          if (mode.kind !== 'resolved') {
            throw Object.assign(new Error('Home encryption mode unavailable'), { stage: 'material' });
          }

          const committed = await readStoredCredentialCustodyForServerId(inputValue.profileId);
          if (!committed || committed.token !== inputValue.credential.token) {
            throw new Error('Committed Home credential is unavailable');
          }
          const material = mode.mode === 'e2ee'
            ? hasUsableAccountSettingsEncryptionMaterial(committed)
              ? 'ready'
              : committed.encryption || inputValue.materialConflict
                ? 'invalid'
                : 'missing'
            : 'ready';
          const secret = freshRecoveryKey;
          if (material === 'missing' && secret
            && inputValue.homeServerIdentityId === service.serverIdentityId
            && readAccountIdFromToken(committed.token) === accountSubject.accountId) {
            const { signInFreshAccountWithRecoveryKey, signOutUnusedSignIn } = await import('@/cli/commands/auth/nativeEmail');
            const failure = await runWithServerProfileSelection(inputValue.profileId, () => signInFreshAccountWithRecoveryKey({
              accountId: accountSubject.accountId,
              secret,
              serverApiUrl: inputValue.runtimeOrigin,
              serverIdentityId: inputValue.homeServerIdentityId,
              redirect: inputValue.redirect,
            }, inputValue.signal));
            if (!failure) {
              await signOutUnusedSignIn(inputValue.runtimeOrigin, committed.token);
              return { profileId: inputValue.profileId, material: 'ready', machineRegistered: true };
            }
            announce(failure.message ?? 'Recovery-key sign-in did not finish.');
          }
          if (material !== 'ready') {
            return { profileId: inputValue.profileId, material, machineRegistered: false };
          }
          try {
            await runWithServerProfileSelection(inputValue.profileId, async () => {
              const { registerMachineWithAuthenticatedHomeRuntime } = await import('@/ui/auth');
              await registerMachineWithAuthenticatedHomeRuntime({
                credentials: committed,
                forceNew: true,
                runtimeOrigin: inputValue.runtimeOrigin,
              });
            });
            return { profileId: inputValue.profileId, material: 'ready', machineRegistered: true };
          } catch (error) {
            if (error instanceof CredentialRequestRedirectError) throw error;
            return { profileId: inputValue.profileId, material: 'ready', machineRegistered: false };
          }
        });
        const retryCommittedHomeMaterial = async (inputValue: Readonly<{
          homeServerIdentityId: string;
          profileId: string;
          credential: CliHomeEnrollmentCredential;
          materialConflict: boolean;
        }>, retrySignal?: AbortSignal): Promise<CliHomeEnrollmentCommit> => runWithServerProfileSelection(inputValue.profileId, async () => {
          const { target, keptEnrollment: kept } = await resolveCliHomeEnrollmentSelection({
            kind: 'saved_profile', profileRef: inputValue.profileId,
          });
          if (target.homeServerIdentityId !== inputValue.homeServerIdentityId || !target.descriptor) {
            throw new Error('Committed Home target identity is unavailable');
          }
          const acquired = await acquireDirectoryHomeTransport(inputValue.profileId, target.descriptor, kept, retrySignal, target.preferredTransport);
          if (!acquired.ok) throw acquired.error;
          try {
            retrySignal?.throwIfAborted();
            const snapshot = await withDirectoryHomeHttp({ ...acquired, profileId: inputValue.profileId }, () => fetchServerFeaturesSnapshot({
              serverUrl: acquired.runtime.runtimeOrigin,
              token: inputValue.credential.token,
              redirect: acquired.runtime.featuresRedirect,
              signal: retrySignal,
            }));
            verifyTerminalAuthEnrollmentRuntime({ target, runtime: acquired.runtime, snapshot });
            return await completeCommittedHomeCredential({
              homeServerIdentityId: inputValue.homeServerIdentityId,
              runtimeOrigin: acquired.runtime.runtimeOrigin,
              profileId: inputValue.profileId,
              credential: inputValue.credential,
              materialConflict: inputValue.materialConflict,
              redirect: acquired.runtime.featuresRedirect,
              ...(retrySignal ? { signal: retrySignal } : {}),
            });
          } finally {
            await closeTerminalAuthEnrollmentRuntime(acquired, 'retrying Home setup');
          }
        });
        const createEnrollmentAdapters = (
          operationSignal?: AbortSignal,
        ): CliHomeEnrollmentAdapters => ({
            createRequesterKeyPair: async () => {
              const pair = await createHomeEnrollmentTokenRecipient(randomBytes);
              return { publicKeyBase64: encodeBase64(pair.publicKey), secretKey: pair.secretKey };
            },
            requestAssertion: async ({ homeServerIdentityId, clientBoxPublicKeyBase64 }) => HomeLoginAssertionResponseV1Schema.parse(await jsonRequest(
              endpointUrl(requestOrigin, buildAccountDirectoryHomeLoginAssertionHttpPathV1(homeServerIdentityId)),
              { method: 'POST', headers: { Authorization: `Bearer ${credential.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ v: 1, homeServerIdentityId, clientBoxPublicKeyBase64 }), signal: operationSignal },
              accountServiceFetch,
            )),
            openHomeTransport: async (home) => {
              const profileId = profileIds.get(home.homeServerIdentityId);
              if (!profileId) throw new Error('Home profile was not adopted');
              const { keptEnrollment: kept } = await resolveCliHomeEnrollmentSelection(
                { kind: 'saved_profile', profileRef: profileId }, home.connectionDescriptor,
              );
              const acquired = await acquireDirectoryHomeTransport(profileId, home.connectionDescriptor, kept, operationSignal);
              if (!acquired.ok) throw acquired.error;
              return {
                transport: { ...acquired, profileId },
                authenticatedCredentialDestination: acquired.runtime.authenticatedCredentialDestination!,
              };
            },
            observeHomeBeforeRedemption: async ({ transport }) => {
              const observed = transport.publicFeaturesSnapshot ?? await withDirectoryHomeHttp(transport, () => fetchServerFeaturesSnapshot({
                serverUrl: transport.runtime.runtimeOrigin, redirect: transport.runtime.featuresRedirect, signal: operationSignal,
              }));
              if (observed.status !== 'ready' || !observed.features.homeConnectionDescriptor) throw new Error('Home observation unavailable');
              return {
                homeServerIdentityId: observed.features.capabilities.serverIdentity.serverIdentityId!,
                connectionDescriptor: observed.features.homeConnectionDescriptor,
                provenance: observed.provenance ?? 'public',
              };
            },
            redeemAssertion: async ({ transport, assertion, approvalId }) => HomeLoginRedemptionResultV1Schema.parse(await withDirectoryHomeHttp(transport, () => jsonRequest(
              endpointUrl(transport.runtime.runtimeOrigin, HOME_LOGIN_HTTP_PATH_V1),
              { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ v: 1, assertion, ...(approvalId ? { approvalId } : {}) }), signal: operationSignal },
              fetchWithConfiguredHomeTransport,
            ))),
            decodeHomeCredential: openDirectoryHomeLoginToken,
            observeAuthenticatedHome: async ({ transport, credential }) => {
              const observed = await withDirectoryHomeHttp(transport, () => fetchServerFeaturesSnapshot({
                serverUrl: transport.runtime.runtimeOrigin, token: credential.token,
                redirect: transport.runtime.featuresRedirect, signal: operationSignal,
              }));
              if (observed.status !== 'ready' || !observed.features.homeConnectionDescriptor) throw new Error('Authenticated Home observation unavailable');
              return {
                homeServerIdentityId: observed.features.capabilities.serverIdentity.serverIdentityId!,
                connectionDescriptor: observed.features.homeConnectionDescriptor,
                provenance: observed.provenance ?? 'public',
              };
            },
            commitHomeCredential: async ({ transport, home, credential }) => {
              const profileId = profileIds.get(home.homeServerIdentityId);
              if (!profileId) throw new Error('Home profile was not adopted');
              const existing = await readStoredCredentialCustodyForServerId(profileId);
              let expected = existing;
              const accountId = readAccountIdFromToken(credential.token);
              const sameAccount = existing && (existing.token === credential.token
                || (accountId !== null && readAccountIdFromToken(existing.token) === accountId));
              const wayOn = `To sign in to a different Account, run \`${readCliToolName()} --server ${profileId} auth logout\` first.`;
              const releaseUnusedSignIn = async (): Promise<void> => {
                if (existing?.token === credential.token) return;
                const signedOut = await confirmAccountSignInLogout(
                  credential.token,
                  AbortSignal.timeout(configuration.sessionControlHttpTimeoutMs),
                  (path, init) => withDirectoryHomeHttp(transport, () => fetchWithCredentialRedirectRefusal(
                    endpointUrl(transport.runtime.runtimeOrigin, path), init, fetchWithConfiguredHomeTransport,
                  )),
                );
                if (!signedOut) announce('Could not confirm sign-out of the incomplete Home sign-in.');
              };
              if (existing && !sameAccount) {
                try {
                  const replace = await withoutProgress(() => confirmSignInRemoval({
                    serverIds: [profileId],
                    yes: false,
                    json: !input.promptInputFn,
                    reason: `Another Account is signed in to ${homeLabels.get(home.homeServerIdentityId) ?? 'this Home'} on this computer.`,
                    question: 'Replace the saved sign-in?',
                    nonInteractiveInstruction: wayOn,
                    promptInputFn: input.promptInputFn,
                    signal: operationSignal,
                  }));
                  if (!replace) {
                    await releaseUnusedSignIn();
                    return { kind: 'cancelled' };
                  }
                  // The reviewed sign-in can have been renewed while the question was open.
                  const current = await readStoredCredentialCustodyForServerId(profileId);
                  if (current && sameAccountSignIn(existing.token, current.token)) expected = current;
                } catch (error) {
                  await releaseUnusedSignIn();
                  if (error instanceof Error && 'code' in error && error.code === 'invalid_arguments') {
                    return { kind: 'invalid_arguments', message: error.message };
                  }
                  throw error;
                }
              }
              const materialConflict = Boolean(existing?.encryption && !sameAccount);
              const saved = await writeStoredCredentialsForServerId(
                profileId,
                sameAccount && existing?.encryption
                  ? {
                    token: credential.token,
                    encryption: existing.encryption,
                    ...(existing.accountE2eeCustody === 'historical'
                      ? { accountE2eeCustody: 'historical' as const }
                      : {}),
                    ...(existing.encryptionOffAtMs !== undefined ? { encryptionOffAtMs: existing.encryptionOffAtMs } : {}),
                  }
                  : { token: credential.token, encryption: null },
                { expected, signal: operationSignal },
              );
              if (!saved) {
                await releaseUnusedSignIn();
                if (operationSignal?.aborted) return { kind: 'cancelled' };
                return { kind: 'invalid_arguments', message: 'The saved sign-in changed. Run setup again to review it.' };
              }
              try {
                return await completeCommittedHomeCredential({
                  homeServerIdentityId: home.homeServerIdentityId,
                  runtimeOrigin: transport.runtime.runtimeOrigin,
                  profileId,
                  credential,
                  materialConflict,
                  redirect: transport.runtime.featuresRedirect,
                  ...(operationSignal ? { signal: operationSignal } : {}),
                });
              } catch (cause) {
                if (typeof cause !== 'object' || cause === null || !('stage' in cause) || cause.stage !== 'material') throw cause;
                const retryInput = {
                  homeServerIdentityId: home.homeServerIdentityId,
                  profileId,
                  credential,
                  materialConflict,
                };
                throw Object.assign(new Error('Home encryption mode unavailable', { cause }), {
                  stage: 'material',
                  homeCredentialCommitted: true,
                  profileId,
                  retryMaterial: async (retrySignal?: AbortSignal) => await retryCommittedHomeMaterial(retryInput, retrySignal),
                });
              }
            },
            reconcileAuthenticatedHome: async ({ home, observation }) => {
              const profileId = profileIds.get(home.homeServerIdentityId);
              if (!profileId) throw new Error('Home profile was not adopted');
              const reconciliation = await adoptServerProfileHomeConnectionDescriptor({
                descriptor: observation.connectionDescriptor,
                expectedProfileId: profileId,
                observation: observation.provenance === 'authenticated' ? 'exact' : 'advisory',
              });
              if (observation.provenance === 'authenticated'
                && reconciliation.outcome !== 'updated'
                && reconciliation.outcome !== 'unchanged') {
                throw new Error(`Authenticated Home reconciliation was not applied: ${reconciliation.outcome}`);
              }
              profileIds.set(home.homeServerIdentityId, reconciliation.profile.id);
            },
            closeHomeTransport: async (transport) => await transport.close(),
          });
        const enrollmentAdapters = createEnrollmentAdapters(signal);
        const mapCommit = async (
          homeServerIdentityId: string,
          commit: CliHomeEnrollmentCommitResult,
          selection: 'explicit' | 'preferred' | 'sole',
          directoryAdoptionFailures: readonly Readonly<{ homeServerIdentityId: string; label: string }>[],
        ): Promise<CliAccountServiceDirectoryAttemptOutcome> => {
          if ('kind' in commit) return commit;
          if (commit.material !== 'ready') {
            return {
              kind: 'home_material_required',
              homeServerIdentityId,
              profileId: commit.profileId,
              reason: commit.material === 'invalid' ? 'invalid_material' : 'missing_material',
            };
          }
          if (!commit.machineRegistered) {
            return {
              kind: 'failure',
              stage: 'enter',
              homeServerIdentityId,
              profileId: commit.profileId,
              homeCredentialCommitted: true,
              recovery: 'retry_stage',
            };
          }
          return {
            kind: 'home_entered',
            homeServerIdentityId,
            profileId: commit.profileId,
            selection,
            ...(directoryAdoptionFailures.length > 0 ? { directoryAdoptionFailures } : {}),
          };
        };
        const mapCommittedMaterialFailure = (
          homeServerIdentityId: string,
          error: unknown,
          selection: 'explicit' | 'preferred' | 'sole',
          directoryAdoptionFailures: readonly Readonly<{ homeServerIdentityId: string; label: string }>[],
        ): Extract<CliAccountServiceHomeEntryOutcome, { kind: 'failure' }> | null => {
          const failure = readCommittedMaterialStageError(error);
          if (!failure) return null;
          const outcome: Extract<CliAccountServiceHomeEntryOutcome, { kind: 'failure' }> = {
            kind: 'failure',
            stage: 'material',
            homeServerIdentityId,
            profileId: failure.profileId,
            homeCredentialCommitted: true,
            recovery: 'retry_stage',
            retry: async (retrySignal) => {
              let commit: CliHomeEnrollmentCommit;
              try {
                commit = await failure.retryMaterial(retrySignal);
              } catch (retryError) {
                if (retryError instanceof CredentialRequestRedirectError
                  || retryError instanceof KeptHomeEnrollmentDestinationError) throw retryError;
                return retrySignal?.aborted ? { kind: 'cancelled' } : outcome;
              }
              return await mapCommit(homeServerIdentityId, commit, selection, directoryAdoptionFailures);
            },
          };
          return outcome;
        };
        const mapEnrollment = async (
          homeServerIdentityId: string,
          enrollment: AccountServiceHomeEnrollmentResult<Uint8Array, CliHomeEnrollmentCommitResult>,
          selection: 'explicit' | 'preferred' | 'sole',
          directoryAdoptionFailures: readonly Readonly<{ homeServerIdentityId: string; label: string }>[],
        ): Promise<CliAccountServiceDirectoryAttemptOutcome> => {
          if (enrollment.kind === 'enrolled') {
            return await mapCommit(homeServerIdentityId, enrollment.commit, selection, directoryAdoptionFailures);
          }
          if (enrollment.kind === 'approval_required') {
            const approval: AccountServiceHomeApproval<Uint8Array> = enrollment.approval;
            return {
              kind: 'awaiting_approval',
              homeServerIdentityId,
              expiresAtMs: approval.expiresAtMs,
              resume: async ({ signal: resumeSignal }) => await mapEnrollment(
                homeServerIdentityId,
                await observeAccountServiceHomeApproval({
                  approval,
                  adapters: createEnrollmentAdapters(resumeSignal),
                  nowMs: Date.now(),
                  shouldCancel: () => resumeSignal.aborted,
                }),
                selection,
                directoryAdoptionFailures,
              ),
            };
          }
          if (enrollment.kind === 'cancelled') return { kind: 'cancelled' };
          if (enrollment.kind === 'verification_failed') {
            const reason: string = enrollment.reason;
            if ('stage' in enrollment && enrollment.stage === 'post_redemption') {
              const retry = enrollment.retry;
              return {
                kind: 'failure',
                stage: 'enter',
                homeServerIdentityId,
                homeCredentialCommitted: false,
                recovery: 'retry_stage',
                ...(retry ? {
                  retry: async () => await mapEnrollment(
                    homeServerIdentityId,
                    await retry({
                      nowMs: Date.now(),
                      shouldCancel: () => signal?.aborted === true,
                    }),
                    selection,
                    directoryAdoptionFailures,
                  ),
                } : {}),
              };
            }
            return {
              kind: reason.includes('identity')
                ? 'identity_mismatch'
                : reason.includes('destination')
                  ? 'destination_mismatch'
                  : 'failed',
            };
          }
          if (enrollment.kind === 'unavailable') {
            if (enrollment.error instanceof CredentialRequestRedirectError
              || enrollment.error instanceof KeptHomeEnrollmentDestinationError) throw enrollment.error;
            const materialFailure = mapCommittedMaterialFailure(
              homeServerIdentityId,
              enrollment.error,
              selection,
              directoryAdoptionFailures,
            );
            if (materialFailure) return materialFailure;
          }
          return { kind: 'home_unavailable' };
        };
        const adoptDirectoryHome = async (home: OpenedAccountDirectoryHomeEntryV1) => {
          // Keep the observed URL-only profile's route until authenticated reconciliation.
          const selectedProfileId = contextTarget?.homeServerIdentityId === null
            && observedContextHomeIdentity === home.homeServerIdentityId ? contextTarget.profileId : null;
          // The exact service observation proved its own Home at the address
          // configured for these files. The Directory alone cannot bind them.
          const certificateProfileId = home.homeServerIdentityId === service.serverIdentityId
            && normalizeAccountServiceEndpoint(resolveDescriptorApplicationOrigin(home.connectionDescriptor)) === serviceHomeAddress
            ? serviceHomeProfileId : undefined;
          const profileId = selectedProfileId ?? certificateProfileId ?? (await adoptServerProfileHomeConnectionDescriptor({
            descriptor: home.connectionDescriptor, suggestedName: home.label ?? undefined, observation: 'advisory',
          })).profile.id;
          profileIds.set(home.homeServerIdentityId, profileId);
          homeLabels.set(home.homeServerIdentityId, home.label ?? home.canonicalServerUrl);
        };
        const mapJourney = async (
          journey: AccountServiceDirectoryJourneyResult<Uint8Array, CliHomeEnrollmentCommitResult>,
        ): Promise<CliAccountServiceDirectoryAttemptOutcome> => {
          const adoptionFailures = journey.adoption.failures.map(({ homeServerIdentityId, label }) => ({
            homeServerIdentityId,
            label,
          }));
          if (journey.kind === 'home_adoption_failed') {
            return {
              kind: 'failure',
              stage: 'refresh',
              homeServerIdentityId: journey.homeServerIdentityId,
              homeCredentialCommitted: false,
              recovery: 'retry_stage',
            };
          }
          if (journey.kind === 'home_enrolled' || journey.kind === 'home_awaiting_approval') {
            return await mapEnrollment(
              journey.homeServerIdentityId,
              journey.enrollment,
              journey.selection,
              adoptionFailures,
            );
          }
          if (journey.kind === 'no_linked_homes') {
            return {
              kind: 'account_connected_no_homes',
              // A dual-role service is a Home as well, so the no-Homes state can
              // offer that Home instead of dead-ending the journey.
              ...(discovery.serviceHomeDescriptor
                ? { availableHome: { canonicalServerUrl: service.canonicalServerUrl } }
                : {}),
            };
          }
          if (journey.kind === 'explicit_target_not_linked') {
            return { kind: 'explicit_target_not_linked', homeServerIdentityId: journey.homeServerIdentityId };
          }
          if (journey.kind === 'choose_home') {
            const promptInputFn = input.promptInputFn;
            if (!promptInputFn) {
              return {
                kind: 'choose_home',
                homes: journey.homes.map(({ homeServerIdentityId, label, canonicalServerUrl }) => ({ homeServerIdentityId, label: label ?? canonicalServerUrl })),
                ...(adoptionFailures.length > 0 ? { directoryAdoptionFailures: adoptionFailures } : {}),
              };
            }
            const selectedIdentity = await withoutProgress(async () => await promptMultipleChoice(
              [
                'Choose a Home',
                ...journey.homes.map((candidate, index) => (
                  `  ${index + 1}) ${candidate.label ?? candidate.canonicalServerUrl}${candidate.preferred ? ' · preferred' : ''}${candidate.label ? `\n       ${candidate.canonicalServerUrl}` : ''}`
                )),
                '  x) Cancel',
              ].join('\n'),
              [...journey.homes.map((candidate, index) => ({ id: candidate.homeServerIdentityId, keys: [String(index + 1)], short: String(index + 1) })), { id: 'cancel', keys: ['x', 'cancel'], short: 'x' }],
              { defaultId: 'cancel', maxAttempts: 3, promptInputFn },
            ));
            if (selectedIdentity === 'cancel') return { kind: 'cancelled' };
            // The chosen Home re-enters the shared journey as an explicit target, so its outcome is
            // mapped by exactly the branches below — including committed-material recovery.
            return await mapJourney(await runAccountServiceDirectoryJourney({
              directory,
              explicitHomeServerIdentityId: selectedIdentity,
              issuerServerIdentityId: service.serverIdentityId,
              shouldCancel: () => signal?.aborted === true,
              adoptHome: adoptDirectoryHome,
              enrollmentAdapters,
            }));
          }
          if (journey.kind === 'cancelled') return { kind: 'cancelled' };
          if (journey.kind === 'invalid_directory') return { kind: 'identity_mismatch' };
          if (!journey.homeServerIdentityId) return { kind: 'home_unavailable' };
          return await mapEnrollment(
            journey.homeServerIdentityId,
            journey.enrollment,
            journey.selection,
            adoptionFailures,
          );
        };
        return await mapJourney(await runAccountServiceDirectoryJourney({
          directory,
          explicitHomeServerIdentityId,
          issuerServerIdentityId: service.serverIdentityId,
          shouldCancel: () => signal?.aborted === true,
          adoptHome: adoptDirectoryHome,
          enrollmentAdapters,
        }));
      } catch (error) {
        if (error instanceof CredentialRequestRedirectError || error instanceof HomeClientCertificateUnavailableError
          || error instanceof KeptHomeEnrollmentDestinationError || error instanceof CliAccountModeDowngradeUnverifiedError) throw error;
        return { kind: 'account_service_unavailable' };
      }
    },
    openSelectedHome,
    reportApprovalWait: ({ homeServerIdentityId, expiresAtMs }) => {
      const home = homeLabels.get(homeServerIdentityId) ?? homeServerIdentityId;
      showStage(`Approve ${home} on your other signed-in device — this request expires at ${new Date(expiresAtMs).toLocaleTimeString()}`);
    },
    continueMachineAndService,
  }).finally(() => {
    progress.pause();
  });
  } finally {
    setupProgress?.pause();
    freshRecoveryKey?.fill(0);
    freshRecoveryKey = undefined;
    clearRecoverySelectedResealHistory(recoveredDirectoryHistory?.history);
    if (selfTransport) await selfTransport.close().catch(() => undefined);
  }
}
