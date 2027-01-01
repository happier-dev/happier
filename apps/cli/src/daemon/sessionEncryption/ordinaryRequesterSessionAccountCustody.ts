import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { isDeepStrictEqual } from 'node:util';
import tweetnacl from 'tweetnacl';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { CliReloginRequiredError, hasStoredSessionCredentialProvenance, readAccountE2eeCustody, readStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { configuration } from '@/configuration';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { selectHostAccountExecutionIdentityForSession, type AdmittedSessionOwnerRead } from '../agentIsolation/agentIsolationAccountCustody';
import { selectHostRequesterExecutionIdentity, type HostRequesterExecutionIdentityInput } from '../agentIsolation/agentIsolationLaunchPolicy';
import type { SessionAgentIsolationAccountSource } from '../agentIsolation/sessionPreparation';
import type { RequesterAccountActionCustody } from './requesterAccountActionProjection';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { normalizeServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { getActiveAccountSettingsSnapshot, sameAccountSettingsReadCustody } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { matchesRotatedAccountSettingsCurrentness, readRotatedSettingsEncryption } from '@/settings/accountSettings/accountSettingsEncryptionMaterial';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { assertAccountEncryptionModeAllowedByEffectiveClientRequirement } from '@/settings/accountSettings/resolveEffectiveClientEncryptionRequirement';
import { readAccountSettingsReadCustodyIdentity } from '@/settings/secrets/settingsSecretsKey';
import { createInvocationSavedSecretOperationContextV1, type SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import {
  readRequesterSessionExecutionCustodyForHost,
  resolveRequesterSessionExecutionIdentityForHost,
} from './requesterSessionCredentials';

type OrdinaryRequesterSessionAccountCustody = RequesterAccountActionCustody
  & Required<Pick<RequesterAccountActionCustody, 'getBoundSessionId'>>;

async function readOrdinaryAccountSignIn(serverId: string, accountId: string): Promise<StoredCredentials | null> {
  const credentials = await readStoredCredentialsForServerId(serverId).catch(error => {
    if (error instanceof CliReloginRequiredError) return null;
    throw error;
  });
  return credentials && hasStoredSessionCredentialProvenance(credentials) && readAccountIdFromToken(credentials.token) === accountId
    ? credentials : null;
}

/** Home qualifies the current sign-in for the exact Machine and Session.
 * A later native launch can observe whether that Account is still signed in.
 * Already-admitted work retains its own custody across credential renewal. */
export async function captureOrdinaryRequesterSessionAccountCustodyForHost(
  input: Omit<Parameters<typeof readOrdinaryRequesterSessionAccountCustodyForHost>[0], 'captured'>,
): Promise<(OrdinaryRequesterSessionAccountCustody & Readonly<{ isSignedIn(): Promise<boolean> }>) | null> {
  input.signal?.throwIfAborted();
  const accountId = input.sessionCustodianAccountId ?? readAccountIdFromToken(input.credentials.token);
  if (!accountId) return null;
  const credentials = await readOrdinaryAccountSignIn(input.serverId, accountId);
  if (!credentials) return null;
  const custody = await readOrdinaryRequesterSessionAccountCustodyForHost({ ...input, credentials });
  return custody?.attribution.accountId === accountId ? Object.freeze({
    ...custody,
    isSignedIn: async () => await readOrdinaryAccountSignIn(input.serverId, accountId) !== null,
  }) : null;
}

/** Ordinary Account custody is available only for the independently qualified
 * physical owner and exact Session, with literal absence of private birth.
 * Failed retained recovery never becomes ordinary global sign-in. */
export async function readOrdinaryRequesterSessionAccountCustodyForHost(
  input: Omit<Parameters<typeof resolveRequesterSessionExecutionIdentityForHost>[0], 'runtimeContext'> & Readonly<{
    /** The App's already-qualified physical owner for this pending foreground Session. */
    pendingForegroundAccountSource?: Extract<SessionAgentIsolationAccountSource, { kind: 'freshAccount' }>;
    /** Already-fetched exact owner row and admitted physical host facts. */
    captured?: Readonly<{ session: AdmittedSessionOwnerRead['session']; homeServerIdentityId: string;
      hostAccountAgent: NonNullable<HostRequesterExecutionIdentityInput['hostAccountAgent']> }>;
  }>,
): Promise<OrdinaryRequesterSessionAccountCustody | null> {
  input.signal?.throwIfAborted();
  const { captured, pendingForegroundAccountSource: pending } = input;
  const physicalHost = captured ?? (pending && {
    homeServerIdentityId: pending.origin.serverIdentityId, hostAccountAgent: pending.hostAccountAgent,
  });
  if (physicalHost && ('requesterSessionCredentialScope' in input.credentials
    || !hasStoredSessionCredentialProvenance(input.credentials)
    || physicalHost.homeServerIdentityId !== input.hostHomeServerIdentityId
    || physicalHost.hostAccountAgent.machineId !== input.machineId
    || physicalHost.hostAccountAgent.custodianAccountId !== input.sessionCustodianAccountId
    || readAccountIdFromToken(input.credentials.token) !== physicalHost.hostAccountAgent.accountId
    || !await input.isCurrent())) return null;

  let identity;
  if (captured) {
    identity = selectHostAccountExecutionIdentityForSession({ kind: 'agent', token: input.credentials.token,
      hostAccount: captured.hostAccountAgent, hostHomeServerIdentityId: input.hostHomeServerIdentityId,
      sessionId: input.sessionId, session: captured.session });
  } else if (pending) {
    if (pending.origin.machineId !== input.machineId) return null;
    identity = selectHostRequesterExecutionIdentity({
      hostAccountAgent: pending.hostAccountAgent, hostHomeServerIdentityId: input.hostHomeServerIdentityId,
    });
  } else {
    identity = await resolveRequesterSessionExecutionIdentityForHost({ ...input, runtimeContext: null });
  }
  if (identity.kind !== 'isolated' || identity.separationRequired || !input.hostHomeServerIdentityId) return null;
  const attribution = { ...identity.requester, serverId: input.serverId };
  if (input.attribution && !isDeepStrictEqual(input.attribution, attribution)) return null;
  if (await readRequesterSessionExecutionCustodyForHost({ happyHomeDir: input.happyHomeDir,
    sessionId: input.sessionId, attribution, credentials: input.credentials,
    homeServerIdentityId: input.hostHomeServerIdentityId }) !== 'absent'
    || readInstallationIdentityIfExistsSync()?.installationId !== attribution.installationId
    || !await input.isCurrent()) return null;
  const custody = { credentials: input.credentials, attribution, serverHttpBaseUrl: input.serverHttpBaseUrl,
    isCurrent: async () => await input.isCurrent(), getBoundSessionId: () => input.sessionId };
  return Object.freeze({ ...custody, async readAccountSettings(signal?: AbortSignal) {
    if (!await custody.isCurrent()) return null;
    const snapshot = await readSettingsForOrdinaryCustody(custody, signal);
    return snapshot.source === 'network' && await custody.isCurrent() ? snapshot.rawSettings ?? null : null;
  } });
}

/** Read the published Settings for the admitted Account on its configured Home.
 * The Home's encryption witness is authoritative even when Settings are already held. */
async function readPublishedSettingsForOrdinaryCustody(
  custody: OrdinaryRequesterSessionAccountCustody,
  signal?: AbortSignal,
) {
  const { credentials, serverHttpBaseUrl } = custody;
  if (normalizeServerHttpBaseUrl(serverHttpBaseUrl) !== normalizeServerHttpBaseUrl(configuration.apiServerUrl)) return null;
  const snapshot = getActiveAccountSettingsSnapshot();
  if (snapshot?.source !== 'network' || snapshot.scopeKey !== resolveAccountSettingsScopeKey(credentials)
    || !sameAccountSettingsReadCustody(snapshot, readAccountSettingsReadCustodyIdentity(credentials))) return null;

  // The held encryption identity can outlive the Settings version it observed.
  const currentness = await fetchAccountEncryptionCurrentness({
    token: credentials.token, credentials, serverBaseUrl: serverHttpBaseUrl, signal, allowCredentialRecovery: false,
  }).catch(error => {
    // Older Homes still qualify mode and material through the Settings envelope.
    if (classifyServerEndpointError(error).statusCode === 404) return null;
    throw error;
  });
  if (currentness?.settingsVersion === undefined || snapshot.settingsVersion < currentness.settingsVersion) return null;
  if (currentness.mode === 'e2ee') {
    if (!credentials.encryption || readAccountE2eeCustody(credentials) !== 'active') return null;
    const rotated = readRotatedSettingsEncryption(credentials);
    if (rotated) {
      if (!await matchesRotatedAccountSettingsCurrentness(rotated, currentness)) return null;
    } else {
      if (credentials.encryption.type === 'rotatedContent') return null;
      const secretKey = resolveAccountContentSecretKey(credentials.encryption);
      const fingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(tweetnacl.box.keyPair.fromSecretKey(secretKey).publicKey);
      if (fingerprint !== currentness.contentKeyFingerprint) return null;
    }
  }
  signal?.throwIfAborted();
  if (getActiveAccountSettingsSnapshot() !== snapshot) return null;
  assertAccountEncryptionModeAllowedByEffectiveClientRequirement(currentness.mode, snapshot.settings);
  // Match a fresh invocation's Settings base. Catalog reads keep their own
  // custody and freshness rules.
  const { source, settings, rawSettings, settingsVersion, loadedAtMs, scopeKey,
    settingsSecretsReadKeys, settingsCurrentContentFingerprint, settingsCurrentSecretReader } = snapshot;
  return { source, settings, rawSettings, settingsVersion, loadedAtMs, scopeKey,
    settingsSecretsReadKeys, settingsCurrentContentFingerprint, settingsCurrentSecretReader };
}

async function readSettingsForOrdinaryCustody(custody: OrdinaryRequesterSessionAccountCustody, signal?: AbortSignal) {
  return await readPublishedSettingsForOrdinaryCustody(custody, signal)
    ?? await runWithServerHttpBaseUrl(custody.serverHttpBaseUrl, () => bootstrapAccountSettingsContext({
      credentials: custody.credentials, mode: 'blocking', refresh: 'force', publication: 'invocation',
      honorAccountSettingsModeEnv: false, allowCacheFallback: false, signal,
    }));
}

/** Borrow the exact ordinary Session Account, never the focused daemon Account.
 * Private birth and guest custody remain the requester runtime's responsibility. */
export async function readOrdinaryRequesterSessionAccountOperationContextForHost(
  input: Parameters<typeof readOrdinaryRequesterSessionAccountCustodyForHost>[0],
): Promise<SavedSecretOperationContextV1 | null> {
  const custody = await readOrdinaryRequesterSessionAccountCustodyForHost(input);
  return custody ? captureOrdinaryAccountOperationContext(custody, input.signal) : null;
}

export async function captureOrdinaryAccountOperationContext(
  custody: OrdinaryRequesterSessionAccountCustody,
  signal?: AbortSignal,
  settings: 'eager' | 'onDemand' = 'eager',
): Promise<SavedSecretOperationContextV1> {
  // The invocation context copies mutable catalog keys before it can retire them.
  const loadSettingsSnapshot = () => readSettingsForOrdinaryCustody(custody, signal);
  return createInvocationSavedSecretOperationContextV1({ credentials: custody.credentials,
    ...(settings === 'onDemand' ? { snapshot: null, loadSettingsSnapshot } : { snapshot: await loadSettingsSnapshot() }),
    serverHttpBaseUrl: custody.serverHttpBaseUrl,
    machineAdmission: { actorAccountId: custody.attribution.accountId,
      custodianAccountId: custody.attribution.accountId, role: 'manage' },
    isCurrent: custody.isCurrent,
  });
}
