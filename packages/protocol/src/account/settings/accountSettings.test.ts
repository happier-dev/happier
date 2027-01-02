import { RecentMachinePathsSchema } from '../authoringMemory.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod/mini';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { buildSettingArtifacts } from '../../settings/registry/buildSettingArtifacts.js';
import { readReleasedFlatAgentSettingValueV1, readReleasedFlatPluginSettingValue } from './releasedFlatPluginSettings.js';

describe('released Session row layout ingress', () => {
  it.each([
    [{ sessionListDensity: 'narrow' }, 'compact'],
    [{ sessionListDensity: 'compact' }, 'calm'],
    [{ sessionListDensity: 'cozy' }, 'calm'],
    [{ sessionListDensity: 'detailed' }, 'detailed'],
    [{ compactSessionView: true, compactSessionViewMinimal: true }, 'compact'],
    [{ compactSessionView: true }, 'calm'],
    [{ compactSessionView: false }, 'detailed'],
  ] as const)('projects %j to %s', (input, preset) => {
    const settings = accountSettingsParse(input);
    expect(settings.collectionDisplayPreferencesV1.sessionWork?.rowLayout).toEqual({ preset });
    for (const key of Object.keys(input)) expect(settings).not.toHaveProperty(key);
  });

  it('keeps canonical layout and ignores retired presentation fields', () => {
    expect(accountSettingsParse({
      sessionListDensity: 'detailed', sessionListRowContextV1: false,
      sessionListIdentityDisplay: 'none', sessionListStatusWords: true,
      collectionDisplayPreferencesV1: { sessionWork: { rowLayout: { preset: 'compact' }, details: { progress: false } } },
    })).toMatchObject({
      collectionDisplayPreferencesV1: { sessionWork: { rowLayout: { preset: 'compact' } } },
      sessionListIdentityDisplay: 'none', sessionListStatusWords: true,
    });
    expect(accountSettingsParse({}).collectionDisplayPreferencesV1.sessionWork).toBeUndefined();
    expect(accountSettingsParse({
      collectionDisplayPreferencesV1: { sessionWork: { rowLayout: { preset: 'unknown' } }, artifact: { presentation: 'grid' } },
    }).collectionDisplayPreferencesV1).toEqual({ artifact: { presentation: 'grid' } });
  });
});

describe('retained tool-call preferences', () => {
  it('projects both boolean values and keeps an explicit Hidden choice', () => {
    expect(accountSettingsParse({ transcriptShowToolCalls: true }).transcriptToolCalls).toBe('shown');
    expect(accountSettingsParse({ transcriptShowToolCalls: false }).transcriptToolCalls).toBe('grouped');
    const settings = accountSettingsParse({ transcriptShowToolCalls: true, transcriptToolCalls: 'hidden' });
    expect(settings.transcriptToolCalls).toBe('hidden');
    expect(settings).not.toHaveProperty('transcriptShowToolCalls');
  });
});

import {
  ACCOUNT_SETTING_ARTIFACTS,
  ACCOUNT_SETTING_DEFINITIONS,
  AccountSettingsSchema,
  ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION,
  accountCatalogDefinition,
  accountSettingsParse,
  resolveCoordinatorKeepDefault,
  parseRetainedAccountSettingsEntitySourceV1,
  isRetiredAccountSettingsRootKey,
  isAccountSettingsReadOnlySourceKeyV1,
  DEFAULT_SESSION_HANDOFF_DEFAULTS_V1,
  isExpoPushNotificationChannelEnabled,
  readAccountSettingValueForBackendTarget,
  SessionHandoffDefaultsV1Schema,
  normalizeAttachmentsUploadsWorkspaceRelativeDir,
  resolveFilesEditorAiSuggestionPolicy,
} from './accountSettings.js';
import { BuiltInLegacyConnectedServicesDefaultAuthByAgentIdV1IngressSchema, resolveConnectedServicesProviderStateSharingPolicyV1 } from './connectedServicesSettings.js';
import {
  isActionEnabledByActionsSettings,
  type ActionEnablementContext,
  type ActionsSettingsV1,
} from '../../actions/actionSettings.js';
import type { ActionId } from '../../actions/actionIds.js';
import { MAX_PLUGIN_IDENTIFIER_BYTES } from '../../plugins/pluginId.js';
import { AccountSettingsPersistedObjectSchema } from './accountSettingsPersistedObject.js';
import { readRetainedConnectedAccountCatalogRecordV1 } from '../../connect/connectedAccountCatalogV1.js';

it('defaults Bot faces to Row and preserves the existing 0.3 opt-out', () => {
  expect(accountSettingsParse({}).botFacesLayout).toBe('row');
  expect(accountSettingsParse({ homeBotFacesEnabled: true }).botFacesLayout).toBe('row');
  expect(accountSettingsParse({ homeBotFacesEnabled: false })).toMatchObject({ botFacesLayout: 'off' });
  expect(accountSettingsParse({ homeBotFacesEnabled: false })).not.toHaveProperty('homeBotFacesEnabled');
  expect(accountSettingsParse({ botFacesLayout: 'grid', homeBotFacesEnabled: false }).botFacesLayout).toBe('grid');
});

it('preserves the explicit Inbox order and defaults missing or unknown stored choices', () => {
  expect(accountSettingsParse({}).inboxShowFirst).toBe('holding_up_work');
  expect(accountSettingsParse({ inboxShowFirst: 'future-order' }).inboxShowFirst).toBe('holding_up_work');
  expect(accountSettingsParse({ inboxShowFirst: 'oldest' }).inboxShowFirst).toBe('oldest');
});

it('links agent nicknames by default and preserves an explicit opt-out', () => {
  expect(accountSettingsParse({})).toHaveProperty('transcriptLinkAgentNames', true);
  expect(accountSettingsParse({ transcriptLinkAgentNames: false })).toHaveProperty('transcriptLinkAgentNames', false);
});

it('preserves the Account choice to ask before loading external GIFs', () => {
  expect(accountSettingsParse({}).askBeforeLoadingExternalGifs).toBe(false);
  expect(accountSettingsParse({ askBeforeLoadingExternalGifs: true }).askBeforeLoadingExternalGifs).toBe(true);
});

it('keeps hosted encrypted Workflows off until the person allows them, and only their own Action can', () => {
  expect(accountSettingsParse({}).hostedWorkflowCustodyAllowed).toBe(false);
  expect(accountSettingsParse({ hostedWorkflowCustodyAllowed: 'true' }).hostedWorkflowCustodyAllowed).toBe(false);
  expect(accountSettingsParse({ hostedWorkflowCustodyAllowed: true }).hostedWorkflowCustodyAllowed).toBe(true);
  // A declared setting can be changed by agents through `settings.set`.
  expect(JSON.stringify(BUILT_IN_SETTINGS_METADATA_V1)).not.toContain('hostedWorkflowCustody');
});

it('enables side question transcript access by default and preserves an explicit opt-out', () => {
  expect(accountSettingsParse({}).sideQuestionTranscriptAccess).toBe(true);
  expect(accountSettingsParse({ sideQuestionTranscriptAccess: false }).sideQuestionTranscriptAccess).toBe(false);
});

describe('recording Session-list privacy preference', () => {
  it('defaults retained settings to no hidden tags and retains deliberate Home-local choices', () => {
    expect(accountSettingsParse({}).sessionListHiddenTagIdsWhileRecording).toEqual({});
    expect(accountSettingsParse({ sessionListHiddenTagIdsWhileRecording: { home: ['private'] } })
      .sessionListHiddenTagIdsWhileRecording).toEqual({ home: ['private'] });
  });
});

describe('Bot motion preference', () => {
  it('defaults older documents to lively and retains each deliberate choice', () => {
    expect(accountSettingsParse({})).toHaveProperty('botMotion', 'lively');
    for (const botMotion of ['lively', 'reactions', 'still']) {
      expect(accountSettingsParse({ botMotion })).toHaveProperty('botMotion', botMotion);
    }
    expect(accountSettingsParse({ botMotion: 'unsupported' })).toHaveProperty('botMotion', 'lively');
  });
});

describe('SCM resource preferences', () => {
  it('defaults resource links to Happier and retains an explicit GitHub choice independently of create-form placement', () => {
    expect(accountSettingsParse({})).toHaveProperty('scmResourceOpenLocation', 'happier');
    expect(accountSettingsParse({ scmResourceOpenLocation: 'github', scmPullRequestPlacement: 'details' }))
      .toMatchObject({ scmResourceOpenLocation: 'github', scmPullRequestPlacement: 'details' });
    expect(accountSettingsParse({ scmResourceOpenLocation: 'unsupported' })).toHaveProperty('scmResourceOpenLocation', 'happier');
  });
});

describe('attachment workspace paths', () => {
  it('keeps formatting opt-in and reads editor intelligence preferences through the Account owner', () => {
    expect(accountSettingsParse({})).toMatchObject({ filesEditorFormatOnSave: false, filesEditorInlayHints: 'off', filesEditorSemanticHighlighting: true });
    expect(accountSettingsParse({ filesEditorFormatOnSave: true, filesEditorInlayHints: 'parameters', filesEditorSemanticHighlighting: false }))
      .toMatchObject({ filesEditorFormatOnSave: true, filesEditorInlayHints: 'parameters', filesEditorSemanticHighlighting: false });
  });
  it('uses the target attachment path rules for settings, including Windows and NUL rejection', () => {
    expect(normalizeAttachmentsUploadsWorkspaceRelativeDir(' uploads\\nested//files ')).toBe('uploads/nested/files');
    for (const path of ['C:\\uploads', 'C:uploads', 'uploads/../private', 'uploads\0private', '\\\\server\\share']) {
      expect(normalizeAttachmentsUploadsWorkspaceRelativeDir(path)).toBeNull();
    }
  });
});

describe('composer presentation preferences', () => {
  it('reads the predecessor collapsed layout as auto and admits only physical flow choices', () => {
    const predecessor = { agentInputActionBarLayout: 'collapsed', agentInputChipDensity: 'icons' };
    expect(accountSettingsParse(predecessor)).toMatchObject({ agentInputActionBarLayout: 'auto', agentInputChipDensity: 'icons' });
    expect(predecessor).toEqual({ agentInputActionBarLayout: 'collapsed', agentInputChipDensity: 'icons' });
    for (const layout of ['auto', 'wrap', 'scroll']) {
      expect(ACCOUNT_SETTING_DEFINITIONS.agentInputActionBarLayout.parseMutationValue(layout)).toMatchObject({ success: true, data: layout });
    }
    expect(ACCOUNT_SETTING_DEFINITIONS.agentInputActionBarLayout.parseMutationValue('collapsed').success).toBe(false);
    expect(Object.hasOwn(ACCOUNT_SETTING_DEFINITIONS, 'composerPromptLibraryButtonEnabled')).toBe(false);
    expect(accountSettingsParse({ composerPromptLibraryButtonEnabled: false })).not.toHaveProperty('composerPromptLibraryButtonEnabled');
  });

  it('defaults the chip layout to auto, so the composer rails scroll as in 0.2 (owner 2026-10-30)', () => {
    expect(accountSettingsParse({})).toMatchObject({ agentInputActionBarLayout: 'auto' });
  });
});

describe('Session list scalar preference ingress', () => {
  it('defaults to Projects, mirrored attention and automatic identity', () => {
    expect(accountSettingsParse({})).toMatchObject({ sessionListLayoutV1: 'projects',
      sessionListAttentionPlacementV1: 'both', sessionListIdentityDisplay: 'auto' });
  });
  it.each([
    [{ sessionListSectionModeV1: 'single', sessionListActiveGroupingV1: 'date' }, 'recent_activity'],
    [{ sessionListSectionModeV1: 'activity', sessionListActiveGroupingV1: 'date' }, 'projects'],
    [{ sessionListLayoutV1: 'projects', sessionListSectionModeV1: 'single', sessionListActiveGroupingV1: 'date' }, 'projects'],
  ])('translates the predecessor layout once before defaults: %j', (raw, expected) => {
    expect(accountSettingsParse(raw)).toHaveProperty('sessionListLayoutV1', expected);
  });
  it.each([
    [{}, 'both'],
    [{ sessionListAttentionPromotionModeV1: 'off', sessionListWorkingPlacementModeV1: 'off' }, 'inPlace'],
    [{ sessionListAttentionPromotionModeV1: 'global', sessionListWorkingPlacementModeV1: 'global' }, 'top'],
    [{ sessionListAttentionPromotionModeV1: 'global' }, 'both'],
    [{ sessionListAttentionPromotionModeV1: 'withinGroups', sessionListWorkingPlacementModeV1: 'off' }, 'both'],
    [{ sessionListAttentionPlacementV1: 'inPlace', sessionListAttentionPromotionModeV1: 'global', sessionListWorkingPlacementModeV1: 'global' }, 'inPlace'],
  ])('preserves authored placement intent without injecting a missing pair: %j', (raw, expected) => {
    expect(accountSettingsParse(raw)).toHaveProperty('sessionListAttentionPlacementV1', expected);
  });
  it('preserves authored identity and refuses new mutations of retired preferences', () => {
    for (const identity of ['avatar', 'agentLogo', 'none', 'project', 'projectWithAgent', 'agentWithTrailingProject']) {
      expect(accountSettingsParse({ sessionListIdentityDisplay: identity })).toHaveProperty('sessionListIdentityDisplay', identity);
    }
    expect(Object.hasOwn(ACCOUNT_SETTING_DEFINITIONS, 'sessionListSectionModeV1')).toBe(false);
    expect(accountSettingsParse({ sessionListSectionModeV1: 'single' })).not.toHaveProperty('sessionListSectionModeV1');
  });
});

describe('background-work attention preference', () => {
  it('defaults retained Accounts to working status and admits each explicit presentation choice', () => {
    expect(accountSettingsParse({})).toHaveProperty('sessionListBackgroundWorkAttentionModeV1', 'keepWorking');
    expect(accountSettingsParse({ sessionListBackgroundWorkAttentionModeV1: 'invalid' }))
      .toHaveProperty('sessionListBackgroundWorkAttentionModeV1', 'keepWorking');
    for (const value of ['keepWorking', 'keepWorkingUnread', 'showUnread']) {
      const stored = AccountSettingsPersistedObjectSchema.parse(JSON.parse(JSON.stringify({ sessionListBackgroundWorkAttentionModeV1: value })));
      expect(accountSettingsParse(stored)).toHaveProperty('sessionListBackgroundWorkAttentionModeV1', value);
    }
  });
});

describe('file Ask target preference', () => {
  it('defaults old Accounts to side runs and preserves an explicit new-session choice', () => {
    expect(accountSettingsParse({}).filesAskWithoutSessionTarget).toBe('detached_run');
    expect(accountSettingsParse({ filesAskWithoutSessionTarget: 'session' }).filesAskWithoutSessionTarget).toBe('session');
  });
});

describe('file editor AI suggestion policy', () => {
  it('defaults the separate next-edit model to null and retains a deliberate operation-specific selection', () => {
    const settings = accountSettingsParse({}).filesEditorAiSuggestionsV1;
    expect(settings.nextEditModelId).toBeNull();
    const selected = { ...settings, enabled: true, connectionId: 'pc_local', modelId: 'qwen:base', nextEditModelId: 'sweep:edit' };
    expect(ACCOUNT_SETTING_DEFINITIONS.filesEditorAiSuggestionsV1.parseMutationValue(selected).success).toBe(true);
    expect(accountSettingsParse({ filesEditorAiSuggestionsV1: { ...selected, futureDisplayFact: true } }).filesEditorAiSuggestionsV1)
      .toMatchObject(selected);
    expect(ACCOUNT_SETTING_DEFINITIONS.filesEditorAiSuggestionsV1.parseMutationValue({ ...selected, nextEditModelId: ' leading-space' }).success).toBe(false);
  });
  it('keeps existing Accounts off and retains exact source and privacy choices', () => {
    expect(accountSettingsParse({}).filesEditorAiSuggestionsV1).toMatchObject({
      enabled: false, connectionId: null, modelId: null, mode: 'automatic', delay: 'normal',
      excludedGlobs: ['**/.env*', '**/secrets', '**/secrets/**', '**/secrets.*'], disabledLanguageIds: [],
    });
    const policy = { enabled: true, connectionId: 'pc_local', modelId: 'coder:base', mode: 'onRequest',
      delay: 'relaxed', excludedGlobs: ['private/**'], disabledLanguageIds: ['markdown'] };
    expect(accountSettingsParse({ filesEditorAiSuggestionsV1: policy }).filesEditorAiSuggestionsV1)
      .toEqual({ ...policy, nextEditEnabled: false, nextEditModelId: null });
    expect(ACCOUNT_SETTING_DEFINITIONS.filesEditorAiSuggestionsV1.parseMutationValue({ ...policy, modelId: ' leading-space' }).success).toBe(false);
    expect(accountSettingsParse({ filesEditorAiSuggestionsV1: { ...policy, enabled: 'true' } })
      .filesEditorAiSuggestionsV1.enabled).toBe(false);
  });
  it('excludes secret files at the root and nested paths with either separator style', () => {
    const policy = accountSettingsParse({ filesEditorAiSuggestionsV1: {
      enabled: true, connectionId: 'pc_a', modelId: 'base',
    } }).filesEditorAiSuggestionsV1;
    for (const path of ['.env.local', 'config/.env.production', 'secrets', 'secrets/token', 'config/secrets.json', 'config\\secrets\\token']) {
      expect(resolveFilesEditorAiSuggestionPolicy(policy, { path, languageId: 'typescript' }), path).toBe('excluded');
    }
    expect(resolveFilesEditorAiSuggestionPolicy(policy, { path: 'src/public.ts', languageId: 'typescript' })).toBeNull();
    expect(resolveFilesEditorAiSuggestionPolicy({ ...policy, disabledLanguageIds: ['typescript'] }, { path: 'src/public.ts', languageId: 'typescript' })).toBe('language_disabled');
  });
});

describe('numeric glass tint storage', () => {
  it('reads absent and obsolete string values as 12, retaining canonical integers without clamping', () => {
    for (const value of [undefined, 'subtle', 'medium', 'strong', -1, 101, 20.5]) {
      expect(accountSettingsParse({ glassTintIntensity: value }).glassTintIntensity).toBe(12);
    }
    for (const value of [0, 12, 35, 50, 73, 100]) {
      const stored = AccountSettingsPersistedObjectSchema.parse(JSON.parse(JSON.stringify({ glassTintIntensity: value })));
      expect(accountSettingsParse(stored).glassTintIntensity).toBe(value);
      expect(ACCOUNT_SETTING_DEFINITIONS.glassTintIntensity.parseMutationValue(value)).toEqual({ success: true, data: value });
    }
    for (const value of [-1, 101, 20.5, '20']) {
      expect(ACCOUNT_SETTING_DEFINITIONS.glassTintIntensity.parseMutationValue(value).success).toBe(false);
    }
  });
});

describe('coordinator creation preferences', () => {
  it('supplies defaults for retained Account settings', () => {
    const defaults = accountSettingsParse({});
    expect(defaults).toMatchObject({
      coordinationCoordinatorRoleId: 'orchestrator',
      coordinationCoordinatorKeep: 'suggest',
      coordinationCoordinatorSuggestProjectRule: true,
      coordinationCoordinatorSuggestHomeRule: true,
      coordinationCoordinatorAnswersWorkerQuestions: true,
    });
  });
  it('suggests a list pin and preserves fixed choices', () => {
    expect(resolveCoordinatorKeepDefault('suggest')).toBe('list_pin');
    for (const keep of ['list_pin', 'none'] as const) {
      expect(resolveCoordinatorKeepDefault(keep)).toBe(keep);
    }
  });
});
import { readAcpCatalogTransferSourceV2 } from '../../acp/catalog/transferAcpCatalogV2.js';
import { applyAccountSettingMutationV1 } from './accountSettingMutationV1.js';
import { BUILT_IN_SETTINGS_METADATA_V1 } from '../../actions/settings/builtInSettingsMetadata.js';

type ActionSurface = NonNullable<ActionEnablementContext['surface']>;

function expectActionSurfaceEnabled(
  actionId: ActionId,
  settings: ActionsSettingsV1,
  surface: ActionSurface,
  expected: boolean,
) {
  expect(isActionEnabledByActionsSettings(actionId, settings, { surface })).toBe(expected);
}

function readRetainedEntitySources(raw: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(raw).map(([key, value]) => {
    const parsed = parseRetainedAccountSettingsEntitySourceV1(key, value);
    if (!parsed?.success) throw new Error(`invalid retained source: ${key}`);
    return [key, parsed.data];
  }));
}

describe('accountSettings', () => {
  it('reads every catalog preference through its stored projection without changing mutation admission', () => {
    const retained = { machineIds: ['machine-a'], retired: true };
    expect(accountSettingsParse({ machineOfflineAlertsV1: retained }).machineOfflineAlertsV1)
      .toEqual({ machineIds: ['machine-a'] });
    expect(ACCOUNT_SETTING_DEFINITIONS.machineOfflineAlertsV1.parseMutationValue(retained).success).toBe(false);
    expect(accountSettingsParse({ machineOfflineAlertsV1: { machineIds: [7], retired: true } }).machineOfflineAlertsV1)
      .toEqual({ machineIds: [] });
  });

  it('applies stored value budgets to the projected known fields while mutations measure the raw input', () => {
    const definition = accountCatalogDefinition(z.strictObject({ enabled: z.boolean() }), { enabled: false }, {
      semanticDomain: 'stored projection bounds', classification: 'preference', maximumSerializedValueBytes: 32,
    });
    const retained = { enabled: true, retired: 'x'.repeat(65_537) };
    expect(definition.parseStoredValue(retained)).toEqual({ success: true, data: { enabled: true } });
    expect(definition.parseMutationValue(retained)).toMatchObject({ success: false, reason: 'tooLarge' });
  });
  it('keeps valid stored target preferences when an unresolved container key is present', () => {
    const stored = { 'agent:happier.agent.claude/claude': false, 'agent:claude': true, 'acpBackend:review-agent': true,
      'backend:custom-acp': true, 'agent:happier.agent.custom-acp/custom-acp': true };
    const parsed = accountSettingsParse({ backendEnabledByTargetKey: stored });
    expect(parsed.backendEnabledByTargetKey).toEqual({ 'agent:happier.agent.claude/claude': false,
      'agent:happier.agent.custom-acp/custom-acp:definition:review-agent': true });
    expect(readAccountSettingValueForBackendTarget(parsed, 'backendEnabledByTargetKey', 'backend:custom-acp')).toBeUndefined();
    expect(readAccountSettingValueForBackendTarget(parsed, 'backendEnabledByTargetKey', 'agent:claude')).toBe(false);
    expect(ACCOUNT_SETTING_DEFINITIONS.backendEnabledByTargetKey.parseMutationValue({ 'backend:custom-acp': true }).success).toBe(false);
    const defaults = accountSettingsParse({
      backendCliSourcePreferenceByTargetKey: { 'backend:custom-acp': 'managed-first', 'acpBackend:review-agent': 'system-first' },
      sessionDefaultPermissionModeByTargetKey: { 'backend:custom-acp': 'yolo', 'agent:claude': 'read-only' },
      newSessionDefaultPersistenceModeByTargetKeyV1: { 'backend:custom-acp': 'direct', 'agent:claude': 'persisted' },
    });
    expect(defaults.backendCliSourcePreferenceByTargetKey).toEqual({
      'agent:happier.agent.custom-acp/custom-acp:definition:review-agent': 'system-first',
    });
    expect(defaults.sessionDefaultPermissionModeByTargetKey).toEqual({ 'agent:happier.agent.claude/claude': 'read-only' });
    expect(defaults.newSessionDefaultPersistenceModeByTargetKeyV1).toEqual({ 'agent:happier.agent.claude/claude': 'persisted' });
  });

  it('defaults agent HTML network pre-approval to allowed but recovers malformed persisted values to ask', () => {
    expect(accountSettingsParse({})).toHaveProperty('agentHtmlNetworkPolicy', 'allowed');
    for (const policy of ['allowed', 'ask', 'off']) {
      const raw = AccountSettingsPersistedObjectSchema.parse(JSON.parse(JSON.stringify({ agentHtmlNetworkPolicy: policy })));
      expect(accountSettingsParse(raw)).toHaveProperty('agentHtmlNetworkPolicy', policy);
    }
    for (const malformed of ['open', null, true, { network: 'allowed' }]) {
      expect(accountSettingsParse({ agentHtmlNetworkPolicy: malformed })).toHaveProperty('agentHtmlNetworkPolicy', 'ask');
    }
  });
  it('owns the Home atmosphere default and tolerantly opens authored preferences', () => {
    const defaults = accountSettingsParse({});
    expect(defaults).toHaveProperty('homeAtmosphere.source', 'planet');
    expect(defaults).toHaveProperty('homeAtmosphere.planet', { intensity: 'quiet', digits: true });
    const value = { source: 'picture', planet: { intensity: 'full', digits: false },
      picture: { ref: { kind: 'user', localId: 'device-picture' }, layout: 'wallpaper' },
      looks: { 'device-picture': { strength: 1.8, look: 'original', dissolve: 'ordered' } },
      showOn: ['home', 'new-session', 'projects', 'sessions'], moments: { send: false } };
    expect(accountSettingsParse({ homeAtmosphere: { ...value, future: true,
      planet: { ...value.planet, future: true }, looks: { 'device-picture': { ...value.looks['device-picture'], fade: -0.2 } } } })).toHaveProperty('homeAtmosphere', value);
  });
  it('recovers only background places to the layout default and strictly admits deliberate sets', () => {
    const base = accountSettingsParse({}).homeAtmosphere;
    const horizon = ['home', 'new-session', 'projects'];
    const everywhere = [...horizon, 'sessions', 'pages'];
    expect(base.showOn).toEqual(horizon);
    for (const layout of ['horizon', 'wallpaper'] as const) {
      const expected = layout === 'wallpaper' ? everywhere : horizon;
      for (const showOn of [undefined, ['future-place'], 'everywhere', null]) {
        const value = { ...base, source: 'picture', picture: { ...base.picture, layout }, showOn };
        expect(accountSettingsParse({ homeAtmosphere: value }).homeAtmosphere).toMatchObject({ source: 'picture', picture: { layout }, showOn: expected });
      }
    }
    for (const showOn of [[], ['pages', 'home'], everywhere]) {
      expect(ACCOUNT_SETTING_DEFINITIONS.homeAtmosphere.parseMutationValue({ ...base, showOn }).success).toBe(true);
      expect(accountSettingsParse({ homeAtmosphere: { ...base, showOn } }).homeAtmosphere.showOn).toEqual(showOn);
    }
    for (const showOn of [['future-place'], ['home', 'home'], 'everywhere']) {
      expect(ACCOUNT_SETTING_DEFINITIONS.homeAtmosphere.parseMutationValue({ ...base, showOn }).success).toBe(false);
    }
  });
  it('retains only explicitly chosen night hours and rejects an empty or invalid window', () => {
    expect(accountSettingsParse({}).usageNightHoursV1).toBeNull();
    const window = { startHour: 23, endHour: 7 };
    expect(accountSettingsParse({ usageNightHoursV1: window }).usageNightHoursV1).toEqual(window);
    expect(ACCOUNT_SETTING_DEFINITIONS.usageNightHoursV1.parseMutationValue(window).success).toBe(true);
    expect(ACCOUNT_SETTING_DEFINITIONS.usageNightHoursV1.parseMutationValue({ startHour: 7, endHour: 7 }).success).toBe(false);
    expect(ACCOUNT_SETTING_DEFINITIONS.usageNightHoursV1.parseMutationValue({ startHour: 24, endHour: 7 }).success).toBe(false);
    expect(ACCOUNT_SETTING_DEFINITIONS.usageNightHoursV1.parseMutationValue(null).success).toBe(true);
  });
  it('retains a valid viewer preference map above 16 KiB in the catalog and persisted reload', () => {
    const value = { v: 1, selections: Object.fromEntries(Array.from({ length: 96 }, (_, index) => [
      `extension:.${'x'.repeat(250)}${index}`,
      { kind: 'plugin', pluginId: 'uninstalled.viewer', contributionLocalId: 'reader' },
    ])) };
    expect(new TextEncoder().encode(JSON.stringify(value)).byteLength).toBeGreaterThan(16 * 1024);
    expect(ACCOUNT_SETTING_DEFINITIONS.workspaceFileViewerPreferencesV1.parseMutationValue(value).success).toBe(true);
    const raw = AccountSettingsPersistedObjectSchema.parse(JSON.parse(JSON.stringify({ workspaceFileViewerPreferencesV1: value })));
    expect(accountSettingsParse(raw).workspaceFileViewerPreferencesV1).toEqual(value);
  });

  it('refuses newly written model price cycles through canonical aliases and preserves stored rates', () => {
    const rates = { kind: 'rates', inputUsdPerMillion: 1, outputUsdPerMillion: 2 };
    const retained = {
      'claude-haiku-4-5': { kind: 'map', modelId: 'claude-haiku-4-5-20251001' },
      'private-model': rates,
    };
    const definition = ACCOUNT_SETTING_DEFINITIONS.usageModelPriceOverridesV1;
    expect(accountSettingsParse({ usageModelPriceOverridesV1: retained }).usageModelPriceOverridesV1).toEqual(retained);
    expect(definition.parseMutationValue(retained)).toMatchObject({ success: false, reason: 'invalidValue' });
    const recovered = { ...retained, 'claude-haiku-4-5': { kind: 'map', modelId: 'private-model' } };
    expect(definition.parseMutationValue(recovered)).toEqual({ success: true, data: recovered });
  });

  it('stores only deliberate Coach preferences and leaves suppression state to the Coach KV owner', () => {
    const configured = { v: 1, disabledChecks: ['mcp_overhead', 'outside_usage'], modelSuggestion: 'complete_only' };
    expect(accountSettingsParse({ usageCoachPreferencesV1: configured }).usageCoachPreferencesV1).toEqual(configured);
    expect(accountSettingsParse({}).usageCoachPreferencesV1).toEqual({ v: 1, disabledChecks: [], modelSuggestion: 'suggest_with_estimates' });
    expect(ACCOUNT_SETTING_DEFINITIONS.usageCoachPreferencesV1.parseMutationValue(configured).success).toBe(true);
    expect(ACCOUNT_SETTING_DEFINITIONS.usageCoachPreferencesV1.parseMutationValue({ ...configured, suppressions: [] }).success).toBe(false);
    expect(ACCOUNT_SETTING_DEFINITIONS.usageCoachPreferencesV1.parseMutationValue({ ...configured, disabledChecks: ['invented'] }).success).toBe(false);
  });
  it('keeps quota advice opt-in and round-trips authored personal and qualified pool targets without changing recovery policy', () => {
    const defaults = accountSettingsParse({});
    expect(defaults.usageQuotaNotificationsV1).toEqual({ v: 1, pace: false, reset: false, unused: false,
      almostOutRemainingFraction: null, endingBeforeMs: null, creditExpiryBeforeMs: null });
    expect(defaults.usagePacingTargetsV1).toEqual([]);
    const targets = [{ id: 'personal', scope: { kind: 'personal' }, utilizationFraction: 1.2 },
      { id: 'pool', scope: { kind: 'pool', group: { service: { pluginId: 'acme.accounts', localId: 'api' }, groupId: 'work' } },
        meterId: 'weekly', utilizationFraction: 0.6 }];
    const parsed = accountSettingsParse({ usagePacingTargetsV1: targets,
      usageQuotaNotificationsV1: { pace: true, reset: true, endingBeforeMs: 3600000, creditExpiryBeforeMs: 86400000 } });
    expect(parsed.usagePacingTargetsV1).toEqual(targets);
    expect(parsed.usageQuotaNotificationsV1).toMatchObject({ pace: true, reset: true, endingBeforeMs: 3600000 });
    expect(parsed.usageLimitRecoverySettingsV1).toEqual(defaults.usageLimitRecoverySettingsV1);
    expect(ACCOUNT_SETTING_DEFINITIONS.usagePacingTargetsV1.parseMutationValue(targets).success).toBe(true);
    expect(ACCOUNT_SETTING_DEFINITIONS.usageQuotaNotificationsV1.parseMutationValue({ v: 1, endingBeforeMs: -1 }).success).toBe(false);
  });
  it.each([
    'remoteHostsV1', 'notificationChannelsV1', 'connectedServicesProfileLabelByKey',
    'connectedServicesCollapsedItemKeysV1', 'connectedServicesDefaultAuthPoolAdoptionDismissedByKey', 'dismissedCLIWarnings',
  ])('keeps retained private catalog source %s out of the current preference facade', (root) => {
    const raw = { [root]: { legacy: 'retained-import-only' },
      notificationsSettingsV1: { pushEnabled: false },
      connectedServicesQuotaPinnedMeterIdsByKey: { 'service/account': ['quota'] } };
    const persisted = AccountSettingsPersistedObjectSchema.parse(raw);
    const parsed = accountSettingsParse(persisted);
    // Raw transfer/history cleanup needs its own proven destination authority;
    // a generic retired-root classification would discard untransferred data.
    expect(isRetiredAccountSettingsRootKey(root)).toBe(false);
    expect(Object.hasOwn(parsed, root)).toBe(false);
    expect(Object.hasOwn(ACCOUNT_SETTING_DEFINITIONS, root)).toBe(false);
    expect(persisted).toEqual(raw);
    expect(parsed.notificationsSettingsV1.pushEnabled).toBe(false);
    expect(parsed.connectedServicesQuotaPinnedMeterIdsByKey).toEqual({ 'service/account': ['quota'] });
  });

  it('keeps MCP source entities out of the current facade while retaining genuine strict policy', () => {
    const parsed = accountSettingsParse({ mcpServersSettingsV1: { v: 1, strictMode: false, servers: [], bindings: [] },
      mcpServersStrictMode: true });
    expect(Object.hasOwn(parsed, 'mcpServersSettingsV1')).toBe(false);
    expect(Object.hasOwn(ACCOUNT_SETTING_DEFINITIONS, 'mcpServersSettingsV1')).toBe(false);
    expect(parsed.mcpServersStrictMode).toBe(true);
  });

  it('keeps configured ACP definitions out of preferences without destroying the complete predecessor import source', () => {
    // Genuine predecessor v2 fields: 0.2 c03f1e9625ec924bfadde207eacd1b28530a8af0,
    // packages/protocol/src/acpCatalog/settingsV1.ts.
    const raw = { acpCatalogSettingsV1: { v: 2, backends: [{
      id: 'review-bot', name: 'review-bot', title: 'Review Bot', command: 'review-bot',
      env: { TOKEN: { t: 'savedSecret', secretId: 'personal-token' } }, createdAt: 1, updatedAt: 2,
    }] }, notificationsSettingsV1: { pushEnabled: false } };
    const persisted = AccountSettingsPersistedObjectSchema.parse(raw);
    const parsed = accountSettingsParse(persisted);

    expect(Object.hasOwn(parsed, 'acpCatalogSettingsV1')).toBe(false);
    expect(Object.hasOwn(accountSettingsParse({}), 'acpCatalogSettingsV1')).toBe(false);
    expect(Object.hasOwn(ACCOUNT_SETTING_DEFINITIONS, 'acpCatalogSettingsV1')).toBe(false);
    expect(isRetiredAccountSettingsRootKey('acpCatalogSettingsV1')).toBe(false);
    expect(parsed.notificationsSettingsV1.pushEnabled).toBe(false);
    expect(persisted).toEqual(raw);
    expect(readAcpCatalogTransferSourceV2({ rawSettings: persisted, sourceSettingsVersion: 7 }))
      .toMatchObject({ status: 'ready', sourceSettingsVersion: 7,
        definitions: [expect.objectContaining({ id: 'review-bot', launch: { kind: 'command', command: 'review-bot', args: [] } })],
        references: [{ path: 'backends[0].env.TOKEN', secretId: 'personal-token' }] });
    expect(persisted).toEqual(raw);
  });

  it('keeps transferred Connected sources read-only and preserves the service-level preference', () => {
    const service = { pluginId: 'acme.connected', localId: 'cloud' };
    const consumer = { pluginId: 'acme.agent', localId: 'coding' };
    const configurations = { v: 1, entries: [{ service, modeId: 'api', revision: 'revision-1',
      values: { region: 'eu' }, secretRefs: {} }], futureMetadata: { retained: true } };
    const purposes = { v: 1, bindings: [{ purpose: { consumer, purpose: 'model-api' },
      target: { kind: 'group', service, groupId: 'work' } }], futureMetadata: { retained: true } };
    // Keep released carrier content available for an absent catalog to import.
    const ordinaryDefaults = { v: 1, bindingsByAgentId: { codex: { v: 1, bindingsByServiceId: {
      'openai-codex': { source: 'connected', selection: 'group', groupId: 'codex-main' },
    } } } };
    const additionalDefaults = { v: 1, futureCarrier: true, bindingsByAgentId: { agy: { v: 1, futureAgent: true, bindingsByServiceId: {
      antigravity: { source: 'connected', selection: 'profile', profileId: 'google-work', futureSelection: true },
    } } } };
    const raw = { connectedAccountServiceConfigurationsV1: configurations,
      connectedAccountPurposeBindingsV1: purposes, connectedServicesDefaultAuthByAgentIdV1: ordinaryDefaults,
      connectedServicesAdditionalDefaultAuthByAgentIdV1: additionalDefaults,
      connectedServicesDefaultProfileByServiceId: { github: 'work' } };
    const persisted = AccountSettingsPersistedObjectSchema.parse(raw);
    expect(persisted).toEqual(raw);
    expect(readRetainedConnectedAccountCatalogRecordV1(persisted, 'configurations')).toMatchObject({
      status: 'ready', record: { key: 'configurations', value: { v: 1, entries: configurations.entries } },
    });
    expect(readRetainedConnectedAccountCatalogRecordV1(persisted, 'purposes')).toMatchObject({
      status: 'ready', record: { key: 'purposes', value: { v: 1, bindings: purposes.bindings } },
    });
    const parsed = accountSettingsParse(persisted);
    for (const root of ['connectedAccountServiceConfigurationsV1', 'connectedAccountPurposeBindingsV1']) {
      expect(Object.hasOwn(parsed, root)).toBe(false);
      expect(Object.hasOwn(accountSettingsParse({}), root)).toBe(false);
      expect(Object.hasOwn(ACCOUNT_SETTING_DEFINITIONS, root)).toBe(false);
      expect(isRetiredAccountSettingsRootKey(root)).toBe(false);
    }
    for (const root of ['connectedServicesDefaultAuthByAgentIdV1', 'connectedServicesAdditionalDefaultAuthByAgentIdV1']) {
      expect(isAccountSettingsReadOnlySourceKeyV1(root)).toBe(true);
      expect(Object.hasOwn(parsed, root)).toBe(false);
      expect(Object.hasOwn(ACCOUNT_SETTING_DEFINITIONS, root)).toBe(false);
    }
    expect(isAccountSettingsReadOnlySourceKeyV1('connectedServicesDefaultProfileByServiceId')).toBe(false);
    expect(parsed.connectedServicesDefaultProfileByServiceId).toEqual({ github: 'work' });
    expect(persisted).toEqual(raw);
  });

  it('recovers each memory creation default independently and requires boolean mutations', () => {
    expect(accountSettingsParse({})).toMatchObject({ memoryUseInNewSessions: false, memoryUseInNewBots: true, memoryUpkeepInNewBots: true });
    expect(accountSettingsParse({ memoryUseInNewSessions: true, memoryUseInNewBots: 'invalid', memoryUpkeepInNewBots: false }))
      .toMatchObject({ memoryUseInNewSessions: true, memoryUseInNewBots: true, memoryUpkeepInNewBots: false });
    expect(accountSettingsParse({ memoryUseInNewSessions: 'invalid', memoryUseInNewBots: false, memoryUpkeepInNewBots: 'invalid' }))
      .toMatchObject({ memoryUseInNewSessions: false, memoryUseInNewBots: false, memoryUpkeepInNewBots: true });
    for (const key of ['memoryUseInNewSessions', 'memoryUseInNewBots', 'memoryUpkeepInNewBots'] as const) {
      expect(ACCOUNT_SETTING_DEFINITIONS[key].parseMutationValue('true').success).toBe(false);
      expect(ACCOUNT_SETTING_DEFINITIONS[key].parseMutationValue(false).success).toBe(true);
    }
  });
  it('shows transcript tool calls by default and preserves a saved opt-out', () => {
    expect(accountSettingsParse({}).transcriptToolCalls).toBe('shown');
    expect(accountSettingsParse({ transcriptToolCalls: 'hidden' }).transcriptToolCalls).toBe('hidden');
    expect(accountSettingsParse({ transcriptToolCalls: 'invalid' }).transcriptToolCalls).toBe('shown');
  });
  it('reads predecessor profile and secret collections beyond current write budgets without loss', () => {
    // 0.2 at 682f9f1222bc55fcfa8640d2b796b1acab1c1ac1: accountProfilesSettingDefinitions
    // uses unbounded arrays of AIBackendProfileSchema and SavedSecretSchema. These are
    // complete predecessor records, including defaults emitted by those field schemas.
    const profiles = Array.from({ length: 257 }, (_, index) => ({
      id: `profile-${index}`, name: `Profile ${index}`, environmentVariables: [],
      defaultPermissionModeByTargetKey: {}, defaultPermissionModeByAgent: {},
      defaultPersistenceModeByTargetKey: {}, defaultPersistenceModeByAgent: {},
      compatibilityByTargetKey: {}, compatibility: {}, envVarRequirements: [],
      isBuiltIn: false, defaultEnabled: true, createdAt: 1, updatedAt: 1, version: '1.0.0',
    }));
    const secrets = Array.from({ length: 257 }, (_, index) => ({
      id: `secret-${index}`, name: `Secret ${index}`, kind: 'apiKey',
      encryptedValue: { _isSecretValue: true, encryptedValue: { t: 'enc-v1', c: 'x'.repeat(600) } },
      createdAt: 1, updatedAt: 1,
    }));
    const raw = { profiles, secrets };
    expect(JSON.stringify(secrets).length).toBeGreaterThan(128 * 1024);
    const parsed = accountSettingsParse(raw);
    expect(parsed).not.toHaveProperty('profiles');
    expect(readRetainedEntitySources({ profiles }).profiles).toEqual(profiles);
    expect(parsed.secrets).toEqual(secrets);
    expect(readRetainedEntitySources(JSON.parse(JSON.stringify({ profiles }))).profiles).toEqual(profiles);
    expect(accountSettingsParse(JSON.parse(JSON.stringify(parsed))).secrets).toEqual(secrets);
    expect(ACCOUNT_SETTING_DEFINITIONS).not.toHaveProperty('profiles');
    expect(ACCOUNT_SETTING_DEFINITIONS.secrets.parseMutationValue(secrets))
      .toMatchObject({ success: false, reason: 'tooLarge' });
  });

  it('preserves legacy gauge preferences until global windows are selected', () => {
    const legacy = accountSettingsParse({ sessionProviderUsageGaugeWindowMode: 'weekly' });
    expect(legacy.sessionProviderUsageGaugeWindowMode).toBe('weekly');
    expect(legacy.sessionProviderUsageGaugeWindowModes).toBeNull();
    expect(accountSettingsParse({ sessionProviderUsageGaugeWindowModes: [] }).sessionProviderUsageGaugeWindowModes).toBeNull();
    expect(accountSettingsParse({ sessionProviderUsageGaugeWindowModes: ['daily', 'weekly'] }).sessionProviderUsageGaugeWindowModes).toEqual(['daily', 'weekly']);
  });

  it('clears due reminders on open by default and preserves the manual preference', () => {
    expect(accountSettingsParse({}).sessionReminderAutoClearOnOpen).toBe(true);
    expect(accountSettingsParse({ sessionReminderAutoClearOnOpen: false }).sessionReminderAutoClearOnOpen).toBe(false);
  });

  it('defaults committed message actions on while retaining explicit opt-outs', () => {
    const keys = ['transcriptMessageCopyActionEnabled', 'transcriptMessageForkActionEnabled',
      'transcriptMessageRollbackActionEnabled', 'transcriptMessagePinActionEnabled',
      'transcriptMessageSavePromptActionEnabled', 'transcriptMessagePluginActionsEnabled',
      'transcriptMessageMakeRepeatableActionEnabled'] as const;
    const defaults = accountSettingsParse({});
    const disabled = accountSettingsParse(Object.fromEntries(keys.map((key) => [key, false])));
    for (const key of keys) {
      expect(defaults[key]).toBe(true);
      expect(disabled[key]).toBe(false);
    }
  });

  it('honors external Agent target preferences without requiring a host runtime routing id', () => {
    const identity = { pluginId: 'acme.voice', localId: 'agents/conversation' };
    const key = 'agent:acme.voice/agents/conversation';
    const settings = accountSettingsParse({ backendEnabledByTargetKey: { [key]: false } });
    expect(settings.backendEnabledByTargetKey[key]).toBe(false);
    expect(readAccountSettingValueForBackendTarget(settings, 'backendEnabledByTargetKey', key)).toBe(false);
    expect(readAccountSettingValueForBackendTarget(settings, 'backendEnabledByTargetKey', {
      kind: 'agent', identity,
    })).toBe(false);
  });

  it('defaults workspace tab sync on and preserves an explicit account opt-out', () => {
    expect(accountSettingsParse({}).workspaceTabsSyncEnabled).toBe(true);
    expect(accountSettingsParse({ workspaceTabsSyncEnabled: false }).workspaceTabsSyncEnabled).toBe(false);
    expect(accountSettingsParse({ workspaceTabsSyncEnabled: 'invalid' }).workspaceTabsSyncEnabled).toBe(true);
  });

  it('keeps the legacy tmux preference as the default terminal host while accepting first-class hosts', () => {
    expect(accountSettingsParse({}).sessionTerminalHost).toBe('legacy');
    expect(accountSettingsParse({ sessionTerminalHost: 'herdr' }).sessionTerminalHost).toBe('herdr');
    expect(accountSettingsParse({ sessionTerminalHost: 'invalid' }).sessionTerminalHost).toBe('legacy');
    const normalized = accountSettingsParse({
      sessionTmuxByMachineId: {
        machine: {
          useTmux: false,
          terminalHost: 'zellij',
          sessionName: 'happy',
          isolated: true,
          tmpDir: null,
        },
      },
    });
    expect(normalized.sessionTerminalHostByMachineId).toEqual({ machine: 'zellij' });
    expect(normalized.sessionTmuxByMachineId.machine).toEqual({
      useTmux: false, sessionName: 'happy', isolated: true, tmpDir: null,
    });
    expect(accountSettingsParse({}).sessionTerminalHostByMachineId).toEqual({});
    expect(accountSettingsParse({
      sessionTerminalHostByMachineId: {},
      sessionTmuxByMachineId: { machine: { useTmux: false, terminalHost: 'herdr', sessionName: '', isolated: false, tmpDir: null } },
    }).sessionTerminalHostByMachineId).toEqual({});
  });

  it('owns tolerant ordered semantic reminder presets as an account preference', () => {
    const longLabel = `A detailed reminder preset ${'with useful context '.repeat(12)}`.trim();
    expect(longLabel.length).toBeGreaterThan(80);
    expect(accountSettingsParse({}).sessionReminderPresetsV1).toEqual([]);
    const parsed = accountSettingsParse({ sessionReminderPresetsV1: [
      { rule: { kind: 'relative_day', daysAhead: 1, minuteOfDay: 840 }, label: longLabel },
      { rule: { kind: 'next_calendar_weekday', weekday: 0, minuteOfDay: 540 } },
      { rule: { kind: 'next_calendar_weekday', weekday: 0, weeksAhead: 2, minuteOfDay: 540 } },
      { rule: { kind: 'next_calendar_weekday', weekday: 0, weeksAhead: 0, minuteOfDay: 540 } },
      { rule: { kind: 'next_weekday', weekday: 9, minuteOfDay: 840 } },
    ] });
    expect(parsed.sessionReminderPresetsV1).toEqual([
      { rule: { kind: 'relative_day', daysAhead: 1, minuteOfDay: 840 }, label: longLabel },
      { rule: { kind: 'next_calendar_weekday', weekday: 0, minuteOfDay: 540 } },
      { rule: { kind: 'next_calendar_weekday', weekday: 0, weeksAhead: 2, minuteOfDay: 540 } },
    ]);
    expect(accountSettingsParse(JSON.parse(JSON.stringify(parsed))).sessionReminderPresetsV1)
      .toEqual(parsed.sessionReminderPresetsV1);

    const definition = ACCOUNT_SETTING_DEFINITIONS.sessionReminderPresetsV1;
    expect(definition.maximumSerializedValueBytes).toBe(16 * 1024);
    expect(definition.parseMutationValue([{ rule: { kind: 'relative_day', daysAhead: 1, minuteOfDay: 840 }, label: 'x'.repeat(16 * 1024) }]))
      .toMatchObject({ success: false, reason: 'tooLarge' });
  });
  it('defaults execution-run parent completion notifications off and accepts an explicit value', () => {
    expect(accountSettingsParse({}).executionRunsNotifyParentOnCompletionDefault).toBe(false);
    expect(accountSettingsParse({ executionRunsNotifyParentOnCompletionDefault: true }).executionRunsNotifyParentOnCompletionDefault).toBe(true);
  });
  it('requires explicit opt-in to disclose remote alert policy', () => {
    expect(accountSettingsParse({}).sessionRemoteAlertsEnabled).toBe(false);
    expect(accountSettingsParse({ sessionRemoteAlertsEnabled: true }).sessionRemoteAlertsEnabled).toBe(true);
    expect(accountSettingsParse({ sessionRemoteAlertsEnabled: false }).sessionRemoteAlertsEnabled).toBe(false);
    expect(accountSettingsParse({ sessionRemoteAlertsEnabled: 'true' }).sessionRemoteAlertsEnabled).toBe(false);
  });

  it('owns the current schema version for a blank Account Settings document', () => {
    expect(ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION).toBe(9);
    expect(accountSettingsParse({}).schemaVersion).toBe(ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION);
  });

  it('projects the UI feature-toggle default through the canonical Protocol snapshot', () => {
    expect(accountSettingsParse({}).featureToggles).toEqual({});
  });

  it('defaults an omitted session-list layout to the single Projects view', () => {
    expect(accountSettingsParse({}).sessionListLayoutV1).toBe('projects');
    expect(accountSettingsParse({ sessionListSectionModeV1: 'activity' }).sessionListLayoutV1).toBe('projects');
  });

  it('omits predecessor run guidance controls from the current settings catalog', () => {
    expect(ACCOUNT_SETTING_DEFINITIONS).not.toHaveProperty('executionRunsGuidanceEnabled');
    expect(ACCOUNT_SETTING_DEFINITIONS).not.toHaveProperty('executionRunsGuidanceMaxChars');
  });

  it('retains the deliberate MCP binding from a Crew entry with obsolete software progress', () => {
    expect(accountSettingsParse({ crewRecipientChoicesV1: { crew: {
      mcpServers: [{ key: 'search', serverId: 'account-server' }],
      software: [{ machineId: 'machine', choices: [{ key: 'lint', action: 'skip' }] }],
    } } }).crewRecipientChoicesV1).toEqual({ crew: {
      mcpServers: [{ key: 'search', serverId: 'account-server' }],
    } });
  });

  it('retains the deliberate MCP binding from a Crew entry with obsolete software progress', () => {
    expect(accountSettingsParse({ crewRecipientChoicesV1: { crew: {
      mcpServers: [{ key: 'search', serverId: 'account-server' }],
      software: [{ machineId: 'machine', choices: [{ key: 'lint', action: 'skip' }] }],
    } } }).crewRecipientChoicesV1).toEqual({ crew: {
      mcpServers: [{ key: 'search', serverId: 'account-server' }],
    } });
  });

  it('keeps valid machine-bound recent paths, including long predecessor values, when sibling rows are malformed', () => {
    const longRetainedPath = 'x'.repeat(16 * 1024 + 1);
    const recentMachinePaths = [
      { machineId: 'machine-1', path: '/workspace/project' },
      { machineId: 'machine-2', path: '/workspace/secondary', ignoredByCurrentSchema: true },
      { machineId: '', path: '/workspace/missing-machine' },
      { machineId: 'machine-3', path: '' },
      { machineId: 'machine-4', path: longRetainedPath },
      'legacy-path-without-machine',
    ];

    expect(RecentMachinePathsSchema.parse(recentMachinePaths)).toEqual([
      { machineId: 'machine-1', path: '/workspace/project' },
      { machineId: 'machine-2', path: '/workspace/secondary' },
      { machineId: 'machine-4', path: longRetainedPath },
    ]);
    expect(RecentMachinePathsSchema.parse('not-an-array')).toEqual([]);
  });

  it('retires authoring-memory keys from the active settings catalog and effective projection', () => {
    for (const key of ['recentMachinePaths', 'lastUsedProfile', 'lastEngineSelectionsByScopeV1']) {
      expect(ACCOUNT_SETTING_DEFINITIONS).not.toHaveProperty(key);
      expect(accountSettingsParse({ [key]: 'legacy-value', futureRoot: true })).not.toHaveProperty(key);
    }
    expect(accountSettingsParse({ rememberLastEngineSelectionsV1: false }).rememberLastEngineSelectionsV1).toBe(false);
  });

  it('drops retired Account roots while preserving a safe forward-compatible root', () => {
    const parsed = accountSettingsParse({
      // 0.2 persisted this preference and may send it beside live Account settings.
      showEnvironmentBadge: false,
      showFlavorIcons: false,
      expUsageReporting: true,
      experimentalFeatureToggles: { automations: true },
      sessionMruOrderV1: ['server-a:session-a'],
      multiServerProfiles: [{ id: 'old-group' }],
      activeServerTargetKind: 'group',
      transcriptMessageTimestampsEnabled: true,
      futureAccountSetting: { preserve: true },
    }) as Record<string, unknown>;

    expect(parsed).not.toHaveProperty('expUsageReporting');
    expect(parsed).not.toHaveProperty('showEnvironmentBadge');
    expect(parsed.showFlavorIcons).toBe(false);
    expect(parsed).not.toHaveProperty('experimentalFeatureToggles');
    expect(parsed).not.toHaveProperty('sessionMruOrderV1');
    expect(parsed).not.toHaveProperty('multiServerProfiles');
    expect(parsed).not.toHaveProperty('activeServerTargetKind');
    expect(parsed).not.toHaveProperty('transcriptMessageTimestampsEnabled');
    expect(parsed.futureAccountSetting).toEqual({ preserve: true });
  });

  it('ignores 0.2 shortcut gates while preserving individual command preferences', () => {
    // ../0.2 4df6e9e1a1c50c60a470da7324adcced4b6eec28 stores these booleans.
    const stored = AccountSettingsPersistedObjectSchema.parse({
      commandPaletteEnabled: false,
      keyboardShortcutsV2Enabled: false,
      keyboardShortcutDisabledCommandIdsV1: ['commandPalette.open'],
      keyboardShortcutOverridesV1: { 'session.new': [{ binding: 'Mod+Alt+N' }] },
    });
    const parsed = accountSettingsParse(stored);
    expect(parsed).not.toHaveProperty('commandPaletteEnabled');
    expect(parsed).not.toHaveProperty('keyboardShortcutsV2Enabled');
    expect(parsed.keyboardShortcutDisabledCommandIdsV1).toEqual(['commandPalette.open']);
    expect(parsed.keyboardShortcutOverridesV1).toEqual({ 'session.new': [{ binding: 'Mod+Alt+N' }] });
    expect(ACCOUNT_SETTING_DEFINITIONS).not.toHaveProperty('commandPaletteEnabled');
    expect(ACCOUNT_SETTING_DEFINITIONS).not.toHaveProperty('keyboardShortcutsV2Enabled');
  });

  it('retains valid keyboard and SavedSecret rows when sibling rows are malformed', () => {
    const parsed = accountSettingsParse({
      keyboardShortcutDisabledCommandIdsV1: ['commandPalette.open', '', 123],
      keyboardShortcutOverridesV1: {
        'commandPalette.open': [
          { binding: 'Mod+K', conflictScope: 'global', nativeConsumable: false },
        ],
        'bad.command': [{ binding: '' }, { nope: true }],
      },
      secrets: [
        {
          id: 'secret-1',
          name: 'My Secret',
          kind: 'apiKey',
          encryptedValue: { _isSecretValue: true, value: 'abc' },
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: '',
          name: '',
          kind: 'apiKey',
          encryptedValue: { _isSecretValue: true, value: 'def' },
          createdAt: 2,
          updatedAt: 2,
        },
      ],
    });

    expect(parsed.keyboardShortcutDisabledCommandIdsV1).toEqual(['commandPalette.open']);
    expect(parsed.keyboardShortcutOverridesV1).toEqual({
      'commandPalette.open': [{ binding: 'Mod+K', conflictScope: 'global', nativeConsumable: false }],
    });
    expect(parsed.secrets).toEqual([
      expect.objectContaining({ id: 'secret-1', name: 'My Secret' }),
    ]);
  });

  it('returns a parsed catalog default without reparsing transformed output', () => {
    const definition = accountCatalogDefinition(
      z.pipe(z.number(), z.transform((value) => value + 1)),
      1,
      {
        semanticDomain: 'test default semantics',
        classification: 'preference',
        maximumSerializedValueBytes: 1024,
      },
    );

    const artifacts = buildSettingArtifacts({ example: definition });
    expect(artifacts.defaults.example).toBe(2);
    expect(definition.default).toBe(2);
    expect(definition.schema.parse(undefined)).toBe(2);
    expect(definition.schema.parse('invalid')).toBe(2);
  });

  it('projects stored additive fields without letting recovery defaults admit malformed retained values', () => {
    const definition = accountCatalogDefinition(z.catch(z.strictObject({ enabled: z.boolean() }), { enabled: false }),
      { enabled: false }, { semanticDomain: 'test retained validation', classification: 'preference',
        maximumSerializedValueBytes: 1024 });
    expect(definition.parseStoredValue({ enabled: true, future: true }))
      .toEqual({ success: true, data: { enabled: true } });
    expect(definition.parseMutationValue({ enabled: true, future: true })).toMatchObject({ success: false });
    expect(definition.parseStoredValue({ enabled: 'true', future: true })).toMatchObject({ success: false });
  });

  it('defaults sparse new-session wizard presentation overrides and retains only supported values', () => {
    expect(ACCOUNT_SETTING_DEFINITIONS.newSessionWizardSectionPresentationV1.default).toEqual({});
    expect(accountSettingsParse({
      newSessionWizardSectionPresentationV1: {
        models: 'dropdown',
        machines: 'list',
        unknown: 'dropdown',
        paths: 'grid',
      },
    }).newSessionWizardSectionPresentationV1).toEqual({
      models: 'dropdown',
      machines: 'list',
    });
  });

  it('owns the account-synced ordinary New Session draft entry preference', () => {
    expect(ACCOUNT_SETTING_DEFINITIONS.newSessionDraftEntryMode.default).toBe('resumePrevious');
    expect(accountSettingsParse({}).newSessionDraftEntryMode).toBe('resumePrevious');
    expect(accountSettingsParse({ newSessionDraftEntryMode: 'alwaysFresh' }).newSessionDraftEntryMode)
      .toBe('alwaysFresh');
    expect(accountSettingsParse({ newSessionDraftEntryMode: 'recentDraft' }).newSessionDraftEntryMode)
      .toBe('resumePrevious');
  });

  it('accepts bounded relative session-handoff glob defaults and rejects private path or credential material', () => {
    const relativeGlobs = Array.from({ length: 64 }, (_, index) => `ignored/${index}/**/*`);
    const valid = SessionHandoffDefaultsV1Schema.safeParse({
      ignoredIncludeGlobs: relativeGlobs,
      directTargetMode: 'convert_to_persisted',
    });
    expect(valid.success).toBe(true);

    const invalidPath = accountSettingsParse({
      sessionHandoffDefaultsV1: {
        ignoredIncludeGlobs: ['/private/worktree/**/*'],
      },
    });
    expect(invalidPath.sessionHandoffDefaultsV1.ignoredIncludeGlobs).toEqual([]);

    const invalidSecret = accountSettingsParse({
      sessionHandoffDefaultsV1: {
        ignoredIncludeGlobs: ['safe/**/*'],
        sourcePayload: { bearerToken: 'do-not-persist' },
      },
    });
    expect(invalidSecret.sessionHandoffDefaultsV1.ignoredIncludeGlobs).toEqual(['safe/**/*']);
    expect(invalidSecret.sessionHandoffDefaultsV1).not.toHaveProperty('sourcePayload');
    const authoredSecret = { ignoredIncludeGlobs: ['safe/**/*'], sourcePayload: { bearerToken: 'do-not-persist' } };
    expect(SessionHandoffDefaultsV1Schema.safeParse(authoredSecret).success).toBe(false);
    expect(ACCOUNT_SETTING_DEFINITIONS.sessionHandoffDefaultsV1.parseMutationValue(authoredSecret).success).toBe(false);
  });

  it('reads but does not rewrite retired UI-owned workspace relationship identity', () => {
    expect(SessionHandoffDefaultsV1Schema.parse({
      v: 1,
      workspaceSyncMode: 'keep_synced',
      workspaceSyncRelationshipId: 'legacy-relationship-id',
    })).toEqual({
      v: 1,
      workspaceSyncMode: 'keep_synced',
      includeIgnoredMode: 'exclude',
      ignoredIncludeGlobs: [],
      directTargetMode: 'keep_direct',
    });
    expect(DEFAULT_SESSION_HANDOFF_DEFAULTS_V1).not.toHaveProperty('workspaceSyncRelationshipId');
  });

  it('defaults a new handoff workspace choice to Keep updated without overriding persisted choices', () => {
    expect(DEFAULT_SESSION_HANDOFF_DEFAULTS_V1.workspaceSyncMode).toBe('keep_synced');
    expect(SessionHandoffDefaultsV1Schema.parse({}).workspaceSyncMode).toBe('keep_synced');
    expect(SessionHandoffDefaultsV1Schema.parse({ workspaceSyncMode: 'none' }).workspaceSyncMode).toBe('none');
    expect(SessionHandoffDefaultsV1Schema.parse({ workspaceSyncMode: 'copy_once' }).workspaceSyncMode).toBe('copy_once');
  });

  it('ratifies the session-handoff glob count, per-item, and aggregate ceilings independently', () => {
    // Each vector below violates exactly one ceiling and satisfies the other two,
    // so a ceiling that stopped being enforced cannot hide behind a sibling.
    const glob = (bytes: number) => `ignored/${'x'.repeat(bytes - 'ignored/'.length)}`;
    const parseGlobs = (ignoredIncludeGlobs: readonly string[]) =>
      SessionHandoffDefaultsV1Schema.safeParse({ ignoredIncludeGlobs }).success;

    const overCount = Array.from({ length: 65 }, (_, index) => `ignored/${index}`);
    expect(overCount.every((entry) => entry.length <= 512)).toBe(true);
    expect(overCount.reduce((total, entry) => total + entry.length, 0)).toBeLessThanOrEqual(16 * 1024);
    expect(parseGlobs(overCount)).toBe(false);
    expect(parseGlobs(overCount.slice(0, 64))).toBe(true);

    expect(glob(513).length).toBe(513);
    expect(parseGlobs([glob(513)])).toBe(false);
    expect(parseGlobs([glob(512)])).toBe(true);

    // 40 x 500 bytes exceeds the 16 KiB aggregate while staying inside both the
    // 64-entry count and the 512-byte per-entry ceilings.
    const overAggregate = Array.from({ length: 40 }, (_, index) => `${glob(494)}/${String(index).padStart(3, '0')}`);
    expect(overAggregate.length).toBeLessThanOrEqual(64);
    expect(Math.max(...overAggregate.map((entry) => entry.length))).toBeLessThanOrEqual(512);
    expect(overAggregate.reduce((total, entry) => total + entry.length, 0)).toBeGreaterThan(16 * 1024);
    expect(parseGlobs(overAggregate)).toBe(false);
    expect(parseGlobs(overAggregate.slice(0, 32))).toBe(true);

    // Every rejection recovers the whole root to its canonical default through
    // the catalog rather than persisting a partially trimmed list.
    for (const ignoredIncludeGlobs of [overCount, [glob(513)], overAggregate]) {
      expect(accountSettingsParse({
        sessionHandoffDefaultsV1: { ignoredIncludeGlobs, directTargetMode: 'convert_to_persisted' },
      }).sessionHandoffDefaultsV1).toEqual(DEFAULT_SESSION_HANDOFF_DEFAULTS_V1);
    }
  });

  it('defaults usage limit recovery to asking before auto-waiting', () => {
    const parsed = accountSettingsParse({});

    expect(parsed.usageLimitRecoverySettingsV1).toEqual({
      v: 1,
      mode: 'ask',
      promptMode: 'standard',
      resumePromptMode: 'standard',
    });
  });

  it('accepts remembered usage limit auto-wait settings', () => {
    const parsed = accountSettingsParse({
      usageLimitRecoverySettingsV1: {
        v: 1,
        mode: 'auto_wait',
      },
    });

    expect(parsed.usageLimitRecoverySettingsV1).toEqual({
      v: 1,
      mode: 'auto_wait',
      promptMode: 'standard',
      resumePromptMode: 'standard',
    });
  });

  it('accepts disabled usage limit recovery resume prompts', () => {
    const parsed = accountSettingsParse({
      usageLimitRecoverySettingsV1: {
        v: 1,
        mode: 'auto_wait',
        promptMode: 'standard',
        resumePromptMode: 'off',
      },
    });

    expect(parsed.usageLimitRecoverySettingsV1).toEqual({
      v: 1,
      mode: 'auto_wait',
      promptMode: 'standard',
      resumePromptMode: 'off',
    });
  });

  it('accepts a custom resume prompt mode with trimmed custom text', () => {
    const customResumePrompt = 'Resume the exact task using the previous context. '.repeat(100).trim();
    expect(customResumePrompt.length).toBeGreaterThan(2000);
    const parsed = accountSettingsParse({
      usageLimitRecoverySettingsV1: {
        v: 1,
        mode: 'auto_wait',
        resumePromptMode: 'custom',
        customResumePrompt: `  ${customResumePrompt}  `,
      },
    });

    expect(parsed.usageLimitRecoverySettingsV1).toEqual({
      v: 1,
      mode: 'auto_wait',
      promptMode: 'standard',
      resumePromptMode: 'custom',
      customResumePrompt,
    });
  });

  it('falls back to asking for malformed usage limit recovery settings', () => {
    const parsed = accountSettingsParse({
      usageLimitRecoverySettingsV1: {
        v: 1,
        mode: 'always_switch',
      },
    });

    expect(parsed.usageLimitRecoverySettingsV1).toEqual({
      v: 1,
      mode: 'ask',
      promptMode: 'standard',
      resumePromptMode: 'standard',
    });
  });

  it('no longer materializes a sessionProviderUsageSettingsV1 default (dead duplicate of the flat gauge keys)', () => {
    const parsed = accountSettingsParse({});

    expect((parsed as Record<string, unknown>).sessionProviderUsageSettingsV1).toBeUndefined();
  });

  it('defaults pending queue draining to one message per wake', () => {
    const parsed = accountSettingsParse({});

    expect(parsed.sessionPendingQueueDrainMode).toBe('one_at_a_time');
  });

  it('defaults inactive-session resume to online-only and accepts every policy', () => {
    expect(accountSettingsParse({}).sessionInactiveResumePolicy).toBe('online_only');
    expect(accountSettingsParse({ sessionInactiveResumePolicy: 'when_available' }).sessionInactiveResumePolicy).toBe('when_available');
    expect(accountSettingsParse({ sessionInactiveResumePolicy: 'manual' }).sessionInactiveResumePolicy).toBe('manual');
    expect(accountSettingsParse({ sessionInactiveResumePolicy: 'invalid' }).sessionInactiveResumePolicy).toBe('online_only');
  });

  it('accepts drain-all pending queue mode and falls back to one-at-a-time for malformed values', () => {
    expect(accountSettingsParse({ sessionPendingQueueDrainMode: 'drain_all' }).sessionPendingQueueDrainMode).toBe('drain_all');
    expect(accountSettingsParse({ sessionPendingQueueDrainMode: 'everything' }).sessionPendingQueueDrainMode).toBe('one_at_a_time');
  });

  it('defaults pending queue delivery timing to foreground-ready and falls back for malformed values', () => {
    expect(accountSettingsParse({}).sessionPendingQueueDeliveryTiming).toBe('after_foreground_ready');
    expect(accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_runtime_idle' }).sessionPendingQueueDeliveryTiming)
      .toBe('after_runtime_idle');
    expect(accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_everything' }).sessionPendingQueueDeliveryTiming)
      .toBe('after_foreground_ready');
  });

  it('preserves a stored legacy sessionProviderUsageSettingsV1 blob as an inert unknown key', () => {
    // Migration safety: AccountSettingsSchema is passthrough, so stored blobs that still carry the
    // removed nested key parse fine — the key is preserved but has no application reader.
    const parsed = accountSettingsParse({
      sessionProviderUsageSettingsV1: {
        v: 1,
        gaugeMode: 'hidden',
        gaugeWindowMode: 'weekly',
      },
    });

    expect((parsed as Record<string, unknown>).sessionProviderUsageSettingsV1).toEqual({
      v: 1,
      gaugeMode: 'hidden',
      gaugeWindowMode: 'weekly',
    });
  });

  it('defaults connected-service provider state sharing to shared configuration and shared session state', () => {
    const parsed = accountSettingsParse({});

    expect(parsed.connectedServicesProviderStateSharingSettingsV1).toEqual({
      v: 1,
      defaults: {
        configMode: 'linked',
        stateMode: 'shared',
      },
      byAgentId: {},
      acknowledgedRisksByAgentId: {},
    });
  });

  it('resolves shared session state by default while per-agent overrides can opt out', () => {
    const parsed = accountSettingsParse({});
    expect(resolveConnectedServicesProviderStateSharingPolicyV1(
      parsed.connectedServicesProviderStateSharingSettingsV1,
      'codex',
    )).toEqual({
      configMode: 'linked',
      stateMode: 'shared',
    });

    const overridden = accountSettingsParse({
      connectedServicesProviderStateSharingSettingsV1: {
        v: 1,
        byAgentId: {
          codex: {
            stateMode: 'isolated',
          },
        },
      },
    });
    expect(resolveConnectedServicesProviderStateSharingPolicyV1(
      overridden.connectedServicesProviderStateSharingSettingsV1,
      'codex',
    )).toEqual({
      configMode: 'linked',
      stateMode: 'isolated',
    });
    // Other agents keep the shared default.
    expect(resolveConnectedServicesProviderStateSharingPolicyV1(
      overridden.connectedServicesProviderStateSharingSettingsV1,
      'pi',
    )).toEqual({
      configMode: 'linked',
      stateMode: 'shared',
    });
  });

  it('accepts provider-specific connected-service state sharing overrides', () => {
    const parsed = accountSettingsParse({
      connectedServicesProviderStateSharingSettingsV1: {
        v: 1,
        defaults: {
          configMode: 'copied',
          stateMode: 'isolated',
        },
        byAgentId: {
          codex: {
            stateMode: 'shared',
          },
          pi: {
            configMode: 'isolated',
          },
        },
        acknowledgedRisksByAgentId: {
          codex: {
            sharedStatePrivacy: true,
          },
        },
      },
    });

    expect(parsed.connectedServicesProviderStateSharingSettingsV1).toEqual({
      v: 1,
      defaults: {
        configMode: 'copied',
        stateMode: 'isolated',
      },
      byAgentId: {
        codex: {
          stateMode: 'shared',
        },
        pi: {
          configMode: 'isolated',
        },
      },
      acknowledgedRisksByAgentId: {
        codex: {
          sharedStatePrivacy: true,
        },
      },
    });
  });

  it('resolves effective connected-service provider state sharing policy by agent id', () => {
    const settings = accountSettingsParse({
      connectedServicesProviderStateSharingSettingsV1: {
        v: 1,
        defaults: {
          configMode: 'copied',
          stateMode: 'isolated',
        },
        byAgentId: {
          codex: {
            stateMode: 'shared',
          },
          pi: {
            configMode: 'isolated',
          },
        },
      },
    });

    expect(resolveConnectedServicesProviderStateSharingPolicyV1(
      settings.connectedServicesProviderStateSharingSettingsV1,
      'codex',
    )).toEqual({
      configMode: 'copied',
      stateMode: 'shared',
    });
    expect(resolveConnectedServicesProviderStateSharingPolicyV1(
      settings.connectedServicesProviderStateSharingSettingsV1,
      'pi',
    )).toEqual({
      configMode: 'isolated',
      stateMode: 'isolated',
    });
    expect(resolveConnectedServicesProviderStateSharingPolicyV1(
      settings.connectedServicesProviderStateSharingSettingsV1,
      'gemini',
    )).toEqual({
      configMode: 'copied',
      stateMode: 'isolated',
    });
  });

  it('preserves predecessor Antigravity isolation and privacy choices through the current Agent identity', () => {
    const parsed = accountSettingsParse({
      connectedServicesProviderStateSharingSettingsV1: {
        v: 1,
        defaults: { configMode: 'linked', stateMode: 'shared' },
        byAgentId: { agy: { configMode: 'isolated', stateMode: 'isolated' } },
        acknowledgedRisksByAgentId: { agy: { sharedStatePrivacy: true, symlinkUnavailable: true } },
      },
    });
    expect(resolveConnectedServicesProviderStateSharingPolicyV1(
      parsed.connectedServicesProviderStateSharingSettingsV1, 'antigravity',
    )).toEqual({ configMode: 'isolated', stateMode: 'isolated' });
    expect(parsed.connectedServicesProviderStateSharingSettingsV1.acknowledgedRisksByAgentId)
      .toEqual({ antigravity: { sharedStatePrivacy: true, symlinkUnavailable: true } });
    expect(parsed.connectedServicesProviderStateSharingSettingsV1.byAgentId).not.toHaveProperty('agy');

    const current = accountSettingsParse({
      connectedServicesProviderStateSharingSettingsV1: {
        byAgentId: { antigravity: { stateMode: 'shared' }, agy: { stateMode: 'isolated' } },
      },
    });
    expect(resolveConnectedServicesProviderStateSharingPolicyV1(
      current.connectedServicesProviderStateSharingSettingsV1, 'antigravity',
    ).stateMode).toBe('shared');
  });

  it('falls back to provider state sharing defaults when the setting is malformed', () => {
    const parsed = accountSettingsParse({
      connectedServicesProviderStateSharingSettingsV1: {
        v: 1,
        defaults: {
          configMode: 'hardlink',
          stateMode: 'shared',
        },
      },
    });

    expect(parsed.connectedServicesProviderStateSharingSettingsV1).toEqual({
      v: 1,
      defaults: {
        configMode: 'linked',
        stateMode: 'shared',
      },
      byAgentId: {},
      acknowledgedRisksByAgentId: {},
    });
  });

  it('accepts connected-service default auth bindings by agent', () => {
    const parsed = BuiltInLegacyConnectedServicesDefaultAuthByAgentIdV1IngressSchema.parse({
        v: 1,
        bindingsByAgentId: {
          codex: {
            v: 1,
            bindingsByServiceId: {
              'openai-codex': {
                source: 'connected',
                selection: 'group',
                groupId: 'codex-main',
              },
            },
          },
          claude: {
            v: 1,
            bindingsByServiceId: {
              anthropic: {
                source: 'connected',
                profileId: 'work',
              },
            },
          },
        },
    });

    expect(parsed).toEqual({
      v: 1,
      bindingsByAgentId: {
        codex: {
          v: 1,
          bindingsByServiceId: {
            'happier.agent.codex/openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'codex-main',
            },
          },
        },
        claude: {
          v: 1,
          bindingsByServiceId: {
            'happier.agent.claude/anthropic': {
              source: 'connected',
              selection: 'profile',
              profileId: 'work',
            },
          },
        },
      },
    });
  });

  it('preserves a novel external qualified Connected Account default', () => {
    const parsed = BuiltInLegacyConnectedServicesDefaultAuthByAgentIdV1IngressSchema.parse({
        v: 1,
        bindingsByAgentId: {
          'com.acme.agent/example': {
            v: 1,
            bindingsByServiceId: {
              'com.acme.agent/novel-service': {
                source: 'connected',
                selection: 'profile',
                profileId: 'work',
              },
            },
          },
        },
    });

    expect(parsed.bindingsByAgentId['com.acme.agent/example'])
      .toEqual({
        v: 1,
        bindingsByServiceId: {
          'com.acme.agent/novel-service': {
            source: 'connected',
            selection: 'profile',
            profileId: 'work',
          },
        },
      });
  });

  it('preserves an exact Home-qualified Team resource default with route currentness', () => {
    const parsed = BuiltInLegacyConnectedServicesDefaultAuthByAgentIdV1IngressSchema.parse({
        v: 1,
        bindingsByAgentId: {
          codex: {
            v: 2,
            bindingsByServiceId: {
              'happier.agent.codex/openai-codex': {
                source: 'team_resource',
                serverId: 'home-a',
                accountId: 'recipient-account',
                teamId: 'team-a',
                resourceId: 'resource-a',
                expectedResourceRevision: 7,
                deliveryMode: 'direct',
                disclosedMember: {
                  service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
                  accountId: 'account-a',
                },
              },
            },
          },
        },
    });

    expect(parsed.bindingsByAgentId.codex).toEqual({
      v: 2,
      bindingsByServiceId: {
        'happier.agent.codex/openai-codex': {
          source: 'team_resource',
          serverId: 'home-a',
          accountId: 'recipient-account',
          teamId: 'team-a',
          resourceId: 'resource-a',
          expectedResourceRevision: 7,
          deliveryMode: 'direct',
          disclosedMember: {
            service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
            accountId: 'account-a',
          },
        },
      },
    });
  });

  it('rejects a Team resource default that omits its exact Account qualifier', () => {
    const parsed = BuiltInLegacyConnectedServicesDefaultAuthByAgentIdV1IngressSchema.parse({
        v: 1,
        bindingsByAgentId: {
          codex: {
            v: 2,
            bindingsByServiceId: {
              'happier.agent.codex/openai-codex': {
                source: 'team_resource',
                serverId: 'home-a',
                teamId: 'team-a',
                resourceId: 'resource-a',
                expectedResourceRevision: 7,
                deliveryMode: 'brokered',
              },
            },
          },
        },
    });

    expect(parsed).toEqual({
      v: 1,
      bindingsByAgentId: {},
    });
  });

  it('falls back to native defaults when connected-service default auth settings are malformed', () => {
    const parsed = BuiltInLegacyConnectedServicesDefaultAuthByAgentIdV1IngressSchema.parse({
        v: 1,
        bindingsByAgentId: {
          codex: {
            v: 1,
            bindingsByServiceId: {
              'openai-codex': {
                source: 'connected',
                selection: 'profile',
              },
            },
          },
        },
    });

    expect(parsed).toEqual({
      v: 1,
      bindingsByAgentId: {},
    });
  });

  it('defaults connected-service quota recovered notifications from quota blocked notifications', () => {
    const parsed = accountSettingsParse({
      notificationsSettingsV1: {
        v: 1,
        connectedServiceQuotaBlocked: false,
      },
    });

    expect(parsed.notificationsSettingsV1.connectedServiceQuotaBlocked).toBe(false);
    expect(parsed.notificationsSettingsV1.connectedServiceQuotaRecovered).toBe(false);
  });

  it('defaults first titles to the background model', () => {
    const parsed = accountSettingsParse({});

    expect(parsed.codingPromptBehaviorV1).toEqual({
      v: 1,
      sessionTitleUpdates: 'background',
      sessionCompactionNudge: false,
      planStepsGuidance: true,
      workingWithHelpersGuidance: true,
      visualSuggestions: true,
      sessionStatusGuidance: true,
      decisionRequests: true,
      responseOptions: 'agent',
    });
  });

  it('keeps the plan, visual, status and decision switches on unless explicitly turned off', () => {
    const off = { planStepsGuidance: false, workingWithHelpersGuidance: false, visualSuggestions: false, sessionStatusGuidance: false, decisionRequests: false };
    expect(accountSettingsParse({ codingPromptBehaviorV1: off }).codingPromptBehaviorV1).toMatchObject(off);
    for (const malformed of [{ planStepsGuidance: 'no' }, { workingWithHelpersGuidance: 'no' }, { visualSuggestions: 0 }, { sessionStatusGuidance: 'no' }, { decisionRequests: 1 }]) {
      expect(accountSettingsParse({ codingPromptBehaviorV1: malformed }).codingPromptBehaviorV1)
        .toMatchObject({ planStepsGuidance: true, workingWithHelpersGuidance: true, visualSuggestions: true, sessionStatusGuidance: true, decisionRequests: true });
    }
  });

  it('normalizes legacy agent-managed title updates to ongoing title updates', () => {
    const parsed = accountSettingsParse({
      codingPromptBehaviorV1: {
        v: 1,
        sessionTitleUpdates: 'agent',
        responseOptions: 'agent',
      },
    });

    expect(parsed.codingPromptBehaviorV1).toEqual({
      v: 1,
      sessionTitleUpdates: 'ongoing',
      sessionCompactionNudge: false,
      planStepsGuidance: true,
      workingWithHelpersGuidance: true,
      visualSuggestions: true,
      sessionStatusGuidance: true,
      decisionRequests: true,
      responseOptions: 'agent',
    });
  });

  it('accepts initial-only coding prompt title updates', () => {
    const parsed = accountSettingsParse({
      codingPromptBehaviorV1: {
        v: 1,
        sessionTitleUpdates: 'initial',
        responseOptions: 'agent',
      },
    });

    expect(parsed.codingPromptBehaviorV1).toEqual({
      v: 1,
      sessionTitleUpdates: 'initial',
      sessionCompactionNudge: false,
      planStepsGuidance: true,
      workingWithHelpersGuidance: true,
      visualSuggestions: true,
      sessionStatusGuidance: true,
      decisionRequests: true,
      responseOptions: 'agent',
    });
  });

  it('accepts disabled coding prompt behavior options', () => {
    const parsed = accountSettingsParse({
      codingPromptBehaviorV1: {
        v: 1,
        sessionTitleUpdates: 'disabled',
        responseOptions: 'disabled',
      },
    });

    expect(parsed.codingPromptBehaviorV1).toEqual({
      v: 1,
      sessionTitleUpdates: 'disabled',
      sessionCompactionNudge: false,
      planStepsGuidance: true,
      workingWithHelpersGuidance: true,
      visualSuggestions: true,
      sessionStatusGuidance: true,
      decisionRequests: true,
      responseOptions: 'disabled',
    });
  });

  it('defaults peer mediation preferences to direct routes disabled by product posture', () => {
    const parsed = accountSettingsParse({});
    const parsedRecord = parsed as unknown as { peerMediationPreferencesV1?: unknown };

    expect(parsedRecord.peerMediationPreferencesV1).toEqual({
      v: 1,
      flows: {},
      byMachineId: {},
    });
  });

  it('accepts peer mediation per-machine direct-route preferences', () => {
    const parsed = accountSettingsParse({
      peerMediationPreferencesV1: {
        v: 1,
        flows: {
          bounded_transfer: { direct: 'disabled' },
        },
        byMachineId: {
          machine_1: {
            flows: {
              bounded_transfer: { direct: 'enabled' },
            },
          },
        },
      },
    });
    const parsedRecord = parsed as unknown as { peerMediationPreferencesV1?: unknown };

    expect(parsedRecord.peerMediationPreferencesV1).toEqual({
      v: 1,
      flows: {
        bounded_transfer: { direct: 'disabled' },
      },
      byMachineId: {
        machine_1: {
          flows: {
            bounded_transfer: { direct: 'enabled' },
          },
        },
      },
    });
  });

  it('falls back to safe peer mediation defaults for malformed preferences', () => {
    const parsed = accountSettingsParse({
      peerMediationPreferencesV1: {
        v: 1,
        flows: {
          bounded_transfer: { direct: 'enabled' },
          tcp_tunnel: { direct: 'surprise' },
        },
      },
    });
    const parsedRecord = parsed as unknown as { peerMediationPreferencesV1?: unknown };

    expect(parsedRecord.peerMediationPreferencesV1).toEqual({
      v: 1,
      flows: {},
      byMachineId: {},
    });
  });

  it('defaults ready notifications to status-only', () => {
    const parsed = accountSettingsParse({});

    expect(parsed.notificationsSettingsV1.readyIncludeMessageText).toBe(false);
  });

  it('accepts explicit ready notification preview settings', () => {
    const parsed = accountSettingsParse({
      notificationsSettingsV1: {
        v: 1,
        pushEnabled: true,
        ready: true,
        readyIncludeMessageText: true,
        permissionRequest: true,
        userActionRequest: true,
        foregroundBehavior: 'full',
      },
    });

    expect(parsed.notificationsSettingsV1.readyIncludeMessageText).toBe(true);
  });

  it('defaults target-keyed backend settings maps', () => {
    const parsed = accountSettingsParse({});

    expect(parsed.backendEnabledByTargetKey).toEqual({});
    expect(parsed.backendCliSourcePreferenceByTargetKey).toEqual({});
  });

  it('accepts target-keyed backend settings', () => {
    const parsed = accountSettingsParse({
      backendEnabledByTargetKey: {
        'agent:claude': true,
        'acpBackend:team-review': false,
      },
      backendCliSourcePreferenceByTargetKey: {
        'agent:claude': 'system-first',
        'acpBackend:team-review': 'managed-first',
      },
    });

    expect(parsed.backendEnabledByTargetKey).toEqual({
      'agent:happier.agent.claude/claude': true,
      'agent:happier.agent.custom-acp/custom-acp:definition:team-review': false,
    });
    expect(parsed.backendCliSourcePreferenceByTargetKey).toEqual({
      'agent:happier.agent.claude/claude': 'system-first',
      'agent:happier.agent.custom-acp/custom-acp:definition:team-review': 'managed-first',
    });
    expect(readAccountSettingValueForBackendTarget(parsed, 'backendEnabledByTargetKey', {
      kind: 'builtInAgent', agentId: 'claude',
    })).toBe(true);
    expect(readAccountSettingValueForBackendTarget(parsed, 'backendEnabledByTargetKey', 'acpBackend:team-review')).toBe(false);
  });

  it('treats malformed current target-keyed backend maps atomically', () => {
    const parsed = accountSettingsParse({
      backendEnabledByTargetKey: {
        'backend:codex': true,
        '': false,
        'backend:claude': 'true',
      },
      backendCliSourcePreferenceByTargetKey: {
        'backend:codex': 'managed-first',
        '': 'system-first',
        'backend:claude': 'invalid',
      },
    });

    expect(parsed.backendEnabledByTargetKey).toEqual({});
    expect(parsed.backendCliSourcePreferenceByTargetKey).toEqual({});
  });

  it('backfills target-keyed backend settings from legacy id-keyed fields', () => {
    const parsed = accountSettingsParse({
      backendEnabledById: {
        claude: false,
        codex: true,
      },
      backendCliSourcePreferenceById: {
        claude: 'managed-first',
        codex: 'system-first',
      },
    });

    expect(parsed.backendEnabledByTargetKey).toEqual({
      'agent:happier.agent.claude/claude': false,
      'agent:happier.agent.codex/codex': true,
    });
    expect(parsed.backendCliSourcePreferenceByTargetKey).toEqual({
      'agent:happier.agent.claude/claude': 'managed-first',
      'agent:happier.agent.codex/codex': 'system-first',
    });
  });

  it('filters malformed legacy backend map entries before rekeying valid siblings', () => {
    const parsed = accountSettingsParse({
      backendEnabledById: {
        codex: true,
        claude: false,
        malformedValue: 'true',
        '': true,
      },
      backendCliSourcePreferenceById: {
        codex: 'managed-first',
        gemini: 'system-first',
        malformedValue: 'invalid',
        '': 'managed-first',
      },
    });

    expect(parsed.backendEnabledByTargetKey).toEqual({
      'agent:happier.agent.codex/codex': true,
      'agent:happier.agent.claude/claude': false,
    });
    expect(parsed.backendCliSourcePreferenceByTargetKey).toEqual({
      'agent:happier.agent.codex/codex': 'managed-first',
      'agent:happier.agent.gemini/gemini': 'system-first',
    });
  });

  it('prefers target-keyed backend settings when both schemas are present', () => {
    const parsed = accountSettingsParse({
      backendEnabledById: {
        claude: false,
        codex: 'true',
      },
      backendEnabledByTargetKey: {
        'agent:claude': true,
      },
      backendCliSourcePreferenceById: {
        claude: 'managed-first',
        codex: 'invalid',
      },
      backendCliSourcePreferenceByTargetKey: {
        'agent:claude': 'system-first',
      },
      futureField: {
        keep: true,
      },
    });

    expect(parsed.backendEnabledByTargetKey).toEqual({
      'agent:happier.agent.claude/claude': true,
    });
    expect(parsed.backendCliSourcePreferenceByTargetKey).toEqual({
      'agent:happier.agent.claude/claude': 'system-first',
    });
    expect(parsed.futureField).toEqual({ keep: true });
  });

  it('allows agent coordination by default while keeping destructive actions opt-in', () => {
    const parsed = accountSettingsParse({});
    const settings = parsed.actionsSettingsV1;

    // External/CLI control plane remains enabled by default.
    expectActionSurfaceEnabled('session.stop', settings, 'mcp', true);
    expectActionSurfaceEnabled('session.stop', settings, 'cli', true);

    // Destructive actions remain opt-in.
    expectActionSurfaceEnabled('session.stop', settings, 'agent', false);
    expectActionSurfaceEnabled('session.archive', settings, 'agent', false);
    expectActionSurfaceEnabled('session.unarchive', settings, 'agent', false);
    expectActionSurfaceEnabled('session.usageLimit.consumeResetCredit', settings, 'agent', false);
    expectActionSurfaceEnabled('session.permission.respond', settings, 'agent', false);
    // Execution still requires present-user authority or the question owner's
    // per-call Session admission; catalog availability grants neither.
    expectActionSurfaceEnabled('session.user_action.answer', settings, 'agent', true);

    // Coordination and non-destructive runtime controls are Allowed by default.
    // Title changes are safe and are required for provider UX (auto-title on first message).
    expectActionSurfaceEnabled('session.title.set', settings, 'agent', true);
    expectActionSurfaceEnabled('session.message.send', settings, 'agent', true);
    expectActionSurfaceEnabled('session.list', settings, 'agent', true);
    expectActionSurfaceEnabled('session.status.get', settings, 'agent', true);
    expectActionSurfaceEnabled('session.history.get', settings, 'agent', true);
    expectActionSurfaceEnabled('session.wait.idle', settings, 'agent', true);
    expectActionSurfaceEnabled('session.permission_mode.set', settings, 'agent', true);
    expectActionSurfaceEnabled('session.model.set', settings, 'agent', true);
    expectActionSurfaceEnabled('session.mode.set', settings, 'agent', true);
    expectActionSurfaceEnabled('session.usageLimit.waitResume.enable', settings, 'agent', true);
    expectActionSurfaceEnabled('session.usageLimit.waitResume.cancel', settings, 'agent', true);
    expectActionSurfaceEnabled('session.usageLimit.checkNow', settings, 'agent', true);
  });

  it('defaults agent spawn policy to open override controls', () => {
    const parsed = accountSettingsParse({});

    expect(parsed.sessionAgentSpawnPolicyV1).toEqual({
      v: 1,
      allowCustomDirectory: true,
      machineReach: { kind: 'any' },
      machineReachByMachineId: {},
      allowBackendTargetOverride: true,
      allowModelOverride: true,
      allowPermissionModeOverride: true,
      allowAgentModeOverride: true,
      allowConfigOptionOverrides: true,
      allowProfileOverride: true,
      allowEnvironmentVariables: true,
      allowConnectedServicesOverride: true,
      allowMcpSelectionOverride: true,
      allowTranscriptStorageOverride: true,
      permissionCeiling: null,
    });
  });

  it('sanitizes invalid agent spawn policy values back to safe defaults', () => {
    const parsed = accountSettingsParse({
      sessionAgentSpawnPolicyV1: {
        v: 1,
        allowCustomDirectory: false,
        permissionCeiling: 'not-a-real-mode',
      },
    });

    expect(parsed.sessionAgentSpawnPolicyV1).toMatchObject({
      v: 1,
      allowCustomDirectory: false,
      permissionCeiling: null,
    });
  });

  it('rejects malformed agent admission policy mutations while preserving stored-read recovery', () => {
    const malformedPolicies = [
      { key: 'sessionAgentStartAllowListsV1', value: { v: 1, allowedRoleIds: [''], allowedAgentTargetKeys: null } },
      { key: 'sessionAgentStartAllowListsV1', value: { v: 1, allowedRoleIds: [false], allowedAgentTargetKeys: null } },
      { key: 'sessionAgentStartAllowListsV1', value: { v: 1, allowedRoleIds: ['builder'], allowedAgentTargetKeys: ['agent:happier.agent.codex/codex'], futurePolicy: true } },
      { key: 'sessionAgentSpawnPolicyV1', value: { v: 1, allowCustomDirectory: false, permissionCeiling: 'not-a-real-mode' } },
    ] as const;
    for (const { key, value } of malformedPolicies) {
      expect(ACCOUNT_SETTING_DEFINITIONS[key].parseMutationValue(value).success, key).toBe(false);
      expect(applyAccountSettingMutationV1({ showLineNumbers: true }, {
        operations: [{ op: 'set', key, value }],
      })).toEqual({ status: 'invalid', reason: 'invalidValue' });
    }

    const stored = accountSettingsParse({
      sessionAgentSpawnPolicyV1: { v: 1, allowCustomDirectory: false, permissionCeiling: 'not-a-real-mode' },
      sessionAgentStartAllowListsV1: { v: 1, allowedRoleIds: [''], allowedAgentTargetKeys: null },
    });
    expect(stored.sessionAgentSpawnPolicyV1).toMatchObject({ allowCustomDirectory: false, permissionCeiling: null });
    expect(stored.sessionAgentStartAllowListsV1).toEqual({ v: 1, allowedRoleIds: [], allowedAgentTargetKeys: null });

    expect(accountSettingsParse({
      sessionAgentStartAllowListsV1: {
        v: 1,
        allowedRoleIds: ['builder'],
        allowedAgentTargetKeys: ['agent:happier.agent.codex/codex'],
        futurePolicy: true,
      },
    }).sessionAgentStartAllowListsV1).toEqual({
      v: 1,
      allowedRoleIds: ['builder'],
      allowedAgentTargetKeys: ['agent:happier.agent.codex/codex'],
    });
  });

  it('preserves valid Action policy when one known persisted override is malformed', () => {
    const parsed = accountSettingsParse({
      actionsSettingsV1: {
        v: 1,
        actions: {
          'session.message.send': { enabled: false },
          'session.stop': { disabledSurfaces: 'api' },
        },
      },
    });

    expectActionSurfaceEnabled('session.message.send', parsed.actionsSettingsV1, 'cli', false);
    expectActionSurfaceEnabled('session.stop', parsed.actionsSettingsV1, 'cli', false);
  });

  it('preserves saved question answer overrides instead of inferring a former default', () => {
    for (const override of [
      { disabledSurfaces: ['agent'] },
      { enabled: false },
      { enabled: false, disabledSurfaces: ['agent'] },
      { enabled: true, disabledSurfaces: ['agent', 'mcp'], approvalRequiredSurfaces: ['cli'] },
      { enabled: true, disabledSurfaces: [] },
    ]) {
      const settings = accountSettingsParse({ actionsSettingsV1: { v: 1,
        actions: { 'session.user_action.answer': override } } }).actionsSettingsV1;
      expect(settings.actions['session.user_action.answer']).toMatchObject(override);
      expectActionSurfaceEnabled('session.user_action.answer', settings, 'agent',
        override.enabled !== false && !override.disabledSurfaces?.includes('agent'));
    }
  });

  it('migrates legacy default agent action settings to the current agent default matrix', () => {
    const legacyDefaultDisabled = [
      'session.stop',
      'session.title.set',
      'session.permission_mode.set',
      'session.model.set',
      'session.archive',
      'session.unarchive',
      'session.status.get',
      'session.history.get',
      'session.wait.idle',
      'session.message.send',
      'session.permission.respond',
      'session.user_action.answer',
      'session.mode.set',
      'session.list',
      'session.activity.get',
      'session.messages.recent.get',
    ] as const;

    const parsed = accountSettingsParse({
      actionsSettingsV1: {
        v: 1,
        actions: Object.fromEntries(
          legacyDefaultDisabled.map((id) => [id, { disabledSurfaces: ['agent'] }]),
        ),
      },
    });
    const settings = parsed.actionsSettingsV1;

    expectActionSurfaceEnabled('session.stop', settings, 'agent', false);
    expectActionSurfaceEnabled('session.title.set', settings, 'agent', true);
    expectActionSurfaceEnabled('session.message.send', settings, 'agent', true);
    expectActionSurfaceEnabled('session.list', settings, 'agent', true);
    expectActionSurfaceEnabled('session.permission_mode.set', settings, 'agent', true);
    expectActionSurfaceEnabled('session.usageLimit.consumeResetCredit', settings, 'agent', false);
    expectActionSurfaceEnabled('session.user_action.answer', settings, 'agent', false);
  });

  it('migrates legacy agent locks while preserving unrelated action settings fields', () => {
    const legacyDefaultDisabled = [
      'session.stop',
      'session.title.set',
      'session.permission_mode.set',
      'session.model.set',
      'session.archive',
      'session.unarchive',
      'session.status.get',
      'session.history.get',
      'session.wait.idle',
      'session.message.send',
      'session.permission.respond',
      'session.user_action.answer',
      'session.mode.set',
      'session.list',
      'session.activity.get',
      'session.messages.recent.get',
    ] as const;

    const parsed = accountSettingsParse({
      actionsSettingsV1: {
        v: 1,
        actions: Object.fromEntries([
          ...legacyDefaultDisabled.map((id) => [id, { disabledSurfaces: ['agent'] }]),
          ['session.message.send', { disabledSurfaces: ['agent'], approvalRequiredSurfaces: ['cli'] }],
        ]),
      },
    });

    expectActionSurfaceEnabled('session.title.set', parsed.actionsSettingsV1, 'agent', true);
    expectActionSurfaceEnabled('session.message.send', parsed.actionsSettingsV1, 'agent', true);
    expect(parsed.actionsSettingsV1.actions['session.message.send']?.approvalRequiredSurfaces).toEqual(['cli']);
  });

  it('migrates partial legacy agent locks for actions that are now default-open', () => {
    const parsed = accountSettingsParse({
      actionsSettingsV1: {
        v: 1,
        actions: {
          'session.permission_mode.set': { disabledSurfaces: ['agent'] },
          'session.message.send': { disabledSurfaces: ['agent'], approvalRequiredSurfaces: ['cli'] },
          'session.stop': { disabledSurfaces: ['agent'] },
        },
      },
    });

    expectActionSurfaceEnabled('session.permission_mode.set', parsed.actionsSettingsV1, 'agent', true);
    expectActionSurfaceEnabled('session.message.send', parsed.actionsSettingsV1, 'agent', true);
    expect(parsed.actionsSettingsV1.actions['session.message.send']?.approvalRequiredSurfaces).toEqual(['cli']);
    expectActionSurfaceEnabled('session.stop', parsed.actionsSettingsV1, 'agent', false);
    // The migrated value is stamped, so the migration runs once per stored row.
    expect(parsed.actionsSettingsV1.defaultsMigration).toBe(2);
  });

  it('keeps an Agent Off chosen after the legacy migration, across parse, write and parse', () => {
    const chosen = { v: 1, defaultsMigration: 2,
      actions: { 'session.message.send': { disabledSurfaces: ['agent'] } } };
    const parsed = accountSettingsParse({ actionsSettingsV1: chosen });
    expectActionSurfaceEnabled('session.message.send', parsed.actionsSettingsV1, 'agent', false);
    const reparsed = accountSettingsParse(JSON.parse(JSON.stringify(parsed)));
    expectActionSurfaceEnabled('session.message.send', reparsed.actionsSettingsV1, 'agent', false);
    expect(reparsed.actionsSettingsV1.defaultsMigration).toBe(2);
  });

  it('projects the typed attention policy while preserving opaque unknown Account settings fields', () => {
    const parsed = accountSettingsParse({
      attentionDeliveryPolicyV1: {
        v: 1,
        futureNestedField: {
          keep: true,
        },
      },
      futureAccountField: {
        keep: true,
      },
    });

    expect(parsed.attentionDeliveryPolicyV1.v).toBe(1);
    expect(parsed.attentionDeliveryPolicyV1).not.toHaveProperty('futureNestedField');
    expect(parsed.futureAccountField).toEqual({ keep: true });
  });

  it('preserves ordinary forward keys but rejects prototype-pollution keys at the Protocol boundary', () => {
    const parsed = accountSettingsParse(JSON.parse(`{
      "futureAccountField": { "keep": true },
      "constructor": { "polluted": true },
      "prototype": { "polluted": true },
      "__proto__": { "polluted": true }
    }`));

    expect(parsed.futureAccountField).toEqual({ keep: true });
    expect(Object.prototype.hasOwnProperty.call(parsed, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(parsed, 'prototype')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(parsed, '__proto__')).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });


  it('reads sparse prompt-library provenance through the read-only Protocol source seam', () => {
    const parsed = readRetainedEntitySources({
      promptStacksV1: {},
      promptFoldersV1: { v: 1 },
      promptInvocationsV1: {},
      promptExternalLinksV1: { v: 1 },
      promptRegistrySourcesV1: {},
      contextSelectionsV1: {},
    });

    expect(parsed.promptStacksV1).toEqual({
      v: 1,
      surfaces: { coding: [], voice: [], profilesById: {} },
    });
    expect(parsed.promptFoldersV1).toEqual({ v: 1, folders: [] });
    expect(parsed.promptInvocationsV1).toEqual({ v: 1, entries: [] });
    expect(parsed.promptExternalLinksV1).toEqual({ v: 1, links: [] });
    // Registry rows own admission; Settings retains their original transfer source.
    expect(parsed.promptRegistrySourcesV1).toEqual({});
    expect(parsed.contextSelectionsV1).toEqual({ v: 1, selectionsByKey: {} });
  });

  it('rejects malformed prompt-library provenance rather than substituting an empty source', () => {
    const raw = {
      promptStacksV1: { v: 2, surfaces: { coding: [], voice: [], profilesById: {} } },
      promptFoldersV1: { v: 2, folders: [] },
      promptInvocationsV1: { v: 2, entries: [] },
      promptExternalLinksV1: { v: 2, links: [] },
      contextSelectionsV1: { v: 2, selectionsByKey: {} },
    };
    for (const [key, value] of Object.entries(raw)) {
      expect(parseRetainedAccountSettingsEntitySourceV1(key, value)).toMatchObject({ success: false, reason: 'invalidValue' });
      expect(accountSettingsParse(raw)).not.toHaveProperty(key);
    }
    const registrySource = { v: 2, sources: [] };
    expect(parseRetainedAccountSettingsEntitySourceV1('promptRegistrySourcesV1', registrySource))
      .toEqual({ success: true, data: registrySource });
    expect(accountSettingsParse({ promptRegistrySourcesV1: registrySource })).not.toHaveProperty('promptRegistrySourcesV1');
  });

  it('preserves valid prompt-library provenance while applying its owned read defaults', () => {
    const parsed = readRetainedEntitySources({
      promptStacksV1: {
        surfaces: {
          coding: [{ id: 'stack-1', ref: { kind: 'doc', artifactId: 'artifact-1' } }],
        },
      },
      promptFoldersV1: {
        v: 1,
        folders: [{ id: 'folder-1', name: 'Workspace' }],
      },
      promptInvocationsV1: {
        entries: [{
          id: 'invocation-1',
          token: '/review',
          title: 'Review',
          target: { kind: 'doc', artifactId: 'artifact-1' },
        }],
      },
      promptExternalLinksV1: {
        v: 1,
        links: [{
          id: 'link-1',
          artifactId: 'artifact-1',
          assetTypeId: 'claude.command',
          scope: 'project',
          machineId: 'machine-1',
          externalRef: { relativePath: 'review.md' },
        }],
      },
      promptRegistrySourcesV1: {
        sources: [{
          id: 'source-1',
          adapterId: 'git',
          title: 'Repository',
        }],
      },
      contextSelectionsV1: {
        selectionsByKey: {
          'new-session': { machineId: 'machine-1', workspacePath: '/workspace/project' },
        },
      },
    });

    expect(parsed.promptStacksV1).toEqual({
      v: 1,
      surfaces: {
        coding: [{
          id: 'stack-1',
          ref: { kind: 'doc', artifactId: 'artifact-1' },
          enabled: true,
          placement: 'system_append',
        }],
        voice: [],
        profilesById: {},
      },
    });
    expect(parsed.promptFoldersV1).toEqual({
      v: 1,
      folders: [{ id: 'folder-1', name: 'Workspace' }],
    });
    expect(parsed.promptInvocationsV1).toEqual({
      v: 1,
      entries: [{
        id: 'invocation-1',
        token: '/review',
        title: 'Review',
        target: { kind: 'doc', artifactId: 'artifact-1' },
        behavior: 'insert',
        allowArgs: false,
        availableIn: 'global',
      }],
    });
    expect(parsed.promptExternalLinksV1).toEqual({
      v: 1,
      links: [{
        id: 'link-1',
        artifactId: 'artifact-1',
        assetTypeId: 'claude.command',
        scope: 'project',
        machineId: 'machine-1',
        externalRef: { relativePath: 'review.md' },
        syncMode: 'manual',
      }],
    });
    expect(parsed.promptRegistrySourcesV1).toEqual({
      sources: [{
        id: 'source-1',
        adapterId: 'git',
        title: 'Repository',
      }],
    });
    expect(parsed.contextSelectionsV1).toEqual({
      v: 1,
      selectionsByKey: {
        'new-session': { machineId: 'machine-1', workspacePath: '/workspace/project' },
      },
    });
  });
});

describe('isExpoPushNotificationChannelEnabled', () => {
  it('treats an account with no notification settings as push-enabled', () => {
    expect(isExpoPushNotificationChannelEnabled({})).toBe(true);
  });

  it('honors the legacy pushEnabled flag through the attention delivery policy', () => {
    expect(isExpoPushNotificationChannelEnabled({
      notificationsSettingsV1: { v: 1, pushEnabled: false },
    })).toBe(false);
  });

  it('reads the explicit attention delivery policy when one is configured', () => {
    expect(isExpoPushNotificationChannelEnabled({
      notificationsSettingsV1: { v: 1, pushEnabled: true },
      attentionDeliveryPolicyV1: { v: 1, channels: { expo_push: { enabled: false } } },
    })).toBe(false);
  });

  it('lets an explicit attention delivery policy re-enable push over a legacy opt-out', () => {
    expect(isExpoPushNotificationChannelEnabled({
      notificationsSettingsV1: { v: 1, pushEnabled: false },
      attentionDeliveryPolicyV1: { v: 1, channels: { expo_push: { enabled: true } } },
    })).toBe(true);
  });

  it('does not treat a local notification channel as Expo push enablement', () => {
    expect(isExpoPushNotificationChannelEnabled({
      attentionDeliveryPolicyV1: {
        v: 1,
        channels: { expo_push: { enabled: false }, local_notification: { enabled: true } },
      },
    })).toBe(false);
  });

  it('keeps request previews private after an older UI rewrites its known notification fields', () => {
    // ui-mobile-v0.2.11 / ui-web-v0.2.11-preview.186, 98ea8fb76733b1dd785d38c31360179cafa84824:
    // NotificationsSettingsV1Schema strips unknown fields before the UI replaces the stored object.
    const parsed = accountSettingsParse({ notificationsSettingsV1: {
      v: 1, pushEnabled: true, ready: true, readyIncludeMessageText: true,
      permissionRequest: true, userActionRequest: true, foregroundBehavior: 'full',
    } });
    expect(parsed.notificationsSettingsV1.requestIncludeMessageText).toBe(false);
    expect(parsed.notificationsSettingsV1.readyIncludeMessageText).toBe(true);
    expect(parsed.notificationsSettingsV1.permissionRequest).toBe(true);
    expect(parsed.notificationsSettingsV1.userActionRequest).toBe(true);
  });

  it('defaults request notifications to status-only', () => {
    const parsed = accountSettingsParse({});

    expect(parsed.notificationsSettingsV1.requestIncludeMessageText).toBe(false);
  });

  it('accepts explicit request notification preview settings', () => {
    const parsed = accountSettingsParse({
      notificationsSettingsV1: {
        v: 1,
        pushEnabled: true,
        ready: true,
        requestIncludeMessageText: true,
        permissionRequest: true,
        userActionRequest: true,
        foregroundBehavior: 'full',
      },
    });

    expect(parsed.notificationsSettingsV1.requestIncludeMessageText).toBe(true);
  });


});

it('keeps Classic validation errors and strict policy writes separate from stored field recovery', () => {
 const definition=accountCatalogDefinition(z.string().check(z.trim(), z.minLength(1)),' default ',{semanticDomain:'test preference',classification:'preference',maximumSerializedValueBytes:1024,recoverMalformed:false});
 expect(definition.default).toBe('default');
 expect(definition.schema.parse(undefined)).toBe('default');
 for(const result of [definition.schema.safeParse(42),SessionHandoffDefaultsV1Schema.safeParse({ignoredIncludeGlobs:['../escape']})]) {
  expect(result.success).toBe(false);
  if(!result.success)expect(result.error).toBeInstanceOf(z.core.$ZodError);
 }
 const storedPolicy = { v: 99, allowCrossMachine: false, allowModelOverride: 'invalid', futurePolicy: true };
 expect(accountSettingsParse({ sessionAgentSpawnPolicyV1: storedPolicy }).sessionAgentSpawnPolicyV1)
   .toMatchObject({ v: 1, machineReach: { kind: 'own_machine' }, allowModelOverride: true });
 expect(accountSettingsParse({ sessionAgentSpawnPolicyV1: storedPolicy }).sessionAgentSpawnPolicyV1)
   .not.toHaveProperty('futurePolicy');
 expect(ACCOUNT_SETTING_DEFINITIONS.sessionAgentSpawnPolicyV1.parseMutationValue(storedPolicy))
   .toMatchObject({ success: false, reason: 'invalidValue' });
});
it('keeps preference bounds distinct from size-tolerant legacy reads', () => {
 const read=createStoredReadSchema(AccountSettingsSchema);
 const atLimit=Array.from({length:256},(_,index)=>'model-'+index);
 const overLimit=atLimit.concat('model-overflow');
 expect(read.parse({favoriteModelSelectionsV1:atLimit}).favoriteModelSelectionsV1).toEqual(atLimit);
 const parsed=read.parse({favoriteModelSelectionsV1:overLimit,profiles:overLimit});
 expect(parsed.favoriteModelSelectionsV1).toEqual([]);
 expect(parsed).not.toHaveProperty('profiles');
 expect(ACCOUNT_SETTING_DEFINITIONS).not.toHaveProperty('profiles');
 expect(AccountSettingsPersistedObjectSchema.parse({ profiles: overLimit }).profiles).toEqual(overLimit);
 expect(parseRetainedAccountSettingsEntitySourceV1('profiles', overLimit))
   .toEqual({ success: true, data: overLimit });
 expect(ACCOUNT_SETTING_DEFINITIONS.favoriteModelSelectionsV1.schema.parse([undefined])).toEqual([]);
 expect(parseRetainedAccountSettingsEntitySourceV1('profiles', [undefined]))
   .toMatchObject({ success: false, reason: 'invalidValue' });
 for(const target of ['draft-7','draft-2020-12'] as const)for(const io of ['input','output'] as const) {
  expect(z.toJSONSchema(read,{target,io,unrepresentable:'any'})).toHaveProperty(['properties','favoriteModelSelectionsV1','anyOf',1,'maxItems'],256);
 }
});


describe('retained Claude unified terminal response locations', () => {
  it('preserves a disabled predecessor bridge before declaration defaults are applied', () => {
    expect(accountSettingsParse({ claudeLocalPermissionBridgeEnabled: false })).toMatchObject({
      claudeUnifiedTerminalQuestionResponseLocation: 'terminal_only',
      claudeUnifiedTerminalPermissionResponseLocation: 'terminal_only',
    });
    expect(accountSettingsParse({
      claudeLocalPermissionBridgeEnabled: false,
      claudeUnifiedTerminalQuestionResponseLocation: 'app_only',
      claudeUnifiedTerminalPermissionResponseLocation: 'invalid',
    })).toMatchObject({
      claudeUnifiedTerminalQuestionResponseLocation: 'app_only',
      claudeUnifiedTerminalPermissionResponseLocation: 'terminal_only',
    });
    expect(accountSettingsParse({})).not.toHaveProperty('claudeUnifiedTerminalQuestionResponseLocation');
  });
});

describe('released Claude terminal host preference', () => {
  it('reads a 0.2 Core selection as Auto without rewriting the retained Account data', () => {
    const stored = Object.freeze({ claudeUnifiedTerminalEnabled: true, claudeUnifiedTerminalHost: 'herdr_core' });
    const settings = accountSettingsParse(stored);
    const localId = 'claudeUnifiedTerminalHost';
    const hostDefaults = ACCOUNT_SETTING_ARTIFACTS.defaults;

    expect(readReleasedFlatPluginSettingValue({ settings, localId, hostDefaults })).toBe('auto');
    expect(readReleasedFlatPluginSettingValue({ settings: stored, localId, hostDefaults })).toBe('auto');
    expect(stored.claudeUnifiedTerminalHost).toBe('herdr_core');
    expect(readReleasedFlatPluginSettingValue({ settings: { ...stored, claudeUnifiedTerminalHost: 'tmux' }, localId, hostDefaults })).toBe('tmux');
  });
});

it('preserves the released Codex Me value for its exact Agent and no other plugin', () => {
  const localId = 'codexReasoningSummaries';
  const settings = { [localId]: 'enabled' };
  const params = { settings, localId, hostDefaults: ACCOUNT_SETTING_ARTIFACTS.defaults, defaultValue: 'default' };
  const target = { kind: 'agent', agent: 'codex' } as const;
  expect(readReleasedFlatAgentSettingValueV1({ ...params, target, pluginId: 'happier.agent.codex' })).toBe('enabled');
  expect(readReleasedFlatAgentSettingValueV1({ ...params, target, pluginId: 'acme.agent' })).toBeUndefined();
  expect(readReleasedFlatAgentSettingValueV1({ ...params, pluginId: 'acme.agent',
    target: { kind: 'agent', agent: { pluginId: 'happier.agent.codex', localId: 'codex' } } })).toBeUndefined();
});

describe('favorite Agents saved by 0.2', () => {
  it('reads the short 0.2 key as the same Agent, once, and still skips what names no Agent', () => {
    expect(accountSettingsParse({ favoriteBackendTargetKeysV1: ['agent:codex', 'agent:happier.agent.codex/codex', 'agent:claude', 'not a key'] })
      .favoriteBackendTargetKeysV1).toEqual(['agent:happier.agent.codex/codex', 'agent:happier.agent.claude/claude']);
  });
});
