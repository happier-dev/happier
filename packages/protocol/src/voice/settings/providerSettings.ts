import type { SecretStringV1 } from '../../crypto/settingsSecretStringSchemasV1.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import type {
  VoiceProviderSettingsEnvelopeV1,
  VoiceProviderSettingsJsonValueV1,
} from '../realtime/providerSettings.js';
import { buildQualifiedPluginContributionKey, createPluginContributionIdentity } from '../../plugins/contributionIdentity.js';

import {
  VoiceLocalDirectSchema,
} from './localDirect.js';
import {
  stripLegacyLocalConversationOwnership,
  normalizeLegacyLocalConversationInput,
  VoiceLocalConversationSchema,
} from './localConversation.js';
export type BundledVoiceSettingsContribution = Readonly<{ pluginId: string; providerId: string; declaration: import('../../plugins/contributions/voiceProviders.js').VoiceProviderContribution }>;
import { createExternalVoiceProviderSettingsDescriptor } from './externalProviderSettings.js';
import {
  getReleasedVoiceSettingsCompatibility,
  type ReleasedVoiceLegacyProjectionContext,
  type ReleasedVoiceLegacyRootMigration,
} from './migrations/releasedVoiceSettingsCompatibility.js';

import { HAPPIER_HOSTED_VOICE_CONTRIBUTION, HAPPIER_HOSTED_VOICE_PROVIDER_ID } from './hostedConversation.js';
export {
  HAPPIER_HOSTED_VOICE_CONTRIBUTION,
  HAPPIER_HOSTED_VOICE_IDENTITY,
  HAPPIER_HOSTED_VOICE_PROVIDER_ID,
  OPENAI_REALTIME_VOICE_ENGINE_FIELDS,
} from './hostedConversation.js';

export const PREVIOUS_HOSTED_VOICE_PROVIDER_ID = 'happier.voice.openai/realtime-openai';

/** Read the explicit paid mode written by earlier 0.3 builds. BYOK and unknown schemas stay with their owner. */
export function migrateHostedVoiceProviderEnvelope(
  providers: Record<string, VoiceProviderSettingsEnvelopeV1>,
  catalog: VoiceProviderSettingsCatalog,
  hasExplicitHostedEnvelope: boolean,
): boolean {
  const previous = providers[PREVIOUS_HOSTED_VOICE_PROVIDER_ID];
  const owner = catalog.get(HAPPIER_HOSTED_VOICE_PROVIDER_ID);
  if (!owner || previous?.schemaVersion !== 1 || typeof previous.config !== 'object'
    || previous.config === null || !('billingMode' in previous.config) || previous.config.billingMode !== 'happier') return false;
  const { billingMode: _legacyMode, providerConnectionId, ...config } = previous.config;
  const admitted = owner.parseStoredConfig(config);
  if (admitted === null) return false;
  if (!hasExplicitHostedEnvelope) {
    providers[HAPPIER_HOSTED_VOICE_PROVIDER_ID] = {
      schemaVersion: owner.currentSchemaVersion,
      config: cloneJson(admitted),
    };
  }
  const external = catalog.get(PREVIOUS_HOSTED_VOICE_PROVIDER_ID);
  if (external) {
    providers[PREVIOUS_HOSTED_VOICE_PROVIDER_ID] = {
      schemaVersion: external.currentSchemaVersion,
      config: cloneJson({ ...config, billingMode: 'byo', ...(typeof providerConnectionId === 'string'
        ? { providerConnectionId } : {}) }),
    };
  }
  return true;
}

export const QUALIFIED_ELEVENLABS_PROVIDER_ID = 'happier.voice.elevenlabs/realtime-elevenlabs';

/** 0.2 stored Happier Voice as ElevenLabs paid by Happier. The envelope keeps the own Agent; the mode is read once. */
export function migrateReleasedHostedVoiceEnvelope(providers: Record<string, VoiceProviderSettingsEnvelopeV1>): boolean {
  const released = providers[QUALIFIED_ELEVENLABS_PROVIDER_ID];
  if (!released || typeof released.config !== 'object' || released.config === null
    || !('billingMode' in released.config) || released.config.billingMode !== 'happier') return false;
  providers[QUALIFIED_ELEVENLABS_PROVIDER_ID] = { ...released, config: { ...released.config, billingMode: 'byo' } };
  return true;
}

export type VoiceProviderLegacyRootMigration = ReleasedVoiceLegacyRootMigration;

export type VoiceProviderLegacyProjectionContext = Omit<ReleasedVoiceLegacyProjectionContext, 'resolveCredential'> & Readonly<{
  resolveCredential: (providerId: string, slotId: string) => SecretStringV1 | null;
}>;

export type VoiceProviderSettingsOwner = Readonly<{
  providerId: string;
  currentSchemaVersion: number;
  defaultConfig: VoiceProviderSettingsJsonValueV1;
  defaultLegacyConfig: VoiceProviderSettingsJsonValueV1;
  legacyDefaultSelection: boolean;
  parseConfig: (config: unknown) => unknown | null;
  parseStoredConfig: (config: unknown) => unknown | null;
  readLegacySecret?: (config: unknown) => unknown | null;
  migrateLegacy: (config: unknown) => Readonly<{
    config: unknown;
    root: VoiceProviderLegacyRootMigration;
  }> | null;
  projectLegacy: (
    config: unknown,
    context: VoiceProviderLegacyProjectionContext,
  ) => VoiceProviderSettingsJsonValueV1 | null;
  mergeLegacy: (currentConfig: unknown, migratedConfig: unknown) => unknown | null;
  preserveLegacyEnvelope?: (config: unknown) => Readonly<{
    schemaVersion: number;
    config: unknown;
  }> | null;
  projectAnalytics?: (config: unknown) => Readonly<Record<string, boolean | string>>;
}>;

export type VoiceProviderSettingsCatalog = Readonly<{
  get(providerId: string): VoiceProviderSettingsOwner | null;
  list(): readonly VoiceProviderSettingsOwner[];
  defaultEnvelopes(): Record<string, VoiceProviderSettingsEnvelopeV1>;
  projectAnalytics(providers: Readonly<Record<string, VoiceProviderSettingsEnvelopeV1>>): Record<string, boolean | string>;
}>;

/**
 * Resolves an active external provider through the one activation-owned
 * registration source. No migration or alias is inferred for the public V1
 * envelope; unavailable and future versions remain opaque and fail closed.
 */
export function createExternalVoiceProviderSettingsOwner(
  providerId: string,
  settings: import('./externalProviderSettings.js').ExternalVoiceProviderSettingsDescriptor | null | undefined,
): VoiceProviderSettingsOwner | null {
  if (!settings) return null;
  return Object.freeze({
    providerId,
    currentSchemaVersion: settings.schemaVersion,
    defaultConfig: cloneJson(settings.defaultConfig),
    defaultLegacyConfig: cloneJson(settings.defaultConfig),
    legacyDefaultSelection: false,
    parseConfig: settings.parseConfig,
    parseStoredConfig: settings.parseStoredConfig,
    migrateLegacy: () => null,
    projectLegacy: () => null,
    mergeLegacy: () => null,
  });
}

function cloneJson(value: unknown): VoiceProviderSettingsJsonValueV1 {
  return JSON.parse(JSON.stringify(value)) as VoiceProviderSettingsJsonValueV1;
}

function createBuiltInOwners(): readonly VoiceProviderSettingsOwner[] {
  const defaultLocalDirect = VoiceLocalDirectSchema.parse({});
  const defaultLocalConversation = VoiceLocalConversationSchema.parse({});
  const localDirectCompatibility = getReleasedVoiceSettingsCompatibility('local_direct');
  const localConversationCompatibility = getReleasedVoiceSettingsCompatibility('local_conversation');
  if (!localDirectCompatibility || !localConversationCompatibility) {
    throw new Error('released_voice_settings_compatibility_owner_missing');
  }
  return Object.freeze([
    Object.freeze({
      providerId: 'local_direct',
      currentSchemaVersion: 1,
      defaultConfig: defaultLocalDirect,
      defaultLegacyConfig: localDirectCompatibility.defaultLegacyConfig,
      legacyDefaultSelection: localDirectCompatibility.legacyDefaultSelection,
      parseConfig(config: unknown) {
        const parsed = VoiceLocalDirectSchema.safeParse(config);
        return parsed.success ? parsed.data : null;
      },
      parseStoredConfig(config: unknown) {
        const parsed = createStoredReadSchema(VoiceLocalDirectSchema).safeParse(config);
        return parsed.success ? parsed.data : null;
      },
      migrateLegacy: localDirectCompatibility.migrateLegacy,
      projectLegacy: localDirectCompatibility.projectLegacy,
      mergeLegacy: localDirectCompatibility.mergeLegacy,
    }),
    Object.freeze({
      providerId: 'local_conversation',
      currentSchemaVersion: 1,
      defaultConfig: stripLegacyLocalConversationOwnership(defaultLocalConversation),
      defaultLegacyConfig: localConversationCompatibility.defaultLegacyConfig,
      legacyDefaultSelection: localConversationCompatibility.legacyDefaultSelection,
      parseConfig(config: unknown) {
        const parsed = VoiceLocalConversationSchema.safeParse(config);
        return parsed.success ? stripLegacyLocalConversationOwnership(parsed.data) : null;
      },
      parseStoredConfig(config: unknown) {
        const parsed = createStoredReadSchema(VoiceLocalConversationSchema).safeParse(normalizeLegacyLocalConversationInput(config));
        return parsed.success ? stripLegacyLocalConversationOwnership(parsed.data) : null;
      },
      migrateLegacy: localConversationCompatibility.migrateLegacy,
      projectLegacy: localConversationCompatibility.projectLegacy,
      mergeLegacy: localConversationCompatibility.mergeLegacy,
    }),
  ]);
}

/**
 * Bundled declarations are generated in their admitted form: plugin manifest
 * ingestion admits them at build time and the generator's test loads every
 * generated declaration through VoiceProviderContributionSchema. Startup builds
 * this catalog for the first Account settings parse, so it does not re-admit them.
 */
function extractBundledOwner(raw: Pick<BundledVoiceSettingsContribution, 'pluginId' | 'declaration'>): VoiceProviderSettingsOwner | null {
  const declaration = raw.declaration;
  if (declaration.settings !== undefined) {
    const providerId = buildQualifiedPluginContributionKey(createPluginContributionIdentity({
      pluginId: raw.pluginId,
      localId: declaration.id,
    }));
    const settings = createExternalVoiceProviderSettingsDescriptor(declaration.settings);
    const releasedCompatibility = getReleasedVoiceSettingsCompatibility(providerId, settings);
    const parseStoredConfig = (config: unknown) => {
      // Older OpenAI V1 envelopes predate either hosted billing or the custom Provider reference.
      // Project only those later defaults so invalid values and other missing fields still fail.
      if (providerId === PREVIOUS_HOSTED_VOICE_PROVIDER_ID && settings.schemaVersion === 1
        && config && typeof config === 'object' && !Array.isArray(config)) {
        const { billingMode, providerConnectionId } = settings.defaultConfig;
        const missingBillingMode = billingMode !== undefined && !Object.hasOwn(config, 'billingMode');
        const missingProviderConnection = providerConnectionId !== undefined && !Object.hasOwn(config, 'providerConnectionId');
        if (missingBillingMode || missingProviderConnection) {
          return settings.parseStoredConfig({
            ...(missingBillingMode ? { billingMode } : {}),
            ...(missingProviderConnection ? { providerConnectionId } : {}),
            ...config,
          });
        }
      }
      return settings.parseStoredConfig(config);
    };
    return Object.freeze({
      providerId,
      currentSchemaVersion: settings.schemaVersion,
      defaultConfig: cloneJson(settings.defaultConfig),
      defaultLegacyConfig: cloneJson(releasedCompatibility
        ? releasedCompatibility.defaultLegacyConfig
        : settings.defaultConfig),
      legacyDefaultSelection: releasedCompatibility?.legacyDefaultSelection === true,
      parseConfig: settings.parseConfig,
      parseStoredConfig,
      ...(releasedCompatibility?.readLegacySecret
        ? { readLegacySecret: releasedCompatibility.readLegacySecret }
        : {}),
      migrateLegacy(config) {
        const migrated = releasedCompatibility?.migrateLegacy(config) ?? null;
        if (!migrated) return null;
        const parsed = settings.parseConfig(migrated.config);
        return parsed === null ? null : Object.freeze({ ...migrated, config: parsed });
      },
      projectLegacy(config, context) {
        const parsed = parseStoredConfig(config);
        return parsed === null ? null : releasedCompatibility?.projectLegacy(parsed, context) ?? null;
      },
      mergeLegacy(currentConfig, migratedConfig) {
        const current = parseStoredConfig(currentConfig);
        const migrated = parseStoredConfig(migratedConfig);
        if (current === null || migrated === null) return null;
        const merged = releasedCompatibility?.mergeLegacy(current, migrated) ?? migrated;
        return settings.parseConfig(merged);
      },
      ...(releasedCompatibility?.preserveLegacyEnvelope
        ? {
            preserveLegacyEnvelope: releasedCompatibility.preserveLegacyEnvelope,
          }
        : {}),
    });
  }
  return null;
}

export function resolveBundledVoiceProviderSettingsOwner(
  raw: Readonly<{
    pluginId: string;
    declaration?: import('../../plugins/contributions/voiceProviders.js').VoiceProviderContribution;
  }>,
): VoiceProviderSettingsOwner | null {
  return raw.declaration ? extractBundledOwner({ pluginId: raw.pluginId, declaration: raw.declaration }) : null;
}

export function createVoiceProviderSettingsCatalog(input: Readonly<{
  bundledContributions: readonly BundledVoiceSettingsContribution[];
}>): VoiceProviderSettingsCatalog {
  const owners = [...createBuiltInOwners()];
  for (const contribution of [...input.bundledContributions, HAPPIER_HOSTED_VOICE_CONTRIBUTION]) {
    const owner = extractBundledOwner(contribution);
    if (owner) owners.push(owner);
  }
  owners.sort((left, right) => left.providerId.localeCompare(right.providerId));
  const byId = new Map<string, VoiceProviderSettingsOwner>();
  for (const owner of owners) {
    if (byId.has(owner.providerId)) throw new Error(`duplicate_voice_provider_settings_owner:${owner.providerId}`);
    byId.set(owner.providerId, owner);
  }
  const frozenOwners = Object.freeze([...owners]);
  const catalog: VoiceProviderSettingsCatalog = {
    get(providerId: string) {
      return byId.get(providerId) ?? null;
    },
    list() {
      return frozenOwners;
    },
    defaultEnvelopes() {
      return Object.fromEntries(frozenOwners.map((owner) => [
        owner.providerId,
        { schemaVersion: owner.currentSchemaVersion, config: cloneJson(owner.defaultConfig) },
      ]));
    },
    projectAnalytics(providers) {
      const result: Record<string, boolean | string> = {};
      for (const owner of frozenOwners) {
        if (!owner.projectAnalytics) continue;
        const envelope = providers[owner.providerId];
        if (!envelope || envelope.schemaVersion !== owner.currentSchemaVersion) continue;
        const config = owner.parseStoredConfig(envelope.config);
        if (config === null) continue;
        Object.assign(result, owner.projectAnalytics(config));
      }
      return result;
    },
  };
  return Object.freeze(catalog);
}
