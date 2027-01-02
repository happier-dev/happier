import {
  changeLeveledSettingChoice, describeLeveledSettingChoice, describeLeveledAccountSettingChoice, executeBotSettingDeclaration, executeLeveledSettingAtTarget, prepareLeveledSettingIntent,
  type ReadBotSettingsMetadata, readLeveledAccountSettingChoices, readLeveledSettingDeclarationV1, readLeveledSettingHomeContext,
} from '@happier-dev/protocol/actions/settings/settingsDeclarations';
import { LEVELED_SETTING_TARGETS_V1, USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID, type LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { parsePluginSettingsFieldQualifiedId } from '@happier-dev/protocol/plugins/contributions/ui';
import { isPluginError } from '@happier-dev/plugin-sdk';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { getSettingsDeclarationCatalogV1, readSettingsCatalogDeclarationV1 } from '@happier-dev/protocol/actions/settings/settingsDeclarationCatalog';
import { projectSettingsDeclarationDescriptorV1, projectSettingsDeclarationDiscoveryV1 } from '@happier-dev/protocol/actions/settings/settingsDeclarationDiscovery';
import { createSettingsCatalogSearch, readSettingsCatalogLabel, readSettingsCatalogSearchText } from '@happier-dev/protocol/actions/settings/settingsCatalogSearch';
import { SETTINGS_DISCOVERY_ENGLISH, SETTINGS_DISCOVERY_ENGLISH_TITLE_ALIASES } from '@happier-dev/protocol/actions/settings/settingsDiscoveryEnglish.generated';
import { ACCOUNT_SETTING_DEFINITIONS, accountSettingsParse, type AccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import { ActionPolicyInputSchemas, isActionPolicyActionId, type ActionPolicySetResult } from '@happier-dev/protocol/actions/actionPolicyActionFamily';
import { readActionAudiencePolicy, applyActionPolicyMutation } from '@happier-dev/protocol/actions/actionAudiencePolicy';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { executeApprovalProfileArtifactChangeV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { executeSessionApprovalConsentPolicyV1 } from '@happier-dev/protocol/actions/sessionApprovalConsentPolicyV1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { refreshActiveApprovalProfileCatalog, publishApprovalProfileArtifactChange } from '@/settings/profiles/hydrateProfileCatalog';
import { readPortableDomainSettingBindingV1,
  parseBuiltInAccountSettingValueV1, readBuiltInAccountSettingValueV1, buildBuiltInAccountSettingMutationV1,
  acceptsSettingsFallbackKeyV1, hasBuiltInAccountSettingBindingV1, readSettingsDeclarationChoicesV1, resolveBuiltInAccountSettingResetValueV1,
  settingsDeclarationRequiresClientV1,
} from '@happier-dev/protocol/actions/settings/settingsDeclarations';
import { AccountSettingMutationV1Schema } from '@happier-dev/protocol/account/settings/accountSettingMutationV1';
import { SettingsDeclarationActionInputSchemasV1, SettingsDeclarationValueV1Schema } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { executeHomeSettingDeclaration, readHomeSettingsDeclarationOwner } from '@happier-dev/protocol/actions/settings/homeSettingsDeclarationAction';
import { executeTeamSettingDeclaration } from '@happier-dev/protocol/actions/settings/teamSettingsDeclarationAction';
import { executeSessionAutoFollowSetting } from '@happier-dev/protocol/actions/settings/sessionAutoFollowSettingsAction';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { clientActionUnavailable } from '@happier-dev/protocol/actions/clientDispatchV1';
import { readPortableCatalogAccountSettingBindingV1, PORTABLE_SETTING_VALUE_UNAVAILABLE,
  type PortableVoiceSettingsBindingContextV1 } from '@happier-dev/protocol/actions/settings/catalogAccountSettingBindings';

import type { StoredCredentials } from '@/persistence';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { logger } from '@/ui/logger';
import { resolveActiveHomeHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { describeAccountSettingsMutationLock } from '@/settings/accountSettings/accountSettingsEncryptionMaterial';
import type { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import type { readAccountSettingsV2Raw, updateAccountSettingsV2Once, updateAccountSettingsV2WithRetry } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import type { executeCliSettingMutationReversal } from './settingMutationReversal';
import type { createCliSettingsCatalogServices } from './settingsCatalogServices';
import { createVoiceSettingsPersistenceOwner } from '@happier-dev/protocol/voice/settings/voiceSettingsPersistence';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { ActionExecuteFailureSchema, createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ExternalActionExecutionAuthorizationV1, ExternalActionRequesterHttpProjectionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { loadReadableApprovalProfilesV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import type { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { readProviderSettingsForCli } from '@/providers/settings/read';
import type { createCliAutomationSettingsDeclarationAction } from './automationSettingsAction';
import { readPortableAccountSettingBindingV1, machineDirectConnectionStorage, autoWaitStorage } from '@happier-dev/protocol/actions/settings/accountSettingBindings';
import { MachineTerminalHostSettingKeySchema, MachineTerminalHostSettingChangeSchema,
  readMachineTerminalHostSetting, buildMachineTerminalHostSettingMutation } from '@happier-dev/protocol/actions/settings/machineTerminalHostSetting';
import { MachineOfflineAlertSettingKeySchema, MachineOfflineAlertSettingChangeSchema,
  readMachineOfflineAlertSetting, buildMachineOfflineAlertSettingMutation } from '@happier-dev/protocol/actions/settings/machineOfflineAlertSetting';
import { readMachinePreferenceSettingBinding } from '@happier-dev/protocol/actions/settings/machinePreferenceSettingBindings';

const accountSettingsV2Answer = answerReader(AccountSettingsV2GetResponseSchema);

const refuse = (errorCode: string, error = errorCode) => ({ ok: false as const, errorCode, error });
class RejectedSettingMutation extends Error {
  constructor(readonly errorCode: 'invalid_setting_value' | 'credential_scope_retired' | 'setting_value_unavailable'
    | 'settings_too_large' | 'account_settings_invalid' = 'invalid_setting_value') {
    super(errorCode);
  }
}

/** Account reads at the selected custody; mutations stay with the Account credential. */
type SettingsAccountReader = Readonly<{
  readSettings(signal: AbortSignal | undefined, versioned: boolean): Promise<Readonly<{
    raw: Readonly<Record<string, unknown>> | null; version?: number }>>;
  listApprovalProfiles(signal: AbortSignal | undefined): Promise<readonly ReadableApprovalProfileV1[]>;
}>;
type SettingsAccountCustody = Readonly<{ kind: 'installed'; credentials: StoredCredentials; reader: SettingsAccountReader }>
  | Readonly<{ kind: 'token'; reader: SettingsAccountReader }>
  | Readonly<{ kind: 'unavailable'; errorCode: 'requester_account_material_unavailable' | 'not_authenticated' }>;

/**
 * The settings family's one custody decision. An API-token root has no Account bearer: it reads only
 * its own Account through the signed projection its admission produced. Any other external root uses the
 * installed credential only when it belongs to that exact Account; nothing borrows a custodian's bearer.
 */
async function resolveSettingsAccountCustody(context: ActionExecutorContext, credentials: StoredCredentials | undefined,
  installedReader: (credentials: StoredCredentials) => SettingsAccountReader): Promise<SettingsAccountCustody> {
  const unavailable = { kind: 'unavailable', errorCode: 'requester_account_material_unavailable' } as const;
  const authorization = context.externalActionExecutionAuthorization;
  if (context.externalActionCredential) {
    const http = authorization?.requesterHttpProjection;
    if (!authorization || !http || !('credentialId' in authorization.binding)
      || context.externalActionCredential.accountId !== authorization.binding.accountId
      || http.accountId !== authorization.binding.accountId) return unavailable;
    const reader = await createApiTokenSettingsAccountReader(authorization, http);
    return reader ? { kind: 'token', reader } : unavailable;
  }
  if (authorization) {
    const currentAccountId = credentials ? readAccountIdFromToken(credentials.token) : null;
    if (!currentAccountId || authorization.binding.accountId !== currentAccountId) return unavailable;
  }
  return credentials ? { kind: 'installed', credentials, reader: installedReader(credentials) }
    : { kind: 'unavailable', errorCode: 'not_authenticated' };
}

/** Reads through the token root's admitted projection: its signer, Artifact store and granted content material. */
async function createApiTokenSettingsAccountReader(authorization: ExternalActionExecutionAuthorizationV1,
  http: ExternalActionRequesterHttpProjectionV1): Promise<SettingsAccountReader | null> {
  const { readRequesterTokenAccountKvCredentials, readRequesterDeploymentArtifactStore } =
    await import('@/daemon/sessionEncryption/requesterAccountActionProjection');
  const mode = authorization.binding.accountEncryptionMode;
  const artifacts = readRequesterDeploymentArtifactStore(authorization);
  // Absent for an encrypted Account unless this call was admitted with its own content access.
  const custody = readRequesterTokenAccountKvCredentials(authorization);
  if (!mode || !artifacts || !custody) return null;
  const signedHeaders = async (signal: AbortSignal | undefined, request: Readonly<{ method: string; path: string; body?: unknown }>) => {
    const headers = await http.createRequestHeaders({ ...request, effectActionId: authorization.binding.actionId, ...(signal ? { signal } : {}) });
    if (!headers) throw createActionExecuteFailureError(refuse('requester_account_material_unavailable'));
    return { ...headers };
  };
  return {
    readSettings: async (signal, versioned) => {
      const [{ readAccountSettingsV2Raw }, { default: axios }] = await Promise.all([
        import('@/settings/accountSettings/updateAccountSettingsV2WithRetry'), import('@/api/client/credentialAxios')]);
      const path = '/v2/account/settings';
      const current = await readAccountSettingsV2Raw({ credentials: { token: '', encryption: custody.encryption }, ...(signal ? { signal } : {}), deps: {
        resolveAccountEncryptionMode: async () => mode,
        fetchSettings: async () => accountSettingsV2Answer.parse((await axios.get(`${http.serverHttpBaseUrl}${path}`, {
          headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...await signedHeaders(signal, { method: 'GET', path }) },
          ...(signal ? { signal } : {}) })).data),
      } });
      return { raw: current.raw, ...(versioned ? { version: current.version } : {}) };
    },
    listApprovalProfiles: signal => runWithServerHttpBaseUrl(http.serverHttpBaseUrl, () => loadReadableApprovalProfilesV1(
      options => artifacts.list(options, undefined, request => signedHeaders(signal, request)), signal)),
  };
}

/** With `refusalOnly` the owner answers its refusal of a write, or null where the write would begin. */
type SettingsDeclarationActionOwner = (request: Parameters<NonNullable<ActionExecutorDeps['settingsDeclarationAction']>>[0]
  & Readonly<{ refusalOnly?: true }>) => Promise<unknown>;

/** Shared declarations; Account CAS and nested domain Actions retain mutation ownership. */
export function createCliSettingsDeclarationAction(params: Readonly<{
  credentials?: StoredCredentials;
  serverId?: string;
  serverHttpBaseUrl?: string;
  isCredentialCurrent?: () => boolean | Promise<boolean>;
  savedSecretOperationContext?: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1;
  voiceBindingContext?: PortableVoiceSettingsBindingContextV1;
  readBotSettingsMetadata?: ReadBotSettingsMetadata;
  readMachineVoiceProjection?: (machineId: string, context: ActionExecutorContext) => Promise<PluginProjectionV2 | null>;
  readMachineAgentProjection?: (machineId: string, context: ActionExecutorContext) => Promise<PluginProjectionV2 | null>;
  /** Saves the person's schedules on other computers again, whose sealed start holds their Action choices. */
  renewKeptWorkflowStarts?: () => Promise<Readonly<{ keepsEarlierChoice: boolean }>>;
  /** Brings the person's saved choices to their running encrypted Sessions on other computers. */
  tellActionChoicesElsewhere?: (choice?: 'quotaWait') => Promise<void>;
}>): SettingsDeclarationActionOwner {
  const readMachineAgentProjection = params.readMachineAgentProjection;
  const renewAfterChoice = async ({ authority }: ActionExecutorContext) => {
    if (authority === 'present_user') void params.tellActionChoicesElsewhere?.();
    return await renewSchedules();
  };
  /** The choice is saved. A schedule that can't be saved again now never takes that back. */
  const renewSchedules = async () => (await params.renewKeptWorkflowStarts?.().catch((error: unknown) => {
    logger.debug('[actions] Schedules could not be saved again after an Action choice changed', error);
    return { keepsEarlierChoice: true };
  }))?.keepsEarlierChoice ? { schedulesKeepEarlierChoice: true as const } : {};
  const readRefreshedSettings = async (credentials: StoredCredentials, signal?: AbortSignal) => {
    const { bootstrapAccountSettingsContext } = await import('@/settings/accountSettings/bootstrapAccountSettingsContext');
    return bootstrapAccountSettingsContext({
      credentials, signal, mode: 'blocking', refresh: 'force',
      ...(params.savedSecretOperationContext ? { publication: 'invocation' } : {}),
    });
  };
  const installedReader = (credentials: StoredCredentials): SettingsAccountReader => ({
    readSettings: async (signal, versioned) => {
      if (versioned) {
        const { readAccountSettingsV2Raw } = await import('@/settings/accountSettings/updateAccountSettingsV2WithRetry');
        const current = await readAccountSettingsV2Raw({ credentials, signal });
        return { raw: current.raw, version: current.version };
      }
      const current = await readRefreshedSettings(credentials, signal);
      return { raw: current.source === 'none' ? null : current.rawSettings ?? null };
    },
    listApprovalProfiles: signal => refreshActiveApprovalProfileCatalog({ credentials,
      operationContext: params.savedSecretOperationContext, signal }),
  });
  const execute: SettingsDeclarationActionOwner = async ({ actionId, input, context, executeOwnerAction, refusalOnly }) => {
    context.signal?.throwIfAborted();
    if (isActionPolicyActionId(actionId)) {
      const custody = await resolveSettingsAccountCustody(context, params.credentials, installedReader);
      if (custody.kind === 'unavailable') return refuse(custody.errorCode);
      if (custody.kind === 'installed' && params.isCredentialCurrent && !await params.isCredentialCurrent()) return refuse('credential_scope_retired');
      // A Session's own rows live in its consent record; the server admits only the owning Account's writes.
      const policyRequest = ActionPolicyInputSchemas[actionId].parse(input);
      if ('session' in policyRequest || 'sessionConsentsMove' in policyRequest) {
        if (custody.kind !== 'installed') return refuse('requester_account_material_unavailable');
        return await executeSessionApprovalConsentPolicyV1(createCredentialedAccountArtifactStore(custody.credentials),
          actionId, policyRequest, context.signal) ?? refuse('invalid_parameters');
      }
      if (actionId === 'actions.policy.get') {
        const requested = ActionPolicyInputSchemas[actionId].parse(input);
        if ('session' in requested) return refuse('invalid_parameters');
        if ('profiles' in requested) return { profiles: await custody.reader.listApprovalProfiles(context.signal) };
        const current = await custody.reader.readSettings(context.signal, false);
        if (!current.raw) return refuse('account_settings_content_unavailable');
        const settings = accountSettingsParse(current.raw).actionsSettingsV1;
        return readActionAudiencePolicy(settings, requested.actionId, requested.audience,
          'scope' in requested ? requested.scope : undefined);
      }
      // Policy mutations need their own effect admission; a token root reads only.
      if (custody.kind !== 'installed') return refuse('requester_account_material_unavailable');
      const credentials = custody.credentials;
      const requested = actionId === 'actions.policy.set' ? ActionPolicyInputSchemas[actionId].parse(input)
        : { ...ActionPolicyInputSchemas[actionId].parse(input), mode: 'default' as const };
      if ('session' in requested || 'sessionConsentsMove' in requested) return refuse('invalid_parameters');
      let profileResult: ActionPolicySetResult | undefined;
      if ('profileChange' in requested && requested.profileChange.kind !== 'machine_default') {
        const changed = await executeApprovalProfileArtifactChangeV1(createCredentialedAccountArtifactStore(credentials),
          requested.profileChange, context.signal);
        if (!changed.ok) return changed;
        await publishApprovalProfileArtifactChange({ credentials, operationContext: params.savedSecretOperationContext,
          id: changed.result.profileChange.id, profile: changed.profile });
        if (requested.profileChange.kind !== 'delete') return changed.result;
        // The Artifact receipt is authoritative; the existing Account CAS clears deliberate Machine defaults.
        profileResult = changed.result;
      }
      let applied: ActionPolicySetResult | undefined;
      try {
        const { updateAccountSettingsV2WithRetry } = await import("@/settings/accountSettings/updateAccountSettingsV2WithRetry");
        const result = await updateAccountSettingsV2WithRetry({ credentials, signal: context.signal,
          prepareMutation: async raw => {
            context.signal?.throwIfAborted();
            if (params.isCredentialCurrent && !await params.isCredentialCurrent()) throw new RejectedSettingMutation('credential_scope_retired');
            const mutation = applyActionPolicyMutation(normalizeActionsSettingsV1(raw.actionsSettingsV1), requested);
            applied = mutation.result;
            const admitted = AccountSettingMutationV1Schema.safeParse({ operations: [{ op: 'set', key: 'actionsSettingsV1', value: mutation.settings }] });
            if (!admitted.success) {
              const value = ACCOUNT_SETTING_DEFINITIONS.actionsSettingsV1.parseMutationValue(mutation.settings);
              throw new RejectedSettingMutation(!value.success && value.reason === 'tooLarge'
                ? 'settings_too_large' : 'account_settings_invalid');
            }
            return admitted.data;
          },
        });
        if (result.status === 'invalid' && result.reason === 'tooLarge') return refuse('settings_too_large');
        if (result.status !== 'applied' && result.status !== 'unchanged' && result.status !== 'satisfied') {
          return refuse(`account_settings_${result.status}`, describeAccountSettingsMutationLock(result, credentials));
        }
        const saved = profileResult ?? applied;
        if (!saved) return refuse('account_settings_content_unavailable');
        return 'actionId' in saved ? { ...saved, ...await renewAfterChoice(context) } : saved;
      } catch (error) {
        if (error instanceof RejectedSettingMutation) return refuse(error.errorCode);
        throw error;
      }
    }
    const { createCliVoiceSettingsBindingContext } = await import('./settingsCatalogServices');
    let voiceBindingContext = params.voiceBindingContext ?? createCliVoiceSettingsBindingContext();
    const readInstalledVoiceDeclarations = async () => {
      if (params.voiceBindingContext || !params.readMachineVoiceProjection) return;
      const { readAdmittedContributions } = await import('@/agent/catalog/snapshot');
      if (readAdmittedContributions()) return;
      const custody = await resolveSettingsAccountCustody(context, params.credentials, installedReader);
      if (custody.kind !== 'installed' || params.isCredentialCurrent && !await params.isCredentialCurrent()) return;
      const accountId = readAccountIdFromToken(custody.credentials.token);
      const serverId = params.serverId ?? context.serverId;
      if (!accountId || !serverId) return;
      const { readMachineRegistration, resolveRegisteredMachineId } = await import('@/daemon/machineIdentity/machineRegistrationStore');
      const registration = await readMachineRegistration(serverId);
      context.signal?.throwIfAborted();
      // A released single-Machine registration can fall back to its unscoped ID.
      if (!registration.machineIdByAccountId && registration.accountId !== accountId) return;
      const machineId = resolveRegisteredMachineId(registration, accountId);
      if (!machineId) return;
      const projection = await params.readMachineVoiceProjection(machineId, context);
      context.signal?.throwIfAborted();
      if (projection) voiceBindingContext = createCliVoiceSettingsBindingContext(projection);
    };
    if (actionId === 'settings.list') {
      const { query, ...requested } = SettingsDeclarationActionInputSchemasV1[actionId].parse(input);
      if (!requested.pageId || requested.pageId === 'voiceConversations' || requested.pageId === 'voiceDictation') {
        await readInstalledVoiceDeclarations();
      }
      const candidates = getSettingsDeclarationCatalogV1(voiceBindingContext.registry)
        .filter(item => !requested.pageId || item.pageId === requested.pageId);
      const resolveLabel = (key: string) => SETTINGS_DISCOVERY_ENGLISH[key] ?? SETTINGS_DISCOVERY_ENGLISH_TITLE_ALIASES[key];
      const matches = query ? new Set(createSettingsCatalogSearch(candidates.map(item => ({
        anchor: item.anchor,
        ...readSettingsCatalogSearchText(item, resolveLabel),
      })))(query).map(({ item }) => item.anchor)) : undefined;
      const items = candidates.filter(item => !matches || matches.has(item.anchor)).map(item => {
        const { title, subtitle: description } = readSettingsCatalogLabel(item, resolveLabel);
        const unsupportedHost = item.storage?.prerequisite === 'ui_platform';
        const sensitive = item.sensitive || item.storage?.access === 'sensitive';
        return projectSettingsDeclarationDescriptorV1({
          ...item, title, description,
          allowedValues: readSettingsDeclarationChoicesV1(item),
          readUnavailable: unsupportedHost ? 'unsupported_host'
            : !sensitive && settingsDeclarationRequiresClientV1('settings.get', item) ? 'client_unavailable' : undefined,
          writeUnavailable: item.storage?.access === 'read_write' && settingsDeclarationRequiresClientV1('settings.set', item)
            ? 'client_unavailable' : undefined,
        });
      });
      return projectSettingsDeclarationDiscoveryV1(items, requested);
    }
    const parsed = SettingsDeclarationActionInputSchemasV1[actionId].parse(input);
    const setting = readLeveledSettingDeclarationV1(parsed.anchor);
    if (parsed.target?.kind === 'bot' && !setting) return refuse('setting_target_mismatch');
    const pluginSettingKey = parsePluginSettingsFieldQualifiedId(parsed.anchor);
    if (pluginSettingKey?.scope === 'account' && actionId !== 'settings.invoke') {
      const requestedTarget = parsed.target;
      if (requestedTarget?.kind === 'bot') return refuse('setting_target_mismatch');
      if (requestedTarget && requestedTarget.serverId !== context.serverIdentityId
        && !await isServerProfileHomeIdentity(params.serverId ?? context.serverId ?? '', requestedTarget.serverId)) {
        return refuse('setting_target_mismatch');
      }
      const { openCliLeveledPluginSetting, readSafePluginErrorCode } = await import('@/plugins/settings/administration');
      const opened = await openCliLeveledPluginSetting({
        id: parsed.anchor, key: pluginSettingKey, context, signal: context.signal,
        account: params.credentials ? {
          credentials: params.credentials,
          serverUrl: params.serverHttpBaseUrl ?? resolveActiveHomeHttpBaseUrl(),
          isCurrent: params.isCredentialCurrent,
        } : undefined,
      });
      const openingFailure = opened.status === 'refused' ? opened.failure : undefined;
      if (openingFailure && !requestedTarget) return openingFailure;
      if (opened.status === 'ordinary' && !requestedTarget) return refuse('setting_not_found');
      const setting = opened.status === 'available' ? opened.setting : { anchor: parsed.anchor, id: parsed.anchor, targetKinds: LEVELED_SETTING_TARGETS_V1 };
      const intent = prepareLeveledSettingIntent(setting, parsed, opened.status === 'refused' || opened.status === 'unavailable');
      if (!intent.ok) return intent;
      const { target, value, expectedRevision } = intent;
      if (target?.kind === 'bot') return refuse('setting_target_mismatch');
      const resetWithoutDeclaration = !target && actionId === 'settings.reset' && opened.status === 'unavailable' ? opened.reset : undefined;
      if (refusalOnly) return !target && opened.status !== 'available' && !resetWithoutDeclaration
        ? refuse('setting_declaration_unavailable') : null;
      const execute: typeof executeOwnerAction = async request => {
        context.signal?.throwIfAborted();
        return executeOwnerAction(request);
      };
      try {
        if (resetWithoutDeclaration) {
          const revision = await resetWithoutDeclaration(expectedRevision);
          return describeLeveledSettingChoice(setting, undefined, { revision }, {}, 'member');
        }
        const options = { signal: context.signal };
        let memberReadFailure = openingFailure ? ActionExecuteFailureSchema.parse(openingFailure) : undefined;
        const snapshot = opened.status === 'available' ? await opened.service.snapshot(options).catch((error: unknown) => {
          context.signal?.throwIfAborted();
          if (!target || !isPluginError(error) || error.code === 'plugin_settings_account_context_changed'
            || error.code === 'plugin_settings_credentials_unavailable') throw error;
          memberReadFailure = refuse(error.code);
          return undefined;
        }) : undefined;
        const stored = opened.status === 'available' ? snapshot?.values[opened.localId] : undefined;
        const storedChoices = stored === undefined ? undefined : { [setting.id]: stored };
        const readEffectiveMember = async (choices: LeveledSettingChoicesV1 | undefined) => {
          if (choices || memberReadFailure || opened.status !== 'available' || !opened.readReleasedChoice) return choices;
          const alias = await opened.readReleasedChoice(context.signal).catch((error: unknown) => {
            context.signal?.throwIfAborted();
            memberReadFailure = error instanceof SignedHomeAuthorizationHttpError
              ? ActionExecuteFailureSchema.parse(error.failure)
              : refuse(readSafePluginErrorCode(error) ?? 'account_settings_content_unavailable');
            return undefined;
          });
          return alias === undefined ? undefined : { [setting.id]: alias };
        };
        const memberSettings = target ? await readEffectiveMember(storedChoices) : undefined;
        if (target) {
          return executeLeveledSettingAtTarget({ execute, context, actionId, setting, target, value, memberSettings, memberReadFailure, expectedRevision });
        }
        if (opened.status !== 'available' || !snapshot) return refuse('setting_declaration_unavailable');
        const describe = async (choices: LeveledSettingChoicesV1 | undefined, revision: string) => {
          const effectiveChoices = await readEffectiveMember(choices);
          const home = effectiveChoices || memberReadFailure ? {} : await readLeveledSettingHomeContext(execute, context);
          return describeLeveledSettingChoice(setting, choices, { revision: revision === '0' ? 'absent' : Number(revision) }, {
            ...home,
            memberDefaults: { settings: effectiveChoices },
            ...(memberReadFailure ? { readFailures: { member: memberReadFailure } } : {}),
          }, 'member');
        };
        if (actionId === 'settings.get') return describe(storedChoices, snapshot.revision);
        if (expectedRevision !== undefined && String(expectedRevision === 'absent' ? 0 : expectedRevision) !== snapshot.revision) {
          return refuse('plugin_settings_revision_conflict');
        }
        const next = changeLeveledSettingChoice(setting, storedChoices, value);
        if (next === storedChoices) return describe(storedChoices, snapshot.revision);
        const mutationOptions = { ...options, expectedRevision: snapshot.revision };
        const written = value === undefined
          ? await opened.service.reset(opened.localId, mutationOptions)
          : await opened.service.set(opened.localId, value, mutationOptions);
        return describe(value === undefined ? undefined : { [setting.id]: value }, written.revision);
      } catch (error) {
        if (isPluginError(error)) return refuse(error.code);
        const code = readSafePluginErrorCode(error);
        if (code) return refuse(code);
        throw error;
      }
    }
    let declaration = readSettingsCatalogDeclarationV1(getSettingsDeclarationCatalogV1(voiceBindingContext.registry), parsed.anchor);
    if (!declaration) {
      await readInstalledVoiceDeclarations();
      declaration = readSettingsCatalogDeclarationV1(getSettingsDeclarationCatalogV1(voiceBindingContext.registry), parsed.anchor);
    }
    if (!declaration) return refuse('setting_not_found');
    if (setting && actionId !== 'settings.invoke') {
      const intent = prepareLeveledSettingIntent(setting, parsed);
      if (!intent.ok) return intent;
      const { target, value, expectedRevision } = intent;
      if (target && target.serverId !== context.serverIdentityId
        && !await isServerProfileHomeIdentity(params.serverId ?? context.serverId ?? '', target.serverId)) {
        return refuse('setting_target_mismatch');
      }
      if (target && refusalOnly) return null;
      const execute: typeof executeOwnerAction = async request => {
        context.signal?.throwIfAborted();
        if (params.isCredentialCurrent && !await params.isCredentialCurrent()) return refuse('credential_scope_retired');
        return executeOwnerAction(request);
      };
      if (target?.kind === 'bot') {
        if (params.isCredentialCurrent && !await params.isCredentialCurrent()) return refuse('credential_scope_retired');
        return executeBotSettingDeclaration({ actionId, setting, target, context, execute, value, expectedRevision,
          readMetadata: params.readBotSettingsMetadata });
      }
      const custody = await resolveSettingsAccountCustody(context, params.credentials, installedReader);
      if (custody.kind === 'unavailable') return refuse(custody.errorCode);
      if (custody.kind === 'installed' && params.isCredentialCurrent && !await params.isCredentialCurrent()) {
        return refuse('credential_scope_retired');
      }
      if (target) {
        const current = await custody.reader.readSettings(context.signal, true);
        if (!current.raw) return refuse('account_settings_content_unavailable');
        const memberSettings = readLeveledAccountSettingChoices(current.raw);
        return executeLeveledSettingAtTarget({ setting, execute, context, actionId, target, value, memberSettings, expectedRevision });
      }
      const readHomeContext = () => readLeveledSettingHomeContext(execute, context);
      const describe = (choices: ReturnType<typeof readLeveledAccountSettingChoices>, version: number,
        home?: Awaited<ReturnType<typeof readHomeContext>>) =>
        describeLeveledAccountSettingChoice(setting, choices, version, readHomeContext, home);
      if (actionId === 'settings.get') {
        const current = await custody.reader.readSettings(context.signal, true);
        if (!current.raw || current.version === undefined) return refuse('account_settings_content_unavailable');
        return describe(readLeveledAccountSettingChoices(current.raw), current.version);
      }
      if (custody.kind !== 'installed') return refuse('requester_account_material_unavailable');
      if (refusalOnly) return null;
      const expectedVersion = typeof expectedRevision === 'number' ? expectedRevision : undefined;
      const prepareMutation = async (raw: Readonly<Record<string, unknown>>) => {
        if (params.isCredentialCurrent && !await params.isCredentialCurrent()) {
          throw new RejectedSettingMutation('credential_scope_retired');
        }
        const current = readLeveledAccountSettingChoices(raw);
        if (changeLeveledSettingChoice(setting, current, value) === current) return null;
        return AccountSettingMutationV1Schema.parse({ operations: [{
          key: setting.id, ...(value === undefined ? { op: 'reset' } : { op: 'set', value }),
        }] });
      };
      try {
        const { updateAccountSettingsV2OnceAgainstLatest, updateAccountSettingsV2Once } =
          await import('@/settings/accountSettings/updateAccountSettingsV2WithRetry');
        const home = value === undefined ? await readHomeContext() : {};
        const options = { credentials: custody.credentials, prepareMutation, signal: context.signal };
        const written = expectedVersion === undefined ? await updateAccountSettingsV2OnceAgainstLatest(options)
          : await updateAccountSettingsV2Once({ ...options, expectedVersion });
        if (written.status === 'conflict') return { ...refuse('account_settings_mutation_conflict'), details: written };
        if (written.status !== 'applied' && written.status !== 'unchanged' && written.status !== 'satisfied') {
          const errorCode = written.status === 'unavailable' && written.reason || `account_settings_${written.status}`;
          return { ...refuse(errorCode, describeAccountSettingsMutationLock(written, custody.credentials)), details: written };
        }
        if (setting.id === USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID && context.authority === 'present_user') {
          void params.tellActionChoicesElsewhere?.('quotaWait');
        }
        return describe(value === undefined ? undefined : { [setting.id]: value }, written.version, home);
      } catch (error) {
        if (error instanceof RejectedSettingMutation) return refuse(error.errorCode);
        throw error;
      }
    }
    if ('expectedRevision' in parsed && parsed.expectedRevision !== undefined) return refuse('setting_conditional_mutation_unsupported');
    // A UI draft is the answering client's captured controller, never an Account preference.
    if ('target' in parsed && parsed.target?.kind === 'public_profile_draft') {
      return declaration.targetKinds.includes('public_profile_draft') ? clientActionUnavailable(actionId) : refuse('setting_target_mismatch');
    }
    const machinePreference = readMachinePreferenceSettingBinding(parsed.anchor);
    const keyedOwner = machinePreference ?? (parsed.anchor === 'machines.terminal.host' ? {
      key: MachineTerminalHostSettingKeySchema, value: MachineTerminalHostSettingChangeSchema,
      read: readMachineTerminalHostSetting,
      mutate: (settings: AccountSettings, key: string, value: unknown) => buildMachineTerminalHostSettingMutation(
        settings, key, MachineTerminalHostSettingChangeSchema.parse(value)),
    } : parsed.anchor === 'machines.connection.direct' ? machineDirectConnectionStorage : parsed.anchor === 'notifications.machineOffline' ? {
      key: MachineOfflineAlertSettingKeySchema, value: MachineOfflineAlertSettingChangeSchema,
      read: readMachineOfflineAlertSetting, mutate: buildMachineOfflineAlertSettingMutation,
    } : null);
    if (keyedOwner) {
      if (actionId !== 'settings.get' && actionId !== 'settings.set') return refuse('setting_reset_unsupported');
      if ((machinePreference || parsed.anchor === 'notifications.machineOffline' || parsed.anchor === 'machines.connection.direct')
        && 'target' in parsed && parsed.target) return refuse('setting_target_mismatch');
      const key = keyedOwner.key.safeParse('key' in parsed ? parsed.key : undefined);
      if (!key.success) return refuse('setting_key_required');
      const custody = await resolveSettingsAccountCustody(context, params.credentials, installedReader);
      if (custody.kind === 'unavailable') return refuse(custody.errorCode);
      if (custody.kind === 'installed' && params.isCredentialCurrent && !await params.isCredentialCurrent()) return refuse('credential_scope_retired');
      if (actionId === 'settings.get') {
        const current = await custody.reader.readSettings(context.signal, false);
        if (!current.raw) return refuse('account_settings_content_unavailable');
        return { anchor: parsed.anchor, value: keyedOwner.read(accountSettingsParse(current.raw), key.data) };
      }
      if (custody.kind !== 'installed') return refuse('requester_account_material_unavailable');
      if (refusalOnly) return null;
      const credentials = custody.credentials;
      const requested = SettingsDeclarationActionInputSchemasV1['settings.set'].parse(input);
      if (requested.reversal || requested.expectedSettingsVersion !== undefined) return refuse('setting_conditional_mutation_unsupported');
      const change = keyedOwner.value.safeParse(requested.value);
      if (!change.success) return refuse('invalid_setting_value');
      try {
        const { updateAccountSettingsV2WithRetry } = await import("@/settings/accountSettings/updateAccountSettingsV2WithRetry");
        const result = await updateAccountSettingsV2WithRetry({ credentials, signal: context.signal,
          prepareMutation: async raw => {
            context.signal?.throwIfAborted();
            if (params.isCredentialCurrent && !await params.isCredentialCurrent()) throw new RejectedSettingMutation('credential_scope_retired');
            const patch = keyedOwner.mutate(accountSettingsParse(raw), key.data, change.data);
            if (!patch) throw new RejectedSettingMutation();
            return AccountSettingMutationV1Schema.parse({ operations: Object.entries(patch).map(([key, value]) => ({ op: 'set', key, value })) });
          },
        });
        if (result.status !== 'applied' && result.status !== 'unchanged' && result.status !== 'satisfied') {
          return refuse(`account_settings_${result.status}`, describeAccountSettingsMutationLock(result, credentials));
        }
        return { anchor: parsed.anchor, value: change.data };
      } catch (error) {
        if (error instanceof RejectedSettingMutation) return refuse(error.errorCode);
        throw error;
      }
    }
    if ('key' in parsed && parsed.key !== undefined
      && declaration.storage?.scope !== 'local'
      && !acceptsSettingsFallbackKeyV1(actionId, declaration)) return refuse('setting_key_unsupported');
    if (actionId === 'settings.invoke') return clientActionUnavailable(actionId);
    const storage = declaration.storage;
    // Platform-specific Account preferences retain their typed native refusal below.
    if (settingsDeclarationRequiresClientV1(actionId, declaration)
      && (storage?.prerequisite !== 'ui_platform' || storage.scope === 'local')) return clientActionUnavailable(actionId);
    if (!storage) return refuse('setting_not_bound');
    const target = 'target' in parsed ? parsed.target : undefined;
    if (target && (!declaration.targetKinds.includes(target.kind)
      || !await isServerProfileHomeIdentity(params.serverId ?? context.serverId ?? '', target.serverId))) {
      return { ...refuse('setting_target_mismatch'), details: { targetKinds: [...declaration.targetKinds] } };
    }
    if (storage.scope === 'team' && !target) return { ...refuse('setting_target_required'), details: { targetKinds: [...declaration.targetKinds] } };
    if (declaration.sensitive || storage.access === 'sensitive') return refuse('setting_sensitive');
    if ((actionId === 'settings.set' || actionId === 'settings.reset') && storage.access === 'read_only') return refuse('setting_read_only');
    if (storage.prerequisite === 'ui_platform') return { ...refuse('setting_value_unavailable'), details: { prerequisite: storage.prerequisite } };
    const resetValue = actionId === 'settings.reset'
      ? resolveBuiltInAccountSettingResetValueV1(declaration, 'key' in parsed ? parsed.key : undefined)
      : undefined;
    if (resetValue && !resetValue.success) return refuse('setting_reset_unsupported');
    const resetRequest = actionId === 'settings.reset' ? SettingsDeclarationActionInputSchemasV1[actionId].parse(input) : undefined;
    const { expected: resetExpected, key: _resetKey, expectedRevision: _expectedRevision, ...resetInput } = resetRequest ?? {};
    const requested = actionId === 'settings.set' ? SettingsDeclarationActionInputSchemasV1[actionId].parse(input)
      : actionId === 'settings.reset' && resetValue?.success ? SettingsDeclarationActionInputSchemasV1['settings.set'].parse({
        ...resetInput, value: resetValue.value,
      })
      : undefined;
    const ownerActionId = actionId === 'settings.reset' ? 'settings.set' : actionId;
    if (resetExpected !== undefined && storage.scope !== 'account') return refuse('setting_conditional_mutation_unsupported');
    if (storage.scope === 'home' || storage.scope === 'team') {
      if (refusalOnly) return null;
      if (resetExpected !== undefined || requested?.expectedSettingsVersion !== undefined || requested?.reversal || 'includeVersion' in parsed && parsed.includeVersion) return refuse('setting_conditional_mutation_unsupported');
      const binding = readPortableDomainSettingBindingV1(declaration);
      if (!binding) return refuse('setting_not_bound');
      const isCurrent = () => !context.signal?.aborted;
      const executeScopedOwner: typeof executeOwnerAction = async request => {
        context.signal?.throwIfAborted();
        if (params.isCredentialCurrent && !await params.isCredentialCurrent()) return refuse('credential_scope_retired');
        return executeOwnerAction(request);
      };
      const request = { actionId: ownerActionId, anchor: declaration.anchor, value: requested?.value, execute: executeScopedOwner, context, isCurrent };
      if (binding.scope === 'team') {
        if (!target || target.kind !== 'team' && target.kind !== 'team_identity_connection') return refuse('setting_target_mismatch');
        return await executeTeamSettingDeclaration({ ...request, binding, target });
      }
      if (binding.kind === 'sessionAutoFollowPreferences') return await executeSessionAutoFollowSetting({ ...request, field: binding.field });
      const read = await readHomeSettingsDeclarationOwner(executeScopedOwner, context, isCurrent);
      return await executeHomeSettingDeclaration({ ...request, key: binding.key, read });
    }
    // Session admission may use only material already bound to this exact
    // Account; it never authorizes borrowing a custodian's bearer.
    const custody = await resolveSettingsAccountCustody(context, params.credentials, installedReader);
    if (custody.kind === 'unavailable') return refuse(custody.errorCode);
    if (custody.kind === 'installed' && params.isCredentialCurrent && !await params.isCredentialCurrent()) return refuse('credential_scope_retired');
    // Writes and Automation-owned values stay with the Account credential; a token root reads Account settings only.
    const credentials = custody.kind === 'installed' ? custody.credentials : undefined;
    if (requested && !credentials) return refuse('requester_account_material_unavailable');
    if (refusalOnly) return null;
    if (storage.kind === 'automationSettings') {
      if (!credentials) return refuse('requester_account_material_unavailable');
      if (resetExpected !== undefined || requested?.expectedSettingsVersion !== undefined || requested?.reversal || 'includeVersion' in parsed && parsed.includeVersion) return refuse('setting_conditional_mutation_unsupported');
      if (storage.field !== 'maxActiveRunsPerMachine' && storage.field !== 'runRetention') return refuse('setting_not_bound');
      const { createCliAutomationSettingsDeclarationAction } = await import("./automationSettingsAction");
      return await createCliAutomationSettingsDeclarationAction({ credentials, serverId: params.serverId,
        serverHttpBaseUrl: params.serverHttpBaseUrl, isCredentialCurrent: params.isCredentialCurrent })({
        actionId: ownerActionId, anchor: declaration.anchor, field: storage.field, value: requested?.value, signal: context.signal,
      });
    }
    const ordinaryBinding = hasBuiltInAccountSettingBindingV1(declaration);
    const portableBinding = readPortableAccountSettingBindingV1(declaration);
    const preparedBinding = portableBinding && 'prepare' in portableBinding ? portableBinding : undefined;
    const scalarCatalogBinding = readPortableCatalogAccountSettingBindingV1<AccountSettings>(declaration);
    const voiceContext = !ordinaryBinding && !scalarCatalogBinding
      ? voiceBindingContext : undefined;
    const voicePersistence = voiceContext ? createVoiceSettingsPersistenceOwner({ voiceOwner: voiceContext.owner }) : undefined;
    const catalogBinding = scalarCatalogBinding ?? (voiceContext
      ? readPortableCatalogAccountSettingBindingV1<AccountSettings>(declaration, voiceContext) : null);
    if (!catalogBinding && !ordinaryBinding) return refuse('setting_not_bound');
    const isCatalogCurrent = () => !context.signal?.aborted && voiceContext?.isCurrent?.() !== false;
    const projectAccount = (raw: Readonly<Record<string, unknown>>): AccountSettings => {
      const parsed = accountSettingsParse(raw);
      return voicePersistence ? { ...parsed, ...voicePersistence.projectVoiceSettingsIntoRuntimeSettings({ parsed, raw }) } : parsed;
    };
    const readValue = (raw: Readonly<Record<string, unknown>>) => {
      const settings = projectAccount(raw);
      return catalogBinding ? catalogBinding.read(settings) : readBuiltInAccountSettingValueV1(declaration, settings);
    };
    if (requested && credentials) {
      const value = catalogBinding ? catalogBinding.parse(requested.value) : parseBuiltInAccountSettingValueV1(declaration, requested.value);
      if (!value.success) return refuse('invalid_setting_value');
      const { createCliSettingsCatalogServices } = await import('./settingsCatalogServices');
      const initial = catalogBinding?.prepare || preparedBinding ? await readRefreshedSettings(credentials, context.signal) : undefined;
      if (initial && (initial.source === 'none' || !initial.rawSettings)) return refuse('account_settings_content_unavailable');
      const catalogServices = createCliSettingsCatalogServices({ credentials, signal: context.signal, serverId: params.serverId,
        expectedAccountId: readAccountIdFromToken(credentials.token) ?? undefined, voiceOwner: voiceContext?.owner,
        savedSecretOperationContext: params.savedSecretOperationContext,
        ...(readMachineAgentProjection ? { readMachineAgentProjection: (machineId, signal) =>
          readMachineAgentProjection(machineId, { ...context, ...(signal ? { signal } : {}) }) } : {}),
      });
      const preparedCatalogMutation = catalogBinding?.prepare && initial?.rawSettings
        ? await catalogBinding.prepare(projectAccount(initial.rawSettings), value.value,
          catalogServices,
          { signal: context.signal, isCurrent: isCatalogCurrent }) : undefined;
      if (catalogBinding?.prepare && !preparedCatalogMutation) return refuse('setting_value_unavailable');
      const preparedAccount = preparedBinding && initial?.rawSettings
        ? await preparedBinding.prepare(projectAccount(initial.rawSettings), value.value, {
          ...catalogServices,
          // The executor admitted this Settings Action before dispatch, including
          // a waiver. Transport acknowledgements must not add another approval floor.
          confirmProviderStateSharingRiskAgents: async () => true,
        },
          { signal: context.signal, isCurrent: isCatalogCurrent }) : undefined;
      if (preparedAccount && preparedAccount.status !== 'prepared') {
        if (preparedAccount.status === 'confirmation_required') return { ...refuse('provider_state_sharing_confirmation_required'),
          details: { agentIds: [...preparedAccount.agentIds] } };
        return refuse(preparedAccount.status === 'invalid_value' ? 'invalid_setting_value'
          : preparedAccount.status === 'cancelled' ? 'cancelled' : 'setting_value_unavailable');
      }
      const prepareMutation = async (raw: Readonly<Record<string, unknown>>) => {
        context.signal?.throwIfAborted();
        if (params.isCredentialCurrent && !await params.isCredentialCurrent()) throw new RejectedSettingMutation('credential_scope_retired');
        if (!isCatalogCurrent() || !await catalogServices.isCurrent()) throw new RejectedSettingMutation('setting_value_unavailable');
        context.signal?.throwIfAborted();
        if (params.isCredentialCurrent && !await params.isCredentialCurrent()) throw new RejectedSettingMutation('credential_scope_retired');
        const settings = projectAccount(raw);
        const delta = preparedAccount?.status === 'prepared' ? preparedAccount.mutate(settings)
          : catalogBinding ? preparedCatalogMutation ? preparedCatalogMutation(settings)
          : catalogBinding.mutate(settings, value.value) : buildBuiltInAccountSettingMutationV1(declaration, raw, value.value);
        if (!delta) throw new RejectedSettingMutation('setting_value_unavailable');
        const [{ getActiveAccountSettingsSnapshot }, { resolveAccountSettingsScopeKey }, { readProviderSettingsForCli }] = await Promise.all([import("@/settings/accountSettings/activeAccountSettingsSnapshot"), import("@/settings/accountSettings/accountSettingsScopeKey"), import("@/providers/settings/read")]);
        const snapshot = getActiveAccountSettingsSnapshot();
        const providerSettings = voicePersistence && snapshot?.scopeKey === resolveAccountSettingsScopeKey(credentials)
          && snapshot.providerConnectionsCatalog?.status === 'ready' ? readProviderSettingsForCli(snapshot).settings : null;
        const persisted = voicePersistence && Object.hasOwn(delta, 'voice')
          ? voicePersistence.projectVoiceSettingsServerDelta(voicePersistence.normalizeVoiceSettingsLocalDelta(delta, settings), raw, providerSettings)
          : { delta, removedPersistedKeys: [] };
        // Only a declaration that is its whole Account key may drop the key; a bound one keeps the choices beside it.
        const ownsKey = !portableBinding && !catalogBinding && !storage.path?.length;
        const operations = [
          ...Object.entries(persisted.delta).map(([key, value]) =>
            resetExpected !== undefined && storage.key === key && ownsKey
              ? { op: 'reset', key } : { op: 'set', key, value }),
          ...persisted.removedPersistedKeys.map(key => ({ op: 'reset', key })),
        ];
        return operations.length ? AccountSettingMutationV1Schema.parse({ operations }) : null;
      };
      try {
        if (requested.reversal || resetExpected !== undefined) {
          const { executeCliSettingMutationReversal } = await import("./settingMutationReversal");
          const reversed = await executeCliSettingMutationReversal({ declaration, requested, resetExpected,
            credentials, serverId: params.serverId, signal: context.signal, isCredentialCurrent: params.isCredentialCurrent,
            prepareMutation, readValue });
          if (!('ok' in reversed) && portableBinding === autoWaitStorage && context.authority === 'present_user') {
            void params.tellActionChoicesElsewhere?.('quotaWait');
          }
          if (actionId !== 'settings.reset' || 'ok' in reversed) return reversed;
          const { settingsVersion: _settingsVersion, ...response } = reversed;
          return response;
        }
        const { updateAccountSettingsV2WithRetry, updateAccountSettingsV2Once } = await import("@/settings/accountSettings/updateAccountSettingsV2WithRetry");
        const result = requested.expectedSettingsVersion === undefined
          ? await updateAccountSettingsV2WithRetry({ credentials, prepareMutation, signal: context.signal })
          : await updateAccountSettingsV2Once({ credentials, expectedVersion: requested.expectedSettingsVersion,
            prepareMutation, signal: context.signal });
        if (result.status !== 'applied' && result.status !== 'unchanged' && result.status !== 'satisfied') {
          return { ...refuse(`account_settings_${result.status}`, describeAccountSettingsMutationLock(result, credentials)), details: result };
        }
        if (storage.key === 'actionsSettingsV1') await renewAfterChoice(context);
        if (portableBinding === autoWaitStorage && context.authority === 'present_user') void params.tellActionChoicesElsewhere?.('quotaWait');
        return { anchor: declaration.anchor, value: value.value,
          ...(requested.expectedSettingsVersion === undefined ? {} : { settingsVersion: result.version }) };
      } catch (error) {
        if (error instanceof RejectedSettingMutation) return refuse(error.errorCode);
        if (error instanceof Error && 'code' in error && error.code === 'voice_provider_catalog_unavailable') return refuse('voice_provider_catalog_unavailable');
        throw error;
      }
    }
    const versioned = 'includeVersion' in parsed && parsed.includeVersion === true;
    const current = await custody.reader.readSettings(context.signal, versioned);
    context.signal?.throwIfAborted();
    if (custody.kind === 'installed' && params.isCredentialCurrent && !await params.isCredentialCurrent()) return refuse('credential_scope_retired');
    if (!isCatalogCurrent()) return refuse('setting_value_unavailable');
    if (!current.raw) return refuse('account_settings_content_unavailable');
    const value = readValue(current.raw);
    if (value === PORTABLE_SETTING_VALUE_UNAVAILABLE) return refuse('setting_value_unavailable');
    return { anchor: declaration.anchor, ...(value === undefined ? { unset: true as const } : { value: SettingsDeclarationValueV1Schema.parse(value) }),
      ...(current.version !== undefined ? { settingsVersion: current.version } : {}) };
  };
  // Home's typed refusal of a signed requester read passes through unchanged.
  const executeWithTypedRefusal: typeof execute = args => execute(args).catch((error: unknown) => {
    if (error instanceof SignedHomeAuthorizationHttpError) return error.failure;
    throw error;
  });
  return args => params.serverHttpBaseUrl
    ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => executeWithTypedRefusal(args)) : executeWithTypedRefusal(args);
}
