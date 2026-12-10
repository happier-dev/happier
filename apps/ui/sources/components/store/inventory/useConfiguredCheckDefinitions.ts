import * as React from 'react';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { isHealthCheckEventSourceV1, isHomeMonitorEventSourceV1, isMachineHealthCheckEventSourceV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { projectHomeServiceCheckDefinition, readServiceCheckDefinitions, type ServiceCheckDefinitionFacts } from '@/components/projects/deployments/serviceCheckPresentation';
import { useDeploymentAccountController } from '@/components/projects/deployments/useDeploymentProject';
import { useDeploymentCollection, useDeploymentDomainPage } from '@/components/projects/deployments/useDeploymentReads';
import { resolveAutomationRunDetailAccountMaterial } from '@/sync/domains/automations/automationRunDetailInspection';
import { readHealthCheckMonitorPlacementEditSeed, readPluginEventAutomationPrivateDetail, type HealthCheckMonitorPlacementEditSeed, type PluginEventAutomationPrivateDetail, type PluginEventAutomationStoredContentAccess } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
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

export type ConfiguredCheckDefinitionFacts =
    | Readonly<{ kind: 'loading' | 'unavailable' }>
    | Readonly<{ kind: 'available'; checks: readonly (Pick<ServiceCheckDefinitionFacts, 'checkId' | 'customName' | 'name' | 'targetLabel' | 'titleTarget' | 'periodMs' | 'domainId' | 'keyFlow'>
        & Readonly<{ collectorMachineId?: string }>)[];
        environmentNames?: ReadonlyMap<string, string>;
        /** The Machine assigned to run the source's checks; null until assigned, or when results arrive by webhook. */
        observerMachineId: string | null }>;
export const CONFIGURED_CHECK_DEFINITION_LOADING: ConfiguredCheckDefinitionFacts = Object.freeze({ kind: 'loading' });
const UNAVAILABLE: ConfiguredCheckDefinitionFacts = Object.freeze({ kind: 'unavailable' });
const NO_DOMAINS = Object.freeze([]);
export type ConfiguredCheckSelection = Readonly<{ automationId: string; triggerId: string }>;
type ConfiguredCheckSource = Readonly<{
    key: string;
    home: Extract<HealthCheckMonitorPlacementEditSeed, { placement: 'home' }> | null;
    source: PluginEventAutomationPrivateDetail['storedDefinition'] | null;
    observation: NonNullable<PluginEventAutomationPrivateDetail['trigger']['observation']> | null;
    loading: boolean;
}>;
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
    signal: AbortSignal, captured?: Awaited<ReturnType<typeof import('@/sync/ops/actions/actionAccountContext')['captureLazyActionAccountContext']>>): Promise<PluginEventAutomationStoredContentAccess | null> {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    if (!lifetime.isCurrent()) return null;
    const account = captured ?? await captureLazyActionAccountContext(lifetime.scope.serverId, signal, undefined, lifetime.scope);
    try {
        const currentness = await account.readBorrowedAccountEncryptionCurrentness(signal);
        account.assertCurrent();
        if (!lifetime.isCurrent()) return null;
        const material = resolveAutomationRunDetailAccountMaterial({ credentials: account.credentials, accountCurrentness: currentness });
        return material.kind === 'available' ? { mode: currentness.mode, ...(material.material ? { material: material.material } : {}) } : null;
    } finally { if (!captured) account.dispose(); }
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

/** Saved Checks consume the Account's unfiltered Automation window, including Home monitors. */
export function useConfiguredCheckDefinitions(lifetime: ServerAccountScopeLifetime | null, presented: boolean,
    selection?: ConfiguredCheckSelection, complete = false) {
    const reader = usePluginAccountAvailabilityReader(lifetime?.scope ?? null, HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, { enabled: presented });
    const automationId = selection?.automationId;
    const triggerId = selection?.triggerId;
    type Snapshot = Readonly<{ lifetime: ServerAccountScopeLifetime; automationId: string | undefined;
        automations: readonly AutomationDefinition[]; access: PluginEventAutomationStoredContentAccess | null;
        read: DefinitionRead }>;
    const [snapshot, setSnapshot] = React.useState<Snapshot | null>(null);
    const snapshotRef = React.useRef(snapshot);
    snapshotRef.current = snapshot;
    const [attempt, setAttempt] = React.useState(0);
    const listEnabled = presented && lifetime !== null && automationId === undefined;
    const catalogAutomations = useAutomations({ enabled: listEnabled });
    const selectedCached = useStorage(state => presented && automationId !== undefined ? state.automations[automationId] : undefined);
    const catalogRead = useStorage(state => listEnabled ? state.automationDefinitionRead : null);
    const catalogRevision = useStorage(state => listEnabled && complete ? state.selectFocusedAccountTriggerRevision(state) : null);
    const pagination = useAutomationDefinitionPagination({ enabled: listEnabled, until: includesConfiguredCheck });
    const [listRead, setListRead] = React.useState<Readonly<{ lifetime: ServerAccountScopeLifetime; read: DefinitionRead }> | null>(null);
    const refreshRequested = React.useRef(false);
    const retry = React.useCallback(() => {
        if (automationId === undefined) refreshRequested.current = true;
        setAttempt(value => value + 1);
    }, [automationId]);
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
        if (!presented || !lifetime) return;
        const active = captureActiveServerAccountScopeLifetime();
        if (!active || !areServerAccountScopesEqual(active.scope, lifetime.scope)) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const prior = snapshotRef.current?.lifetime === lifetime && snapshotRef.current.automationId === automationId
            ? snapshotRef.current : null;
        let retained = prior;
        const publish = (next: Snapshot) => {
            if (!controller.signal.aborted) {
                retained = next;
                setSnapshot(previous => retainDeep(previous, next));
            }
        };
        void import('@/sync/ops/actions/actionAccountContext').then(async ({ captureLazyActionAccountContext }) => {
            const account = await captureLazyActionAccountContext(lifetime.scope.serverId, controller.signal, undefined, lifetime.scope);
            try {
                if (automationId !== undefined && !prior && selectedCached) {
                    const access = await openConfiguredCheckContentAccess(lifetime, controller.signal, account);
                    publish({ lifetime, automationId, automations: [selectedCached], access, read: { kind: 'available' } });
                }
                const definitions = automationId !== undefined
                    ? [createAutomationDefinitionFromDetail(await getAutomationDefinition(account.credentials, automationId, account))]
                    : catalogAutomations;
                const needsPrivateContent = definitions.some(definition => definition.triggers.some(trigger =>
                    isPluginEventAutomationTrigger(trigger) && isMachineHealthCheckEventSourceV1(trigger)));
                const access = needsPrivateContent
                    ? await openConfiguredCheckContentAccess(lifetime, controller.signal, account) : null;
                publish({ lifetime, automationId, automations: definitions, access, read: { kind: 'available' } });
            } finally { account.dispose(); }
        }).catch((error: unknown) => {
            const missing = automationId !== undefined && error instanceof AutomationApiError && error.status === 404;
            const read: DefinitionRead = missing ? { kind: 'missing' } : definitionReadFailure(error);
            publish({ lifetime, automationId, automations: missing ? [] : retained?.automations ?? [], access: retained?.access ?? null,
                read });
        });
        return () => { controller.abort(); retirement.dispose(); };
    }, [lifetime, presented, automationId, attempt, catalogAutomations, selectedCached]);
    React.useEffect(() => {
        if (!presented || !lifetime || automationId === undefined) return;
        return subscribeHomeAccountChange(event => {
            if (event.workflowTriggersAffect === false) return;
            retry();
        }, { serverIds: [lifetime.scope.serverId], reconnect: { readNotCurrent: () => snapshotRef.current?.read.kind === 'unavailable' } });
    }, [lifetime, presented, retry, automationId]);
    const current = snapshot?.lifetime === lifetime && snapshot.automationId === automationId ? snapshot : null;
    const read = automationId !== undefined ? current?.read ?? null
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
            if (!isMachineHealthCheckEventSourceV1(trigger)) return [];
            const privateDetail = current.access ? readPluginEventAutomationPrivateDetail(definition, trigger.id, current.access) : null;
            return [{ key, home: null,
                source: privateDetail?.storedDefinition ?? null,
                observation: privateDetail?.trigger.observation ?? null,
                loading: definition.detail.kind === 'unloaded' }];
        }));
    }, [presented, current, lifetime, automations, triggerId]);
    const sourceIds = React.useMemo(() => !current || sources.some(entry => !entry.home && !entry.source) ? undefined
        : sources.flatMap(entry => entry.source ? [entry.source.sourceInstanceId]
            : entry.home?.machineTrigger ? [entry.home.machineTrigger.sourceInstanceId] : []).sort(), [current, sources]);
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
        collectors: new Map(environments.map(row => [row.environment.id, row.environment.telemetryMachineId])),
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
            if (entry.home) return [entry.key, { kind: 'available', checks: [projectHomeServiceCheckDefinition(entry.home)], observerMachineId: null }];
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
            return [entry.key, checks ? { kind: 'available', checks: checks.map(({ checkId, customName, name, targetLabel, titleTarget, periodMs, domainId, keyFlow }) => {
                const collectorMachineId = keyFlow ? environmentLookup?.collectors.get(keyFlow.environmentId) : undefined;
                return { checkId, customName, name, targetLabel, titleTarget, periodMs, domainId, keyFlow,
                    ...(collectorMachineId ? { collectorMachineId } : {}) };
            }), environmentNames: environmentLookup?.names,
                observerMachineId: entry.observation?.kind === 'durablePush' ? null : entry.observation?.watcher?.machineId ?? null } : UNAVAILABLE];
        }));
    }, [base, domains, reader, environmentLookup]);
    return { byTrigger, read, retry, automations, sourceIds, nextCursor: automationId === undefined ? pagination.nextCursor : null, loadNext: pagination.requestPage, domainsPending: needsDomains && domainPage.snapshot.status !== 'ready',
        domainContinuation: needsDomains && domainPage.hasNextPage ? domainPage.nextPage : undefined };
}
