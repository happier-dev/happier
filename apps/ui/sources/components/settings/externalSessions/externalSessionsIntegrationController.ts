import * as React from 'react';
import { DEMO_UNAVAILABLE, isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import {
    PLUGIN_SESSION_HOOK_STATUS_INVENTORY_MAX_ROWS,
    PluginSessionHookInstallResponseV1Schema,
    PluginSessionHookToggleResponseV1Schema,
    PluginSessionHookUninstallResponseV1Schema,
    type ExternalSessionsAutoLinkSourceRowV1,
    type PluginSessionHookInstallInputV1,
    type PluginSessionHookInstallResponseV1,
    type PluginSessionHookInstallationMutationInputV1,
    type PluginSessionHookInstallationStatusV1,
    type PluginSessionHookManagementDiagnosticV1,
    type PluginSessionHookStatusInputV1,
    type PluginSessionHookStatusResponseV1,
    type PluginSessionHookToggleResponseV1,
    type PluginSessionHookUninstallResponseV1,
} from '@happier-dev/protocol/sessions/external/hookManagementV1';

import {
    machinePluginSessionHookDisable,
    machinePluginSessionHookEnable,
    machinePluginSessionHookInstall,
    machinePluginSessionHookStatusGet,
    machinePluginSessionHookUninstall,
} from '@/sync/ops/machinePluginSessionHooks';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { HappyError } from '@/utils/errors/errors';

import {
    isExternalSessionsIntegrationInventoryActionable,
    type ExternalSessionsIntegrationDescriptor,
    type ExternalSessionsIntegrationOperations,
    type ExternalSessionsQualifiedAgent,
} from './externalSessionsIntegrationModel';

type ServerScoped<TInput> = Readonly<TInput & { serverId?: string | null; signal?: AbortSignal }>;
type ExternalSessionsInventoryRefreshIntent =
    Extract<
        PluginSessionHookStatusInputV1['intent'],
        'passive_inventory' | 'install_preview' | 'installation_recheck'
    >;

export type ExternalSessionsHookManagementTransport = Readonly<{
    status: (
        input: ServerScoped<PluginSessionHookStatusInputV1>,
    ) => Promise<PluginSessionHookStatusResponseV1>;
    install: (
        input: ServerScoped<PluginSessionHookInstallInputV1>,
        presentConfirmation?: () => Promise<boolean>,
        isCurrent?: () => boolean,
    ) => Promise<PluginSessionHookInstallResponseV1>;
    disable: (
        input: ServerScoped<PluginSessionHookInstallationMutationInputV1>,
        isCurrent?: () => boolean,
    ) => Promise<PluginSessionHookToggleResponseV1>;
    enable: (
        input: ServerScoped<PluginSessionHookInstallationMutationInputV1>,
        isCurrent?: () => boolean,
    ) => Promise<PluginSessionHookToggleResponseV1>;
    uninstall: (
        input: ServerScoped<PluginSessionHookInstallationMutationInputV1>,
        isCurrent?: () => boolean,
    ) => Promise<PluginSessionHookUninstallResponseV1>;
}>;

export type ExternalSessionsKnownAgent = Readonly<{
    agent: ExternalSessionsQualifiedAgent;
    agentTitle: string;
}>;

export type ExternalSessionsIntegrationInventoryState = Readonly<{
    status: 'idle' | 'loading' | 'ready' | 'partial' | 'error';
    diagnosticCodes: readonly string[];
    autoLinkSourceDiagnostic?: PluginSessionHookManagementDiagnosticV1;
}>;

export type ExternalSessionsIntegrationControllerState = Readonly<{
    integrations: readonly ExternalSessionsIntegrationDescriptor[] | null;
    autoLinkSources: readonly ExternalSessionsAutoLinkSourceRowV1[] | null;
    operations: ExternalSessionsIntegrationOperations | null;
    inventoryState: ExternalSessionsIntegrationInventoryState;
    hasMoreInventory: boolean;
    loadingMoreInventory: boolean;
    loadMoreInventory: () => Promise<void>;
    retryInventory: () => Promise<void>;
}>;

/** The screen selects its Machine; the shared executor owns every mutation decision. */
async function executeHookMutation(
    actionId: 'plugins.sessionHooks.install' | 'plugins.sessionHooks.disable' | 'plugins.sessionHooks.enable' | 'plugins.sessionHooks.uninstall',
    input: ServerScoped<PluginSessionHookInstallInputV1 | PluginSessionHookInstallationMutationInputV1>,
    presentConfirmation?: () => Promise<boolean>,
    isCurrent?: () => boolean,
): Promise<unknown> {
    const { machineId, serverId, signal, ...actionInput } = input;
    const execute = createFrontDoorActionExecute(undefined, {
        ...(presentConfirmation ? { presentUserActionConfirmation: presentConfirmation } : {}),
        pluginSessionHookManagementAction: async (args) => {
            args.signal?.throwIfAborted();
            if (isCurrent?.() === false) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
            const target = { machineId, serverId: args.serverId ?? serverId,
                ...((args.signal ?? signal) ? { signal: args.signal ?? signal } : {}) };
            switch (args.actionId) {
                case 'plugins.sessionHooks.status.get': return machinePluginSessionHookStatusGet({ ...args.input, ...target });
                case 'plugins.sessionHooks.install': return machinePluginSessionHookInstall({ ...args.input, ...target });
                case 'plugins.sessionHooks.disable': return machinePluginSessionHookDisable({ ...args.input, ...target });
                case 'plugins.sessionHooks.enable': return machinePluginSessionHookEnable({ ...args.input, ...target });
                case 'plugins.sessionHooks.uninstall': return machinePluginSessionHookUninstall({ ...args.input, ...target });
            }
        },
    });
    const result = await execute(actionId, actionInput, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, externalActionTarget: { kind: 'machine', machineId },
        ...(serverId ? { serverId } : {}), ...(signal ? { signal } : {}) });
    requireActionSuccess(result);
    return result.ok ? result.result : undefined;
}

export const machineExternalSessionsHookManagementTransport: ExternalSessionsHookManagementTransport = {
    status: machinePluginSessionHookStatusGet,
    install: async (input, presentConfirmation, isCurrent) => PluginSessionHookInstallResponseV1Schema.parse(await executeHookMutation('plugins.sessionHooks.install', input, presentConfirmation, isCurrent)),
    disable: async (input, isCurrent) => PluginSessionHookToggleResponseV1Schema.parse(await executeHookMutation('plugins.sessionHooks.disable', input, undefined, isCurrent)),
    enable: async (input, isCurrent) => PluginSessionHookToggleResponseV1Schema.parse(await executeHookMutation('plugins.sessionHooks.enable', input, undefined, isCurrent)),
    uninstall: async (input, isCurrent) => PluginSessionHookUninstallResponseV1Schema.parse(await executeHookMutation('plugins.sessionHooks.uninstall', input, undefined, isCurrent)),
};

function integrationKey(
    machineId: string,
    agent: ExternalSessionsQualifiedAgent,
    status: PluginSessionHookInstallationStatusV1,
    nonInstallationOrdinal: number,
): string {
    const statusIdentity = 'installationId' in status && status.installationId
        ? `installation:${status.installationId}`
        : `status:${status.state}:${nonInstallationOrdinal}`;
    return [machineId, agent.pluginId, agent.localId, statusIdentity].join('\u0000');
}

function sameAgent(
    left: ExternalSessionsQualifiedAgent,
    right: ExternalSessionsQualifiedAgent,
): boolean {
    return left.pluginId === right.pluginId && left.localId === right.localId;
}

function fallbackAgentTitle(agent: ExternalSessionsQualifiedAgent): string {
    return `${agent.localId} (${agent.pluginId})`;
}

type ExternalSessionsIntegrationInventoryLoadResult = Readonly<{
    status: 'ready' | 'partial' | 'error';
    integrations: readonly ExternalSessionsIntegrationDescriptor[];
    diagnosticCodes: readonly string[];
    refusal?: PluginSessionHookManagementDiagnosticV1;
    nextCursor: string | null;
    autoLinkSources?: readonly ExternalSessionsAutoLinkSourceRowV1[];
    autoLinkSourceDiagnostic?: PluginSessionHookManagementDiagnosticV1;
}>;

async function loadExternalSessionsIntegrationInventoryPage(params: Readonly<{
    machineId: string;
    intent?: ExternalSessionsInventoryRefreshIntent;
    installationId?: string;
    serverId?: string | null;
    signal?: AbortSignal;
    agent?: ExternalSessionsKnownAgent | null;
    knownAgents?: readonly ExternalSessionsKnownAgent[];
    transport?: ExternalSessionsHookManagementTransport;
    cursor?: string;
    includeAutoLinkSources?: boolean;
    nonInstallationCountByAgentState?: Map<string, number>;
}>): Promise<ExternalSessionsIntegrationInventoryLoadResult> {
    const transport = params.transport ?? machineExternalSessionsHookManagementTransport;
    try {
        const nonInstallationCountByAgentState =
            params.nonInstallationCountByAgentState ?? new Map<string, number>();
        const common = {
            machineId: params.machineId,
            serverId: params.serverId,
            ...(params.signal ? { signal: params.signal } : {}),
            ...(params.cursor ? { cursor: params.cursor } : {}),
            limit: PLUGIN_SESSION_HOOK_STATUS_INVENTORY_MAX_ROWS,
        };
        const result = params.intent === 'install_preview'
            ? params.agent
                ? await transport.status({
                    machineId: params.machineId,
                    serverId: params.serverId,
                    ...(params.signal ? { signal: params.signal } : {}),
                    intent: 'install_preview',
                    agent: params.agent.agent,
                })
                : {
                    ok: false as const,
                    diagnostic: {
                        code: 'operation_failed' as const,
                        retryable: false,
                    },
                }
            : params.intent === 'installation_recheck'
                ? params.agent && params.installationId
                    ? await transport.status({
                        machineId: params.machineId,
                        serverId: params.serverId,
                        ...(params.signal ? { signal: params.signal } : {}),
                        intent: 'installation_recheck',
                        agent: params.agent.agent,
                        installationId: params.installationId,
                    })
                    : {
                        ok: false as const,
                        diagnostic: {
                            code: 'operation_failed' as const,
                            retryable: false,
                        },
                    }
                : await transport.status({
                    ...common,
                    intent: 'passive_inventory',
                    ...(params.agent ? { agent: params.agent.agent } : {}),
                    ...(params.includeAutoLinkSources ? { includeAutoLinkSources: true } : {}),
                });
        params.signal?.throwIfAborted();
        if (!result.ok) {
            return {
                status: 'error',
                integrations: [],
                diagnosticCodes: [result.diagnostic.code],
                refusal: result.diagnostic,
                nextCursor: null,
            };
        }
        const rows = result.rows.map((row) => {
            const projectedAgent = params.knownAgents?.find((knownAgent) => (
                sameAgent(knownAgent.agent, row.agent)
            )) ?? null;
            const nonInstallationGroupKey = [
                row.agent.pluginId,
                row.agent.localId,
                row.status.state,
            ].join('\u0000');
            const nonInstallationOrdinal =
                nonInstallationCountByAgentState.get(nonInstallationGroupKey) ?? 0;
            if (!('installationId' in row.status) || !row.status.installationId) {
                nonInstallationCountByAgentState.set(
                    nonInstallationGroupKey,
                    nonInstallationOrdinal + 1,
                );
            }
            return {
                key: integrationKey(
                    params.machineId,
                    row.agent,
                    row.status,
                    nonInstallationOrdinal,
                ),
                machineId: params.machineId,
                agent: row.agent,
                agentTitle: params.agent && sameAgent(params.agent.agent, row.agent)
                    ? params.agent.agentTitle
                    : projectedAgent?.agentTitle ?? fallbackAgentTitle(row.agent),
                ...row.status,
            } satisfies ExternalSessionsIntegrationDescriptor;
        });
        if (
            params.intent
            && params.intent !== 'passive_inventory'
            && (
                rows.length !== 1
                || result.nextCursor !== null
                || result.diagnostics.length > 0
            )
        ) {
            return {
                status: 'error',
                integrations: [],
                diagnosticCodes: ['operation_failed'],
                nextCursor: null,
            };
        }
        const sourceResult = result.autoLinkSourceResult;
        const diagnosticCodes: string[] = result.diagnostics.map((diagnostic) => diagnostic.code);
        if (sourceResult?.ok === false) diagnosticCodes.push(sourceResult.diagnostic.code);
        return {
            status: diagnosticCodes.length > 0 ? 'partial' : 'ready',
            integrations: rows,
            diagnosticCodes,
            nextCursor: result.nextCursor,
            ...(sourceResult?.ok === true ? { autoLinkSources: sourceResult.rows } : {}),
            ...(sourceResult?.ok === false ? { autoLinkSourceDiagnostic: sourceResult.diagnostic } : {}),
        };
    } catch (error) {
        return {
            status: 'error',
            integrations: [],
            // A Demo refusal keeps its typed code so the page presents the shared copy.
            diagnosticCodes: [isDemoUnavailable(error) ? DEMO_UNAVAILABLE : 'operation_failed'],
            nextCursor: null,
        };
    }
}

export async function refreshExternalSessionsIntegrationStatuses(params: Readonly<{
    machineId: string;
    serverId?: string | null;
    signal?: AbortSignal;
    agent?: ExternalSessionsKnownAgent | null;
    knownAgents?: readonly ExternalSessionsKnownAgent[];
    transport?: ExternalSessionsHookManagementTransport;
}>): Promise<ExternalSessionsIntegrationDescriptor[] | null> {
    const result = await loadExternalSessionsIntegrationInventoryPage(params);
    return result.status === 'ready' ? [...result.integrations] : null;
}

function requireInstallationId(integration: ExternalSessionsIntegrationDescriptor): string {
    if (
        !('installationId' in integration)
        || typeof integration.installationId !== 'string'
        || integration.installationId.length === 0
    ) {
        throw new Error('external_session_hook_installation_missing');
    }
    return integration.installationId;
}

function throwHookManagementRefusal(diagnostic: PluginSessionHookManagementDiagnosticV1): never {
    throw new HappyError(diagnostic.code, diagnostic.retryable, { code: diagnostic.code });
}

export function createExternalSessionsIntegrationOperations(params: Readonly<{
    serverId?: string | null;
    transport?: ExternalSessionsHookManagementTransport;
    refresh: (
        integration: ExternalSessionsIntegrationDescriptor,
        intent?: ExternalSessionsInventoryRefreshIntent,
    ) => void | Promise<void>;
    applyStatus: (
        integration: ExternalSessionsIntegrationDescriptor,
        status: PluginSessionHookInstallationStatusV1,
    ) => void;
    /**
     * Marks one integration's preview round trip as the current one for THAT
     * integration and returns its currentness test. Rows are independently pressable,
     * so a single shared revision let row B's preview silently finish row A's with no
     * confirmation, error or result.
     */
    startRequest?: (integrationKey: string) => Readonly<{ isCurrent: () => boolean; signal: AbortSignal }>;
    isCurrentScope?: () => boolean;
}>): ExternalSessionsIntegrationOperations {
    const transport = params.transport ?? machineExternalSessionsHookManagementTransport;
    const isCurrentScope = () => params.isCurrentScope?.() !== false;

    async function toggle(
        integration: ExternalSessionsIntegrationDescriptor,
        operation: (
            input: ServerScoped<PluginSessionHookInstallationMutationInputV1>,
            isCurrent?: () => boolean,
        ) => Promise<PluginSessionHookToggleResponseV1>,
    ): Promise<void> {
        if (!isCurrentScope()) return;
        const request = params.startRequest?.(integration.key);
        const requestIsCurrent = request?.isCurrent ?? (() => true);
        const result = await operation({
            machineId: integration.machineId,
            serverId: params.serverId,
            ...(request ? { signal: request.signal } : {}),
            agent: integration.agent,
            installationId: requireInstallationId(integration),
        }, () => requestIsCurrent() && isCurrentScope());
        if (!requestIsCurrent() || !isCurrentScope()) return;
        if (!result.ok) throwHookManagementRefusal(result.diagnostic);
        params.applyStatus(integration, result.status);
    }

    return {
        reviewAndInstall: async (integration, confirm) => {
            if (!isCurrentScope()) return;
            const mayRequestPreview = integration.state === 'not_installed'
                || (
                    integration.state === 'needs_attention'
                    && !integration.installationId
                );
            if (!mayRequestPreview) {
                throw new Error(
                    'external_session_hook_install_preview_unavailable',
                );
            }
            const request = params.startRequest?.(integration.key);
            const requestIsCurrent = request?.isCurrent ?? (() => true);
            const previewResult =
                await loadExternalSessionsIntegrationInventoryPage({
                    machineId: integration.machineId,
                    intent: 'install_preview',
                    serverId: params.serverId,
                    ...(request ? { signal: request.signal } : {}),
                    agent: {
                        agent: integration.agent,
                        agentTitle: integration.agentTitle,
                    },
                    transport,
                });
            if (!requestIsCurrent() || !isCurrentScope()) return;
            if (
                previewResult.status !== 'ready'
                || previewResult.integrations.length !== 1
                || previewResult.integrations[0]!.state
                    !== 'not_installed'
            ) {
                if (
                    previewResult.diagnosticCodes.includes(
                        'concurrent_edit',
                    )
                    || previewResult.diagnosticCodes.includes(
                        'installation_replaced',
                    )
                ) {
                    await params.refresh(integration);
                    return;
                }
                if (previewResult.refusal) throwHookManagementRefusal(previewResult.refusal);
                throw new Error(
                    previewResult.diagnosticCodes[0]
                    ?? 'external_session_hook_install_preview_unavailable',
                );
            }
            const candidate = previewResult.integrations[0]!;
            if (
                candidate.state !== 'not_installed'
                || !candidate.installPreview
            ) {
                throw new Error(
                    'external_session_hook_install_preview_unavailable',
                );
            }
            const installPreview = candidate.installPreview;
            if (!requestIsCurrent() || !isCurrentScope()) return;
            const result = await transport.install({
                machineId: candidate.machineId,
                serverId: params.serverId,
                ...(request ? { signal: request.signal } : {}),
                agent: candidate.agent,
                expectedPreviewId: installPreview.previewId,
            }, () => confirm(installPreview), () => requestIsCurrent() && isCurrentScope());
            if (!isCurrentScope()) return;
            if (!result.ok) {
                if (
                    result.diagnostic.code === 'concurrent_edit'
                    || result.diagnostic.code === 'installation_replaced'
                ) {
                    await params.refresh(integration);
                    return;
                }
                throwHookManagementRefusal(result.diagnostic);
            }
            params.applyStatus(integration, result.status);
        },
        disable: async (integration) => {
            await toggle(integration, transport.disable);
        },
        enable: async (integration) => {
            await toggle(integration, transport.enable);
        },
        uninstall: async (integration) => {
            if (!isCurrentScope()) return;
            const request = params.startRequest?.(integration.key);
            const requestIsCurrent = request?.isCurrent ?? (() => true);
            const result = await transport.uninstall({
                machineId: integration.machineId,
                serverId: params.serverId,
                ...(request ? { signal: request.signal } : {}),
                agent: integration.agent,
                installationId: requireInstallationId(integration),
            }, () => requestIsCurrent() && isCurrentScope());
            if (!requestIsCurrent() || !isCurrentScope()) return;
            if (!result.ok) throwHookManagementRefusal(result.diagnostic);
            params.applyStatus(integration, result.status);
        },
        checkAgain: async (integration) => {
            if (!isCurrentScope()) return;
            await params.refresh(integration, 'installation_recheck');
        },
    };
}

function knownAgentSignature(agent: ExternalSessionsKnownAgent | null | undefined): string {
    return agent
        ? [agent.agent.pluginId, agent.agent.localId, agent.agentTitle].join('\u0000')
        : '*';
}

function knownAgentsSignature(agents: readonly ExternalSessionsKnownAgent[] | null | undefined): string {
    return (agents ?? [])
        .map((agent) => knownAgentSignature(agent))
        .sort()
        .join('\u0001');
}

export function useExternalSessionsIntegrationController(params: Readonly<{
    machineId: string | null;
    serverId?: string | null;
    projectionGeneration: string | number | null;
    agent?: ExternalSessionsKnownAgent | null;
    knownAgents?: readonly ExternalSessionsKnownAgent[];
    enabled?: boolean;
    includeAutoLinkSources?: boolean;
    transport?: ExternalSessionsHookManagementTransport;
    isExecutionTargetCurrent?: () => boolean;
}>): ExternalSessionsIntegrationControllerState {
    const enabled = params.enabled !== false;
    const agentSignature = knownAgentSignature(params.agent);
    const projectedAgentsSignature = knownAgentsSignature(params.knownAgents);
    const scopeSignature = JSON.stringify([
        enabled,
        params.machineId,
        params.serverId ?? null,
        params.projectionGeneration,
        agentSignature,
        projectedAgentsSignature,
    ]);
    const targetScopeSignature = JSON.stringify([
        enabled,
        params.machineId,
        params.serverId ?? null,
    ]);
    const scopeSignatureRef = React.useRef(scopeSignature);
    scopeSignatureRef.current = scopeSignature;
    const agentRef = React.useRef(params.agent);
    agentRef.current = params.agent;
    const knownAgentsRef = React.useRef(params.knownAgents);
    knownAgentsRef.current = params.knownAgents;
    const isExecutionTargetCurrentRef = React.useRef(params.isExecutionTargetCurrent);
    isExecutionTargetCurrentRef.current = params.isExecutionTargetCurrent;
    const requestRevisionRef = React.useRef(0);
    /**
     * How many ROOT inventory listings have opened. A root listing republishes every
     * row, so it retires every older row read — but `requestRevisionRef` cannot say
     * that on its own, because a committed mutation bumps it too and a mutation on
     * one row must never retire another row's in-flight recheck.
     */
    const rootRequestRevisionRef = React.useRef(0);
    const requestRevisionByIntegrationKeyRef = React.useRef(new Map<string, { controller: AbortController; kind: 'read' | 'mutation' }>());
    const rootRequestControllerRef = React.useRef<AbortController | null>(null);
    const nextCursorRef = React.useRef<string | null>(null);
    const seenCursorsRef = React.useRef(new Set<string>());
    const nonInstallationCountByAgentStateRef = React.useRef(new Map<string, number>());
    const loadMorePromiseRef = React.useRef<Promise<void> | null>(null);
    const [integrations, setIntegrations] = React.useState<
        readonly ExternalSessionsIntegrationDescriptor[] | null
    >(null);
    const [autoLinkSources, setAutoLinkSources] = React.useState<readonly ExternalSessionsAutoLinkSourceRowV1[] | null>(null);
    const [loadedTargetScopeSignature, setLoadedTargetScopeSignature] = React.useState<string | null>(null);
    const [hasMoreInventory, setHasMoreInventory] = React.useState(false);
    const [loadingMoreInventory, setLoadingMoreInventory] = React.useState(false);
    const [inventoryState, setInventoryState] =
        React.useState<ExternalSessionsIntegrationInventoryState>({
            status: 'idle',
            diagnosticCodes: [],
        });

    const startRequest = React.useCallback((integrationKey: string, kind: 'read' | 'mutation' = 'mutation') => {
        const requests = requestRevisionByIntegrationKeyRef.current;
        requests.get(integrationKey)?.controller.abort();
        const request = { controller: new AbortController(), kind };
        requests.set(integrationKey, request);
        return { signal: request.controller.signal, isCurrent: () => !request.controller.signal.aborted
            && requestRevisionByIntegrationKeyRef.current.get(integrationKey) === request };
    }, []);

    const refresh = React.useCallback(async (
        integration?: ExternalSessionsIntegrationDescriptor,
        intent: ExternalSessionsInventoryRefreshIntent = 'passive_inventory',
    ) => {
        const machineId = params.machineId;
        if (!enabled || !machineId || isExecutionTargetCurrentRef.current?.() === false) return;
        // Only a ROOT inventory request opens a new inventory generation. A targeted
        // recheck is row-local work that merges one row by key, so it reads the current
        // generation instead of opening one: bumping the shared counter let one row's
        // recheck silently retire another row's in-flight recheck, and let a recheck
        // retire an in-flight root refresh, stranding the inventory in `loading` with
        // every row's actions gone. A targeted result is therefore fenced only by its
        // own row revision, so a mutation committed on another row cannot retire it;
        // a newer ROOT listing retires it through `rootRequestRevisionRef`.
        const requestRevision = integration
            ? requestRevisionRef.current
            : ++requestRevisionRef.current;
        const rootRequestRevision = integration
            ? rootRequestRevisionRef.current
            : ++rootRequestRevisionRef.current;
        const rowRequest = integration ? startRequest(integration.key, 'read') : null;
        const rowRequestIsCurrent = rowRequest?.isCurrent ?? (() => true);
        const requestScopeSignature = scopeSignatureRef.current;
        if (!integration) {
            rootRequestControllerRef.current?.abort();
            for (const request of requestRevisionByIntegrationKeyRef.current.values()) {
                if (request.kind === 'read') request.controller.abort();
            }
            rootRequestControllerRef.current = new AbortController();
            nextCursorRef.current = null;
            seenCursorsRef.current = new Set();
            nonInstallationCountByAgentStateRef.current = new Map();
            loadMorePromiseRef.current = null;
            setHasMoreInventory(false);
            setLoadingMoreInventory(false);
            // Only a ROOT inventory request may move the inventory's own status. A
            // targeted recheck is row-local work: `operations` is gated on an actionable
            // inventory, so a global `loading` here strips the actions off every
            // unrelated row for the duration of one row's round trip.
            setInventoryState((current) => ({
                ...current,
                status: 'loading',
            }));
        }
        const signal = rowRequest?.signal ?? rootRequestControllerRef.current!.signal;
        const agent = integration
            ? {
                agent: integration.agent,
                agentTitle: integration.agentTitle,
            }
            : agentRef.current;
        const result = await loadExternalSessionsIntegrationInventoryPage({
            machineId,
            intent,
            serverId: params.serverId,
            signal,
            agent,
            ...(intent === 'installation_recheck' && integration
                ? { installationId: requireInstallationId(integration) }
                : {}),
            knownAgents: knownAgentsRef.current,
            transport: params.transport,
            includeAutoLinkSources: !integration && params.includeAutoLinkSources,
            nonInstallationCountByAgentState: !integration
                ? nonInstallationCountByAgentStateRef.current
                : undefined,
        });
        if (
            signal.aborted
            || rootRequestRevisionRef.current !== rootRequestRevision
            || (integration
                ? !rowRequestIsCurrent()
                : requestRevisionRef.current !== requestRevision)
            || scopeSignatureRef.current !== requestScopeSignature
            || isExecutionTargetCurrentRef.current?.() === false
        ) return;
        const refreshed = result.integrations;
        if (result.status === 'error' && refreshed.length === 0) {
            if (!integration) {
                setInventoryState({
                    status: 'error',
                    diagnosticCodes: result.diagnosticCodes,
                });
                return;
            }
            // A row-local recheck that fails is that row's failure. Throwing hands it to
            // the caller's existing per-row failure path instead of retiring the whole
            // inventory behind a global retry.
            if (result.refusal) throwHookManagementRefusal(result.refusal);
            throw new Error(
                result.diagnosticCodes[0] ?? 'external_session_hook_status_unavailable',
            );
        }
        if (!integration) {
            nextCursorRef.current = result.nextCursor;
            if (result.nextCursor) seenCursorsRef.current.add(result.nextCursor);
            setHasMoreInventory(result.nextCursor !== null);
            setLoadedTargetScopeSignature(targetScopeSignature);
            setIntegrations(refreshed);
            setAutoLinkSources(result.autoLinkSources ?? null);
            setInventoryState({
                status: result.status,
                diagnosticCodes: result.diagnosticCodes,
                ...(result.autoLinkSourceDiagnostic ? {
                    autoLinkSourceDiagnostic: result.autoLinkSourceDiagnostic,
                } : {}),
            });
            return;
        }
        setLoadedTargetScopeSignature(targetScopeSignature);
        setIntegrations((current) => {
            const refreshedKeys = new Set(refreshed.map((entry) => entry.key));
            const rows = current ?? [];
            const replacementIndex = rows.findIndex((entry) => entry.key === integration.key);
            const retained = rows.filter((entry, index) => (
                index !== replacementIndex && !refreshedKeys.has(entry.key)
            ));
            if (replacementIndex < 0) return [...retained, ...refreshed];
            const next = [...retained];
            next.splice(Math.min(replacementIndex, next.length), 0, ...refreshed);
            return next;
        });
        // The refreshed row is merged above; the inventory's own status describes the
        // root listing and is not restated from one row's result.
    }, [enabled, params.includeAutoLinkSources, params.machineId, params.serverId, params.transport, startRequest, targetScopeSignature]);

    const loadMoreInventory = React.useCallback((): Promise<void> => {
        const existing = loadMorePromiseRef.current;
        if (existing) return existing;
        const machineId = params.machineId;
        const cursor = nextCursorRef.current;
        if (
            !enabled
            || !machineId
            || !cursor
            || isExecutionTargetCurrentRef.current?.() === false
        ) return Promise.resolve();

        const requestRevision = requestRevisionRef.current;
        const signal = rootRequestControllerRef.current?.signal;
        const request = (async () => {
            setLoadingMoreInventory(true);
            const result = await loadExternalSessionsIntegrationInventoryPage({
                machineId,
                cursor,
                intent: 'passive_inventory',
                serverId: params.serverId,
                ...(signal ? { signal } : {}),
                agent: agentRef.current,
                knownAgents: knownAgentsRef.current,
                transport: params.transport,
                nonInstallationCountByAgentState:
                    nonInstallationCountByAgentStateRef.current,
            });
            if (
                signal?.aborted
                || requestRevisionRef.current !== requestRevision
                || scopeSignatureRef.current !== scopeSignature
                || isExecutionTargetCurrentRef.current?.() === false
            ) return;

            if (result.status === 'error') {
                nextCursorRef.current = null;
                setHasMoreInventory(false);
                setInventoryState((current) => ({
                    ...current,
                    status: 'partial',
                    diagnosticCodes: [
                        ...new Set([
                            ...current.diagnosticCodes,
                            ...result.diagnosticCodes,
                        ]),
                    ],
                }));
                return;
            }

            const cursorRepeated = (
                result.nextCursor !== null
                && seenCursorsRef.current.has(result.nextCursor)
            );

            nextCursorRef.current = cursorRepeated ? null : result.nextCursor;
            if (result.nextCursor && !cursorRepeated) {
                seenCursorsRef.current.add(result.nextCursor);
            }
            setHasMoreInventory(result.nextCursor !== null && !cursorRepeated);
            setIntegrations((current) => {
                const nextByKey = new Map(
                    (current ?? []).map((entry) => [entry.key, entry] as const),
                );
                for (const entry of result.integrations) nextByKey.set(entry.key, entry);
                return [...nextByKey.values()];
            });
            setInventoryState((current) => {
                const diagnosticCodes = [
                    ...new Set([
                        ...current.diagnosticCodes,
                        ...result.diagnosticCodes,
                        ...(cursorRepeated ? ['inventory_cursor_repeated'] : []),
                    ]),
                ];
                return {
                    ...current,
                    status: diagnosticCodes.length > 0 ? 'partial' : 'ready',
                    diagnosticCodes,
                };
            });
        })().finally(() => {
            if (loadMorePromiseRef.current === request) {
                loadMorePromiseRef.current = null;
                setLoadingMoreInventory(false);
            }
        });
        loadMorePromiseRef.current = request;
        return request;
    }, [
        enabled,
        params.machineId,
        params.serverId,
        params.transport,
        scopeSignature,
    ]);

    const applyStatus = React.useCallback((
        integration: ExternalSessionsIntegrationDescriptor,
        status: PluginSessionHookInstallationStatusV1,
    ) => {
        // Retire older inventory reads and keep the current cursor usable for Load more.
        // Targeted rechecks retain their integration-local revisions.
        requestRevisionRef.current += 1;
        rootRequestControllerRef.current?.abort();
        rootRequestControllerRef.current = new AbortController();
        const next: ExternalSessionsIntegrationDescriptor = {
            key: integrationKey(
                integration.machineId,
                integration.agent,
                status,
                0,
            ),
            machineId: integration.machineId,
            agent: integration.agent,
            agentTitle: integration.agentTitle,
            ...(integration.detail ? { detail: integration.detail } : {}),
            ...status,
        };
        setIntegrations((current) => {
            const rows = current ?? [];
            const actedIndex = rows.findIndex((candidate) => (
                candidate.key === integration.key
            ));
            const currentResultIndex = rows.findIndex((candidate) => (
                candidate.key === next.key
            ));
            const replacementIndex = actedIndex >= 0
                ? actedIndex
                : currentResultIndex;
            if (replacementIndex < 0) return [...rows, next];
            return rows.flatMap((candidate, index) => {
                if (index === replacementIndex) return [next];
                if (
                    candidate.key === integration.key
                    || candidate.key === next.key
                ) return [];
                return [candidate];
            });
        });
        setInventoryState((current) => (
            current.status === 'loading'
                ? {
                    ...current,
                    status: current.diagnosticCodes.length > 0
                        ? 'partial'
                        : 'ready',
                }
                : current
        ));
    }, []);

    React.useEffect(() => {
        if (!enabled || !params.machineId || isExecutionTargetCurrentRef.current?.() === false) {
            requestRevisionRef.current += 1;
            requestRevisionByIntegrationKeyRef.current = new Map();
            nextCursorRef.current = null;
            seenCursorsRef.current = new Set();
            nonInstallationCountByAgentStateRef.current = new Map();
            loadMorePromiseRef.current = null;
            setLoadedTargetScopeSignature(null);
            setIntegrations(null);
            setAutoLinkSources(null);
            setHasMoreInventory(false);
            setLoadingMoreInventory(false);
            setInventoryState({
                status: 'idle',
                diagnosticCodes: [],
            });
            return;
        }
        void refresh();
        return () => {
            rootRequestControllerRef.current?.abort();
            for (const request of requestRevisionByIntegrationKeyRef.current.values()) request.controller.abort();
        };
    }, [
        agentSignature,
        projectedAgentsSignature,
        enabled,
        params.machineId,
        params.projectionGeneration,
        refresh,
    ]);

    const operations = React.useMemo(() => (
        enabled
        && params.machineId
        && isExternalSessionsIntegrationInventoryActionable(inventoryState.status)
            ? createExternalSessionsIntegrationOperations({
                serverId: params.serverId,
                transport: params.transport,
                refresh,
                applyStatus,
                startRequest,
                isCurrentScope: () =>
                    scopeSignatureRef.current === scopeSignature
                    && isExecutionTargetCurrentRef.current?.() !== false,
            })
            : null
    ), [
        enabled,
        inventoryState.status,
        params.machineId,
        params.serverId,
        params.transport,
        applyStatus,
        refresh,
        scopeSignature,
        startRequest,
    ]);

    const retryInventory = React.useCallback(async () => {
        await refresh();
    }, [refresh]);

    const scopedIntegrations = React.useMemo(() => (
        enabled && loadedTargetScopeSignature === targetScopeSignature
            ? integrations?.filter((integration) => integration.machineId === params.machineId) ?? null
            : null
    ), [enabled, integrations, loadedTargetScopeSignature, params.machineId, targetScopeSignature]);

    return {
        integrations: scopedIntegrations,
        autoLinkSources: enabled && loadedTargetScopeSignature === targetScopeSignature ? autoLinkSources : null,
        operations,
        inventoryState,
        hasMoreInventory,
        loadingMoreInventory,
        loadMoreInventory,
        retryInventory,
    };
}
