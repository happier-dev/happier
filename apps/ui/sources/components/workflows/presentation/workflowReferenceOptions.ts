import * as React from 'react';
import { getBuiltinWorkflowCatalogV1 } from '@happier-dev/protocol/workflows';
import type { BuiltinWorkflowIconV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { createPluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { projectWorkflowPluginSourceV1 } from '@happier-dev/protocol/workflows/workflowPluginSourceContractV1';
import { useShallow } from 'zustand/react/shallow';

import { isSharedWithYouWorkflowDefinition, useWorkflowDefinitionLibrary } from '@/components/workflows/library/workflowLibraryReads';
import { captureDaemonMergedProjectionReader } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { getStorage, useStorage, useActiveServerAccountScopeLifetime, useSetting } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { resolveUiAccountActionFallbackMachineId } from '@/sync/ops/actions/accountActionDeps';
import { resolveVisibleMachinesForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';
import { t } from '@/text';
import { formatWorkflowDefinitionContentUnavailableReason, formatWorkflowDefinitionLibraryTitle } from './workflowProblemPresentation';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import { workflowReferenceHeaderTitle, readWorkflowReferenceHeaderTitles } from './workflowReferenceHeaderTitles';
import { isArtifactOnlyHomeAccountChange, subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { sync } from '@/sync/sync';
import { repositoryWorkflowTitle } from './repositoryWorkflowPresentation';

/** A workflow a Run a workflow step can name, as the picker and the block both present it. */
export type WorkflowReferenceOption = Readonly<{
    ref: string;
    title: string;
    /** Where the workflow comes from. Omitted for the person's own workflows. */
    origin?: 'builtin' | 'shared' | 'plugin';
    /** The built-in's own mark. */
    icon?: BuiltinWorkflowIconV1;
    unavailableReason?: string;
    /** What a saved workflow says it is for (`test`, `suite`). */
    purpose?: WorkflowDefinitionV1['purpose'];
    stepCount?: number | null;
}>;

/** The built-in workflows, named by their catalog titles. */
export function listBuiltinWorkflowReferenceOptions(): readonly WorkflowReferenceOption[] {
    return getBuiltinWorkflowCatalogV1().map((entry) => ({ ref: entry.id, title: t(entry.titleKey as never), origin: 'builtin', icon: entry.icon }));
}

/**
 * Names for already-admitted references, not an options/catalog demand. The trigger reader has
 * resolved its targets before publishing rows. Cached headers and plugin contributions use admitted
 * stores; missing or addressed saved references read only their exact headers without listing options.
 */
export function useWorkflowReferenceTitles(refs: readonly string[], enabled = true, accountLifetime?: ServerAccountScopeLifetime | null): (ref: string) => string | null {
    return useWorkflowReferenceTitleRead(refs, enabled, accountLifetime).title;
}

const EMPTY_STRINGS: readonly string[] = Object.freeze([]);
const EMPTY_STORAGE_SCOPE = Object.freeze({});

/**
 * The same names, plus whether a saved reference's header is still being read: a row naming that
 * workflow holds its title slot until the read settles instead of showing a generic "Run a workflow"
 * that the name then replaces. A settled read with no name is not pending; the caller's fallback applies.
 */
export function useWorkflowReferenceTitleRead(refs: readonly string[], enabled = true, accountLifetime?: ServerAccountScopeLifetime | null): Readonly<{
    title: (ref: string) => string | null;
    isPending: (ref: string) => boolean;
    /** A saved workflow whose header was read and isn't there or can't be opened: deleted, or no longer shared. */
    isUnavailable: (ref: string) => boolean;
}> {
    accountLifetime = useWorkflowAccountLifetime(accountLifetime);
    const activeLifetime = useActiveServerAccountScopeLifetime(enabled && accountLifetime === undefined);
    const lifetime = accountLifetime === undefined ? activeLifetime : accountLifetime;
    const language = useSetting('preferredLanguage');
    const requested = React.useMemo(() => refs.map(ref => ({ ref, parsed: parseWorkflowDefinitionRefV1(ref) })), [refs]);
    const artifactIds = React.useMemo(() => [...new Set(requested.flatMap(({ parsed }) => parsed?.kind === 'artifact' ? [parsed.artifactId] : []))], [requested]);
    const pluginsEnabled = enabled && requested.some(({ parsed }) => parsed?.kind === 'plugin');
    const useStore = getStorage();
    const headersScope = React.useMemo(
        () => (enabled && artifactIds.length > 0 ? { settingsScope: true as const, artifacts: artifactIds } : EMPTY_STORAGE_SCOPE),
        [artifactIds, enabled],
    );
    const headers = useStorage(useShallow(state => artifactIds.map(id => {
        const artifact = state.artifacts[id];
        const current = enabled && lifetime?.isCurrent() && areAccountSettingsScopesEqual(state.settingsScope, lifetime.scope);
        // undefined: not in the store yet (its read may be in flight); null: read, with no readable header.
        if (current && artifact === undefined) return undefined;
        return current && artifact?.isDecrypted && artifact.ownerAccountId && artifact.access ? artifact.rawHeader ?? null : null;
    })), headersScope);
    const [activeSettledKey, setActiveSettledKey] = React.useState<string | null>(null);
    const addressed = !areServerAccountScopesEqual(activeLifetime?.scope, lifetime?.scope);
    const addressedReadEnabled = enabled && artifactIds.length > 0 && lifetime?.isCurrent() === true && addressed;
    const artifactKey = JSON.stringify(artifactIds);
    React.useEffect(() => {
        if (!enabled || addressed || !activeLifetime?.isCurrent() || !lifetime?.isCurrent()) return;
        const state = useStore.getState();
        const sameScope = areAccountSettingsScopesEqual(state.settingsScope, lifetime.scope);
        const missing = (JSON.parse(artifactKey) as string[]).filter(id => !sameScope || state.artifacts[id] === undefined);
        if (missing.length === 0) return;
        const controller = new AbortController();
        const retirement = activeLifetime.onRetire(() => controller.abort());
        // Demand starts with the visible references. Later store deletions withdraw their names;
        // they never turn into a second read that could resurrect an already removed row.
        void sync.refreshArtifactsByIds(missing, { signal: controller.signal }).catch(() => {})
            .finally(() => { if (!controller.signal.aborted) setActiveSettledKey(artifactKey); });
        return () => { controller.abort(); retirement.dispose(); };
    }, [activeLifetime, addressed, artifactKey, enabled, lifetime, useStore]);
    const [addressedRead, setAddressedRead] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime; artifactKey: string; titles: readonly (string | null | undefined)[] | null;
    }> | null>(null);
    const addressedReadRef = React.useRef(addressedRead);
    addressedReadRef.current = addressedRead;
    React.useEffect(() => {
        if (!addressedReadEnabled || !lifetime) return;
        const ids = JSON.parse(artifactKey) as string[];
        const requestedIds = new Set(ids);
        let controller: AbortController | null = null;
        const refresh = () => {
            controller?.abort();
            const attempt = new AbortController();
            controller = attempt;
            void readWorkflowReferenceHeaderTitles(ids, lifetime, attempt.signal).then(titles => {
                if (attempt.signal.aborted || !lifetime.isCurrent()) return;
                setAddressedRead(previous => previous?.lifetime === lifetime && previous.artifactKey === artifactKey
                    && previous.titles?.length === titles.length && titles.every((title, index) => title === previous.titles?.[index])
                    ? previous : { lifetime, artifactKey, titles });
            }).catch(() => {
                if (attempt.signal.aborted || !lifetime.isCurrent()) return;
                setAddressedRead(previous => previous?.lifetime === lifetime && previous.artifactKey === artifactKey
                    ? previous : { lifetime, artifactKey, titles: null });
            });
        };
        const retirement = lifetime.onRetire(() => { controller?.abort(); setAddressedRead(null); });
        const unsubscribe = subscribeHomeAccountChange(event => {
            if (!areServerProfileIdentifiersEquivalent(event.serverId, lifetime.scope.serverId)
                || event.workflowDefinitionsAffect === false) return;
            if (isArtifactOnlyHomeAccountChange(event) && event.entityIds !== undefined
                && !event.entityIds.some(id => requestedIds.has(id))) return;
            refresh();
        }, {
            serverIds: [lifetime.scope.serverId],
            reconnect: {
                readNotCurrent: () => addressedReadRef.current?.lifetime !== lifetime
                    || addressedReadRef.current?.artifactKey !== artifactKey || addressedReadRef.current.titles === null,
            },
        });
        refresh();
        return () => { controller?.abort(); retirement.dispose(); unsubscribe(); };
    }, [addressedReadEnabled, artifactKey, lifetime]);
    const currentAddressedRead = addressedReadEnabled && addressedRead?.lifetime === lifetime
        && addressedRead.artifactKey === artifactKey && lifetime?.isCurrent() ? addressedRead : null;
    const addressedTitles = currentAddressedRead?.titles;
    const visibleMachineScope = React.useMemo<StorageSubscriptionScope>(() => {
        if (!pluginsEnabled || !lifetime?.isCurrent()) return EMPTY_STORAGE_SCOPE;
        const homeKeys = resolveSessionListHomeSubscriptionKeys(lifetime.scope.serverId);
        return {
            machines: true,
            machineListByServerId: homeKeys,
            machineListStatusByServerId: homeKeys,
        };
    }, [lifetime, pluginsEnabled]);
    const visibleMachineIds = useStorage(useShallow(state => {
        if (!pluginsEnabled || !lifetime?.isCurrent()) return EMPTY_STRINGS;
        return resolveVisibleMachinesForActiveServerFromState(state, lifetime.scope).map(machine => machine.id);
    }), visibleMachineScope);
    const reachabilityRevision = useMachineReachabilityRevision(pluginsEnabled && lifetime != null, lifetime?.scope);
    const pluginRefs = React.useMemo(() => new Set(requested.flatMap(({ ref, parsed }) => parsed?.kind === 'plugin' ? [ref] : [])), [requested]);
    const readers = React.useMemo(() => {
        if (!pluginsEnabled || visibleMachineIds.length === 0 || !lifetime?.isCurrent()) return [];
        const relay = resolveUiAccountActionFallbackMachineId(lifetime.scope);
        // The current relay names its references first; a still-visible admitted source retains
        // inert labels while a replacement relay has not supplied those references yet.
        const ordered = [
            ...visibleMachineIds.filter(machineId => machineId === relay),
            ...visibleMachineIds.filter(machineId => machineId !== relay),
        ];
        return ordered.map(machineId => ({ relay: machineId === relay,
            reader: captureDaemonMergedProjectionReader({ machineId, serverId: lifetime.scope.serverId,
                sections: ['familiesById.workflows'] }) }));
    }, [lifetime, pluginsEnabled, reachabilityRevision, visibleMachineIds]);
    const readAdmitted = React.useCallback((reader: ReturnType<typeof captureDaemonMergedProjectionReader>) => {
        const entry = reader.readCached();
        return lifetime?.isCurrent() && entry?.accountCurrentness?.isCurrent()
            && areServerAccountScopesEqual(entry.accountScope ?? null, lifetime.scope)
            && (entry.kind === 'ready' || entry.kind === 'error') && entry.inputs
            ? entry.inputs : null;
    }, [lifetime]);
    const hasRequestedPlugin = React.useCallback((inputs: ReturnType<typeof readAdmitted>) =>
        Object.values(inputs?.pluginProjectionV2?.familiesById.workflows?.entriesById ?? {}).some(workflow => workflow.pluginId
            && pluginRefs.has(projectWorkflowPluginSourceV1({ pluginId: workflow.pluginId,
                pluginVersion: workflow.pluginVersion, definition: workflow.definition }).workflow)), [pluginRefs]);
    const selectTitles = useShallow(React.useCallback(() => {
        const titles = new Map<string, string>();
        const readText = createPluginLocalizedTextResolver({ projection: null });
        for (const { reader } of readers) {
            const inputs = readAdmitted(reader);
            for (const workflow of Object.values(inputs?.pluginProjectionV2?.familiesById.workflows?.entriesById ?? {})) {
                if (!workflow.pluginId) continue;
                const source = projectWorkflowPluginSourceV1({ pluginId: workflow.pluginId,
                    pluginVersion: workflow.pluginVersion, definition: workflow.definition }, readText);
                if (pluginRefs.has(source.workflow) && !titles.has(source.workflow)) titles.set(source.workflow, source.title);
            }
        }
        return [...pluginRefs].map(ref => titles.get(ref) ?? null);
    }, [pluginRefs, readAdmitted, readers]));
    const readTitles = React.useCallback(() => selectTitles(undefined), [selectTitles]);
    const subscribeInputs = React.useCallback((notify: () => void) => {
        // Empty/unrelated fleet snapshots do not become subscriptions. The relay is observed even
        // before its answer exists; retained sources are observed only for the visible exact refs.
        const stops = readers.filter(({ relay, reader }) => relay || hasRequestedPlugin(readAdmitted(reader)))
            .map(({ reader }) => reader.subscribeSummary(notify));
        return () => { for (const stop of stops) stop(); };
    }, [hasRequestedPlugin, readAdmitted, readers]);
    const pluginTitles = React.useSyncExternalStore(subscribeInputs, readTitles, readTitles);
    const titles = React.useMemo(() => {
        const result = new Map(listBuiltinWorkflowReferenceOptions().map(option => [option.ref, option.title]));
        for (const { ref, parsed } of requested) if (parsed?.kind === 'repo') result.set(ref, repositoryWorkflowTitle(parsed.path));
        artifactIds.forEach((id, index) => {
            const title = addressedReadEnabled ? addressedTitles?.[index] : workflowReferenceHeaderTitle(headers[index]);
            if (title !== undefined) result.set(id, title ?? t('common.unavailable'));
        });
        if (pluginsEnabled && lifetime?.isCurrent()) {
            [...pluginRefs].forEach((ref, index) => {
                const title = pluginTitles[index];
                if (title !== undefined && title !== null) result.set(ref, title);
            });
        }
        return result;
    }, [addressedReadEnabled, addressedTitles, artifactIds, headers, language, lifetime, pluginTitles, pluginRefs, pluginsEnabled, requested]);
    const title = React.useCallback((ref: string) => titles.get(ref) ?? null, [titles]);
    const isPending = React.useCallback((ref: string) => {
        if (titles.has(ref)) return false;
        const parsed = parseWorkflowDefinitionRefV1(ref);
        if (parsed?.kind !== 'artifact') return false;
        const index = artifactIds.indexOf(parsed.artifactId);
        if (index < 0) return false;
        return addressedReadEnabled ? currentAddressedRead === null
            : headers[index] === undefined && activeSettledKey !== artifactKey;
    }, [titles, artifactIds, addressedReadEnabled, currentAddressedRead, headers, activeSettledKey, artifactKey]);
    const isUnavailable = React.useCallback((ref: string) => {
        const parsed = parseWorkflowDefinitionRefV1(ref);
        const index = parsed?.kind === 'artifact' ? artifactIds.indexOf(parsed.artifactId) : -1;
        if (index < 0 || isPending(ref)) return false;
        // A read that failed as a whole (`null`) says nothing about one workflow.
        return addressedReadEnabled ? addressedTitles != null && addressedTitles[index] == null : headers[index] == null;
    }, [addressedReadEnabled, addressedTitles, artifactIds, headers, isPending]);
    return React.useMemo(() => ({ title, isPending, isUnavailable }), [title, isPending, isUnavailable]);
}

/**
 * The person's own saved workflows as references, from the library owner's one
 * read. Mounted only for an open reference picker; an already-named block uses
 * the exact reference readers instead of demanding collection pages.
 */
export function useWorkflowLibraryReferenceOptions(options?: Readonly<{ enabled?: boolean; accountLifetime?: ServerAccountScopeLifetime | null }>): readonly WorkflowReferenceOption[] {
    return useWorkflowReferenceLibrary(options).options;
}

/** Reference presentation borrows pagination/retry from the one library reader. */
export function useWorkflowReferenceLibrary(options?: Readonly<{ enabled?: boolean; accountLifetime?: ServerAccountScopeLifetime | null }>) {
    const library = useWorkflowDefinitionLibrary(options);
    const references = React.useMemo(
        (): readonly WorkflowReferenceOption[] => [
            ...library.definitions.map((definition) => ({ ref: definition.definitionId, title: formatWorkflowDefinitionLibraryTitle(definition),
                stepCount: definition.stepCount,
                ...(definition.purpose === undefined ? {} : { purpose: definition.purpose }),
                ...(isSharedWithYouWorkflowDefinition(definition) ? { origin: 'shared' as const } : {}),
                ...(definition.contentStatus === 'unavailable'
                    ? { unavailableReason: formatWorkflowDefinitionContentUnavailableReason(definition.contentUnavailableReason) } : {}) })),
            ...library.pluginWorkflows.map((source) => ({ ref: source.workflow, title: source.title, origin: 'plugin' as const })),
        ],
        [library.definitions, library.pluginWorkflows],
    );
    return React.useMemo(() => ({ ...library, options: references }), [library, references]);
}
