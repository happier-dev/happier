import * as React from 'react';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { isHomeMonitorEventSourceV1, isMachineHealthCheckEventSourceV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { projectHomeServiceCheckDefinition, readServiceCheckDefinitions, type ServiceCheckDefinitionFacts } from '@/components/projects/deployments/serviceCheckPresentation';
import { useDeploymentAccountController } from '@/components/projects/deployments/useDeploymentProject';
import { useDeploymentCollection, useDeploymentDomainPage } from '@/components/projects/deployments/useDeploymentReads';
import { resolveAutomationRunDetailAccountMaterial } from '@/sync/domains/automations/automationRunDetailInspection';
import { retainAutomationDefinitionDetailsDemand } from '@/sync/domains/automations/automationReadDemand';
import { readHealthCheckMonitorPlacementEditSeed, readPluginEventAutomationPrivateDetail, type HealthCheckMonitorPlacementEditSeed, type PluginEventAutomationPrivateDetail, type PluginEventAutomationStoredContentAccess } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import { isPluginEventAutomationTrigger, type AutomationDefinition } from '@/sync/domains/automations/automationTypes';
import { usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import { resolvePluginLocalizedText } from '@/sync/domains/plugins/ui/i18n';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { AutomationApiError } from '@/sync/api/automations/apiAutomations';
import { HappyError } from '@/utils/errors/errors';

export type ConfiguredCheckDefinitionFacts =
    | Readonly<{ kind: 'loading' | 'unavailable' }>
    | Readonly<{ kind: 'available'; checks: readonly Pick<ServiceCheckDefinitionFacts, 'checkId' | 'customName' | 'name' | 'targetLabel' | 'titleTarget' | 'periodMs' | 'domainId' | 'keyFlow'>[];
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
    signal: AbortSignal): Promise<PluginEventAutomationStoredContentAccess | null> {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    if (!lifetime.isCurrent()) return null;
    const account = await captureLazyActionAccountContext(lifetime.scope.serverId, signal, undefined, lifetime.scope);
    try {
        const currentness = await account.readBorrowedAccountEncryptionCurrentness(signal);
        account.assertCurrent();
        if (!lifetime.isCurrent()) return null;
        const material = resolveAutomationRunDetailAccountMaterial({ credentials: account.credentials, accountCurrentness: currentness });
        return material.kind === 'available' ? { mode: currentness.mode, ...(material.material ? { material: material.material } : {}) } : null;
    } finally { account.dispose(); }
}

/** One presented Account page lends its private definitions to Checks; it never opens a detail per row. */
export function useConfiguredCheckDefinitions(lifetime: ServerAccountScopeLifetime | null, presented: boolean,
    automations: readonly AutomationDefinition[], needsContent: boolean, selection?: ConfiguredCheckSelection) {
    const reader = usePluginAccountAvailabilityReader(lifetime?.scope ?? null, HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, { enabled: presented });
    const automationId = selection?.automationId;
    const [attempt, setAttempt] = React.useState(0);
    const [definitionRead, setDefinitionRead] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime; automationId: string | undefined; value: DefinitionRead;
    }> | null>(null);
    const retry = React.useCallback(() => setAttempt(value => value + 1), []);
    React.useEffect(() => {
        if (!presented || !lifetime) return;
        const active = captureActiveServerAccountScopeLifetime();
        if (!active || !areServerAccountScopesEqual(active.scope, lifetime.scope)) return;
        let alive = true;
        const publish = (value: DefinitionRead) => {
            if (alive && lifetime.isCurrent()) setDefinitionRead({ lifetime, automationId, value });
        };
        const release = automationId === undefined ? retainAutomationDefinitionDetailsDemand(active) : undefined;
        void import('@/sync/sync').then(async ({ sync }) => {
            if (!alive || !lifetime.isCurrent()) return;
            if (automationId === undefined) {
                await (attempt === 0 ? sync.ensureAutomationsRead() : sync.refreshAutomations());
                publish({ kind: 'available' });
            } else {
                const definition = await sync.refreshAutomationDefinitionDetail(automationId);
                publish(definition ? { kind: 'available' }
                    : { kind: 'unavailable', reason: { code: 'automation_stored_content_unavailable' } });
            }
        }).catch((error: unknown) => {
            publish(automationId !== undefined && error instanceof AutomationApiError && error.status === 404 ? { kind: 'missing' }
                : { kind: 'unavailable', reason: error instanceof HappyError
                    ? { code: error.code ?? 'action_failed', ...(error.status === undefined ? {} : { status: error.status }),
                        ...(error.failureCause ? { failureCause: error.failureCause } : {}) }
                    : { code: 'action_failed' } });
        });
        return () => { alive = false; release?.(); };
    }, [lifetime, presented, automationId, attempt]);
    const read = definitionRead?.lifetime === lifetime && definitionRead.automationId === automationId ? definitionRead.value : null;
    const [opened, setOpened] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime; access: PluginEventAutomationStoredContentAccess | null;
    }> | null>(null);
    const needsPrivateContent = needsContent && automations.some(definition => definition.triggers.some(trigger =>
        isPluginEventAutomationTrigger(trigger) && isMachineHealthCheckEventSourceV1(trigger)));
    React.useEffect(() => {
        if (!needsPrivateContent || !lifetime?.isCurrent()) return;
        const active = captureActiveServerAccountScopeLifetime();
        if (!active || !areServerAccountScopesEqual(active.scope, lifetime.scope)) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        void openConfiguredCheckContentAccess(lifetime, controller.signal).then(access => {
            if (!controller.signal.aborted && lifetime.isCurrent()) setOpened({ lifetime, access });
        }).catch(() => { if (!controller.signal.aborted && lifetime.isCurrent()) setOpened({ lifetime, access: null }); });
        return () => { controller.abort(); retirement.dispose(); setOpened(null); };
    }, [lifetime, needsPrivateContent]);
    const sources = React.useMemo(() => {
        if (!presented || read?.kind !== 'available' || !lifetime?.isCurrent()) return [];
        return automations.flatMap(definition => definition.triggers.flatMap<ConfiguredCheckSource>(trigger => {
            if (!isPluginEventAutomationTrigger(trigger)) return [];
            const key = configuredCheckDefinitionKey(definition.id, trigger.id);
            if (isHomeMonitorEventSourceV1(trigger)) {
                const seed = readHealthCheckMonitorPlacementEditSeed(definition, trigger.id, { mode: 'plain' });
                return [{ key, home: seed?.placement === 'home' ? seed : null,
                    source: null, observation: null, loading: definition.detail.kind === 'unloaded' }];
            }
            if (!isMachineHealthCheckEventSourceV1(trigger)) return [];
            const privateDetail = opened?.lifetime === lifetime && opened.access
                ? readPluginEventAutomationPrivateDetail(definition, trigger.id, opened.access) : null;
            return [{ key, home: null,
                source: privateDetail?.storedDefinition ?? null,
                observation: privateDetail?.trigger.observation ?? null,
                loading: definition.detail.kind === 'unloaded' || opened?.lifetime !== lifetime }];
        }));
    }, [presented, read, lifetime, automations, opened]);
    const base = React.useMemo(() => sources.map(entry => ({ ...entry,
        checks: entry.source ? readServiceCheckDefinitions(entry.source) : null })), [sources]);
    const domainIds = React.useMemo(() => [...new Set(base.flatMap(entry => entry.checks?.flatMap(check =>
        check.domainId === null ? [] : [check.domainId]) ?? []))].sort(), [base]);
    const needsDomains = domainIds.length > 0;
    const domainDemand = React.useMemo(() => ({ mounted: presented && needsDomains, visible: presented && needsDomains, focused: presented && needsDomains }),
        [presented, needsDomains]);
    const localEnvironmentIds = React.useMemo(() => base.flatMap(entry => entry.checks?.flatMap(check =>
        check.titleTarget?.kind === 'environment' ? [check.titleTarget.id] : []) ?? []), [base]);
    const needsNames = presented && localEnvironmentIds.length > 0;
    const nameDemand = React.useMemo(() => ({ mounted: needsNames, visible: needsNames, focused: needsNames }), [needsNames]);
    const readDemand = needsNames ? nameDemand : domainDemand;
    const controller = useDeploymentAccountController(lifetime, needsDomains || needsNames, readDemand);
    const environmentPage = useDeploymentCollection(controller, nameDemand,
        { environmentIds: localEnvironmentIds, namesOnly: true }, true);
    const environments = environmentPage.snapshot.value?.items;
    const environmentNames = React.useMemo(() => environments
        ? new Map(environments.map(row => [row.environment.id, row.title])) : undefined, [environments]);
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
            return [entry.key, checks ? { kind: 'available', checks: checks.map(({ checkId, customName, name, targetLabel, titleTarget, periodMs, domainId, keyFlow }) =>
                ({ checkId, customName, name, targetLabel, titleTarget, periodMs, domainId, keyFlow })), environmentNames,
                observerMachineId: entry.observation?.kind === 'durablePush' ? null : entry.observation?.watcher?.machineId ?? null } : UNAVAILABLE];
        }));
    }, [base, domains, reader, environmentNames]);
    return { byTrigger, read, retry, domainsPending: needsDomains && domainPage.snapshot.status !== 'ready',
        domainContinuation: needsDomains && domainPage.hasNextPage ? domainPage.nextPage : undefined };
}
