import type * as React from 'react';
import { normalizePluginUiSubPathV1, PluginUiDestinationReferenceV1Schema } from '@happier-dev/protocol/plugins/ui';
import { HappierStorageCategoryIdV1Schema } from '@happier-dev/protocol/storage/storageV1';

import { GuardBarAccessory } from '@/components/machines/guard/GuardBarAccessory';
import { GuardTab } from '@/components/machines/guard/GuardTab';
import { MachineProcessesTab, parseMachineProcessesParams, ProcessesBarAccessory } from '@/components/machines/processes/MachineProcessesTab';
import { MachineStorageTab, StorageTabBarAccessory } from '@/components/machines/storage/MachineStorageTab';
import { MachineSandboxesTab } from '@/components/machines/sandboxes/MachineSandboxesTab';
import { MachineSecurityTab } from '@/components/machines/security/MachineSecurityTab';
import { MACHINE_ISOLATION_WORK_KINDS } from '@/components/machines/security/isolation/machineIsolationChoices';
import { MachineScheduledTab } from '@/components/machines/scheduled/MachineScheduledTab';
import { MachineSetupTab, parseMachineSetupParams } from '@/components/machines/setup/MachineSetupTab';
import type { TranslationKeyNoParams } from '@/text';
import type { IconName } from '@/components/ui/icons/Icon';



import { MachineOverview } from './MachineOverview';
import { MachineServicesHubTab } from './MachineTabCompositions';
import { MachineToolsTab } from './MachineToolsTab';
import { MachineSettingsTab } from './MachineSettingsTab';
import { MachinePluginPageTab } from './MachinePluginPageTab';
import { machinePageTabEntryKey, machinePageTabKey, type MachinePageTabId, type MachinePageTabParams, type MachinePageTabBodyProps, type MachinePageTabBarAccessoryProps } from './machinePageTabQuery';
export { machinePageTabEntryKey } from './machinePageTabQuery';

/**
 * The machine page's tabs (machine-surfaces-1204, owner-approved 2026-12-04: Overview · Processes · Storage · Services ·
 * Agents & tools · Security · Settings, plugin pages before Security; earlier R2 and MACH-COMPOSE D1 tabs fold in). One typed static table, edited
 * by the plan that lands a tab body: no registry, no contribution family. A tab is listed only once its
 * body exists; with Overview alone the page draws no tab bar.
 */
export type MachinePageTabEntry = (Readonly<{ titleKey: TranslationKeyNoParams; label?: undefined }>
    /** A plugin page carries its declaration's resolved title. */
    | Readonly<{ label: string; titleKey?: undefined }>) & Readonly<{
    id: MachinePageTabId;
    /** Set when one id names several tabs (each plugin page); otherwise the id is the tab's key. */
    key?: string;
    icon?: IconName;
    disabledReason?: string | null;
    Body: React.ComponentType<MachinePageTabBodyProps>;
    /** Drawn at the end of the tab bar on wide layouts while this tab is open; phones keep it in the body. */
    BarAccessory?: React.ComponentType<MachinePageTabBarAccessoryProps>;
    /**
     * The tab this one folded into (machine-surfaces-1204): it is not in the bar; its links still open it, under that
     * tab, which the bar shows selected.
     */
    parent?: MachinePageTabId;
    /** Core-only bodies may suspend while hidden. Bodies with arbitrary plugin regions retain their effects. */
    suspendWhenHidden?: boolean;
    /**
     * A body with nothing that must run while hidden (no in-flight action, approval or scoped binding) hides through
     * Activity: its effects withdraw and it renders nothing until shown. A frozen body is re-attempted, with a retry
     * render, on every store update while hidden.
     */
    hiddenMode?: 'activity';
    /** Reads this tab's params from the route query; unknown values fall back to the tab's defaults. */
    parseParams(raw: Readonly<Record<string, string | undefined>>): MachinePageTabParams;
    /**
     * A page this tab pushes whose list is too long to mount whole draws its own virtualized scroller (the
     * `MachinePageListHost` carries it the header and tabs), instead of scrolling inside the page's one `ItemList`.
     */
    ownsScroll?(params: MachinePageTabParams): boolean;
}>;

const OVERVIEW_PARAMS: MachinePageTabParams = Object.freeze({ id: 'overview' });
const STORAGE_PARAMS: MachinePageTabParams = Object.freeze({ id: 'storage' });

const GUARD_PARAMS: MachinePageTabParams = Object.freeze({ id: 'guard' });
const SCHEDULED_PARAMS: MachinePageTabParams = Object.freeze({ id: 'scheduled' });
const SERVICES_PARAMS: MachinePageTabParams = Object.freeze({ id: 'services' });
const SECURITY_PARAMS: MachinePageTabParams = Object.freeze({ id: 'security' });
const SANDBOXES_PARAMS: MachinePageTabParams = Object.freeze({ id: 'sandboxes' });
const TOOLS_PARAMS: MachinePageTabParams = Object.freeze({ id: 'tools' });
const SETTINGS_PARAMS: MachinePageTabParams = Object.freeze({ id: 'settings' });

/** Services' own params: one service's page or the deployment roles page when the route names it, else the list. */
function parseServicesParams(raw: Readonly<Record<string, string | undefined>>): MachinePageTabParams {
    const service = raw.service?.trim();
    if (raw.page === 'roles') return { id: 'services', page: 'roles' };
    const environmentId = raw.environmentId?.trim();
    return raw.page === 'service' && service
        ? { id: 'services', page: 'service', service, ...(environmentId ? { environmentId } : {}) }
        : SERVICES_PARAMS;
}

/** Security's own params: the tab, or the Network, Sharing or Isolation page it pushes; anything else reads as the tab. */
function parseSecurityParams(raw: Readonly<Record<string, string | undefined>>): MachinePageTabParams {
    if (raw.page === 'isolation') {
        const add = MACHINE_ISOLATION_WORK_KINDS.find(kind => kind === raw.add);
        return { id: 'security', page: 'isolation', ...(add ? { add } : {}) };
    }
    if (raw.page === 'network' || raw.page === 'sharing') return { id: 'security', page: raw.page };
    return raw.reveal === 'admin' ? { id: 'security', reveal: 'admin' } : SECURITY_PARAMS;
}

function parseGuardParams(raw: Readonly<Record<string, string | undefined>>): MachinePageTabParams {
    return raw.page === 'activity' ? { id: 'guard', page: 'activity' } : GUARD_PARAMS;
}

const STORAGE_PAGES = ['worktrees', 'suggestions', 'protected', 'agentSessions'] as const;

/** Storage's own params (plan 40 §4.11); anything unknown reads as the Happier view. */
export function parseStorageParams(raw: Readonly<Record<string, string | undefined>>): MachinePageTabParams {
    const categoryId = HappierStorageCategoryIdV1Schema.safeParse(raw.categoryId);
    if (raw.page === 'category' && categoryId.success) return { id: 'storage', page: 'category', categoryId: categoryId.data };
    const page = STORAGE_PAGES.find(page => page === raw.page);
    if (page) return { id: 'storage', page, ...(page === 'agentSessions' && raw.source ? { source: raw.source } : {}) };
    if (raw.view === 'disk') {
        return { id: 'storage', view: 'disk', ...(raw.nodeId ? { nodeId: raw.nodeId } : {}),
            ...(raw.files === 'large' || raw.files === 'old' ? { files: raw.files } : {}), ...(raw.volumeId ? { volumeId: raw.volumeId } : {}) };
    }
    if (raw.prepare === 'lowDisk' && raw.volumeId) return { id: 'storage', prepare: 'lowDisk', volumeId: raw.volumeId };
    return raw.volumeId ? { id: 'storage', volumeId: raw.volumeId } : STORAGE_PARAMS;
}

// Metro inlines named imports at their first use. Read each closed tab's component only when the page needs it,
// so switching tabs and opening a link still render synchronously.
export const MACHINE_PAGE_TABS: readonly MachinePageTabEntry[] = [
    { id: 'overview', icon: 'desktop', titleKey: 'machineDetailPage.tabs.overview', Body: MachineOverview, parseParams: () => OVERVIEW_PARAMS },
    { id: 'processes', icon: 'cpu', titleKey: 'machineProcesses.tab', get Body() { return MachineProcessesTab; }, hiddenMode: 'activity',
        get BarAccessory() { return ProcessesBarAccessory; }, parseParams: raw => parseMachineProcessesParams(raw) },
    { id: 'storage', icon: 'hard-drives', titleKey: 'machineStorage.tab', get Body() { return MachineStorageTab; }, hiddenMode: 'activity',
        get BarAccessory() { return StorageTabBarAccessory; }, parseParams: parseStorageParams,
        // Suggestions, and a kind's page (Agent sessions draws its own, which pages instead).
        ownsScroll: params => params.id === 'storage' && (params.page === 'suggestions'
            || (params.page === 'category' && params.categoryId !== undefined && params.categoryId !== 'agentSessions')) },
    { id: 'services', icon: 'stack', titleKey: 'machineServices.tab', get Body() { return MachineServicesHubTab; }, suspendWhenHidden: true, parseParams: parseServicesParams },
    { id: 'tools', icon: 'sparkle', titleKey: 'machineDetailPage.tabs.tools', get Body() { return MachineToolsTab; }, suspendWhenHidden: true, parseParams: () => TOOLS_PARAMS },
    { id: 'security', icon: 'shield-check', titleKey: 'machineDetailPage.subPages.security', get Body() { return MachineSecurityTab; }, suspendWhenHidden: true, parseParams: parseSecurityParams },
    { id: 'settings', icon: 'gear', titleKey: 'machineDetailPage.tabs.settings', get Body() { return MachineSettingsTab; }, suspendWhenHidden: true, parseParams: () => SETTINGS_PARAMS },
    // Folded into a tab above (machine-surfaces-1204, seven tabs): each keeps its links and its own pages, opened under
    // the tab that holds it now, which the bar shows selected.
    { id: 'scheduled', parent: 'services', icon: 'clock', titleKey: 'machineScheduled.title', get Body() { return MachineScheduledTab; }, suspendWhenHidden: true, parseParams: () => SCHEDULED_PARAMS },
    { id: 'guard', parent: 'settings', icon: 'shield', titleKey: 'machineGuard.tab', get Body() { return GuardTab; }, hiddenMode: 'activity',
        get BarAccessory() { return GuardBarAccessory; }, parseParams: parseGuardParams },
    { id: 'setup', parent: 'tools', icon: 'file-text', titleKey: 'machineDetailPage.tabs.setup', get Body() { return MachineSetupTab; }, suspendWhenHidden: true, parseParams: raw => parseMachineSetupParams(raw) },
    { id: 'sandboxes', parent: 'security', icon: 'cube', titleKey: 'machineDetailPage.isolation.host.tab', get Body() { return MachineSandboxesTab; }, suspendWhenHidden: true, parseParams: () => SANDBOXES_PARAMS },
];

export type MachinePagePluginTabEntry = MachinePageTabEntry & Readonly<{ id: 'plugin'; key: string; pluginId: string; localId: string; label: string }>;

/** A plugin page's params from the route: its exact qualified destination, and its canonical local location. */
function parseMachinePagePluginParams(raw: Readonly<Record<string, string | undefined>>): Extract<MachinePageTabParams, { id: 'plugin' }> | null {
    if ([raw.pluginId, raw.localId].some(value => !value || /[/\\\u0000-\u001f\u007f]/u.test(value) || value === '.' || value === '..')) return null;
    const reference = PluginUiDestinationReferenceV1Schema.safeParse({ pluginId: raw.pluginId, localId: raw.localId });
    const pluginPath = normalizePluginUiSubPathV1(raw.pluginPath ?? '');
    if (!reference.success || pluginPath === null || reference.data.pluginId !== raw.pluginId || reference.data.localId !== raw.localId) return null;
    return { id: 'plugin', pluginId: reference.data.pluginId, localId: reference.data.localId, ...(pluginPath ? { pluginPath } : {}) };
}

/** One admitted plugin Machine page as a tab after the core tabs (plan 30 §3.7); its body mounts the page itself. */
export function machinePagePluginTabEntry(page: Readonly<{ pluginId: string; localId: string; label: string; icon?: IconName; disabledReason?: string | null }>): MachinePagePluginTabEntry {
    const root = { id: 'plugin' as const, pluginId: page.pluginId, localId: page.localId };
    return {
        id: 'plugin', key: machinePageTabKey(root), pluginId: page.pluginId, localId: page.localId, label: page.label,
        icon: page.icon ?? 'puzzle-piece', disabledReason: page.disabledReason,
        get Body() { return MachinePluginPageTab; },
        // A plugin page runs arbitrary plugin regions: it keeps its effects while another tab shows.
        parseParams: raw => parseMachinePagePluginParams(raw) ?? root,
    };
}

/**
 * The tab the route names (`tab` + that tab's own params). A missing or unknown tab is Overview, so an
 * older or mistyped link still opens the page (tolerant reader). A well-formed plugin page link opens that page
 * even before the catalog lists it: its body says loading or unavailable rather than silently showing Overview.
 */
export function resolveMachinePageTab(raw: Readonly<Record<string, string | undefined>>, tabs: readonly MachinePageTabEntry[] = MACHINE_PAGE_TABS): Readonly<{
    entry: MachinePageTabEntry;
    params: MachinePageTabParams;
}> {
    if (raw.tab === 'plugin') {
        const params = parseMachinePagePluginParams(raw);
        if (params) {
            const key = machinePageTabKey(params);
            const entry = tabs.find(candidate => machinePageTabEntryKey(candidate) === key)
                ?? machinePagePluginTabEntry({ pluginId: params.pluginId, localId: params.localId, label: params.localId });
            return { entry, params };
        }
    }
    const entry = tabs.find(candidate => candidate.id !== 'plugin' && candidate.id === raw.tab) ?? tabs[0]!;
    return { entry, params: entry.parseParams(raw) };
}
