import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import type { ForegroundServiceJoinResult } from '@/agent/runtime/session/process/foregroundAgentRuntimeAdmissionClient';
import { bindRawSpawnStartCorrespondence } from '@/session/shared/sessionCreationCorrespondence';
import { commitDaemonLaunchSession, type CommittedDaemonLaunchSession } from '../spawn/commitDaemonLaunchSession';
import { createSessionAttachFile } from '../sessionAttachFile';
import { archiveSessionOnceInactive } from '@/session/services/archiveSessionOnceInactive';
import { isCustomAcpAgentContributionIdentityV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { mergeSessionTeamCredentialBindingIntents } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { createRequesterPluginSettingsSource } from '@/daemon/sessionEncryption/requesterPluginSettings';
import { tryReadSessionMetadataRecord } from '@/daemon/connectedServices/sessionAuthSwitch/persistedState';
import { readHomeRefusalCode, readHttpStatus } from '@/api/client/httpStatusError';
import { SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunch';
import { fetchAccountProfile } from '@/api/accountProfile';
import { fetchSessionById as fetchForegroundSessionById } from '@/session/transport/http/sessionsHttp';
import { readSessionAccessProjectionRoleV1 as readForegroundSessionAccessRole } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { resolveAccountSettingsScopeKey as resolveForegroundAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { createSpawnConnectedServicesTeamResourceCatalogResolver as createForegroundTeamResourceCatalogResolver, resolvePurposeTeamCredentialBindingIntentsFromHome as resolveForegroundTeamCredentialBindingIntents } from '@/session/services/spawnConnectedServicesDefaults';
import { createProviderErrorV1 as createForegroundProviderError } from '@happier-dev/protocol/providers/errors';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { configuration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { AuthorizedRequesterSessionSnapshot, RequesterSessionRuntimeContext } from '../sessionEncryption/requesterSessionCredentials';
import type { SessionAgentIsolationAccountSource } from '../agentIsolation/sessionPreparation';
import { hasStoredSessionCredentialProvenance, readStoredCredentialsForServerId, sameStoredCredentials } from '@/persistence';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken, readAccountPromptStackSources } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { logger } from '@/ui/logger';
import { withAdmittedAgentSettings } from '@/plugins/runtime/agentPluginSettings';
import { readOrdinaryRequesterSessionAccountCustodyForHost } from '../sessionEncryption/ordinaryRequesterSessionAccountCustody';
import { resolveConnectedServicesProviderStateSharingPolicyV1 } from '@happier-dev/protocol/account/settings/connected-services';
import { createAccountScopedProviderModelProjectionReader } from '@/providers/modelManagement/remoteProjection';
import { findCatalogEntry, readDeclaredCatalogConnectedServiceIds } from '@/agent/catalog/registry';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { resolveConnectedServiceAuthForLaunch, type ConnectedServiceLaunchAuthGroupCoordinatorFactory } from '../connectedServices/resolveConnectedServiceAuthForLaunch';
import { isRetryableAccountEncryptionCurrentnessError } from '@/api/client/accountEncryptionCurrentness';
import { peekObservedAccountEncryptionCurrentness, readAccountEncryptionCurrentnessForRead, readLastAcceptedAccountEncryptionMode, readLastAcceptedAccountEncryptionCurrentness, waitForObservation } from '@/api/client/accountEncryptionCurrentnessObservation';
import type { PreparedForegroundAgentRuntimeAdmission } from './foregroundAdmission';
import type { BirthResult, ForegroundAgentRuntimeAdmissionOwnerRequestV1 } from './foregroundAdmissionContract';
import { prepareForegroundAgentRuntimeAdmission, type ForegroundSessionBirthFacts } from './prepareForegroundAdmission';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { ConnectedAccountPurposeBindingOwner } from '../connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import type { RequesterSessionAccountContextCustody } from '../sessionEncryption/requesterSessionAccountContextCustody';
import type { ExecuteSpawnSessionRequestParams } from '../startup/executeSpawnSessionRequest';

type AdmissionDependencies = import('./prepareForegroundAdmission').PrepareForegroundAgentRuntimeAdmissionDependencies;
type SpawnParams = ExecuteSpawnSessionRequestParams;
type ConnectedServiceAuth = Parameters<typeof resolveConnectedServiceAuthForLaunch>[0];

export type ForegroundPreparationParams = Pick<AdmissionDependencies,
  | 'agentIsolation'
  | 'activateSessionPurposeBindings'
  | 'activatePurposeBindings'
  | 'resolveManagedPurposeBindingIntent'
  | 'resolveManagedPurposeBindingIntentSelection'
  | 'resolveSessionTeamCredentialBindingIntents'
  | 'observeConnectedAccountSourceModels'
> & Readonly<{
  api: ConnectedServiceAuth['api'];
  credentials: NonNullable<SpawnParams['credentials']>;
  machineId: string;
  serverId: string;
  serverBaseUrl: string;
  externalActionAccountId?: string | null;
  requesterSessionCustodyServerId?: string;
  processEnv: NodeJS.ProcessEnv;
  connectedServicesMaterializationBaseDir: string;
  invocation?: Readonly<{
    catalogEntry: ReturnType<typeof findCatalogEntry>;
    readMachineMetadataSnapshot: NonNullable<AdmissionDependencies['readMachineMetadataSnapshot']>;
    waitForHomeConnection: (signal: AbortSignal, waitForHome?: boolean, unresolvedConnection?: number | null) =>
      ReturnType<typeof awaitForegroundHomeConnection>;
  }>;
  getApiMachineForSessions?: () => Pick<ApiMachineClient, 'getMachineMetadataSnapshot' | 'onConnectionStateChange'> | null;
  getConnectedServiceRefreshCoordinator: () => ConnectedServiceAuth['credentialRefreshService'];
  prepareNativeTeamCredentialBinding?: SpawnParams['prepareNativeTeamCredentialBinding'];
  resolveCurrentSessionPurposeBindingSnapshot?: ConnectedAccountPurposeBindingOwner['resolveCurrentSessionPurposeBindingSnapshot'];
  resolveServerFeaturesSnapshot?: () => CliServerFeaturesSnapshot | undefined | Promise<CliServerFeaturesSnapshot | undefined>;
}>;

export type ForegroundPreparationDependencies = Partial<Pick<RequesterSessionAccountContextCustody,
  'resolveSessionAccountContext' | 'releaseSessionAccountContext' | 'withSessionAccountHome'
>> & Readonly<{
  daemonWorkSignal: AbortSignal;
  controlRuntimeResourcesDisposed: boolean;
  isRuntimePublicationQuiescing: () => boolean;
  captureFreshAgentIsolationAccountSource?: (signal: AbortSignal) =>
    Promise<Extract<SessionAgentIsolationAccountSource, { kind: 'freshAccount' }> | undefined>;
  prepareSessionAgentIsolationMember: ReturnType<typeof import('../agentIsolation/sessionPreparation').createSessionAgentIsolationMemberPreparation>;
  externalActionAccountId: string;
  connectedAccountRequestAuthService?: NonNullable<AdmissionDependencies['connectedAccountRequestAuth']>;
  connectedAccountRequestAuthRegistry?: NonNullable<AdmissionDependencies['connectedAccountRequestAuthRegistry']>;
  requireConnectedAccountRequestAuthHttpPort?: () => number;
  managedProviderAccountAuthorityFor?: (requester: RequesterSessionRuntimeContext | null) =>
    AdmissionDependencies['managedProviderAccountAuthority'];
  createRequesterLaunchModelProjectionReader?: (
    requester: RequesterSessionRuntimeContext,
    isCurrent: () => Promise<boolean>,
  ) => NonNullable<AdmissionDependencies['readModelProjection']>;
  providerAccountUsageStore: NonNullable<ConnectedServiceAuth['accountUsageStore']>;
  connectedServicePredictiveSwitchGuard?: ConnectedServiceAuth['predictiveSwitchGuard'];
  createSessionQualifiedAuthGroupSwitchCoordinator?: (
    input: Parameters<ConnectedServiceLaunchAuthGroupCoordinatorFactory>[0] & Readonly<{
      sessionId: string | null;
      accountContext: RequesterSessionRuntimeContext | null;
      assertCurrent: (signal?: AbortSignal) => Promise<void>;
    }>,
  ) => ReturnType<ConnectedServiceLaunchAuthGroupCoordinatorFactory>;
}>;

export async function prepareForegroundPreparation(
  request: ForegroundAgentRuntimeAdmissionOwnerRequestV1,
  signal: AbortSignal,
  params: ForegroundPreparationParams,
  dependencies: ForegroundPreparationDependencies,
): ReturnType<typeof prepareForegroundAgentRuntimeAdmission> {
  const {
    resolveSessionAccountContext,
    releaseSessionAccountContext,
    withSessionAccountHome = (_requester, work) => runWithServerHttpBaseUrl(params.serverBaseUrl, work),
    captureFreshAgentIsolationAccountSource,
    isRuntimePublicationQuiescing,
    daemonWorkSignal,
    prepareSessionAgentIsolationMember,
    connectedAccountRequestAuthService,
    managedProviderAccountAuthorityFor,
    createRequesterLaunchModelProjectionReader,
    providerAccountUsageStore,
    createSessionQualifiedAuthGroupSwitchCoordinator,
    connectedAccountRequestAuthRegistry,
    requireConnectedAccountRequestAuthHttpPort,
  } = dependencies;
  let context: RequesterSessionRuntimeContext | null = null;
  const releaseUnadoptedContext = async () => {
    await releaseSessionAccountContext?.(context);
  };
  let committedBirth: Pick<CommittedDaemonLaunchSession, 'sessionId' | 'created' | 'starting'> | undefined;
  let releaseUnlaunchedBirth: (() => Promise<void>) | undefined;
  let attachFile: Awaited<ReturnType<typeof createSessionAttachFile>> | undefined;
  let sessionCreation: Readonly<{ sessionId: string; attachFilePath: string }> | undefined;
  let pendingBirth: PreparedForegroundAgentRuntimeAdmission['pendingBirth'];
  let releasePreparation: (() => void | Promise<void>) | undefined;
  let runnerClaimStarted = false;
  let cleanupPromise: Promise<void> | undefined;
  const cleanup = (outcome?: Readonly<{ processExited: true }>) => cleanupPromise ??= (async () => {
    const birth = committedBirth;
    const cleanupResults = await Promise.allSettled([
      Promise.resolve().then(() => attachFile?.cleanup()),
      Promise.resolve().then(() => releasePreparation?.()),
      runnerClaimStarted && outcome?.processExited && birth ? birth.starting?.settle(birth.sessionId) : undefined,
      !runnerClaimStarted && birth?.created
        ? withSessionAccountHome(context, async () => {
          try {
            await birth.starting?.settle(birth.sessionId);
            await releaseUnlaunchedBirth?.();
          } finally {
            await archiveSessionOnceInactive({
              token: context?.bootstrap.credentials.token ?? params.credentials.token,
              sessionId: birth.sessionId,
            });
          }
        })
        : undefined,
    ]);
    await releaseUnadoptedContext();
    for (const result of cleanupResults) {
      if (result.status === 'rejected') {
        logger.warn('[DAEMON RUN] Foreground admission cleanup incomplete', { error: serializeAxiosErrorForLog(result.reason) });
      }
    }
  })().catch(error => {
    logger.warn('[DAEMON RUN] Foreground Account admission cleanup incomplete', { error: serializeAxiosErrorForLog(error) });
  });
  try {
    const accountSessionId =
      request.existingSessionId ?? request.sessionId;
    const capturedRequesterSession: { snapshot?: AuthorizedRequesterSessionSnapshot } = {};
    if (!resolveSessionAccountContext && (!params.invocation || request.existingSessionId || request.vendorResumeId
      || !request.sessionBirth || params.credentials.requesterSessionCredentialScope)) {
      throw new Error('Requester custody requires the service');
    }
    if (resolveSessionAccountContext) context = await resolveSessionAccountContext(accountSessionId, undefined, signal, undefined,
      request.existingSessionId ? snapshot => { capturedRequesterSession.snapshot = snapshot; } : undefined);
    const requester = context;
    let capturedOrdinarySession: Awaited<ReturnType<typeof fetchForegroundSessionById>> = null;
    const matchesForegroundAccountSettings = () => {
      const snapshot = getActiveAccountSettingsSnapshot();
      return (!snapshot || snapshot.scopeKey === resolveForegroundAccountSettingsScopeKey(params.credentials))
        && (!request.accountSettingsScopeKey || snapshot?.scopeKey === request.accountSettingsScopeKey);
    };
    const birthRequest = request.sessionBirth;
    // Configured ACP admission reads its definition from Home and commits the
    // Session there before the Agent opens, even while the daemon socket connects.
    const mayPrepareOfflineBirth = !isCustomAcpAgentContributionIdentityV1(request.agentTarget?.identity)
      && !requester && !request.existingSessionId && !request.vendorResumeId && !request.nativeFork
      && Boolean(birthRequest?.sessionCreationTag) && birthRequest?.requireCommittedBirth !== true
      && birthRequest?.sessionCreationCorrespondence === undefined && birthRequest?.initialAccess === undefined
      && birthRequest?.primaryTeamId == null && birthRequest?.teamCredentialBindings === undefined
      && hasStoredSessionCredentialProvenance(params.credentials)
      && readRestrictedMachineCredentialScope(params.credentials.token) === undefined;
    const isForegroundLocalAccountCurrent = async () => {
      const storedSignIn = await readStoredCredentialsForServerId(params.serverId);
      return !signal.aborted && sameStoredCredentials(params.credentials, storedSignIn) && matchesForegroundAccountSettings();
    };
    let acceptedOfflineAccountMode = mayPrepareOfflineBirth ? readLastAcceptedAccountEncryptionMode({
      token: params.credentials.token, serverBaseUrl: params.serverBaseUrl, accountId: params.externalActionAccountId,
    }) : null;
    if (mayPrepareOfflineBirth && (params.invocation || acceptedOfflineAccountMode === null)) {
      if (!(await isForegroundLocalAccountCurrent())) {
        return { ok: false as const, error: createForegroundProviderError(
          'provider_authorization_changed', { machineId: request.machineId },
        ) };
      }
      try {
        const witness = await readAccountEncryptionCurrentnessForRead({
          token: params.credentials.token, credentials: params.credentials, serverBaseUrl: params.serverBaseUrl,
          signal, rejectWithdrawn: true,
        });
        acceptedOfflineAccountMode = witness.mode;
      } catch (error) {
        signal.throwIfAborted();
        const { kind } = classifyServerEndpointError(error);
        if ((kind !== 'network' && kind !== 'timeout') || !(await isForegroundLocalAccountCurrent())) throw error;
        if (acceptedOfflineAccountMode === null) return { ok: false as const, error: { kind: 'launch_error' as const, code: 'account_encryption_mode_unavailable',
          message: 'Connect to your Home once before starting a Session offline.' } };
      }
    }
    const isForegroundAccountCurrent = async (
      canonicalSessionId?: string,
    ): Promise<boolean> => {
      try {
        if (requester)
          return (
            Boolean(requester.readAccountSettingsSnapshot()) &&
            requester.bootstrap.getBoundSessionId() ===
              accountSessionId &&
            requester.bootstrap.attribution.serverId ===
              params.serverId &&
            requester.bootstrap.attribution.machineId ===
              params.machineId &&
            (await requester.isCurrent(signal))
          );
        if (acceptedOfflineAccountMode !== null) {
          return await isForegroundLocalAccountCurrent();
        }
        return await runWithServerHttpBaseUrl(
          params.serverBaseUrl,
          async () => {
            const profile = await fetchAccountProfile({
              token: params.credentials.token,
              projection: 'self',
              signal,
            });
            if (
              params.externalActionAccountId &&
              profile.id !== params.externalActionAccountId
            )
              return false;
            if (!matchesForegroundAccountSettings()) return false;
            const publishedSessionId = canonicalSessionId ?? request.existingSessionId;
            if (!publishedSessionId || (committedBirth?.created && publishedSessionId === committedBirth.sessionId)) return true;
            const session = await fetchForegroundSessionById({ reason: 'session-control',
              token: params.credentials.token,
              serverUrl: params.serverBaseUrl,
              sessionId: publishedSessionId,
              signal,
            });
            if (session?.id === publishedSessionId && readForegroundSessionAccessRole(session) === 'owner') {
              capturedOrdinarySession = session;
            }
            return (
              session?.id === publishedSessionId &&
              readForegroundSessionAccessRole(session) === 'owner'
            );
          },
        );
      } catch {
        return false;
      }
    };
    // Preparation owns entry admission for a fresh local Account launch. Existing
    // Sessions still capture their owner metadata here for the requester's context.
    if ((requester || request.existingSessionId || request.vendorResumeId) && !(await isForegroundAccountCurrent())) {
      await releaseUnadoptedContext();
      return {
        ok: false as const,
        error: createForegroundProviderError(
          'provider_authorization_changed',
          { machineId: request.machineId },
        ),
      };
    }
    const resolveAccountSource = async (signal: AbortSignal): Promise<SessionAgentIsolationAccountSource | undefined> => {
      const accountLifetime = getActiveAccountSettingsSnapshotLifetimeToken();
      const host = await captureFreshAgentIsolationAccountSource?.(signal);
      if (host && !request.existingSessionId) return host;
      if (host && request.existingSessionId && capturedOrdinarySession) {
        const custody = await readOrdinaryRequesterSessionAccountCustodyForHost({
          happyHomeDir: configuration.happyHomeDir, serverId: params.requesterSessionCustodyServerId ?? params.serverId,
          serverHttpBaseUrl: params.serverBaseUrl, sessionId: request.existingSessionId, machineId: params.machineId,
          hostHomeServerIdentityId: host.origin.serverIdentityId, sessionCustodianAccountId: params.externalActionAccountId,
          credentials: params.credentials, signal,
          isCurrent: () => {
            const snapshot = getActiveAccountSettingsSnapshot();
            return !signal.aborted && !dependencies.controlRuntimeResourcesDisposed && !isRuntimePublicationQuiescing()
              && accountLifetime === getActiveAccountSettingsSnapshotLifetimeToken()
              && (!snapshot || snapshot.scopeKey === resolveForegroundAccountSettingsScopeKey(params.credentials))
              && (!request.accountSettingsScopeKey || snapshot?.scopeKey === request.accountSettingsScopeKey);
          },
          captured: { session: capturedOrdinarySession, homeServerIdentityId: host.origin.serverIdentityId,
            hostAccountAgent: host.hostAccountAgent },
        });
        if (custody) return { kind: 'ordinarySession', custody, origin: host.origin };
      }
      return undefined;
    };
    const activateSessionPurposeBindings = requester
      ? requester.activateSessionPurposeBindings
      : params.activateSessionPurposeBindings;
    const activatePurposeBindings = requester
      ? requester.activatePurposeBindings
      : params.activatePurposeBindings;
    const resolvePurposeSnapshot = requester
      ? requester.resolveCurrentSessionPurposeBindingSnapshot
      : params.resolveCurrentSessionPurposeBindingSnapshot;
    const requesterHomeActions = requester
      ? createAccountServerActionDeps({
          token: requester.bootstrap.credentials.token,
          serverId: requester.bootstrap.attribution.serverId,
          serverHttpBaseUrl: requester.bootstrap.serverHttpBaseUrl,
        }).homeDomainAction
      : undefined;
    const acceptedCurrentness = acceptedOfflineAccountMode === null ? null : readLastAcceptedAccountEncryptionCurrentness({
      token: params.credentials.token, serverBaseUrl: params.serverBaseUrl, accountId: params.externalActionAccountId,
    });
    // A cold daemon joins its existing feature read. A ready retained snapshot stays usable during an outage.
    const featureRead = acceptedCurrentness ? params.resolveServerFeaturesSnapshot?.() : undefined;
    const acceptedHomeFeatures = featureRead ? await waitForObservation(Promise.resolve(featureRead), signal) : undefined;
    signal.throwIfAborted();
    const firstBirthNeedsHome = () => ({ ok: false as const, error: {
      kind: 'launch_error' as const, code: 'account_encryption_mode_unavailable',
      message: 'Connect to your Home once before starting a Session offline.',
    } });
    if (acceptedHomeFeatures?.status === 'error'
      && (acceptedHomeFeatures.reason === 'network' || acceptedHomeFeatures.reason === 'timeout')) {
      return firstBirthNeedsHome();
    }
    const acceptedBirth = acceptedHomeFeatures?.status === 'ready' && acceptedCurrentness
      && acceptedOfflineAccountMode !== null && acceptedCurrentness.mode === acceptedOfflineAccountMode
      ? { acceptedOfflineAccountMode, serverFeaturesSnapshot: acceptedHomeFeatures, accountEncryptionCurrentness: acceptedCurrentness }
      : null;
    const sessionBirth = request.sessionBirth;
    const commitSessionBirth = sessionBirth ? async (facts: ForegroundSessionBirthFacts) => {
      const { agentModeId, agentModeUpdatedAt, ...birthOptions } = sessionBirth;
      const directory = request.directory;
      const modelSelection = facts.modelSelection ?? undefined;
      const startRecipe = facts.startRecipe;
      const sessionCreationCorrespondence = startRecipe ? bindRawSpawnStartCorrespondence({
        sessionCreationTag: birthOptions.sessionCreationTag,
        execution: { machineId: params.machineId, directory: { kind: 'path', path: directory } },
        recipe: startRecipe,
      }) : birthOptions.sessionCreationCorrespondence;
      const admittedRecipe = sessionCreationCorrespondence?.recipe;
      const bindingOwner = params.prepareNativeTeamCredentialBinding;
      const birthSignal = AbortSignal.any([signal, daemonWorkSignal]);
      const accountSettings = requester?.readAccountSettingsSnapshot() ?? getActiveAccountSettingsSnapshot();
      const committed = await withSessionAccountHome(requester, () => commitDaemonLaunchSession({
        api: requester?.api ?? params.api,
        credentials: requester?.bootstrap.credentials ?? params.credentials,
        directory,
        agentId: request.agentId,
        agentIsolation: params.agentIsolation, // Whether a guest's Direct Session could be read here.
        signal: birthSignal,
        initialTriggerDrafts: facts.initialTriggerDrafts,
        ...(accountSettings && accountSettings.source !== 'none' ? { accountSettings: accountSettings.settings } : {}),
        ...(acceptedBirth && facts.projectPlacement && !admittedRecipe?.managedCreation && !admittedRecipe?.inPlaceWorkspace
          ? { preparePendingBirth: options => params.api.preparePendingSessionCreation(options, acceptedBirth) }
          : {}),
        onCommitted: birth => { committedBirth = birth; },
        startingMachineId: requester && !requester.bootstrap.allowNativeAccountCredentials ? null : params.machineId,
        agentModeId,
        agentModeUpdatedAt,
        options: {
          ...birthOptions,
          ...(requester ? { requesterSessionBootstrap: requester.bootstrap } : {}),
          directory,
          machineId: params.machineId,
          backendTarget: request.backendTarget,
          agentTarget: request.agentTarget,
          runtimeDescriptorV1: request.runtimeDescriptorV1,
          permissionMode: facts.permissionMode ?? request.permissionMode,
          permissionModeUpdatedAt: facts.permissionModeUpdatedAt ?? request.permissionModeUpdatedAt,
          profileId: request.profileId,
          startProvenance: facts.startProvenance,
          agentAccountSettings: facts.agentAccountSettings,
          modelSelection,
          approvalProfileId: admittedRecipe?.approvalProfileId,
          initialSessionRolesV1: facts.initialSessionRolesV1,
            ...(facts.sessionMessageCollect === undefined ? {} : { sessionMessageCollect: facts.sessionMessageCollect }),
          workspaceWrites: facts.workspaceWrites,
          initialWorkCapacityLimit: facts.initialWorkCapacityLimit,
          connectedServices: admittedRecipe ? admittedRecipe.connectedServices : request.connectedServices,
          transcriptStorage: admittedRecipe?.transcriptStorage ?? undefined,
          capabilitySelection: admittedRecipe?.capabilitySelection ?? undefined,
          ...(sessionCreationCorrespondence ? { sessionCreationCorrespondence,
            sessionCreationTag: sessionCreationCorrespondence.sessionCreationTag } : {}),
          teamCredentialBindings: mergeSessionTeamCredentialBindingIntents({
            explicit: birthOptions.teamCredentialBindings,
            admitted: facts.teamCredentialBindings,
          }),
        },
        ...(bindingOwner && modelSelection ? { prepareNativeTeamCredentialBinding: binding => bindingOwner({
          ...binding, agentTargetKey: modelSelection.ref.agentTargetKey, modelId: modelSelection.ref.modelId, signal: birthSignal,
        }) } : {}),
      })).catch((error: unknown) => {
        birthSignal.throwIfAborted();
        if (mayPrepareOfflineBirth && isRetryableAccountEncryptionCurrentnessError(error)) return null;
        throw error;
      });
      if (committed === null) return firstBirthNeedsHome();
      if (!committed.ok) {
        const { errorCode, errorMessage, errorDetail } = committed.result;
        const code = errorDetail && 'code' in errorDetail && typeof errorDetail.code === 'string'
          ? errorDetail.code : errorCode;
        return { ok: false as const, error: errorDetail?.kind === 'launch_error'
          ? errorDetail : { kind: 'launch_error' as const, code, message: errorMessage } };
      }
      releaseUnlaunchedBirth = committed.session.releaseNativeBindingOnLaunchFailure;
      attachFile = await createSessionAttachFile({ happySessionId: committed.session.sessionId, payload: committed.session.attachPayload });
      const attach = { sessionId: committed.session.sessionId, attachFilePath: attachFile.filePath };
      sessionCreation = attach;
      const preparedBirth = committed.session.pendingBirth;
      if (preparedBirth) {
        const accountSource = requester ? undefined : await captureFreshAgentIsolationAccountSource?.(birthSignal);
        const codingProfileId = admittedRecipe ? null : request.profileId ?? null;
        const observedAccount = getActiveAccountSettingsSnapshot();
        const codingSources = !requester && observedAccount?.source === 'network' && matchesForegroundAccountSettings()
          ? readAccountPromptStackSources(observedAccount, { surface: 'coding', profileId: codingProfileId })
          : undefined;
        let unresolvedConnection: number | null | undefined;
        pendingBirth = {
          sessionCreationTag: preparedBirth.sessionCreationTag,
          projectPlacement: facts.projectPlacement,
          accountSource,
          ...(codingSources?.status === 'ready' ? { codingSources: {
            profileId: codingProfileId,
            accountEntries: [...codingSources.accountEntries], profileEntries: [...codingSources.profileEntries],
          } } : {}),
          commit: async (requestSignal, waitForHome): Promise<BirthResult> => {
            const signal = AbortSignal.any([birthSignal, requestSignal]);
            const machine = params.getApiMachineForSessions?.();
            const refuse = (code: string, message: string): BirthResult => ({
              kind: 'refused', error: { kind: 'launch_error', code, message },
            });
            if (!machine && !params.invocation) return refuse('target_unavailable', 'The computer no longer has a Home connection.');
            while (true) {
              signal.throwIfAborted();
              // A typed admission just read its Machine from Home. Submit the same
              // prepared birth directly. Only an unresolved send needs a reconnect.
              const connection = params.invocation
                ? unresolvedConnection === undefined ? undefined
                  : await params.invocation.waitForHomeConnection(signal, waitForHome, unresolvedConnection)
                : await awaitForegroundHomeConnection(machine!, signal, waitForHome, unresolvedConnection);
              if (connection?.kind === 'refused') return refuse('provider_authorization_changed', 'The Home connection was closed or the sign-in was refused.');
              if (connection && connection.kind !== 'online') return { kind: 'waiting_for_home' };
              signal.throwIfAborted();
              try {
                const receipt = await preparedBirth.submit(signal);
                signal.throwIfAborted();
                if (receipt) return { kind: 'committed', sessionCreation: attach };
              } catch (error) {
                signal.throwIfAborted();
                if (!(error instanceof Error && 'code' in error && error.code === 'outcome_unknown')) {
                  const status = readHttpStatus(error);
                  const code = readHomeRefusalCode(error)
                    ?? (error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'target_unavailable');
                  return refuse(code, status === 401
                    ? 'The Home no longer accepts this sign-in.'
                    : `The Home refused this Session (${code}).`);
                }
              }
              unresolvedConnection = connection?.connectedAt ?? null;
              if (!waitForHome) return { kind: 'waiting_for_home' };
            }
          },
        };
      }
      return { ok: true as const, sessionId: committed.session.sessionId };
    } : undefined;
    const prepared = await withSessionAccountHome(requester, () =>
      prepareForegroundAgentRuntimeAdmission(request, {
        commitSessionBirth,
        ...(acceptedBirth ? { requireBirthProjectPlacement: true } : {}),
        readMachineMetadataSnapshot: params.invocation?.readMachineMetadataSnapshot ?? (() => params.getApiMachineForSessions?.()?.getMachineMetadataSnapshot() ?? { status: 'unavailable' }),
        agentIsolation: params.agentIsolation,
        prepareAgentIsolationMember: prepareSessionAgentIsolationMember(requester,
          AbortSignal.any([signal, daemonWorkSignal]), resolveAccountSource),
        signal: AbortSignal.any([signal, daemonWorkSignal]),
        isSessionAccountCurrent: isForegroundAccountCurrent,
        readExistingSessionMetadata: () => {
          if (requester) {
            const snapshot = capturedRequesterSession.snapshot;
            return snapshot && snapshot.session.id === request.existingSessionId ? tryReadSessionMetadataRecord({
              rawSession: snapshot.session, credentials: requester.bootstrap.credentials,
              accountEncryptionMode: snapshot.accountEncryptionMode,
            }) : null;
          }
          if (!capturedOrdinarySession || capturedOrdinarySession.id !== request.existingSessionId) return null;
          const observed = peekObservedAccountEncryptionCurrentness({
            token: params.credentials.token, serverBaseUrl: params.serverBaseUrl,
          });
          return observed ? tryReadSessionMetadataRecord({
            rawSession: capturedOrdinarySession, credentials: params.credentials, accountEncryptionMode: observed.mode,
          }) : null;
        },
        daemonAccountId: dependencies.externalActionAccountId,
        connectedAccountRequestAuth: connectedAccountRequestAuthService,
        observeConnectedAccountSourceModels: params.observeConnectedAccountSourceModels,
        resolveManagedPurposeBindingIntentSelection: requester
          ? requester.resolveManagedPurposeBindingIntentSelection : params.resolveManagedPurposeBindingIntentSelection,
        resolveManagedPurposeBindingIntent: requester
          ? requester.resolveManagedPurposeBindingIntent : params.resolveManagedPurposeBindingIntent,
        managedProviderAccountAuthority: managedProviderAccountAuthorityFor?.(requester),
        readModelProjection: requester ? createRequesterLaunchModelProjectionReader!(requester, () => isForegroundAccountCurrent())
          : createAccountScopedProviderModelProjectionReader({
              serverUrl: params.serverBaseUrl,
              readCredentials: async () => params.credentials,
              readAccountSettingsSnapshot: async () => getActiveAccountSettingsSnapshot(),
              isCurrent: isForegroundAccountCurrent,
            }),
        ...(requester
          ? {
              requesterSessionBootstrap: requester.bootstrap,
              requesterSessionRuntimeContext: requester,
              connectedAccountsOwner: requester.connectedAccountsOwner,
              subscribeAccountSettingsSnapshot:
                requester.subscribeAccountSettingsSnapshot,
            }
          : {}),
        ...(activateSessionPurposeBindings
          ? {
              activateSessionPurposeBindings:
                activateSessionPurposeBindings,
            }
          : {}),
        ...(activatePurposeBindings ? { activatePurposeBindings } : {}),
        ...(resolvePurposeSnapshot
          ? {
              resolveExternalAgentSessionPurposeBindingSnapshot: async ({
                authorizedPurposes,
                signal,
              }) =>
                await resolvePurposeSnapshot({
                  authorizedPurposes,
                  signal,
                }),
            }
          : {}),
        ...(requester && requesterHomeActions
          ? {
              resolveSessionTeamCredentialBindingIntents: async ({
                teamResourceSelections,
                signal,
              }) => {
                if (!(await isForegroundAccountCurrent()))
                  throw new Error('requester_session_not_current');
                return await resolveForegroundTeamCredentialBindingIntents(
                  {
                    teamResourceSelections,
                    signal,
                    resolveTeamCredentialResourceCatalog:
                      createForegroundTeamResourceCatalogResolver({
                        homeDomainAction: requesterHomeActions,
                        serverId:
                          requester.bootstrap.attribution.serverId,
                        accountId:
                          requester.bootstrap.attribution.accountId,
                      }),
                  },
                );
              },
            }
          : !requester &&
              params.resolveSessionTeamCredentialBindingIntents
            ? {
                resolveSessionTeamCredentialBindingIntents:
                  params.resolveSessionTeamCredentialBindingIntents,
              }
            : {}),
        resolveConnectedServiceAuthForSpawn: async (input) => {
          const entry = params.invocation ? params.invocation.catalogEntry : findCatalogEntry(input.agentId);
          if (
            !entry ||
            readDeclaredCatalogConnectedServiceIds(entry).length === 0
          ) {
            return null;
          }
          if (!(await isForegroundAccountCurrent()))
            throw new Error('requester_session_not_current');
          const accountSettings =
            (requester
              ? requester.readAccountSettingsSnapshot()
              : getActiveAccountSettingsSnapshot()
            )?.settings ?? null;
          const resumeReachabilityRequired =
            Boolean(input.vendorResumeId) &&
            resolveConnectedServicesProviderStateSharingPolicyV1(
              (
                accountSettings as Readonly<
                  Record<string, unknown>
                > | null
              )?.connectedServicesProviderStateSharingSettingsV1,
              input.agentId,
            ).stateMode === 'shared';
          return await withSessionAccountHome(requester, () =>
            resolveConnectedServiceAuthForLaunch({
              ...input,
              agentId: input.agentId,
              activeServerDir:
                requester?.activeServerDir ??
                configuration.activeServerDir,
              baseDir:
                requester?.connectedServicesMaterializationBaseDir ??
                params.connectedServicesMaterializationBaseDir,
              credentials:
                requester?.bootstrap.credentials ?? params.credentials,
              ownMachine: requester?.bootstrap.allowNativeAccountCredentials,
              api: requester?.api ?? params.api,
              accountUsageStore:
                requester?.providerAccountUsageStore ??
                providerAccountUsageStore,
              nowMs: () => Date.now(),
              predictiveSwitchGuard: requester
                ? (requester.predictiveSwitchGuard ?? null)
                : (dependencies.connectedServicePredictiveSwitchGuard ?? null),
              accountSettings,
              processEnv: params.processEnv ?? process.env,
              credentialRefreshService: requester
                ? requester.connectedServiceRefreshCoordinator
                : params.getConnectedServiceRefreshCoordinator(),
              ...(requester
                ? {
                    allowNativeAccountState: false,
                    connectedAccountsOwner:
                      requester.connectedAccountsOwner,
                    qualifiedConnectedAccountApi:
                      requester.qualifiedConnectedAccountApi,
                    accountPluginSettingsSource: createRequesterPluginSettingsSource({
                      bootstrap: requester.bootstrap, signal: input.signal,
                      isCurrent: isForegroundAccountCurrent,
                    }),
                    isAccountRuntimeCurrent: isForegroundAccountCurrent,
                  }
                : {}),
              resumeReachabilityRequired,
              resumeReachabilityContext: 'session_open',
            }, selection => createSessionQualifiedAuthGroupSwitchCoordinator?.({
              ...selection,
              sessionId: input.sessionId ?? null,
              accountContext: requester,
              assertCurrent: async signal => {
                signal?.throwIfAborted();
                if (!await isForegroundAccountCurrent()) throw new Error('requester_session_not_current');
                signal?.throwIfAborted();
              },
            }) ?? Promise.resolve(null)),
          );
        },
        resolveDaemonSpawnHooks: async (agentId) => {
          const entry = params.invocation ? params.invocation.catalogEntry : findCatalogEntry(agentId);
          const getDaemonSpawnHooks = entry?.getDaemonSpawnHooks;
          return getDaemonSpawnHooks ? await getDaemonSpawnHooks() : null;
        },
        connectedAccountRequestAuthRegistry,
        resolveConnectedAccountRequestAuthHttpPort:
          requireConnectedAccountRequestAuthHttpPort,
        connectedServicesMaterializationBaseDir:
          requester?.connectedServicesMaterializationBaseDir ??
          params.connectedServicesMaterializationBaseDir,
      }),
    );
    if (!prepared.ok) {
      await cleanup();
      return prepared;
    }
    releasePreparation = prepared.prepared.cleanup;
    if (commitSessionBirth && !sessionCreation) {
      const birth = await commitSessionBirth(prepared.prepared);
      if (!birth.ok) {
        await cleanup();
        return birth;
      }
    }
    return {
      ok: true as const,
      prepared: {
        ...prepared.prepared,
        ...(pendingBirth && sessionCreation ? { sessionCreation, pendingBirth }
          : { ...(sessionCreation ? { sessionCreation } : {}) }),
        claim: async (claim: Parameters<typeof prepared.prepared.claim>[0]) => {
          try {
            const result = await prepared.prepared.claim(claim);
            runnerClaimStarted = result.ok;
            return result;
          } finally {
            if (runnerClaimStarted) committedBirth?.starting?.releasePreparation();
          }
        },
        cleanup,
      },
    };
  } catch (error) {
    await cleanup();
    if (error instanceof SessionTeamCredentialLaunchUnavailableError) {
      return { ok: false as const, error: {
        kind: 'launch_error' as const, code: error.code, message: error.message, failureCause: error.failureCause,
      } };
    }
    logger.debug(
      '[DAEMON RUN] Foreground Session Account admission unavailable',
      { error: serializeAxiosErrorForLog(error) },
    );
    return {
      ok: false as const,
      error: createForegroundProviderError(
        'provider_authorization_changed',
        { machineId: request.machineId },
      ),
    };
  }
}

export async function awaitForegroundHomeConnection(
  machine: Pick<ApiMachineClient, 'onConnectionStateChange'>,
  signal: AbortSignal,
  waitForHome?: boolean,
  unresolvedConnection?: number | null,
) {
  signal.throwIfAborted();
  let unsubscribe: (() => void) | undefined;
  let onAbort: (() => void) | undefined;
  const connection = await new Promise<
    { kind: 'online'; connectedAt: number | null } | { kind: 'waiting' | 'refused' }
  >((resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    unsubscribe = machine.onConnectionStateChange(state => {
      if (state.phase === 'auth_failed' || state.phase === 'shutting_down') resolve({ kind: 'refused' });
      else if (state.phase === 'online' && state.lastConnectedAt !== unresolvedConnection) {
        resolve({ kind: 'online', connectedAt: state.lastConnectedAt });
      } else if (!waitForHome && (state.phase === 'offline' || state.phase === 'online'
        || (state.phase === 'connecting' && state.reason !== 'initial_connect'))) {
        resolve({ kind: 'waiting' });
      }
    });
  }).finally(() => {
    unsubscribe?.();
    if (onAbort) signal.removeEventListener('abort', onAbort);
  });
  return connection;
}

type InvocationStart = Readonly<{
  credentials: ForegroundPreparationParams['credentials'];
  machineId: string;
  processEnv: NodeJS.ProcessEnv;
  service: ReturnType<typeof import('../ensureDaemon').startSessionService>;
  signal: AbortSignal;
}>;

/** Read the signed-in person's own Home. Any launch requiring service custody
 * stays there, before an attempt is admitted or a birth is prepared. */
export async function readForegroundInvocation(input: InvocationStart) {
  const { credentials, machineId, signal } = input;
  const { activeServerId: serverId, happyHomeDir } = configuration;
  const [{ resolveServerHttpBaseUrl }, { readAccountIdFromToken }, { readPublishedMachineRow },
    { readServerFeaturesSnapshotForRead }, { ApiClient }, { getOrganizationPolicyPlugins }] = await Promise.all([
    import('@/api/client/serverHttpBaseUrl'), import('@/cloud/decodeJwtPayload'),
    import('@/api/machine/readPublishedMachineRow'), import('@/features/serverFeaturesSnapshotStore'),
    import('@/api/api'), import('@happier-dev/protocol/organizationPolicy/organizationPolicyV1'),
  ]);
  const serverBaseUrl = resolveServerHttpBaseUrl();
  const accountId = readAccountIdFromToken(credentials.token);
  if (!accountId || !hasStoredSessionCredentialProvenance(credentials)
    || credentials.requesterSessionCredentialScope || readRestrictedMachineCredentialScope(credentials.token)) return null;
  const required = getOrganizationPolicyPlugins(configuration.organizationPolicy)?.required ?? [];
  const [profile, row, api, features, missing] = await Promise.all([
    fetchAccountProfile({ token: credentials.token, projection: 'self', signal }),
    readPublishedMachineRow(machineId, credentials, { signal }),
    ApiClient.create(credentials),
    readServerFeaturesSnapshotForRead({ serverUrl: serverBaseUrl, token: credentials.token, signal }),
    required.length ? import('@/plugins/daemon/requiredPlugins').then(m =>
      m.readMissingRequiredPluginIds(required, happyHomeDir)).catch(() => null) : [],
  ]).catch(error => {
    signal.throwIfAborted();
    const { kind } = classifyServerEndpointError(error);
    if (kind === 'network' || kind === 'timeout') return [null, null, null, undefined, null] as const;
    throw error;
  });
  signal.throwIfAborted();
  if (profile && profile.id !== accountId) throw createForegroundProviderError('provider_authorization_changed', { machineId });
  if (!api || !row || row.id !== machineId || !missing || missing.length) return null;
  const opened = await api.openCurrentAccountMachinePublication(row, signal);
  const metadata = opened.metadata;
  if (!metadata) return null;
  api.setLocalMachineId(machineId);
  return { ...input, api, features, accountId, serverBaseUrl, serverId, happyHomeDir,
    metadata, metadataVersion: opened.metadataVersion };
}

export async function createForegroundInvocation(
  facts: NonNullable<Awaited<ReturnType<typeof readForegroundInvocation>>>,
  request: import('./foregroundAdmissionContract').ForegroundAgentRuntimeAdmissionRequestV1,
) {
  const { credentials, api, machineId, signal, features, accountId, happyHomeDir, serverBaseUrl, serverId } = facts;
  const [{ pluginReloadController: reloadController }, { authoritativeSecretSources: secretSources },
    { createAgentStartConnectedAccountPurposes, createAgentStartPluginRegistryInputs }, persistence,
    { createQualifiedConnectedAccountEstablishedRuntimeOwner }, { resolveQualifiedConnectedAccountAtomicV4Negotiation },
    { createDaemonPluginDevelopmentRootsOwner }, { resolveExecutablePluginRuntimeRegistry },
    { createSessionAgentIsolationMemberPreparation }, { createProviderAccountUsageStore },
    { createForegroundAgentRuntimeAdmissionOwner }, { resolveConnectedServicesMaterializationBaseDir },
    { foregroundLaunchNeedsRequestAuthService },
    { readMachineResourcesPolicyV1SnapshotFromMetadata }] = await Promise.all([
    import('@/plugins/runtime/reload/singleton'), import('@/plugins/runtime/reload/authoritativeSecretSources'),
    import('./foregroundPlugins'), import('../connectedServices/qualifiedConnectedAccountDaemonPersistence'),
    import('../connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner'),
    import('@/api/client/qualifiedConnectedAccountApi'), import('@/plugins/daemon/developmentRoots'),
    import('@/plugins/runtime/resolveExecutablePluginRuntimeRegistry'), import('../agentIsolation/sessionPreparation'),
    import('../connectedServices/accountUsage/store'), import('./foregroundAdmission'),
    import('../connectedServices/materialize/resolveConnectedServicesMaterializationBaseDir'),
    import('../connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn'),
    import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1'),
  ]);
  signal.throwIfAborted();
  const storage = persistence.createQualifiedConnectedAccountDaemonPersistence({
    credentials, getAccountEncryptionMode: options => api.getAccountEncryptionMode(options),
    secrets: persistence.createActiveAccountSettingsConnectedAccountSecrets({
      expectedScopeKey: resolveForegroundAccountSettingsScopeKey(credentials), secretSources,
    }),
  });
  const establishedRuntimeOwner = createQualifiedConnectedAccountEstablishedRuntimeOwner({
    reloadController, credentials, configuration: storage.configuration,
    getAccountEncryptionMode: (signal, options) => api.getAccountEncryptionMode({ ...options, signal }),
  });
  const purposes = createAgentStartConnectedAccountPurposes({
    credentials, credentialOwnerAccountId: accountId, readWorkerMachineId: () => machineId,
    reloadController, establishedRuntimeOwner,
    resolveQualifiedConnectedAccountV4Support: () => resolveQualifiedConnectedAccountAtomicV4Negotiation(features),
    resolveConnectedAccountEndpoints: ({ account, signal }) => establishedRuntimeOwner.readConfiguredEndpoints({ account, signal }),
  });
  const development = createDaemonPluginDevelopmentRootsOwner({
    happyHomeDir,
    async submitObservation() { throw new Error('Development changes require the background service.'); },
  });
  const registryInputs = createAgentStartPluginRegistryInputs({
    happyHomeDir, credentials, secretSources, reloadController, connectedAccountPurposes: purposes,
    readRegistrySourceHome: () => serverBaseUrl, resolveServerFeaturesSnapshot: () => features,
    accountStorageDependencies: { readCredentials: async () => credentials, resolveBaseUrl: () => serverBaseUrl },
    awaitAccountSettingsReadiness: async () => {
      if (getActiveAccountSettingsSnapshot()?.scopeKey !== resolveForegroundAccountSettingsScopeKey(credentials)) {
        throw createForegroundProviderError('provider_authorization_changed', { machineId });
      }
    },
  });
  const lease = await reloadController.acquireRuntimeRegistry({
    resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({
      ...registryInputs, generation: reloadController.getState().generation + 1,
      activationMode: 'foreground',
      resolveDevelopmentSourceAuthority: development.resolveDevelopmentSourceAuthority,
      resolveCurrentMachineId: () => machineId, signal,
    }),
  });
  let handedOver = false;
  try {
    const { registry } = lease;
    const catalogEntry = registry.acquireAgentCatalogEntry
      ? await registry.acquireAgentCatalogEntry(request.agentId) : registry.contributes.catalogEntriesById[request.agentId];
    if (!catalogEntry) return null;
    const identity = registry.contributes.agentDefinitionsById.get(request.agentId)?.identity;
    if (isCustomAcpAgentContributionIdentityV1(identity)
      && (request.agentTarget?.definitionId !== undefined || typeof request.runtimeDescriptorV1?.agent?.definitionId === 'string')) {
      return null;
    }
    if (foregroundLaunchNeedsRequestAuthService({
      agentId: request.agentId,
      contributions: registry.contributes,
      catalogEntry,
      bindings: request.connectedServices,
      modelSelection: request.selection,
      hasPreviousBinding: Boolean(request.previousBinding),
      hasPreset: request.profileId !== undefined,
    })) return null;
    const target = facts.service.ready.then(async () => {
      signal.throwIfAborted();
      const state = await (await import('../controlHttp')).resolveDaemonControlState();
      if (!state) throw new Error('The Happier background service did not start.');
      return state;
    });
    void target.catch(() => undefined);
    let acknowledgement: Promise<void> | undefined;
    let publication: Promise<void> | undefined;
    let joined: import('./sessionBridgeAuthorization').AgentRuntimeDaemonServiceAuthorityExpectedInput | undefined;
    const reportSessionToDaemonIfRunning: typeof import('@/agent/runtime/startupSideEffects').reportSessionToDaemonIfRunning =
      options => acknowledgement ??= target.then(async () => {
        signal.throwIfAborted();
        const startup = await import('@/agent/runtime/startupSideEffects');
        await startup.reportSessionToDaemonIfRunning({ ...options, requireDaemonAck: true });
      });
    const usage = createProviderAccountUsageStore();
    // A Project needs the service's setup and execution ports. For an admitted
    // unassociated folder the Session already holds the exact executable registry.
    let localLease: typeof lease | undefined;
    type AgentInvocation = Parameters<typeof registry.createAgentInvocationServices>[0];
    let agentAccountSettings: PreparedForegroundAgentRuntimeAdmission['agentAccountSettings'];
    let claimed: Pick<AgentInvocation, 'agentCliLaunch' | 'exactPurposeBindingSubjectId' | 'prepareAgentNativeLaunch'> | undefined;
    const createAgentInvocationServices: typeof registry.createAgentInvocationServices = async input => {
      const retained = claimed;
      if (!input.session || !retained) return await registry.createAgentInvocationServices(input);
      const services = await registry.createAgentInvocationServices({ ...input, ...retained });
      return identity ? { ...services, settings: withAdmittedAgentSettings(services.settings, identity, agentAccountSettings) } : services;
    };
    const owner = createForegroundAgentRuntimeAdmissionOwner({
      prepare: async (admission, attemptSignal) => {
        const result = await prepareForegroundPreparation(admission, attemptSignal, {
          credentials, api, machineId, serverId, serverBaseUrl, processEnv: facts.processEnv,
          externalActionAccountId: accountId,
          connectedServicesMaterializationBaseDir: resolveConnectedServicesMaterializationBaseDir(happyHomeDir),
          getConnectedServiceRefreshCoordinator: () => null,
          resolveServerFeaturesSnapshot: async () => features,
          resolveManagedPurposeBindingIntent: purposes.resolveBindingIntent,
          resolveManagedPurposeBindingIntentSelection: purposes.resolveBindingIntentSelection,
          activateSessionPurposeBindings: purposes.activateSessionPurposeBindings,
          activatePurposeBindings: purposes.activatePurposeBindings,
          resolveCurrentSessionPurposeBindingSnapshot: purposes.resolveCurrentSessionPurposeBindingSnapshot,
          invocation: {
            catalogEntry,
            readMachineMetadataSnapshot: () => ({
              status: 'ready', metadata: facts.metadata, metadataVersion: facts.metadataVersion,
            }),
            waitForHomeConnection: async (birthSignal, waitForHome, unresolvedConnection) => {
              await waitForObservation(target, birthSignal);
              const { waitForForegroundHomeConnection } = await import('../controlClient');
              return await waitForForegroundHomeConnection({ accountId, machineId, waitForHome, unresolvedConnection },
                { target: await target, signal: birthSignal });
            },
          },
        }, {
          externalActionAccountId: accountId, daemonWorkSignal: signal, get controlRuntimeResourcesDisposed() { return signal.aborted; },
          isRuntimePublicationQuiescing: () => signal.aborted, providerAccountUsageStore: usage,
          prepareSessionAgentIsolationMember: createSessionAgentIsolationMemberPreparation({ machineId, custodianAccountId: accountId }),
        });
        if (!result.ok) return result;
        const consumeLocalBootstrap = result.prepared.consumeLocalBootstrap;
        if (!consumeLocalBootstrap) {
          facts.service.start();
          return result;
        }
        localLease = { ...lease, registry: { ...registry, createAgentInvocationServices } };
        const { prepared } = result;
        agentAccountSettings = prepared.agentAccountSettings;
        return { ...result, prepared: {
          ...prepared,
          async claim(input) {
            const result = await prepared.claim(input);
            if (result.ok) {
              // No runner will read these handoff files after a local claim.
              const prepareAgentNativeLaunch = await consumeLocalBootstrap(input.canonicalSessionId);
              const { agentCliLaunch } = result.invocationContext;
              const subject = result.connectedServiceRuntimeTarget?.exactPurposeBindingSubjectId;
              claimed = {
                prepareAgentNativeLaunch,
                ...(agentCliLaunch ? { agentCliLaunch } : {}),
                ...(subject ? { exactPurposeBindingSubjectId: subject } : {}),
              };
            }
            return result;
          },
        } };
      },
      onRetained(runner) {
        publication = target.then(async state => {
          await acknowledgement;
          signal.throwIfAborted();
          await runner.publish(state.httpPort);
        });
        void publication.catch((error: unknown) => {
          if (signal.aborted) return;
          const code = readActionErrorCodeV1(error);
          process.stderr.write("This Session keeps running here, but you can't steer it from the App: the background service could not take it over"
            + (code ? ` (${code}).\n` : '.\n'));
        });
      },
      promoteDaemonServiceAuthority: async input => {
        if (!input.spawnOptions || input.requesterSessionRuntimeContext || input.invocationContext.configuredAcpLaunch) return false;
        const { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions } =
          await import('../processSupervision/sessionRunnerRespawnDescriptor');
        const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(input.spawnOptions);
        if (!respawn) return false;
        const { foregroundJoinConnectedState } = await import('./foregroundAdmissionContract');
        const { joinDaemonForegroundAgentRuntime } = await import('../controlClient');
        const result = await joinDaemonForegroundAgentRuntime({
          v: 1, accountId, machineId, canonicalSessionId: input.canonicalSessionId, foregroundPid: input.foregroundPid,
          authorityFilePath: input.authorityFilePath, capabilityDigest: input.capabilityDigest,
          runnerManagedDependencyRetentionV1: input.runnerManagedDependencyRetentionV1,
          ...foregroundJoinConnectedState(input),
          agentCliLaunch: input.invocationContext.agentCliLaunch, respawn,
          secretReferenceOverlay: input.invocationContext.secretReferenceOverlay,
          agentAccountSettings: input.spawnOptions.agentAccountSettings,
        }, { target: await target, signal });
        if (!result.ok) throw result.error;
        joined = {
          happyHomeDir, publicReleaseRing: configuration.publicReleaseRing, path: input.authorityFilePath,
          sessionId: input.canonicalSessionId, runner: input.runner, retainedAgent: input.retainedAgent,
        };
        return true;
      },
    });
    handedOver = true;
    return {
      ...owner, reportSessionToDaemonIfRunning, onAgentOpened: facts.service.onAgentOpened,
      machineResourcesPolicy: readMachineResourcesPolicyV1SnapshotFromMetadata({
        metadata: facts.metadata, metadataVersion: facts.metadataVersion, hasContentKey: true,
      }),
      get lease() { return localLease; },
      async waitForJoinedAuthority(observationSignal: AbortSignal): Promise<ForegroundServiceJoinResult> {
        if (!publication) throw new Error('Foreground runner was not claimed');
        const lifetime = AbortSignal.any([signal, observationSignal]);
        try {
          await waitForObservation(publication, lifetime);
        } catch (error) {
          if (lifetime.aborted) return { status: 'ended' };
          const code = readActionErrorCodeV1(error);
          return { status: 'service_takeover_failed', ...(code === null ? {} : { code }) };
        }
        return joined ? { status: 'joined', authority: joined } : { status: 'service_takeover_failed' };
      },
      async claimEnvironment(input: Parameters<typeof owner.claimEnvironment>[0]) {
        const result = await owner.claimEnvironment(input);
        if (result.ok && !localLease) await publication;
        return result;
      },
      async dispose() {
        try { await owner.dispose(); } finally { await lease.release(); }
      },
    };
  } finally {
    if (!handedOver) await lease.release();
  }
}
