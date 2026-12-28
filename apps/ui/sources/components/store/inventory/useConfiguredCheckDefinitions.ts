import * as React from 'react';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { isHealthCheckEventSourceV1, isHealthCheckSourceMovedToHomeV1, isHomeMonitorEventSourceV1, isMachineHealthCheckEventSourceV1, readHealthCheckEventSubjectV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import type { HealthCheckSubjectV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { projectAccountEncryptionIdentity } from '@happier-dev/sync-client';
import { projectHomeServiceCheckDefinition, readServiceCheckDefinitions, type ServiceCheckDefinitionFacts } from '@/components/projects/deployments/serviceCheckPresentation';
import { useDeploymentAccountController } from '@/components/projects/deployments/useDeploymentProject';
import { useDeploymentCollection, useDeploymentDomainPage } from '@/components/projects/deployments/useDeploymentReads';
import { createPluginEventAutomationPrivateDetailReader, readHealthCheckMonitorPlacementEditSeed, type HealthCheckMonitorPlacementEditSeed, type PluginEventAutomationPrivateDetail, type PluginEventAutomationStoredContentAccess } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import { isPluginEventAutomationTrigger, type AutomationDefinition } from '@/sync/domains/automations/automationTypes';
import { usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import { resolvePluginLocalizedText } from '@/sync/domains/plugins/ui/i18n';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { AutomationApiError, getAutomationDefinition } from '@/sync/api/automations/apiAutomations';
import { createAutomationDefinitionFromDetail } from '@/sync/domains/automations/automationDefinitionProjection';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { HappyError } from '@/utils/errors/errors';
import { useAutomations, useStorage } from '@/sync/domains/state/storage';
import { retainAutomationDefinitionDetailsDemand } from '@/sync/domains/automations/automationReadDemand';
import { useAutomationDefinitionPagination } from '@/components/automations/list/useAutomationDefinitionPagination';
import { resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

export type HomeHealthCheckSeed = Extract<HealthCheckMonitorPlacementEditSeed, { placement: 'home' }>;
export type ConfiguredCheckDefinitionFacts =
    | Readonly<{ kind: 'loading' | 'unavailable' }>
    | Readonly<{ kind: 'available'; checks: readonly (Pick<ServiceCheckDefinitionFacts, 'checkId' | 'customName' | 'name' | 'targetLabel' | 'titleTarget' | 'periodMs' | 'domainId' | 'keyFlow'>
        & Readonly<{ collectorMachineId?: string; keyFlowEnvironmentName?: string }>)[];
        environmentNames?: ReadonlyMap<string, string>;
        /** What the saved source watches; a check the Home runs carries its own in `home`. */
        subject?: HealthCheckSubjectV1;
        /** The check the Home runs by itself, with what it last found: no Machine keeps results for it. */
        home?: HomeHealthCheckSeed;
        /** The Machine assigned to run the source's checks; null until assigned, or when results arrive by webhook. */
        observerMachineId: string | null }>;
export const CONFIGURED_CHECK_DEFINITION_LOADING: ConfiguredCheckDefinitionFacts = Object.freeze({ kind: 'loading' });
const UNAVAILABLE: ConfiguredCheckDefinitionFacts = Object.freeze({ kind: 'unavailable' });
const NO_DOMAINS = Object.freeze([]);
export type ConfiguredCheckSelection = Readonly<{ automationId: string; triggerId: string }>;
type ConfiguredCheckSource = Readonly<{
    key: string;
    home: HomeHealthCheckSeed | null;
    source: PluginEventAutomationPrivateDetail['storedDefinition'] | null;
    observation: NonNullable<PluginEventAutomationPrivateDetail['trigger']['observation']> | null;
    loading: boolean;
}>;
type PrivateCheckDetails = Readonly<Partial<Record<string, Readonly<{
    storedDefinition: PluginEventAutomationPrivateDetail['storedDefinition'];
    observation: PluginEventAutomationPrivateDetail['trigger']['observation'];
}>>>>;
type DefinitionRead =
    | Readonly<{ kind: 'available' | 'missing' }>
    | Readonly<{ kind: 'unavailable'; reason: Readonly<{ code: string; status?: number; failureCause?: HappyError['failureCause'] }> }>;
export function configuredCheckDefinitionKey(automationId: string, triggerId: string): string {
    return JSON.stringify([automationId, triggerId]);
}

/**
 * The Account material that opens saved Check definitions, for the captured Account only: plain Accounts open with no
 * material, E2EE Accounts with their current material, and an Account whose material is unavailable gets null.
 */
export async function openConfiguredCheckContentAccess(lifetime: ServerAccountScopeLifetime,
    signal: AbortSignal, captured?: LazyActionAccountContext): Promise<PluginEventAutomationStoredContentAccess | null> {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    if (!lifetime.isCurrent()) return null;
    const account = captured ?? await captureLazyActionAccountContext(lifetime.scope.serverId, signal, undefined, lifetime.scope);
    try {
        if (!areServerAccountScopesEqual(lifetime.scope, account.accountLifetime.scope)) return null;
        const currentness = await account.readBorrowedAccountEncryptionCurrentness(signal);
        account.assertCurrent();
        if (!lifetime.isCurrent()) return null;
        if (currentness.mode === 'plain') return { mode: 'plain' };
        const opening = await resolveAccountScopedStorageContext(account.credentials, {
            usage: 'identity', readIdentity: async () => projectAccountEncryptionIdentity(currentness),
            serverId: account.serverId, serverUrl: account.endpointUrl, signal,
        }).catch(() => null);
        signal.throwIfAborted();
        account.assertCurrent();
        return lifetime.isCurrent() ? opening : null;
    } finally { if (!captured) account.dispose(); }
}

/** Decodes the selected Machine Checks while their Account material is held for this read. */
export async function readConfiguredCheckPrivateDetails(
    definitions: readonly AutomationDefinition[],
    readAccess: () => Promise<PluginEventAutomationStoredContentAccess | null>,
    triggerId?: string,
): Promise<PrivateCheckDetails> {
    const candidates = definitions.flatMap(definition => definition.triggers.flatMap(trigger =>
        isPluginEventAutomationTrigger(trigger) && isMachineHealthCheckEventSourceV1(trigger)
            && (triggerId === undefined || trigger.id === triggerId) ? [{ definition, triggerId: trigger.id }] : []));
    if (candidates.length === 0) return {};
    const reader = createPluginEventAutomationPrivateDetailReader(await readAccess());
    try {
        const details: Record<string, NonNullable<PrivateCheckDetails[string]>> = {};
        for (const candidate of candidates) {
            const detail = await reader.read(candidate.definition, candidate.triggerId);
            if (detail) details[configuredCheckDefinitionKey(candidate.definition.id, candidate.triggerId)] = {
                storedDefinition: detail.storedDefinition, observation: detail.trigger.observation,
            };
        }
        return details;
    } finally { reader.dispose(); }
}

function includesConfiguredCheck(definitions: readonly AutomationDefinition[]): boolean {
    return definitions.some(definition => definition.triggers.some(trigger =>
        isPluginEventAutomationTrigger(trigger) && isHealthCheckEventSourceV1(trigger)));
}
function definitionReadFailure(error: unknown): DefinitionRead {
    return { kind: 'unavailable', reason: error instanceof HappyError
        ? { code: error.code ?? 'action_failed', ...(error.status === undefined ? {} : { status: error.status }),
            ...(error.failureCause ? { failureCause: error.failureCause } : {}) }
        : { code: error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
            ? error.code : 'action_failed' } };
}

const EMPTY_AUTOMATION_SCOPE = Object.freeze({ automations: Object.freeze([]) as readonly string[] });

/** Saved Checks consume the Account's unfiltered Automation window, including Home monitors. */
export function useConfiguredCheckDefinitions(lifetime: ServerAccountScopeLifetime | null, presented: boolean,
    selection?: ConfiguredCheckSelection, complete = false) {
    const reader = usePluginAccountAvailabilityReader(lifetime?.scope ?? null, HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, { enabled: presented });
    const automationId = selection?.automationId;
    const triggerId = selection?.triggerId;
    type Snapshot = Readonly<{ lifetime: ServerAccountScopeLifetime; automationId: string | undefined; triggerId: string | undefined;
        automations: readonly AutomationDefinition[]; privateDetails: PrivateCheckDetails;
        read: DefinitionRead;
        selectedInput?: Readonly<{ cached: AutomationDefinition | undefined; attempt: number }> }>;
    const [snapshot, setSnapshot] = React.useState<Snapshot | null>(null);
    const snapshotRef = React.useRef(snapshot);
    snapshotRef.current = snapshot;
    const [attempt, setAttempt] = React.useState(0);
    const listEnabled = presented && lifetime !== null && automationId === undefined;
    const catalogAutomations = useAutomations({ enabled: listEnabled });
    const selectedAutomationId = presented && lifetime ? automationId : undefined;
    const selectedAutomationScope = React.useMemo(
        () => selectedAutomationId === undefined
            ? EMPTY_AUTOMATION_SCOPE
            : { automations: [selectedAutomationId], profileScope: true as const },
        [selectedAutomationId],
    );
    const selectedCached = useStorage(
        state => selectedAutomationId !== undefined && lifetime
            && areServerAccountScopesEqual(state.profileScope, lifetime.scope) ? state.automations[selectedAutomationId] : undefined,
        selectedAutomationScope,
    );
    const catalogRead = useStorage(state => listEnabled ? state.automationDefinitionRead : null);
    const catalogRevision = useStorage(state => listEnabled && complete ? state.selectFocusedAccountTriggerRevision(state) : null);
    const pagination = useAutomationDefinitionPagination({ enabled: listEnabled, until: includesConfiguredCheck });
    const [listRead, setListRead] = React.useState<Readonly<{ lifetime: ServerAccountScopeLifetime; read: DefinitionRead }> | null>(null);
    const refreshRequested = React.useRef(false);
    const retry = React.useCallback(() => {
        refreshRequested.current = true;
        setAttempt(value => value + 1);
    }, []);
    React.useEffect(() => {
        if (!listEnabled || !lifetime) return;
        const active = captureActiveServerAccountScopeLifetime();
        if (!active || !areServerAccountScopesEqual(active.scope, lifetime.scope)) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const release = retainAutomationDefinitionDetailsDemand(active);
        const forceRefresh = refreshRequested.current;
        refreshRequested.current = false;
        void import('@/sync/sync').then(async ({ sync }) => {
            if (complete) await sync.ensureCompleteFocusedAutomationDetails(lifetime, { signal: controller.signal, forceRefresh });
            else await sync.ensureAutomationsRead({ signal: controller.signal, settleOnFirstAttempt: true, forceRefresh });
            if (!controller.signal.aborted) setListRead({ lifetime, read: { kind: 'available' } });
        }).catch((error: unknown) => {
            if (!controller.signal.aborted) setListRead({ lifetime, read: definitionReadFailure(error) });
        });
        return () => { controller.abort(); retirement.dispose(); release(); };
    }, [listEnabled, lifetime, complete, attempt, catalogRevision]);
    React.useEffect(() => {
        if (!presented || !lifetime?.isCurrent()) return;
        if (automationId === undefined) {
            const active = captureActiveServerAccountScopeLifetime();
            if (!active || !areServerAccountScopesEqual(active.scope, lifetime.scope)) return;
        }
        const prior = snapshotRef.current?.lifetime === lifetime && snapshotRef.current.automationId === automationId
            && snapshotRef.current.triggerId === triggerId
            ? snapshotRef.current : null;
        const selectedInput = automationId === undefined ? undefined : { cached: selectedCached, attempt };
        const forceRefresh = selectedInput !== undefined && (refreshRequested.current
            || (prior?.selectedInput !== undefined && prior.selectedInput.attempt !== attempt));
        if (selectedInput && !forceRefresh && prior?.read.kind === 'available'
            && prior.selectedInput?.cached === selectedCached) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const publish = (next: Snapshot) => {
            if (controller.signal.aborted) return;
            if (selectedInput) refreshRequested.current = false;
            setSnapshot(previous => {
                const retained = previous ? retainDeep(previous, next) : next;
                // The list's coverage compares this catalog by identity, so an equal earlier one must not stand in for it.
                return automationId !== undefined || retained.automations === next.automations ? retained
                    : { ...retained, automations: next.automations };
            });
        };
        void (async () => {
            let account: LazyActionAccountContext | undefined;
            const openAccount = async () => {
                if (!account) {
                    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
                    account = await captureLazyActionAccountContext(lifetime.scope.serverId, controller.signal, undefined, lifetime.scope);
                }
                return account;
            };
            try {
                const readAccess = async () => openConfiguredCheckContentAccess(lifetime, controller.signal, await openAccount());
                const show = async (definitions: readonly AutomationDefinition[]) => {
                    const privateDetails = await readConfiguredCheckPrivateDetails(definitions, readAccess, triggerId);
                    publish({ lifetime, automationId, triggerId, automations: definitions, privateDetails, read: { kind: 'available' }, selectedInput });
                };
                if (automationId === undefined) return await show(catalogAutomations);
                const readSelected = async () => {
                    const opened = await openAccount();
                    return [createAutomationDefinitionFromDetail(await getAutomationDefinition(opened.credentials, automationId, opened))];
                };
                if (forceRefresh || selectedCached?.detail.kind !== 'available') return await show(await readSelected());
                await show([selectedCached]);
                // The Home saves when it last looked without announcing each look, so an opened check asks once.
                if (prior || !selectedCached.triggers.some(trigger => trigger.id === triggerId
                    && isPluginEventAutomationTrigger(trigger) && isHomeMonitorEventSourceV1(trigger))) return;
                const current = await readSelected().catch(() => null);
                if (current) await show(current);
            } finally { account?.dispose(); }
        })().catch((error: unknown) => {
            const missing = automationId !== undefined && error instanceof AutomationApiError && error.status === 404;
            const read: DefinitionRead = missing ? { kind: 'missing' } : definitionReadFailure(error);
            publish({ lifetime, automationId, triggerId, automations: missing ? [] : prior?.automations ?? [], privateDetails: missing ? {} : prior?.privateDetails ?? {},
                read, selectedInput });
        });
        return () => { controller.abort(); retirement.dispose(); };
    }, [lifetime, presented, automationId, triggerId, attempt, catalogAutomations, selectedCached]);
    React.useEffect(() => {
        if (!lifetime || automationId === undefined) return;
        // A retained surface observes invalidation while hidden and reads again only when presented.
        return subscribeHomeAccountChange(event => {
            if (event.workflowTriggersAffect === false) return;
            retry();
        }, { serverIds: [lifetime.scope.serverId], reconnect: { readNotCurrent: () => snapshotRef.current?.read.kind === 'unavailable' } });
    }, [lifetime, retry, automationId]);
    const current = snapshot?.lifetime === lifetime && snapshot.automationId === automationId && snapshot.triggerId === triggerId ? snapshot : null;
    const read = automationId !== undefined ? current?.read ?? null
        : complete ? listRead?.lifetime === lifetime && listRead.read.kind === 'unavailable' ? listRead.read
            : current?.automations === catalogAutomations && listRead?.lifetime === lifetime ? current.read : null
        : lifetime?.isCurrent() && catalogRead?.lifetime.isCurrent()
            && areServerAccountScopesEqual(catalogRead.lifetime.scope, lifetime.scope) ? catalogRead.result
            : listRead?.lifetime === lifetime ? listRead.read : null;
    const automations = current?.automations ?? NO_DOMAINS;
    const sources = React.useMemo(() => {
        if (!presented || !current || !lifetime?.isCurrent()) return [];
        return automations.flatMap(definition => definition.triggers.flatMap<ConfiguredCheckSource>(trigger => {
            if (!isPluginEventAutomationTrigger(trigger) || (triggerId !== undefined && trigger.id !== triggerId)) return [];
            const key = configuredCheckDefinitionKey(definition.id, trigger.id);
            if (isHomeMonitorEventSourceV1(trigger)) {
                const seed = readHealthCheckMonitorPlacementEditSeed(definition, trigger.id, { mode: 'plain' });
                return [{ key, home: seed?.placement === 'home' ? seed : null,
                    source: null, observation: null, loading: definition.detail.kind === 'unloaded' }];
            }
            if (!isMachineHealthCheckEventSourceV1(trigger) || isHealthCheckSourceMovedToHomeV1(trigger, definition.triggers)) return [];
            const privateDetail = current.privateDetails[key];
            return [{ key, home: null,
                source: privateDetail?.storedDefinition ?? null,
                observation: privateDetail?.observation ?? null,
                loading: definition.detail.kind === 'unloaded' }];
        }));
    }, [presented, current, lifetime, automations, triggerId]);
    const sourceIds = React.useMemo(() => !current || sources.some(entry => !entry.home && !entry.source) ? undefined
        : sources.flatMap(entry => entry.source ? [entry.source.sourceInstanceId] : []).sort(), [current, sources]);
    const base = React.useMemo(() => sources.map(entry => ({ ...entry,
        checks: entry.source ? readServiceCheckDefinitions(entry.source) : null })), [sources]);
    const domainIds = React.useMemo(() => [...new Set(base.flatMap(entry => entry.checks?.flatMap(check =>
        check.domainId === null ? [] : [check.domainId]) ?? []))].sort(), [base]);
    const needsDomains = domainIds.length > 0;
    const domainDemand = React.useMemo(() => ({ mounted: presented && needsDomains, visible: presented && needsDomains, focused: presented && needsDomains }),
        [presented, needsDomains]);
    const localEnvironmentIds = React.useMemo(() => [...new Set(base.flatMap(entry => entry.checks?.flatMap(check => [
        ...(check.titleTarget?.kind === 'environment' ? [check.titleTarget.id] : []),
        ...(check.keyFlow ? [check.keyFlow.environmentId] : []),
    ]) ?? []))], [base]);
    const needsNames = presented && localEnvironmentIds.length > 0;
    const nameDemand = React.useMemo(() => ({ mounted: needsNames, visible: needsNames, focused: needsNames }), [needsNames]);
    const readDemand = needsNames ? nameDemand : domainDemand;
    const controller = useDeploymentAccountController(lifetime, needsDomains || needsNames, readDemand);
    const environmentPage = useDeploymentCollection(controller, nameDemand,
        { environmentIds: localEnvironmentIds, namesOnly: true }, true);
    const environments = environmentPage.snapshot.value?.items;
    const environmentLookup = React.useMemo(() => environments ? {
        names: new Map(environments.map(row => [row.environment.id, row.title])),
        byId: new Map(environments.map(row => [row.environment.id, row])),
    } : undefined, [environments]);
    const domainPage = useDeploymentDomainPage(controller, domainDemand, needsDomains ? { domainIds } : {});
    const domains = domainPage.snapshot.value?.items ?? NO_DOMAINS;
    const byTrigger = React.useMemo(() => {
        const declarations = reader?.readCurrentAccountExecutionDeclarations() ?? [];
        const installed = reader?.readInstalledPlugins();
        const projection = reader?.readAccountUiProjection();
        const manifestByPluginId = new Map<string, (typeof declarations)[number]['manifest']>();
        for (const candidate of declarations) {
            if (!manifestByPluginId.has(candidate.manifest.id)) {
                manifestByPluginId.set(candidate.manifest.id, candidate.manifest);
            }
        }
        const installedByPluginId = new Map<string, NonNullable<Extract<typeof installed, { kind: 'available' }>>['plugins'][number]>();
        if (installed?.kind === 'available') {
            for (const plugin of installed.plugins) {
                if (!installedByPluginId.has(plugin.pluginId)) {
                    installedByPluginId.set(plugin.pluginId, plugin);
                }
            }
        }
        const healthCheckKindsByManifest = new WeakMap<object, Map<string, { id: string; title: any }>>();
        const findHealthCheckKind = (manifest: { contributes: { healthCheckKinds?: readonly { id: string; title: any }[] } } | null | undefined, localId: string) => {
            if (!manifest) return undefined;
            let byId = healthCheckKindsByManifest.get(manifest);
            if (!byId) {
                byId = new Map();
                for (const candidate of manifest.contributes.healthCheckKinds ?? []) {
                    if (!byId.has(candidate.id)) byId.set(candidate.id, candidate);
                }
                healthCheckKindsByManifest.set(manifest, byId);
            }
            return byId.get(localId);
        };
        return new Map<string, ConfiguredCheckDefinitionFacts>(base.map(entry => {
            if (entry.home) return [entry.key, { kind: 'available', checks: [projectHomeServiceCheckDefinition(entry.home)], observerMachineId: null, home: entry.home }];
            if (!entry.source) return [entry.key, entry.loading ? CONFIGURED_CHECK_DEFINITION_LOADING : UNAVAILABLE];
            const observer = entry.observation?.kind === 'durablePush' ? entry.observation.endpointMaterializationRef
                : entry.observation?.watcher;
            const checks = readServiceCheckDefinitions(entry.source, { domains, kindName: kind => {
                const manifest = manifestByPluginId.get(kind.pluginId)
                    ?? (observer ? installedByPluginId.get(kind.pluginId)
                        ?.installations.find(({ materialization }) => materialization.machineId === observer.machineId
                            && materialization.pluginId === observer.pluginId && materialization.materializationId === observer.materializationId)
                        ?.contributorDeclaration : null);
                const declaration = findHealthCheckKind(manifest, kind.localId);
                return declaration ? resolvePluginLocalizedText({ projection, pluginId: kind.pluginId, value: declaration.title }) : null;
            } });
            const subject = readHealthCheckEventSubjectV1(entry.source.sourceConfig);
            return [entry.key, checks ? { kind: 'available', checks: checks.map(({ checkId, customName, name, targetLabel, titleTarget, periodMs, domainId, keyFlow }) => {
                const environment = keyFlow ? environmentLookup?.byId.get(keyFlow.environmentId) : undefined;
                const collectorMachineId = environment?.environment.telemetryMachineId;
                return { checkId, customName, name, targetLabel, titleTarget, periodMs, domainId, keyFlow,
                    ...(collectorMachineId ? { collectorMachineId } : {}),
                    ...(environment && environment.environment.contentRedacted !== true
                        ? { keyFlowEnvironmentName: environment.title } : {}) };
            }), environmentNames: environmentLookup?.names,
                ...(subject ? { subject } : {}),
                observerMachineId: entry.observation?.kind === 'durablePush' ? null : entry.observation?.watcher?.machineId ?? null } : UNAVAILABLE];
        }));
    }, [base, domains, reader, environmentLookup]);
    return { byTrigger, read, retry, automations, sourceIds, nextCursor: automationId === undefined ? pagination.nextCursor : null, loadNext: pagination.requestPage, domainsPending: needsDomains && domainPage.snapshot.status !== 'ready',
        domainContinuation: needsDomains && domainPage.hasNextPage ? domainPage.nextPage : undefined };
}
