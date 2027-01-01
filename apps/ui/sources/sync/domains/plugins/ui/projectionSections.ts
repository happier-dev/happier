import { DAEMON_PROJECTION_LIST_EXTENSIONS, DAEMON_PROJECTION_PLUGIN_SELECTABLE_SECTIONS, DAEMON_PROJECTION_SESSION_PLUGINS,
    daemonProjectionPluginSectionId } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import type { PluginUiProjectionModel } from './projection';

// These are the fields AppShell can publish from a standalone section answer.
// Section absence only settles fields produced by that section.
export const APP_SHELL_PRESENTATION_FIELDS_BY_SECTION = {
    actionsById: ['actionsById'],
    resourcesById: ['resourcesById'],
    'familiesById.inputTypes': ['inputTypesById'],
    'familiesById.subjectKinds': ['subjectKindsById'],
    'familiesById.storeKinds': ['storeKindsById'],
    'familiesById.pluginUi': ['translationsByPluginId', 'sessionHeaderActionsById', 'sessionInfoSectionsById', 'searchProvidersById', 'mediaSourcesById',
        'hostedWebById', 'reactNativeBundlesById', 'surfacePlacementsById', 'openableContentViewersById', 'settingsGroupsById', 'settingsPagesById',
        'listExtensionsById', 'unknownEntriesById'],
    [DAEMON_PROJECTION_LIST_EXTENSIONS]: ['listExtensionsById'],
} as const satisfies Record<string, readonly (keyof PluginUiProjectionModel)[]>;

export type AppShellPresentationSection = keyof typeof APP_SHELL_PRESENTATION_FIELDS_BY_SECTION;
export const APP_SHELL_PRESENTATION_SECTIONS = Object.freeze(
    Object.keys(APP_SHELL_PRESENTATION_FIELDS_BY_SECTION) as AppShellPresentationSection[],
);

// Presented UI needs destinations, their executable Actions, physical renderer facts,
// Account descriptors, Store registry sources, backup destinations, Voice catalog authority and translation Resource declarations.
// Other catalogues retain separate demand.
export const CONNECTED_ACCOUNT_PROJECTION_SECTIONS = ['familiesById.connectedAccounts'] as const;
export const VOICE_PROVIDER_PROJECTION_SECTIONS = ['familiesById.voiceProviders'] as const;
// Collection extensions describe columns and row details without invoking Actions or Resources.
export const LIST_EXTENSION_PROJECTION_SECTIONS = [DAEMON_PROJECTION_LIST_EXTENSIONS] as const;
export const THEME_PROJECTION_SECTIONS = ['familiesById.themes'] as const;
export const SKILL_PROJECTION_SECTIONS = ['familiesById.skills'] as const;
export const PLUGIN_UI_SECTIONS = ['actionsById', 'familiesById.pluginUi', 'familiesById.pluginBrowser',
    ...CONNECTED_ACCOUNT_PROJECTION_SECTIONS, 'familiesById.inputTypes', ...VOICE_PROVIDER_PROJECTION_SECTIONS,
    'familiesById.subjectKinds', 'familiesById.storeKinds', 'familiesById.registrySources', ...THEME_PROJECTION_SECTIONS, 'familiesById.backupDestinations', 'resourcesById'] as const;
/**
 * Store registry source declarations alone (Deploy an app's starters). A Machine publishes them as soon as
 * this section is read; its other presentation sections are not waited on.
 */
export const REGISTRY_SOURCE_PROJECTION_SECTIONS = ['familiesById.registrySources'] as const;
/**
 * A Session presents only the plugins its surfaces render: the Machine's
 * manifest names them (`sessionPluginIds`). Actions, Resources and plugin UI
 * entries are read for those plugins; another plugin's slice is read when a
 * lookup needs it (`pluginSliceSections`), never treated as retired.
 */
const SESSION_SLICES: Readonly<Record<string, string>> = Object.fromEntries(DAEMON_PROJECTION_PLUGIN_SELECTABLE_SECTIONS
    .map(section => [section, daemonProjectionPluginSectionId(section, DAEMON_PROJECTION_SESSION_PLUGINS)]));
function sessionSlices(sections: readonly string[]): readonly string[] {
    return Object.freeze(sections.map(section => SESSION_SLICES[section] ?? section));
}
/** One plugin's Actions, Resources and client UI presentation slices. */
export function pluginSliceSections(pluginId: string): readonly string[] {
    return slicePluginSections(['actionsById', 'resourcesById', 'familiesById.pluginUi'], pluginId);
}
/** A demand's selectable sections narrowed to one plugin's slices; other sections are kept whole. */
export function slicePluginSections(sections: readonly string[], pluginId: string): readonly string[] {
    const selectable = new Set<string>(DAEMON_PROJECTION_PLUGIN_SELECTABLE_SECTIONS);
    return Object.freeze(sections.map(section => selectable.has(section)
        ? daemonProjectionPluginSectionId(section as (typeof DAEMON_PROJECTION_PLUGIN_SELECTABLE_SECTIONS)[number], pluginId)
        : section));
}
const pluginUiSectionsByPluginId = new Map<string, readonly string[]>();
/** The plugin's slices of a complete presentation. */
export function pluginUiSections(pluginId: string): readonly string[] {
    let sections = pluginUiSectionsByPluginId.get(pluginId);
    if (!sections) {
        sections = slicePluginSections(PLUGIN_UI_SECTIONS, pluginId);
        pluginUiSectionsByPluginId.set(pluginId, sections);
    }
    return sections;
}
/**
 * One plugin's Actions and UI present once these are answered: global Search reads exactly these, and
 * the AppShell admits the plugin's slices by them. Approval subjects settle by their own whole section.
 */
export const PRESENTED_PLUGIN_SLICE_SECTIONS = ['actionsById', 'familiesById.pluginUi', 'familiesById.inputTypes', 'resourcesById'] as const;
/** UI renderer and translation Resources; input types and approval subjects can reference other plugins. */
export const MOUNTED_PLUGIN_UI_SECTIONS = ['actionsById', 'familiesById.pluginUi',
    'familiesById.inputTypes', 'familiesById.subjectKinds', 'resourcesById'] as const;
const mountedPluginUiSectionsByPluginId = new Map<string, readonly string[]>();
export function mountedPluginUiSections(pluginId: string): readonly string[] {
    let sections = mountedPluginUiSectionsByPluginId.get(pluginId);
    if (!sections) {
        sections = slicePluginSections(MOUNTED_PLUGIN_UI_SECTIONS, pluginId);
        mountedPluginUiSectionsByPluginId.set(pluginId, sections);
    }
    return sections;
}
/**
 * One plugin's detail page or side pane: its own Actions, Resources and UI entries,
 * plus settings, Agents and setup-relevant families without reading every other plugin's
 * contribution inventory (`'complete'`).
 */
export const PLUGIN_DETAIL_BASE_SECTIONS = [
    'agentsById',
    'installedPackagesById',
    'settingsById',
    ...CONNECTED_ACCOUNT_PROJECTION_SECTIONS,
    'familiesById.mcp',
    'familiesById.machineRecipes',
] as const;
const pluginDetailSectionsByPluginId = new Map<string, readonly string[]>();
export function pluginDetailSections(pluginId: string): readonly string[] {
    let sections = pluginDetailSectionsByPluginId.get(pluginId);
    if (!sections) {
        sections = Object.freeze([...PLUGIN_DETAIL_BASE_SECTIONS, ...pluginSliceSections(pluginId)]);
        pluginDetailSectionsByPluginId.set(pluginId, sections);
    }
    return sections;
}
/** Session header, panes and runtime present Session plugins and their Browser and Account integrations. */
export const SESSION_PLUGIN_UI_SECTIONS = sessionSlices([
    ...MOUNTED_PLUGIN_UI_SECTIONS, 'familiesById.pluginBrowser', ...CONNECTED_ACCOUNT_PROJECTION_SECTIONS,
]);
/** Session command palette lists only Session-scoped Actions, already covered by `sessionPluginIds`. */
export const SESSION_COMMAND_PALETTE_PROJECTION_SECTIONS = sessionSlices(PRESENTED_PLUGIN_SLICE_SECTIONS);
// Message Actions resolve their Actions, UI entries and Resources for the Session's plugins.
export const SESSION_MESSAGE_ACTION_PROJECTION_SECTIONS = sessionSlices(['actionsById', 'familiesById.pluginUi', 'resourcesById']);
// Transcript Activities render their declared Resource rows from the UI family alone.
export const TRANSCRIPT_ACTIVITY_PROJECTION_SECTIONS = sessionSlices(['familiesById.pluginUi']);
// Administration ranks origin candidates from installed-package facts. `base` and
// `installedPackagesById` are always loaded, so the candidate question demands no family.
export const PLUGIN_EXECUTION_ORIGIN_CANDIDATE_SECTIONS = [] as const satisfies readonly string[];
// Search renders provider declarations and invokes their Actions. Package
// admission and base facts are included by the deferred-section owner.
export const PLUGIN_SEARCH_SECTIONS = ['searchProviders'] as const;
// Event authoring also presents setup Actions and their plugin UI/input facts.
export const PLUGIN_EVENT_AUTOMATION_SECTIONS = [...MOUNTED_PLUGIN_UI_SECTIONS, ...CONNECTED_ACCOUNT_PROJECTION_SECTIONS, 'automationEligibleEvents'] as const;
// Catalog labels may reference translation Resources. Before/after Actions also
// resolve the declared subject kind for the operand picker.
const WORKFLOW_CATALOG_PRESENTATION_SECTIONS = ['familiesById.pluginUi', 'resourcesById'] as const;
export const WORKFLOW_STEP_ACTION_CATALOG_SECTIONS = ['actionsById', ...WORKFLOW_CATALOG_PRESENTATION_SECTIONS] as const;
export const WORKFLOW_TRIGGER_ACTION_CATALOG_SECTIONS = [...WORKFLOW_STEP_ACTION_CATALOG_SECTIONS, 'familiesById.subjectKinds'] as const;
export const WORKFLOW_TRIGGER_EVENT_CATALOG_SECTIONS = [...WORKFLOW_CATALOG_PRESENTATION_SECTIONS, 'automationEligibleEvents'] as const;
export const WORKFLOW_LINK_CATALOG_SECTIONS = [...new Set([
    ...WORKFLOW_TRIGGER_ACTION_CATALOG_SECTIONS, ...WORKFLOW_TRIGGER_EVENT_CATALOG_SECTIONS,
])];
// A composer host presents Agent/model chips, Composer controls, regions,
// attachments, references and their Actions; unrelated catalogues load at their consumers.
export const COMPOSER_HOST_PROJECTION_SECTIONS = sessionSlices(['agentsById', 'actionsById', 'resourcesById', 'familiesById.pluginUi',
    'familiesById.providers', ...CONNECTED_ACCOUNT_PROJECTION_SECTIONS, 'familiesById.inputTypes',
    'familiesById.composerAttachments', 'familiesById.composerControls', 'familiesById.composerRegions',
    'contributionIntrospection', 'composerSurfaceCatalog']);
