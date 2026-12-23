import {
    ACCOUNT_SETTING_ARTIFACTS,
    ACCOUNT_SETTING_KEYS,
    ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION,
    accountSettingsParse as parseProtocolAccountSettings,
    readAccountAttentionDeliveryPolicy,
    type AccountSettings,
    type AccountSettingsDefaults,
} from '@happier-dev/protocol/account/settings/accountSettings';
import { z } from 'zod/mini';
import { KEYBOARD_COMMAND_ALIASES, canonicalKeyboardCommandId } from '@/keyboard/commandAliases';

import {
    MIGRATED_SESSION_ORGANIZATION_ACCOUNT_SETTING_KEYS,
    stripDeprecatedSessionOnlyKeys,
} from './parse/accountSettingsLegacyCleanup';
import { applyAccountSettingsCompatibilityMigrations } from './parse/accountSettingsCompatibilityMigrations';
import {
    LOCAL_ACCOUNT_SETTING_ARTIFACTS,
    LOCAL_ACCOUNT_SETTING_DEFINITIONS,
    LOCAL_ACCOUNT_SETTING_KEYS,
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
> & CurrentSessionAuthoringSelectionsRuntimeProjection & {
    readonly currentSessionProviderUsageGaugeWindows: CurrentSessionProviderUsageGaugeWindows;
};

type UsageGaugeSettings = Pick<
    AccountSettingsDefaults,
    'sessionProviderUsageGaugeWindowMode' | 'sessionProviderUsageGaugeWindowModes'
>;
type CurrentSessionProviderUsageGaugeWindows = Readonly<{
    windowMode: UsageGaugeSettings['sessionProviderUsageGaugeWindowMode'];
    windowModes: Readonly<NonNullable<UsageGaugeSettings['sessionProviderUsageGaugeWindowModes']>> | null;
}>;

export type KnownSettings = RuntimeAccountSettings & LocalAccountSettings;
export type Settings = KnownSettings;

/**
 * Runtime projections may be readable through Settings without being valid
 * Account Settings mutations.
 */
export type WritableSettingsKey = Exclude<
    keyof Settings,
    | 'currentFavoriteModelSelectionsV1'
    | 'currentSessionProviderUsageGaugeWindows'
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

const fastDefaultSettingsSnapshots = new WeakSet<object>();

export function isFastDefaultSettingsSnapshot(value: object): boolean {
    return fastDefaultSettingsSnapshots.has(value);
}

export function markFastDefaultSettingsSnapshot<T extends object>(value: T): T {
    fastDefaultSettingsSnapshots.add(value);
    return value;
}

const PROTOCOL_SETTING_KEY_SET: ReadonlySet<string> = new Set<string>(ACCOUNT_SETTING_KEYS);
const LOCAL_ACCOUNT_SETTING_KEY_SET: ReadonlySet<string> = new Set<string>(LOCAL_ACCOUNT_SETTING_KEYS);

/**
 * Keys that participate in cross-field Protocol transforms, UI compatibility migrations,
 * Voice runtime projection, keyboard aliasing, secret-carrier projections, or retired roots.
 * Any input carrying one of these keys falls back to the full canonical parse/migration pipeline.
 */
const FAST_PATH_EXCLUDED_KEYS: ReadonlySet<string> = new Set<string>([
    'voice',
    'voiceSettingsV1',
    'favoriteModelSelectionsV1',
    'keyboardShortcutOverridesV1',
    'keyboardShortcutDisabledCommandIdsV1',
    'experiments',
    'featureToggles',
    'notificationsSettingsV1',
    'attentionDeliveryPolicyV1',
    'scmIncludeCoAuthoredBy',
    'usePickerSearch',
    'terminalUseTmux',
    'terminalTmuxSessionName',
    'terminalTmuxIsolated',
    'terminalTmuxTmpDir',
    'terminalTmuxByMachineId',
    'messageSendMode',
    'transcriptMessageTimestampsEnabled',
    'sessionDefaultPermissionModeByAgent',
    'lastUsedPermissionMode',
    'newSessionDefaultPersistenceModeByAgentV1',
    'tabBarBlurEnabled',
    'tabBarBlurIntensity',
    'serverSelectionGroups',
    'serverSelectionActiveTargetKind',
    'serverSelectionActiveTargetId',
    'scmCommitMessageGeneratorBackendId',
    'scmCommitMessageGeneratorInstructions',
    'scmCommitMessageGeneratorEnabled',
    'scmCommitMessageRunner',
    'sessionListDensity',
    'groupInactiveSessionsByProject',
    'hideInactiveSessions',
    'sessionListLayoutV1',
    'sessionListActiveGroupingV1',
    'sessionListInactiveGroupingV1',
    'backendEnabledById',
    'backendEnabledByTargetKey',
    'lastUsedAgent',
    'lastUsedBackendTarget',
    'claudeRemoteAgentSdkEnabled',
    'sessionUseUnifiedTerminalResponseLocation',
    'mcpServersSettingsV1',
    'acpCatalogSettingsV1',
    'providerSettingsV1',
    'connectedAccountServiceConfigurationsV1',
    'petsDesktopOverlayDefaultVisibilityMode',
    'lastNewSessionAgentPickerViewV1',
    'newSessionOrdinaryEntryDraftId',
    'profiles',
    'secrets',
    'secretBindingsByProfileId',
    'pluginSecretBindingsV1',
]);

const EMPTY_FAVORITE_MODEL_SELECTIONS = Object.freeze([]);
const DEFAULT_USAGE_GAUGE_WINDOWS: CurrentSessionProviderUsageGaugeWindows = Object.freeze({
    windowMode: 'most_constrained',
    windowModes: null,
});

export function projectUsageGaugeWindows(
    settings: Partial<UsageGaugeSettings>,
    previous?: CurrentSessionProviderUsageGaugeWindows,
): CurrentSessionProviderUsageGaugeWindows {
    const windowModes = settings.sessionProviderUsageGaugeWindowModes ?? null;
    // A predecessor window has a missing-meter fallback. An explicit list overrides it.
    const windowMode = windowModes === null
        ? settings.sessionProviderUsageGaugeWindowMode ?? DEFAULT_USAGE_GAUGE_WINDOWS.windowMode
        : DEFAULT_USAGE_GAUGE_WINDOWS.windowMode;
    if (previous?.windowMode === windowMode && previous.windowModes === windowModes) return previous;
    if (windowMode === DEFAULT_USAGE_GAUGE_WINDOWS.windowMode && windowModes === null) return DEFAULT_USAGE_GAUGE_WINDOWS;
    return { windowMode, windowModes };
}

function defineLazyMemoizedGetter(target: Record<string, unknown>, key: string, resolve: () => unknown): void {
    let hasValue = false;
    let cached: unknown;
    Object.defineProperty(target, key, {
        enumerable: true,
        configurable: true,
        get() {
            if (!hasValue) {
                cached = resolve();
                hasValue = true;
            }
            return cached;
        },
    });
}

function createLazySettingsDefaults(): Settings {
    const defaults: Record<string, unknown> = {};
    let voiceProjectionCache: Readonly<Record<string, unknown>> | null = null;
    const readVoiceProjection = (): Readonly<Record<string, unknown>> => {
        if (!voiceProjectionCache) {
            voiceProjectionCache = projectVoiceSettingsIntoRuntimeSettings({
                parsed: {
                    voice: ACCOUNT_SETTING_ARTIFACTS.defaults.voice,
                    voiceSettingsV1: ACCOUNT_SETTING_ARTIFACTS.defaults.voiceSettingsV1,
                    voiceDiagnosticsV1: (ACCOUNT_SETTING_ARTIFACTS.defaults as Record<string, unknown>).voiceDiagnosticsV1,
                } as unknown as AccountSettings,
                raw: {},
            }) as unknown as Record<string, unknown>;
        }
        return voiceProjectionCache;
    };
    for (const key of ACCOUNT_SETTING_KEYS) {
        if (key === 'scmIncludeCoAuthoredBy' || MIGRATED_SESSION_ORGANIZATION_ACCOUNT_SETTING_KEYS.has(key)) continue;
        if (key === 'attentionDeliveryPolicyV1') {
            defineLazyMemoizedGetter(defaults, key, () => readAccountAttentionDeliveryPolicy({}));
        } else if (key === 'voice' || key === 'voiceSettingsV1' || key === 'voiceDiagnosticsV1') {
            defineLazyMemoizedGetter(defaults, key, () => readVoiceProjection()[key]);
        } else {
            defineLazyMemoizedGetter(defaults, key, () =>
                (ACCOUNT_SETTING_ARTIFACTS.defaults as Record<string, unknown>)[key],
            );
        }
    }
    for (const key of LOCAL_ACCOUNT_SETTING_KEYS) {
        defaults[key] = (LOCAL_ACCOUNT_SETTING_ARTIFACTS.defaults as Record<string, unknown>)[key];
    }
    Object.defineProperty(defaults, 'currentFavoriteModelSelectionsV1', {
        configurable: false,
        enumerable: false,
        value: EMPTY_FAVORITE_MODEL_SELECTIONS,
        writable: false,
    });
    Object.defineProperty(defaults, 'currentSessionProviderUsageGaugeWindows', {
        value: DEFAULT_USAGE_GAUGE_WINDOWS,
    });
    Object.freeze(defaults);
    fastDefaultSettingsSnapshots.add(defaults);
    return defaults as unknown as Settings;
}

export const settingsDefaults: Settings = createLazySettingsDefaults();

/**
 * Apply the remaining Settings-owned runtime projections after Protocol and
 * Voice have preserved their persisted raw carriers for writeback.
 */
export function projectRuntimeAccountSettings<T extends Partial<UsageGaugeSettings>>(
    settings: T,
    previous?: Settings,
): T & CurrentSessionAuthoringSelectionsRuntimeProjection & Pick<RuntimeAccountSettings, 'currentSessionProviderUsageGaugeWindows'> {
    Object.defineProperty(settings, 'currentSessionProviderUsageGaugeWindows', {
        value: projectUsageGaugeWindows(settings, previous?.currentSessionProviderUsageGaugeWindows),
    });
    return attachCurrentSessionAuthoringSelectionsRuntimeProjection(settings, previous) as
        T & CurrentSessionAuthoringSelectionsRuntimeProjection & Pick<RuntimeAccountSettings, 'currentSessionProviderUsageGaugeWindows'>;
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

function tryFastParseCleanSettings(input: unknown): Settings | null {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const raw = input as Record<string, unknown>;
    if (raw.schemaVersion !== undefined && raw.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
        return null;
    }
    const keys = Object.keys(raw);
    const defaultsRecord = settingsDefaults as unknown as Record<string, unknown>;
    // Finish route selection before parsing any field. Complex documents need
    // Protocol's cross-field normalization and must enter that parser directly.
    for (const key of keys) {
        if (FAST_PATH_EXCLUDED_KEYS.has(key) || MIGRATED_SESSION_ORGANIZATION_ACCOUNT_SETTING_KEYS.has(key)) return null;
        if (!PROTOCOL_SETTING_KEY_SET.has(key) && !LOCAL_ACCOUNT_SETTING_KEY_SET.has(key)) return null;
        const value = raw[key];
        if (key === 'preferredLanguage' && value === 'zh') return null;
        if (key === 'sessionBusySteerSendPolicy' && value === 'queue_for_review') return null;
        if (value === undefined) continue;
        const defaultValue = defaultsRecord[key];
        if (Object.is(value, defaultValue)) continue;
        if (value !== null && typeof value === 'object') return null;
        // Fail closed to the full protocol recovery path on primitive type mismatches so
        // catch-wrapped stored schemas never silently bypass recovery semantics.
        if (
            (typeof defaultValue === 'boolean' || typeof defaultValue === 'number' || typeof defaultValue === 'string')
            && typeof value !== typeof defaultValue
        ) {
            return null;
        }
    }
    let overrides: Record<string, unknown> | null = null;
    const protocolDefinitions = ACCOUNT_SETTING_ARTIFACTS.definitions as Record<string, { schema: { safeParse: (v: unknown) => { success: boolean; data?: unknown } } }>;
    const localDefinitions = LOCAL_ACCOUNT_SETTING_DEFINITIONS as Record<string, { schema: { safeParse: (v: unknown) => { success: boolean; data?: unknown } } }>;
    for (const key of keys) {
        const value = raw[key];
        if (value === undefined) continue;
        const defaultValue = defaultsRecord[key];
        if (Object.is(value, defaultValue)) continue;
        const definition = PROTOCOL_SETTING_KEY_SET.has(key)
            ? protocolDefinitions[key]
            : localDefinitions[key];
        if (!definition) return null;
        const parsed = definition.schema.safeParse(value);
        if (!parsed.success) return null;
        if (overrides === null) overrides = {};
        overrides[key] = parsed.data;
    }
    if (overrides === null) return settingsDefaults;
    const result: Record<string, unknown> = {};
    const descriptors: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(settingsDefaults);
    for (const [key, value] of Object.entries(overrides)) {
        descriptors[key] = {
            value,
            enumerable: true,
            writable: true,
            configurable: true,
        };
    }
    if (Object.hasOwn(overrides, 'sessionProviderUsageGaugeWindowMode')) {
        descriptors.currentSessionProviderUsageGaugeWindows = {
            value: projectUsageGaugeWindows(overrides as Partial<UsageGaugeSettings>),
        };
    }
    Object.defineProperties(result, descriptors);
    fastDefaultSettingsSnapshots.add(result);
    return result as unknown as Settings;
}

/**
 * Protocol parses every server-synced key and preserves forward-compatible unknown keys. UI
 * migrations validate changed fields and retain the untouched Protocol parse; device-local
 * fields are projected separately and are never part of the Protocol persistence contract.
 */
export function settingsParse(settings: unknown): Settings {
    if (isEmptySettingsInput(settings)) {
        return settingsDefaults;
    }
    const fastParsed = tryFastParseCleanSettings(settings);
    if (fastParsed !== null) {
        return fastParsed;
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
    const { settings: migrated, needsLegacyVoiceRoundTrip } = applyAccountSettingsCompatibilityMigrations({
        input: raw,
        settings: initial,
        inputSchemaVersion,
        supportedSchemaVersion: SUPPORTED_SCHEMA_VERSION,
    });
    // Retain the full round trip for legacy Voice recovery, which can construct
    // nested carriers. Ordinary migrations validate their changed fields in place.
    const canonical = stripRetiredNewSessionSettings(
        needsLegacyVoiceRoundTrip ? parseProtocolAccountSettings(migrated) : migrated,
    );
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
    if (!needsLegacyVoiceRoundTrip && !migratedLegacyChat) {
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
