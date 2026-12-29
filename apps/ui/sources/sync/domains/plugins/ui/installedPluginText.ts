import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION } from '@/agents/registry/generatedBundledPluginEntries';

import { resolvePluginLocalizedText } from './i18n';

/**
 * An installed plugin's name or description in the App's language. A Machine reports the authored text only;
 * the App translates it while it is the text this App ships for that plugin, so any other words stay as sent.
 */
export function resolveInstalledPluginText<T extends string | null | undefined>(
    pluginId: string, field: 'displayName' | 'description', text: T,
): T | string {
    const bundled = BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION[pluginId]?.[field];
    return text && bundled !== undefined && resolvePluginLocalizedStringV2Text(bundled) === text
        ? resolvePluginLocalizedText({ projection: null, pluginId, value: bundled }) : text;
}

/** The name of a plugin this App ships, for content that names only its id. */
export function readBundledPluginName(pluginId: string): string | null {
    return resolvePluginLocalizedText({ projection: null, pluginId, value: BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION[pluginId]?.displayName }) || null;
}

/** What a plugin this App ships does, for a page that has no other word on it. */
export function readBundledPluginDescription(pluginId: string): string | null {
    return resolvePluginLocalizedText({ projection: null, pluginId, value: BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION[pluginId]?.description }) || null;
}

/** A plugin's version when it says something: "0.0.0" is a raw placeholder, never a version. */
export function readablePluginVersion(version: string): string | null {
    const text = version.trim();
    return text.length > 0 && text !== '0.0.0' ? text : null;
}
