import {
    ACCOUNT_SETTING_ARTIFACTS,
    ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION,
    accountSettingsParse as parseProtocolAccountSettings,
    type AccountSettings,
    type AccountSettingsDefaults,
} from '@happier-dev/protocol/account/settings/accountSettings';
import { z } from 'zod/mini';
import { KEYBOARD_COMMAND_ALIASES, canonicalKeyboardCommandId } from '@/keyboard/commandAliases';

import {
    stripDeprecatedSessionOnlyKeys,
} from './parse/accountSettingsLegacyCleanup';
import { applyAccountSettingsCompatibilityMigrations } from './parse/accountSettingsCompatibilityMigrations';
import {
    LOCAL_ACCOUNT_SETTING_ARTIFACTS,
    parseLocalAccountSettings,
    type LocalAccountSettings,
} from './registry/local/localAccountSettingDefinitions';
import {
    isCurrentWriterPredecessorVoiceProjection,
    projectVoiceSettingsIntoRuntimeSettings,
    type ProtocolAccountSettingsRuntimeProjection,
} from './voiceSettingsPersistence';
import {
    attachCurrentSessionAuthoringSelectionsRuntimeProjection,
    type CurrentSessionAuthoringSelectionsRuntimeProjection,
} from './sessionAuthoringSelectionPersistence';
import { migrateLegacyVoiceOpenAiChatProvider } from '@happier-dev/protocol/voice/settings/legacyOpenAiChatProviderMigration';
import { stripRetiredNewSessionSettings } from './localOnlyAccountSettings';

// NOTE: We intentionally do NOT support legacy provider config objects (e.g. `openaiConfig`).
// Profiles must use `environmentVariables` + `envVarRequirements` only.

/** Current schema version for the server-synced Account Settings document. */
export const SUPPORTED_SCHEMA_VERSION = ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION;

/**
 * UI facade metadata only. Its Account fields are direct references to the Protocol catalog;
 * device-local fields are owned by the separate local catalog below.
 */
type SettingsSchemaCatalogShape = Omit<
    typeof ACCOUNT_SETTING_ARTIFACTS.shape,
    keyof typeof LOCAL_ACCOUNT_SETTING_ARTIFACTS.shape
> & typeof LOCAL_ACCOUNT_SETTING_ARTIFACTS.shape;
type SettingsSchemaShape = {
    -readonly [Key in keyof SettingsSchemaCatalogShape]: SettingsSchemaCatalogShape[Key];
};

let materializedSettingsSchema: z.ZodMiniObject<SettingsSchemaShape> | undefined;
function readSettingsSchema(): z.ZodMiniObject<SettingsSchemaShape> {
    return materializedSettingsSchema ??= z.object({
        ...ACCOUNT_SETTING_ARTIFACTS.shape,
        ...LOCAL_ACCOUNT_SETTING_ARTIFACTS.shape,
    });
}

export const SettingsSchema: z.ZodMiniObject<SettingsSchemaShape> = new Proxy(
    {} as z.ZodMiniObject<SettingsSchemaShape>,
    {
        get(_target, property) {
            const concrete = readSettingsSchema();
            const value: unknown = Reflect.get(concrete, property, concrete);
            return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(concrete) : value;
        },
        has(_target, property) {
            return Reflect.has(readSettingsSchema(), property);
        },
        ownKeys() {
            return Reflect.ownKeys(readSettingsSchema());
        },
        getOwnPropertyDescriptor(_target, property) {
            return Reflect.getOwnPropertyDescriptor(readSettingsSchema(), property);
        },
        getPrototypeOf() {
            return Reflect.getPrototypeOf(readSettingsSchema());
        },
    },
);

/**
 * Protocol owns the persisted shape, including bounded compatibility roots.
 * UI consumers receive the typed Voice projection materialized by the owner
 * above rather than interpreting those retained roots themselves.
 */
type RuntimeAccountSettings = Omit<
    ProtocolAccountSettingsRuntimeProjection,
    'favoriteModelSelectionsV1'
> & CurrentSessionAuthoringSelectionsRuntimeProjection;

export type KnownSettings = RuntimeAccountSettings & LocalAccountSettings;
export type Settings = KnownSettings;

/**
 * Runtime projections may be readable through Settings without being valid
 * Account Settings mutations.
 */
export type WritableSettingsKey = Exclude<
    keyof Settings,
    | 'currentFavoriteModelSelectionsV1'
    | 'lastUsedBackendTarget'
    | 'lastUsedAgent'
>;

/** Public generic Account Settings write shape. */
export type SettingsWriteDelta = Partial<Pick<Settings, WritableSettingsKey>>;

/**
 * Internal Account Settings write shape for the retained favorite carrier.
 * Entity bindings mutate through Profile operations, never through Settings.
 */
export type AccountSettingsWriteDelta = SettingsWriteDelta & Partial<Pick<
    AccountSettingsDefaults,
    | 'favoriteModelSelectionsV1'
>>;

export { ACCOUNT_SETTING_ARTIFACTS };

const protocolAndLocalSettingsDefaults: AccountSettings & LocalAccountSettings = {
    ...parseProtocolAccountSettings({}),
    ...LOCAL_ACCOUNT_SETTING_ARTIFACTS.defaults,
};

export const settingsDefaults: Settings = projectRuntimeAccountSettings(
    projectVoiceSettingsIntoRuntimeSettings({
        parsed: protocolAndLocalSettingsDefaults,
        raw: {},
    }),
) as Settings;
Object.freeze(settingsDefaults);

/**
 * Apply the remaining Settings-owned runtime projections after Protocol and
 * Voice have preserved their persisted raw carriers for writeback.
 */
export function projectRuntimeAccountSettings<T extends object>(settings: T): T & CurrentSessionAuthoringSelectionsRuntimeProjection {
    return attachCurrentSessionAuthoringSelectionsRuntimeProjection(settings);
}

function asSettingsRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : {};
}

function isEmptySettingsInput(value: unknown): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return true;
    for (const _key in value as Record<string, unknown>) {
        if (Object.hasOwn(value, _key)) return false;
    }
    return true;
}

/**
 * Protocol parses every server-synced key and preserves forward-compatible unknown keys. UI
 * migrations translate predecessor shapes and reparse changed migration inputs; device-local
 * fields are projected separately and are never part of the Protocol persistence contract.
 */
export function settingsParse(settings: unknown): Settings {
    if (isEmptySettingsInput(settings)) {
        return settingsDefaults;
    }
    const raw = { ...asSettingsRecord(settings) };
    // Read the development-era duplicate id once at Settings ingress. Subsequent
    // edits/reset write only the original command, preserving its existing bindings.
    if (raw.keyboardShortcutOverridesV1 && typeof raw.keyboardShortcutOverridesV1 === 'object') {
        const overrides = { ...raw.keyboardShortcutOverridesV1 } as Record<string, unknown>;
        for (const [alias, canonical] of Object.entries(KEYBOARD_COMMAND_ALIASES)) {
            if (Object.hasOwn(overrides, alias)) {
                if (!Object.hasOwn(overrides, canonical)) overrides[canonical] = overrides[alias];
                delete overrides[alias];
            }
        }
        raw.keyboardShortcutOverridesV1 = overrides;
    }
    if (Array.isArray(raw.keyboardShortcutDisabledCommandIdsV1)) {
        raw.keyboardShortcutDisabledCommandIdsV1 = [...new Set(raw.keyboardShortcutDisabledCommandIdsV1
            .map(id => typeof id === 'string' ? canonicalKeyboardCommandId(id) : id))];
    }
    const inputSchemaVersion = typeof raw.schemaVersion === 'number'
        ? raw.schemaVersion
        : SUPPORTED_SCHEMA_VERSION;
    const initial = parseProtocolAccountSettings(raw);
    const migrated = applyAccountSettingsCompatibilityMigrations({
        input: raw,
        settings: initial,
        inputSchemaVersion,
        supportedSchemaVersion: SUPPORTED_SCHEMA_VERSION,
    });
    const canonical = stripRetiredNewSessionSettings(migrated === initial ? initial : parseProtocolAccountSettings(migrated));
    const local = parseLocalAccountSettings(raw);
    const merged = {
        ...canonical,
        ...local,
    };
    const projected = projectVoiceSettingsIntoRuntimeSettings({
        parsed: merged,
        raw,
    });

    // Legacy Chat ingress needs the canonical Local
    // Conversation envelope created by the sole Voice projection owner. It
    // therefore runs after that projection, then re-enters the ordinary
    // Protocol/Voice parse path for a truthful pending-import state. The
    // asynchronous Provider owner alone can publish the destination catalog.
    const migrationInput = { ...projected } as Record<string, unknown>;
    const migratedLegacyChat = !isCurrentWriterPredecessorVoiceProjection(raw.voice)
        && migrateLegacyVoiceOpenAiChatProvider(raw, migrationInput);
    // Compatibility ingress can retain nested Voice credential recovery
    // carriers that need the existing Protocol/Voice round trip. Only the
    // unchanged current-input path can reuse its already validated projection.
    if (migrated === initial && !migratedLegacyChat) {
        return projectRuntimeAccountSettings(projected) as Settings;
    }
    const migratedCanonical = stripRetiredNewSessionSettings(parseProtocolAccountSettings(migrationInput));
    const migratedMerged = {
        ...migratedCanonical,
        ...local,
    };
    return projectRuntimeAccountSettings(projectVoiceSettingsIntoRuntimeSettings({
        parsed: migratedMerged,
        raw,
    })) as Settings;
}

/** Apply a delta through the same Protocol-owned parse/migration path as loaded settings. */
export function applySettings(settings: Settings, delta: AccountSettingsWriteDelta): Settings {
    return settingsParse(stripDeprecatedSessionOnlyKeys({ ...settings, ...delta }));
}
