import {
  resolveCliPromptStackSystemAppendBlocks,
  type CliPromptStackSystemAppendInput,
} from './resolveCliPromptStackSystemAppendBlocks';
import { PromptStackPreparationError } from '@happier-dev/protocol/prompts/library/resolvePromptStackSystemAppendBlocksV1';
import { configuration } from '@/configuration';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { createActionSettingsProvider, createSnapshotActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { listDisabledActionIdsForSurface } from '@/settings/actionsSettings';
import { resolveCliHomeTarget } from '@/server/homeTarget';
import { isServerProfileHomeIdentity, resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken,
  readAccountPromptStackSources } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { prepareActivePromptLibraryRecord } from '@/settings/prompts/hydratePromptLibraryCatalog';
import { refreshActiveProfileCatalog } from '@/settings/profiles/hydrateProfileCatalog';
import { createCliProfileStore } from '@/settings/profiles/profileStore';
import { readAccountLaunchProfiles } from '@/settings/profiles/readProfilesFromAccountSettings';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { migrateRetainedSessionWorkContextV1, SessionPromptStackV1Schema,
  SessionDisabledInheritedEntryIdsV1Schema, readSessionMemoryEnabledV1 } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import { isActionEnabledWithSessionMemory } from '@happier-dev/protocol/actions/actionSurfaceAvailability';
import { readSessionInstructionsV1 } from '@happier-dev/protocol/sessions/context/sessionInstructionsV1';
import { MEMORY_WRITE_ACTION_IDS_V1 } from '@happier-dev/protocol/prompts/library/memoryActionsV1';
import { renderSessionRoleBlockV1, type SessionRolePromptContextV1 } from '@happier-dev/protocol/prompts/roles/renderSessionRoleBlockV1';
import { readSessionProjectPromptContext, type SessionProjectPromptStackInput } from '@/agent/prompting/coding/sessionProjectPromptStack';
import { readSessionProjectKeyProjection } from '@/session/metadata/readSessionProjectKeyProjection';
import { resolveCliMemoryRecallGuidanceEnabled } from './resolveCliMemoryRecallGuidanceEnabled';
import type { VoicePromptPreparation } from '@/agent/voice/agent/voiceAgentTypes';
import { isVoiceConversationSystemSessionMetadata } from '@happier-dev/protocol/voice/sessionBinding';
import { SessionOwnerCompatibilityViewV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { readSessionPresentationContent, tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readSessionHostHomeFeatures } from '@/features/sessionHostHomeFeatures';
import { readStoredCredentialsForServerId, sameStoredCredentials } from '@/persistence';
import { readSessionChannelAnswerInstruction } from '@/settings/profiles/sessionApprovalConsentsCatalog';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createRoleSourceReader } from '@/session/roles/roleSources';
import { createSessionRoleContext } from '@/session/roles/sessionRoleContext';
import { readActiveAccountRoleOverrides, readAccountRoleOverridesFromSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { prepareActiveAccountRoleOverrides } from '@/settings/prompts/hydratePromptLibraryCatalog';
import { recordPromptPreparationFailure, type PromptPreparationStep } from './homeReadPreparationError';
import { projectRoleInstructionStackV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

const StoredVoiceBindingSchema = createStoredReadSchema(SessionOwnerCompatibilityViewV1Schema.shape.voiceConversationBindingV1);
const StoredSessionPromptStackSchema = createStoredReadSchema(SessionPromptStackV1Schema);
const StoredDisabledInheritedEntryIdsSchema = createStoredReadSchema(SessionDisabledInheritedEntryIdsV1Schema);

export type CliVoicePromptStackInput = Omit<CliPromptStackSystemAppendInput, 'surface'> & Readonly<{
  sessionMetadata?: unknown;
  machineId?: string;
  directory?: string;
  roleContext?: SessionRolePromptContextV1 | null;
  /** Host-owned control or ordinary attached Session, never an authored prompt override. */
  sessionId?: string | null;
  serverUrl?: string;
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
}>;

function unavailable(step: PromptPreparationStep, error?: unknown) {
  recordPromptPreparationFailure(step, error);
  return new PromptStackPreparationError('unavailable');
}

type VoicePromptTargetBindingCode =
  | 'voice_target_binding_missing' | 'voice_target_binding_invalid' | 'voice_target_binding_target_is_carrier'
  | 'voice_target_binding_changed' | 'voice_target_binding_control_retired';

class VoicePromptTargetBindingError extends Error {
  constructor(readonly code: VoicePromptTargetBindingCode, cause?: unknown) {
    super('Voice prompt target binding unavailable', cause === undefined ? undefined : { cause });
    this.name = 'VoicePromptTargetBindingError';
  }
}

function bindingUnavailable(code: VoicePromptTargetBindingCode, cause?: unknown) {
  return unavailable('target.binding', new VoicePromptTargetBindingError(code, cause));
}

function readTargetBinding(value: unknown) {
  const binding = StoredVoiceBindingSchema.safeParse(value);
  if (!binding.success) throw bindingUnavailable('voice_target_binding_invalid', binding.error);
  if (!binding.data) throw bindingUnavailable('voice_target_binding_missing');
  return binding.data;
}

async function observePreparation<T>(step: PromptPreparationStep, read: () => Promise<T>): Promise<T> {
  try { return await read(); }
  catch (error) { recordPromptPreparationFailure(step, error); throw error; }
}

type PreparedCliVoicePromptStackInput = CliVoicePromptStackInput
  & Pick<SessionProjectPromptStackInput, 'admittedProjectKey'>
  & Readonly<{ foreignHomeUrl?: string }>;

async function withPreparedVoiceTarget<T>(
  request: CliVoicePromptStackInput | undefined,
  prepare: (input?: PreparedCliVoicePromptStackInput) => Promise<T>,
): Promise<T> {
  const operation = request?.operationContext;
  if (operation && (!request?.credentials || !sameStoredCredentials(operation.credentials, request.credentials)
    || !operation.readSnapshot())) throw unavailable('lifetime');
  const input = operation ? { ...request, serverUrl: operation.serverHttpBaseUrl } : request;
  const assertOperationCurrent = async () => {
    if (operation && !await operation.isCurrent(input?.signal)) throw unavailable('lifetime');
  };
  const runPreparation = (args?: PreparedCliVoicePromptStackInput) => args?.serverUrl
    ? runWithServerHttpBaseUrl(args.serverUrl, () => prepare(args)) : prepare(args);
  // A native host snapshot may describe the hidden control carrier, not its target.
  // Resolve that carrier through the same current target owner as callers without a snapshot.
  if (!input?.sessionId || (input.sessionMetadata !== undefined
    && !isVoiceConversationSystemSessionMetadata(input.sessionMetadata))) {
    const prepared = await runPreparation(input);
    await assertOperationCurrent();
    return prepared;
  }
  const controlSessionId = input.sessionId;
  const credentials = input.credentials;
  if (!credentials) throw unavailable('target.credentials');
  await assertOperationCurrent();
  const scopeKey = resolveAccountSettingsScopeKey(credentials);
  const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  const capturedAccount = getActiveAccountSettingsSnapshot()?.scopeKey === scopeKey;
  const assertAccountCurrent = () => {
    input.signal?.throwIfAborted();
    if (operation ? operation.readSnapshot()?.scopeKey !== scopeKey
      : capturedAccount && (getActiveAccountSettingsSnapshot()?.scopeKey !== scopeKey
      || getActiveAccountSettingsSnapshotLifetimeToken() !== lifetimeToken)) throw unavailable('lifetime');
  };
  // Reuse admission currentness only within this preparation and exact Account/Home.
  const currentnessByScope = new Map<string, ReturnType<typeof readAccountEncryptionCurrentnessForRead>>();
  const getCurrentness = (args: CliVoicePromptStackInput) => {
    const key = JSON.stringify([resolveAccountSettingsScopeKey(args.credentials!), args.serverUrl ?? null]);
    let currentness = currentnessByScope.get(key);
    if (!currentness) {
      currentness = readAccountEncryptionCurrentnessForRead({ credentials: args.credentials!, token: args.credentials!.token,
        serverBaseUrl: args.serverUrl, signal: args.signal });
      currentnessByScope.set(key, currentness);
    }
    return currentness;
  };
  const read = async (sessionId: string, args: CliVoicePromptStackInput) => {
    if (!args.credentials) throw unavailable('target.credentials');
    assertAccountCurrent();
    const serverUrl = args.serverUrl ?? resolveServerHttpBaseUrl();
    const serverFeaturesSnapshot = args.serverFeaturesSnapshot ?? readSessionHostHomeFeatures(serverUrl);
    let step: PromptPreparationStep = 'target.currentness';
    try {
      const [currentness, rawSession] = await Promise.all([
        observePreparation('target.currentness', () => getCurrentness(args)),
        observePreparation('target.session', () => fetchSessionById({ reason: 'session-content', token: args.credentials!.token, sessionId,
          serverUrl, serverFeaturesSnapshot, signal: args.signal })),
      ]);
      step = 'target.session';
      if (!rawSession || rawSession.id !== sessionId) throw unavailable('target.session');
      step = 'target.metadata';
      const content = { credentials: args.credentials, accountEncryptionMode: currentness.mode, rawSession };
      // The Home gives a Session's owner part to its owner only; anybody else it lets in reads the shared part.
      const ownerView = tryDecryptSessionOwnerMetadataView(content);
      const metadata = ownerView ?? (rawSession.ownerMetadata == null ? readSessionPresentationContent(content).metadata : null);
      if (!metadata) throw unavailable('target.metadata');
      args.signal?.throwIfAborted();
      assertAccountCurrent();
      return { metadata, rawSession, isSharedPart: !ownerView };
    } catch (error) {
      if (step !== 'target.currentness') recordPromptPreparationFailure(step, error);
      assertAccountCurrent();
      if (error instanceof PromptStackPreparationError) throw error;
      throw new PromptStackPreparationError('unavailable');
    }
  };
  const carrierInput = { ...input, serverUrl: input.serverUrl ?? resolveServerHttpBaseUrl() };
  const control = await read(controlSessionId, carrierInput);
  const isCarrier = isVoiceConversationSystemSessionMetadata(control.metadata);
  if (!isCarrier && isVoiceConversationSystemSessionMetadata(input.sessionMetadata)) {
    throw bindingUnavailable('voice_target_binding_control_retired');
  }
  const prepareBinding = async (binding: ReturnType<typeof readTargetBinding> | null) => {
    let target = control;
    let args = carrierInput;
    let foreignHomeUrl: string | undefined;
    let targetId = controlSessionId;
    if (binding?.targetSessionId === null) {
      return await runPreparation({ ...args, sessionId: null, sessionMetadata: undefined, profileId: null,
        profileEntries: input.profileEntries === undefined ? undefined : [], sessionEntries: undefined,
        projectEntries: undefined, memoryEnabled: true, disabledInheritedEntryIds: undefined, roleContext: null,
        scope: input.scope ? { serverId: input.scope.serverId, accountId: input.scope.accountId } : null });
    }
    if (binding) {
      targetId = binding.targetSessionId;
      // A control carrier's pre-resolved persona cannot become the target's Role context.
      args = { ...args, roleContext: undefined };
      if (binding.targetServerId && (!input.serverId
        || !await isServerProfileHomeIdentity(input.serverId, binding.targetServerId))) {
        if (operation) throw unavailable('target.home');
        const home = await resolveCliHomeTarget({ kind: 'saved_profile', profileRef: binding.targetServerId });
        const targetCredentials = home.profileId ? await readStoredCredentialsForServerId(home.profileId) : null;
        if (!targetCredentials) throw unavailable('target.home');
        foreignHomeUrl = home.applicationUrl;
        args = { ...args, credentials: targetCredentials, serverId: binding.targetServerId, serverUrl: foreignHomeUrl,
          serverFeaturesSnapshot: undefined };
      }
      target = await read(targetId, args);
      if (isVoiceConversationSystemSessionMetadata(target.metadata)) throw bindingUnavailable('voice_target_binding_target_is_carrier');
    }
    const metadata = target.metadata;
    let roleContext = args.roleContext;
    if (roleContext === undefined && (readSessionRolesV1(metadata) || target.rawSession.manager)) {
      const scopeKey = resolveAccountSettingsScopeKey(args.credentials!);
      const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
      const roleOwner = createSessionRoleContext({ readMetadata: () => metadata,
        readOrganization: async () => target.rawSession,
        readRoleSources: createRoleSourceReader({ artifactStore: createCredentialedAccountArtifactStore(args.credentials!),
          accountId: readAccountIdFromToken(args.credentials!.token) ?? undefined,
          readRawAccountSettings: async () => {
            const current = operation ? operation.readSnapshot() : getActiveAccountSettingsSnapshot();
            if (!current || current.scopeKey !== scopeKey || (!operation && getActiveAccountSettingsSnapshotLifetimeToken() !== lifetimeToken)
              || current.source === 'none' || !current.rawSettings) throw unavailable('role.account-settings');
            return current.rawSettings;
          } }),
        readAccountRoleOverrides: () => {
          if (!operation) return readActiveAccountRoleOverrides({ scopeKey, lifetimeToken });
          const current = operation.readSnapshot();
          return current ? readAccountRoleOverridesFromSnapshot(current) : { status: 'unavailable', reason: 'scope-retired' };
        },
        prepareAccountRoleOverrides: async signal => { await prepareActiveAccountRoleOverrides({ credentials: args.credentials!,
          scopeKey, lifetimeToken, signal, operationContext: operation }); },
      });
      const readRole = () => roleOwner.resolvePromptContext(args.signal, { modality: 'voice' });
      roleContext = await observePreparation('role', () => operation ? runWithServerHttpBaseUrl(operation.serverHttpBaseUrl, readRole) : readRole());
    }
    const accountId = readAccountIdFromToken(args.credentials!.token) ?? args.scope?.accountId;
    return await runPreparation({ ...args, sessionId: targetId, sessionMetadata: metadata, roleContext, foreignHomeUrl,
      admittedProjectKey: readSessionProjectKeyProjection(target.rawSession),
      // The shared part names no computer or folder, and this caller's own belong to another Session: no Project then.
      ...(target.isSharedPart && targetId !== input.sessionId ? { projectEntries: [] } : {}),
      machineId: typeof metadata.machineId === 'string' ? metadata.machineId : args.machineId,
      directory: typeof metadata.path === 'string' ? metadata.path : args.directory,
      scope: accountId ? { ...args.scope, serverId: args.serverId ?? configuration.activeServerId,
        accountId, sessionId: targetId, profileId: undefined } : null });
  };
  if (!isCarrier) {
    const prepared = await prepareBinding(null);
    assertAccountCurrent();
    await assertOperationCurrent();
    return prepared;
  }

  const bindingHome = (binding: ReturnType<typeof readTargetBinding>) =>
    (binding.targetSessionId === null ? null : binding.targetServerId) ?? input.serverId;
  let binding = readTargetBinding(control.metadata.voiceConversationBindingV1);
  for (;;) {
    const prepared = await prepareBinding(binding);
    await assertOperationCurrent();
    const latest = await read(controlSessionId, carrierInput);
    if (!isVoiceConversationSystemSessionMetadata(latest.metadata)) throw bindingUnavailable('voice_target_binding_control_retired');
    const next = readTargetBinding(latest.metadata.voiceConversationBindingV1);
    if (binding.adapterId !== next.adapterId || binding.controlSessionId !== next.controlSessionId
      || binding.transcriptMode !== next.transcriptMode) throw bindingUnavailable('voice_target_binding_changed');
    const home = bindingHome(binding);
    const nextHome = bindingHome(next);
    if (home !== nextHome && (!home || !nextHome || !await isServerProfileHomeIdentity(home, nextHome))) {
      throw unavailable('target.home');
    }
    assertAccountCurrent();
    if (binding.targetSessionId === next.targetSessionId) return prepared;
    // The App can bind the Session its Action just opened while this turn is preparing.
    binding = next;
  }
}

async function resolveBlocks(input?: PreparedCliVoicePromptStackInput) {
  let preparedInput = input;
  if (input?.sessionMetadata && isVoiceConversationSystemSessionMetadata(input.sessionMetadata)) {
    const binding = readTargetBinding(Reflect.get(input.sessionMetadata, 'voiceConversationBindingV1'));
    // A hidden Session is a control carrier, never an ordinary target.
    if (binding.targetSessionId !== null) throw bindingUnavailable('voice_target_binding_target_is_carrier');
    preparedInput = { ...input, sessionMetadata: undefined, profileEntries: input.profileEntries === undefined ? undefined : [],
      sessionEntries: undefined, projectEntries: undefined, disabledInheritedEntryIds: undefined, memoryEnabled: true,
      roleContext: null, profileId: null,
      scope: input.scope ? { serverId: input.scope.serverId, accountId: input.scope.accountId } : null };
  }
  if (preparedInput?.sessionMetadata !== undefined) {
    const input = preparedInput;
    const metadata = input.sessionMetadata;
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw unavailable('target.metadata');
    const work = migrateRetainedSessionWorkContextV1(Reflect.get(metadata, 'work'));
    const project = input.projectEntries !== undefined ? { entries: input.projectEntries, projectKey: null }
      : input.credentials && input.machineId
        ? await observePreparation('project', () => readSessionProjectPromptContext({ credentials: input.credentials!, metadata,
            signal: input.signal, machineId: input.machineId!, directory: input.directory,
            serverId: input.serverId ?? undefined, operationContext: input.operationContext,
            admittedProjectKey: input.admittedProjectKey }))
        : (() => { throw unavailable('project'); })();
    preparedInput = { ...input, profileId: null, projectEntries: project.entries,
      scope: input.scope && input.projectEntries === undefined && project.projectKey
        ? { ...input.scope, projectKey: project.projectKey } : input.scope,
      sessionEntries: StoredSessionPromptStackSchema.parse(work.promptStack ?? []),
      disabledInheritedEntryIds: StoredDisabledInheritedEntryIdsSchema.parse(work.disabledInheritedEntryIds ?? []),
      memoryEnabled: readSessionMemoryEnabledV1(metadata) };
  }
  const args = preparedInput;
  const admittedRoleEntries = args?.roleContext?.role ? projectRoleInstructionStackV1(args.roleContext.role.instructions) : undefined;
  const answerConsentInstruction = await readSessionChannelAnswerInstruction(
    args?.sessionMetadata, args?.sessionId, args?.credentials, args?.signal, args?.operationContext?.serverHttpBaseUrl ?? args?.foreignHomeUrl,
  );
  const withSessionContext = (result: Awaited<ReturnType<typeof resolveCliPromptStackSystemAppendBlocks>>) => {
    const role = args?.roleContext ? renderSessionRoleBlockV1({ ...args.roleContext, modality: 'voice' }) : '';
    const sessionBlocks = readSessionInstructionsV1(args?.sessionMetadata, answerConsentInstruction).map(block => block.text);
    if (role) sessionBlocks.push(role);
    return sessionBlocks.length ? { ...result, blocks: [...result.blocks, ...sessionBlocks] } : result;
  };
  const explicitSources = args?.accountEntries !== undefined || args?.profileEntries !== undefined
    || args?.promptStacksV1 !== undefined;
  // An unbound global Voice call has no Account authority to demand.
  if (explicitSources || !args?.credentials) return withSessionContext((await resolveCliPromptStackSystemAppendBlocks({
    ...args, settings: undefined, surface: 'voice', profileId: args?.profileId ?? null,
    profileEntries: admittedRoleEntries ?? args?.profileEntries,
  })));
  const credentials = args.credentials;
  const operation = args.operationContext;
  const profileId = operation ? null : args.profileId;
  const activeServerId = configuration.activeServerId;
  const scopeKey = resolveAccountSettingsScopeKey(credentials);
  const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  const readCurrentAccount = () => {
    args.signal?.throwIfAborted();
    const snapshot = operation ? operation.readSnapshot() : getActiveAccountSettingsSnapshot();
    if (!snapshot || snapshot.scopeKey !== scopeKey
      || (!operation && getActiveAccountSettingsSnapshotLifetimeToken() !== lifetimeToken)) throw unavailable('lifetime');
    return snapshot;
  };
  let step: PromptPreparationStep = 'lifetime';
  try {
    readCurrentAccount();
    step = 'target.home';
    if (!operation && args.serverId && !await isServerProfileHomeIdentity(activeServerId, args.serverId))
      throw unavailable('target.home');
    const snapshot = readCurrentAccount();
    step = 'profile';
    const coldProfileId = !snapshot.profileCatalog || snapshot.profileCatalog.status === 'loading' ? profileId : null;
    const addressedProfile = coldProfileId
      ? await createCliProfileStore({ credentials, signal: args.signal }).readProfileRecord(coldProfileId) : null;
    if (addressedProfile?.status === 'unavailable') throw unavailable('profile');
    if (coldProfileId && !addressedProfile) await refreshActiveProfileCatalog({ credentials, signal: args.signal });
    // A Profile read can observe an Account wake. Await the prompt inventory
    // through its owner after that prerequisite, before consuming its rows.
    step = 'prompt-library.voice';
    const voice = await prepareActivePromptLibraryRecord({ credentials, scopeKey, lifetimeToken, key: 'voice',
      signal: args.signal, operationContext: operation });
    const current = readCurrentAccount();
    if (voice.status !== 'ready') throw unavailable('prompt-library.voice');
    const catalog = current.profileCatalog;
    // A ready private catalog can legitimately omit a selected builtin or
    // granted Profile. Open that selection through the existing Profile owner;
    // absence itself and retained Settings attachments confer no authority.
    step = 'profile';
    const profilesSnapshot = profileId && catalog?.status === 'ready'
      && (catalog.authority === 'active' || catalog.source === 'destination')
      && !catalog.records.some(({ record }) => record.id === profileId)
      ? await readAccountLaunchProfiles(current.settings, credentials, args.signal, catalog) : undefined;
    const latest = readCurrentAccount();
    if (profilesSnapshot && (latest.settingsVersion !== current.settingsVersion || latest.profileCatalog !== catalog)) {
      throw unavailable('profile.currentness');
    }
    step = 'prompt-library.sources';
    const source = readAccountPromptStackSources(latest, { surface: 'voice', profileId,
      ...(addressedProfile ? { profileRecord: addressedProfile.row } : {}),
      ...(profilesSnapshot ? { profilesSnapshot } : {}) });
    if (source.status !== 'ready') throw unavailable('prompt-library.sources');
    step = 'artifact';
    const result = await resolveCliPromptStackSystemAppendBlocks({ ...args, settings: undefined, profileId,
      surface: 'voice', accountEntries: source.accountEntries, profileEntries: admittedRoleEntries ?? source.profileEntries });
    readCurrentAccount();
    return withSessionContext(result);
  } catch (error) {
    recordPromptPreparationFailure(step, error);
    readCurrentAccount();
    if (error instanceof PromptStackPreparationError) throw error;
    throw new PromptStackPreparationError('unavailable');
  }
}

export async function resolveCliVoicePromptStackBlocks(input?: CliVoicePromptStackInput): Promise<string[]> {
  return await withPreparedVoiceTarget(input, async target => (await resolveBlocks(target)).blocks);
}

/** Stack and tool policy are admitted from the same exact target preparation. */
export async function resolveCliVoicePromptPreparation(args?: CliVoicePromptStackInput): Promise<VoicePromptPreparation> {
  return await withPreparedVoiceTarget(args, async input => {
    const { blocks: systemAppendBlocks, admittedEntries } = await resolveBlocks(input);
    const hasSession = input?.sessionMetadata !== undefined && !isVoiceConversationSystemSessionMetadata(input.sessionMetadata);
    const memoryEnabled = !hasSession || readSessionMemoryEnabledV1(input?.sessionMetadata);
    const preparedSettings = input?.settings === undefined ? undefined : accountSettingsParse(input.settings);
    const operation = input?.operationContext;
    const actionsSettingsProvider = operation ? createSnapshotActionSettingsProvider(() => {
      const snapshot = operation.readSnapshot();
      if (!snapshot) throw unavailable('lifetime');
      return snapshot;
    }, operation) : createActionSettingsProvider({
      ...(input?.credentials ? { scopeKey: resolveAccountSettingsScopeKey(input.credentials) } : {}),
      ...(preparedSettings ? { getAccountSettings: () => preparedSettings } : {}),
    });
    const memoryRecallGuidanceEnabled = memoryEnabled && await observePreparation('memory', () => resolveCliMemoryRecallGuidanceEnabled({ surfaces: ['voice'], actionsSettingsProvider }));
    const preparedHomeIdentity = hasSession && input?.sessionId
      && admittedEntries.some(entry => entry.layer === 'session' && entry.entryId === 'session.instructions'
        && (entry.outcome === 'ready' || entry.outcome === 'valid-empty'))
      ? await resolveServerProfileHomeIdentityId(input.serverId ?? configuration.activeServerId) : null;
    const preparedInstructionsFor = preparedHomeIdentity && input?.sessionId
      ? { serverId: preparedHomeIdentity, sessionId: input.sessionId } : undefined;
    return { systemAppendBlocks, memoryRecallGuidanceEnabled,
      ...(preparedInstructionsFor ? { preparedInstructionsFor } : {}),
      disabledActionIds: [...new Set([
        ...listDisabledActionIdsForSurface('voice', actionsSettingsProvider),
        ...(hasSession ? MEMORY_WRITE_ACTION_IDS_V1.filter(id => !isActionEnabledWithSessionMemory(id, memoryEnabled)) : []),
      ])] };
  });
}
