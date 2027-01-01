import { qualifyPluginContributionReferenceV1, resolveBundledAgentRoutingIdForContributionIdentityV1 } from '../../plugins/contributionKey.js';
import type { PluginSettingsContributionV2 } from '../../plugins/contributions/settings.js';
import { areAccountSettingsJsonValuesEqual } from './accountSettingsStructuralEquality.js';

/**
 * Released 0.2 plugin Account preferences used opaque root Settings keys.
 * Scoped plugin records now own writes; a current host-owned key must never
 * be borrowed by a plugin simply because it declares a field with that name.
 * Callers supply their canonical host defaults rather than copying a key list.
 */
export function isReleasedFlatPluginSettingKey(params: Readonly<{
    localId: string;
    hostDefaults: Readonly<Record<string, unknown>>;
}>): boolean {
    const localId = params.localId.trim();
    return localId.length > 0 && !Object.hasOwn(params.hostDefaults, localId);
}

export function readReleasedFlatPluginSettingValue(params: Readonly<{
    settings: Readonly<Record<string, unknown>> | null | undefined;
    localId: string;
    hostDefaults: Readonly<Record<string, unknown>>;
}>): unknown {
    const localId = params.localId.trim();
    if (!isReleasedFlatPluginSettingKey({ localId, hostDefaults: params.hostDefaults })) return undefined;
    const settings = params.settings;
    if (!settings || typeof settings !== 'object' || !Object.hasOwn(settings, localId)) return undefined;
    const value = settings[localId];
    // The global Session/Machine selector now owns Core selection. Keep the
    // released value intact in the Account document for older readers.
    if (localId === 'claudeUnifiedTerminalHost' && value === 'herdr_core') return 'auto';
    return value;
}


type ReleasedFlatAgentSetting = Parameters<typeof isReleasedFlatPluginSettingKey>[0] & Readonly<{
    pluginId: string;
    target: PluginSettingsContributionV2['target'];
}>;

/** A released work-setting alias belongs to the bundled Agent that supplied it. */
export function ownsReleasedFlatAgentSettingV1(params: ReleasedFlatAgentSetting): boolean {
    if (params.localId !== 'codexReasoningSummaries' || params.target.kind !== 'agent'
        || !isReleasedFlatPluginSettingKey(params)) return false;
    const identity = qualifyPluginContributionReferenceV1(params.target.agent, params.pluginId);
    return identity.pluginId === params.pluginId
        && resolveBundledAgentRoutingIdForContributionIdentityV1(identity) === 'codex';
}

/** A released default value records inheritance. A different value is still a Me choice. */
export function readReleasedFlatAgentSettingValueV1(params: ReleasedFlatAgentSetting & Readonly<{
    settings: Readonly<Record<string, unknown>> | null | undefined;
    defaultValue: unknown;
}>): unknown {
    if (!ownsReleasedFlatAgentSettingV1(params)) return undefined;
    const value = readReleasedFlatPluginSettingValue(params);
    return areAccountSettingsJsonValuesEqual(value, params.defaultValue) ? undefined : value;
}
