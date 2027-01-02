import * as React from 'react';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { useShallow } from 'zustand/react/shallow';
import type { InputFieldHint  as ActionInputFieldHint} from '@happier-dev/protocol/inputs/inputFields';
import { accountInputTypeOptionsSourceId, inputTypeOptionsSourceId, projectInputOptionsDependencies } from '@happier-dev/protocol/inputs';
import { readInputFieldOptionsConstraint, readInputFieldOptionsSourceId } from '@happier-dev/protocol/inputs/runtime';

import { useStorage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { resolveMachineTargetForSessionFromState } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { resolveUiAccountActionFallbackMachineId } from '@/sync/ops/actions/accountActionDeps';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { HostedDeploymentTargetOptionsInput } from '@/sync/api/deployments/deploymentActions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { subscribeCommittedAppShellPluginUiExecutionOriginCandidates } from '@/components/appShell/plugins/committedPluginUiProjection';
import { readInputTypeOptionsProducer } from '@/sync/domains/plugins/ui/inputTypeOptionsProducer';
import type { PluginInputTypeContributionV1 } from '@happier-dev/protocol/plugins/contributions/inputTypes';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ResolveSessionActionFieldOptions, InputFieldOptionsContext } from './sessionActionFieldOptions';
import type { InputTypePickerHostContext } from './InputTypePickerHostProvider';
import {
    EMPTY_INPUT_OPTIONS, INPUT_OPTIONS_LOADING, readInputFieldOptionsState, subscribeInputFieldOptions,
    loadMoreInputFieldOptions, retryInputFieldOptions, refreshInputFieldOptions, type InputFieldOptionsState, type InputOptionsRead,
} from './inputFieldOptionsStore';

export type InputFieldOptionsRequest = InputFieldOptionsContext & Readonly<{
    field: Pick<ActionInputFieldHint, 'path' | 'optionsSourceId' | 'options' | 'inputType' | 'connectedAccountOptions' | 'optionsDraftDependencies' | 'allowCustomValue'>;
}>;
const NO_REQUESTS: readonly InputFieldOptionsRequest[] = Object.freeze([]);
const EMPTY_SCOPE_KEYS: readonly string[] = Object.freeze([]);
const EMPTY_SESSION_MACHINES_SCOPE = Object.freeze({
    sessions: EMPTY_SCOPE_KEYS,
    sessionListRowsByServerId: EMPTY_SCOPE_KEYS,
    machineListByServerId: EMPTY_SCOPE_KEYS,
    machineListStatusByServerId: EMPTY_SCOPE_KEYS,
    machines: EMPTY_SCOPE_KEYS,
});
const NO_READS: readonly InputOptionsRead[] = Object.freeze([]);

let nextObjectIdentityId = 1;
const objectIdentityIds = new WeakMap<object, number>();
function readObjectIdentityId(value: unknown): number {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return 0;
    let id = objectIdentityIds.get(value);
    if (id === undefined) {
        id = nextObjectIdentityId;
        nextObjectIdentityId += 1;
        objectIdentityIds.set(value, id);
    }
    return id;
}

function hasLocalStaticOptions(field: InputFieldOptionsRequest['field']): boolean {
    // Contributed types may also restrict choices through their serving Resource.
    return field.options !== undefined && (!field.inputType || 'hostType' in field.inputType);
}

type DeclaredInputTypes = Readonly<{ pluginId: string; definitions: readonly PluginInputTypeContributionV1[] }>;

function needsOptionsRead(field: InputFieldOptionsRequest['field'], declared?: DeclaredInputTypes | null): boolean {
    const reference = field.inputType;
    if (field.options !== undefined && declared && reference && 'pluginId' in reference && reference.pluginId === declared.pluginId) {
        const definition = declared.definitions.find(entry => entry.id === reference.localId);
        if (definition && readInputFieldOptionsConstraint(field, { definition }).kind === 'static') return false;
    }
    return !hasLocalStaticOptions(field) && (readInputFieldOptionsSourceId(field) !== undefined || !!field.connectedAccountOptions);
}

/**
 * A contributed type is listed only for the Action or consumer that declares its field. A host's own form on a Machine
 * names neither, so there is no list to ask for: the field keeps its picker.
 */
function namesNoOptionsOwner(request: InputFieldOptionsRequest, machineId: string | undefined): boolean {
    const { field } = request;
    return machineId !== undefined && !!field.inputType && 'pluginId' in field.inputType && !field.optionsSourceId
        && !field.connectedAccountOptions && !request.actionId && !request.consumer;
}

function fieldKey(field: InputFieldOptionsRequest['field'], context?: InputFieldOptionsContext): string {
    return JSON.stringify([field.path, field.optionsSourceId, field.inputType, context?.actionId, context?.consumer,
        projectInputOptionsDependencies(context?.draftInput ?? {}, context?.consumer, context?.actionId, field.optionsDraftDependencies),
        context?.values, context?.query, context?.cursor]);
}

/** Account choices do not release their demand when a sibling's serving relay changes. */
function useInputOptionsReadGroup(reads: readonly InputOptionsRead[], refresh: string | undefined,
    accountLifetime: ServerAccountScopeLifetime | null | undefined, retentionOwner: object | undefined) {
    const identity = JSON.stringify(reads.map(read => read.key));
    // The read key already contains its complete admitted request and Account revision.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const activeReads = React.useMemo(() => reads, [identity, accountLifetime, retentionOwner, refresh]);
    const refreshKey = React.useRef(refresh);
    refreshKey.current = refresh;
    const subscribe = React.useCallback((listener: () => void) => {
        const releases = activeReads.map(read => subscribeInputFieldOptions(read, listener, refreshKey.current));
        return () => releases.forEach(release => release());
    }, [activeReads]);
    const retainedSnapshot = React.useRef<readonly InputFieldOptionsState[]>([]);
    const getSnapshot = React.useCallback(() => {
        const states = activeReads.map(read => readInputFieldOptionsState(read));
        if (states.length === retainedSnapshot.current.length && states.every((state, index) => state === retainedSnapshot.current[index])) {
            return retainedSnapshot.current;
        }
        retainedSnapshot.current = states;
        return states;
    }, [activeReads]);
    const snapshot = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    React.useEffect(() => {
        activeReads.forEach(read => refreshInputFieldOptions(read, refresh));
    }, [activeReads, refresh]);
    return { reads: activeReads, snapshot };
}

/** Demand projection over Action discovery, including cancellation and exact Account/target identity. */
export function useInputFieldOptions(params: Readonly<{
    requests: readonly InputFieldOptionsRequest[];
    enabled: boolean;
    machineId?: string | null;
    /** Explicit selection for plugin field reads on the Home. Requires its Account lifetime. */
    hostedDeploymentTarget?: Omit<HostedDeploymentTargetOptionsInput, 'serverId' | 'fields' | 'fieldPath' | 'query' | 'cursor'>;
    sessionId?: string | null;
    serverId?: string | null;
    /** Admitted type producers; a union has no single machine to lend to every field. */
    pluginUiProjection?: PluginUiProjectionModel | null;
    /** Portable definitions supply choice constraints before a Machine is selected. */
    declaredInputTypes?: DeclaredInputTypes | null;
    /** A single-machine projection's owner, absent for an Account union. */
    pluginUiMachineId?: string | null;
    /** Inventory facts invalidate choices; they never implement a source locally. */
    refreshKey?: string;
    /** Explicit routed Account custody; null is unavailable, never ambient fallback. */
    accountLifetime?: (ServerAccountScopeLifetime & Partial<Pick<ServerCredentialAccountScopeBinding, 'revision'>>) | null;
    /** Canonical immutable placement, never a draft or component-local object. */
    retentionOwner?: object;
    /** Only a newly demanded read borrows its opener; retries and refreshes admit their own caller. */
    initialCallerContext?: ActionExecutorContext;
}>) {
    const scope = useActiveServerAccountScope(params.serverId ?? undefined);
    const accountScope = params.accountLifetime === undefined ? scope : params.accountLifetime?.scope;
    const enabled = params.enabled && (params.accountLifetime === undefined || params.accountLifetime?.isCurrent() === true);
    const requests = enabled ? params.requests : NO_REQUESTS;
    // Account choices reach the canonical relay selector with their declared type.
    // Only explicit native/Session producers pin the invocation before selection.
    const optionServerId = params.serverId ?? accountScope?.serverId;
    const machineId = params.machineId ?? null;
    const pickerRelays = requests.length === 0 ? NO_REQUESTS as unknown as readonly (string | null)[] : requests.map(request => !params.hostedDeploymentTarget && !params.machineId && !params.sessionId
        && params.pluginUiProjection === undefined && accountScope && request.field.inputType && 'pluginId' in request.field.inputType
        ? resolveUiAccountActionFallbackMachineId(accountScope, {
            optionsRequest: { optionsSourceId: inputTypeOptionsSourceId(request.field.inputType) },
            accountLifetime: params.accountLifetime,
        }) : null);
    const sessionMachinesScope = React.useMemo(() => {
        const sessionIds = new Set<string>();
        const homeKeys = new Set<string>();
        for (const request of requests) {
            const selected = request.consumer?.kind === 'widget' ? request.consumer.selectedSession : undefined;
            const sessionId = params.sessionId === undefined ? selected?.sessionId : params.sessionId;
            const serverId = selected?.serverId ?? optionServerId;
            if (!sessionId || !serverId) continue;
            sessionIds.add(sessionId);
            for (const key of resolveSessionListHomeSubscriptionKeys(serverId)) homeKeys.add(key);
        }
        if (sessionIds.size === 0) return EMPTY_SESSION_MACHINES_SCOPE;
        const resolvedHomeKeys = [...homeKeys];
        return {
            sessions: [...sessionIds],
            sessionListRowsByServerId: resolvedHomeKeys,
            machineListByServerId: resolvedHomeKeys,
            machineListStatusByServerId: resolvedHomeKeys,
            machines: true as const,
        };
    }, [optionServerId, params.sessionId, requests]);
    const sessionMachines = useStorage(useShallow(state => requests.map(request => {
        const selected = request.consumer?.kind === 'widget' ? request.consumer.selectedSession : undefined;
        const sessionId = params.sessionId === undefined ? selected?.sessionId : params.sessionId;
        const serverId = selected?.serverId ?? optionServerId;
        return sessionId && serverId ? resolveMachineTargetForSessionFromState(state, { sessionId, serverId })?.machineId ?? null : undefined;
    })), sessionMachinesScope);
    const producerRoutes = requests.length === 0 ? NO_REQUESTS as unknown as readonly never[] : requests.map((request, index): ReturnType<typeof readInputTypeOptionsProducer> | null => {
        if (params.hostedDeploymentTarget || params.machineId || !request.field.inputType || !('pluginId' in request.field.inputType)) return null;
        if (sessionMachines[index] !== undefined) return sessionMachines[index]
            ? { machineId: sessionMachines[index] } : { unavailableReasonCode: 'input_type_options_unavailable' };
        if (params.pluginUiProjection === undefined) return null;
        const type = params.pluginUiProjection?.inputTypesById[buildQualifiedPluginContributionKey(request.field.inputType)];
        return readInputTypeOptionsProducer(type, optionServerId, params.pluginUiMachineId);
    });
    const originDemand = params.pluginUiProjection && params.pluginUiMachineId === null
        && !params.machineId && !params.hostedDeploymentTarget
        ? JSON.stringify([...new Set(requests.flatMap((request, index) => {
            const type = request.field.inputType;
            return type && 'pluginId' in type && sessionMachines[index] === undefined
                && params.pluginUiProjection?.inputTypesById[buildQualifiedPluginContributionKey(type)]
                && needsOptionsRead(request.field, params.declaredInputTypes) ? [type.pluginId] : [];
        }))].sort())
        : '[]';
    React.useEffect(() => {
        if (originDemand === '[]' || !params.accountLifetime?.isCurrent()) return;
        // Hold the shell's selection for as long as the form needs this Account union's choices.
        const scope = params.accountLifetime.scope;
        const releases = (JSON.parse(originDemand) as string[]).map(pluginId =>
            subscribeCommittedAppShellPluginUiExecutionOriginCandidates(pluginId, () => {}, scope));
        return () => releases.forEach(release => release());
    }, [originDemand, params.accountLifetime]);
    const signature = requests.length === 0
        ? 'empty'
        : JSON.stringify([accountScope?.accountId, params.accountLifetime?.revision, optionServerId, machineId,
            { sessionId: params.sessionId }, params.hostedDeploymentTarget, sessionMachines, producerRoutes, pickerRelays, requests.map((request) => ({
                actionId: request.actionId,
                consumer: request.consumer,
                values: request.values,
                query: request.query,
                cursor: request.cursor,
                field: {
                    path: request.field.path,
                    optionsSourceId: request.field.optionsSourceId,
                    inputType: request.field.inputType,
                    connectedAccountOptions: request.field.connectedAccountOptions,
                    optionsDraftDependencies: request.field.optionsDraftDependencies,
                    allowCustomValue: request.field.allowCustomValue,
                    optionsIdentity: request.field.options === undefined ? 0 : readObjectIdentityId(request.field.options),
                },
                draftInput: projectInputOptionsDependencies(request.draftInput ?? {}, request.consumer, request.actionId, request.field.optionsDraftDependencies),
            }))]);
    const {
        reads: activeReads,
        accountReadsList,
        machineReadsList,
        readIndexByKey,
        keys,
        defaultContexts,
        fieldTargets,
        unlistedFields,
    } = React.useMemo(() => {
        const keys = new Map<string, string>();
        const defaultContexts = new Map<string, InputFieldOptionsContext>();
        const reads = new Map<string, InputOptionsRead>();
        const fieldTargets: Record<string, NonNullable<InputTypePickerHostContext['fieldTargets']>[string]> = {};
        const unlistedFields = new Set<string>();
        for (const [index, request] of requests.entries()) {
            const requestSessionId = params.sessionId === undefined
                ? (request.consumer?.kind === 'widget' ? request.consumer.selectedSession?.sessionId : undefined) : params.sessionId;
            const serverId = params.serverId ?? accountScope?.serverId;
            // Literal fields can still offer a custom picker while deliberately
            // asking for no option inventory. Keep their exact Session context.
            if (requestSessionId) fieldTargets[request.field.path] = {
                machineId: params.machineId ?? sessionMachines[index] ?? null, sessionId: requestSessionId,
                ...(serverId ? { serverId } : {}),
                ...(!params.machineId && !sessionMachines[index] ? { unavailable: true } : {}),
            };
            if (!needsOptionsRead(request.field, params.declaredInputTypes)) continue;
            const producer = producerRoutes[index];
            // A host type in a form that names neither Action nor consumer (a Workflow's own input) is the Home's to list.
            const accountSource = accountInputTypeOptionsSourceId(request.field.inputType)
                ?? (request.field.inputType && 'hostType' in request.field.inputType && !request.field.optionsSourceId
                    && !request.actionId && !request.consumer ? inputTypeOptionsSourceId(request.field.inputType) : undefined);
            const hostedTarget = params.hostedDeploymentTarget && request.field.inputType && 'pluginId' in request.field.inputType
                ? params.hostedDeploymentTarget : undefined;
            const requestMachineId = accountSource || hostedTarget ? undefined : params.machineId ?? producer?.machineId;
            const optionsSourceId = accountSource ?? (request.consumer ? undefined : request.field.optionsSourceId) ?? (!requestMachineId && request.field.inputType
                ? inputTypeOptionsSourceId(request.field.inputType) : undefined);
            // A host inventory can be read directly on its Home. Contributed inventories still
            // travel with their Action or consumer so their serving Machine admits the field.
            const input = { ...(optionsSourceId ? { optionsSourceId } : {}),
                ...(!accountSource && request.actionId ? { actionId: request.actionId, fieldPath: request.field.path } : {}),
                ...(!accountSource && request.consumer ? { consumer: request.consumer, fieldPath: request.field.path } : {}),
                ...(request.values ? { values: request.values } : {}),
                ...(request.query === undefined ? {} : { query: request.query }),
                ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
                draftInput: { ...projectInputOptionsDependencies(request.draftInput ?? {}, request.consumer, request.actionId, request.field.optionsDraftDependencies),
                    ...(requestMachineId ? { machineId: requestMachineId } : {}),
                    // No ambient Session (null) never erases the Session the person chose in the form.
                    ...(requestSessionId === undefined || (requestSessionId === null && typeof request.draftInput?.sessionId === 'string')
                        ? {} : { sessionId: requestSessionId }) },
            };
            if (request.field.inputType && 'pluginId' in request.field.inputType) fieldTargets[request.field.path] = {
                machineId: requestMachineId ?? pickerRelays[index] ?? null, ...(serverId ? { serverId } : {}),
                ...(requestSessionId ? { sessionId: requestSessionId } : {}),
                ...(producer?.unavailableReasonCode ? { unavailable: true } : {}),
            };
            if (namesNoOptionsOwner(request, requestMachineId)) {
                unlistedFields.add(fieldKey(request.field));
                continue;
            }
            const requestSessionMachineId = requestSessionId ? sessionMachines[index] ?? params.machineId : undefined;
            const context = { ...(serverId ? { serverId } : {}),
                ...(requestMachineId ? { externalActionTarget: { kind: 'machine' as const, machineId: requestMachineId } } : {}),
                ...(accountScope?.accountId ? { runtimeAccountId: accountScope.accountId } : {}),
                ...(requestSessionId ? { defaultSessionId: requestSessionId } : {}),
                ...(requestSessionMachineId ? { defaultSessionMachineId: requestSessionMachineId } : {}) };
            const hostedDeploymentTarget = hostedTarget && serverId ? {
                ...hostedTarget, serverId, fieldPath: request.field.path, fields: input.draftInput,
                query: request.query, cursor: request.cursor,
            } : undefined;
            const unavailableReasonCode = hostedTarget && (!hostedDeploymentTarget || !params.accountLifetime)
                ? 'action_account_scope_changed' : producer?.unavailableReasonCode;
            const key = JSON.stringify([input, context, params.accountLifetime?.revision,
                producer?.occurrenceId, hostedDeploymentTarget, unavailableReasonCode]);
            reads.set(key, { key, input, context, initialCallerContext: params.initialCallerContext,
                ...(params.accountLifetime === undefined ? {} : { accountLifetime: params.accountLifetime }),
                ...(hostedDeploymentTarget ? { hostedDeploymentTarget } : {}),
                ...(unavailableReasonCode ? { unavailableReasonCode } : {}),
                ...(params.retentionOwner ? { retention: { owner: params.retentionOwner, field: request.field.path, refreshKey: params.refreshKey } } : {}) });
            keys.set(fieldKey(request.field, request), key);
            defaultContexts.set(JSON.stringify([request.field.path, request.field.optionsSourceId, request.field.inputType]), request);
        }
        const readList = reads.size === 0 ? NO_READS : [...reads.values()];
        const accountReadsList: InputOptionsRead[] = [];
        const machineReadsList: InputOptionsRead[] = [];
        const readIndexByKey = new Map<string, number>();
        for (let i = 0; i < readList.length; i += 1) {
            const read = readList[i]!;
            readIndexByKey.set(read.key, i);
            if (read.context.externalActionTarget) machineReadsList.push(read);
            else accountReadsList.push(read);
        }
        return {
            reads: readList,
            accountReadsList: accountReadsList.length === 0 ? NO_READS : accountReadsList,
            machineReadsList: machineReadsList.length === 0 ? NO_READS : machineReadsList,
            readIndexByKey,
            keys,
            defaultContexts,
            fieldTargets,
            unlistedFields,
        };
    }, [signature, params.accountLifetime, params.retentionOwner, params.refreshKey, params.initialCallerContext, params.declaredInputTypes]);
    const accountReads = useInputOptionsReadGroup(accountReadsList, params.refreshKey, params.accountLifetime, params.retentionOwner);
    const machineReads = useInputOptionsReadGroup(machineReadsList, params.refreshKey, params.accountLifetime, params.retentionOwner);
    const snapshot = React.useMemo(() => {
        const states = new Map<string, InputFieldOptionsState>();
        for (const group of [accountReads, machineReads]) {
            group.reads.forEach((read, index) => states.set(read.key, group.snapshot[index] ?? INPUT_OPTIONS_LOADING));
        }
        return activeReads.map(read => states.get(read.key) ?? INPUT_OPTIONS_LOADING);
    }, [activeReads, accountReads.reads, accountReads.snapshot, machineReads.reads, machineReads.snapshot]);
    const findReadIndex = React.useCallback((field: InputFieldOptionsRequest['field'], context?: InputFieldOptionsContext) => {
        if (activeReads.length === 0) return undefined;
        const effectiveContext = context ?? defaultContexts.get(JSON.stringify([field.path, field.optionsSourceId, field.inputType]));
        const key = keys.get(fieldKey(field, effectiveContext));
        return key === undefined ? undefined : readIndexByKey.get(key);
    }, [activeReads.length, readIndexByKey, keys, defaultContexts]);
    const state = React.useCallback((field: InputFieldOptionsRequest['field'], context?: InputFieldOptionsContext): InputFieldOptionsState => {
        if (unlistedFields.has(fieldKey(field))) return { options: field.options ?? EMPTY_INPUT_OPTIONS, status: 'ready', unlisted: true };
        if (!needsOptionsRead(field, params.declaredInputTypes)) return { options: field.options ?? EMPTY_INPUT_OPTIONS, status: 'ready' };
        const index = findReadIndex(field, context);
        return index === undefined ? INPUT_OPTIONS_LOADING : snapshot[index] ?? INPUT_OPTIONS_LOADING;
    }, [findReadIndex, snapshot, params.declaredInputTypes, unlistedFields]);
    const loadMore = React.useCallback((field: InputFieldOptionsRequest['field'], context?: InputFieldOptionsContext, callerContext?: ActionExecutorContext) => {
        const index = findReadIndex(field, context);
        if (index !== undefined) loadMoreInputFieldOptions(activeReads[index]!, callerContext);
    }, [activeReads, findReadIndex]);
    const retry = React.useCallback((callerContext?: ActionExecutorContext) => activeReads.forEach(read => retryInputFieldOptions(read, callerContext)), [activeReads]);
    const pickerMachineId = params.pluginUiProjection === undefined ? machineId ?? pickerRelays.find(id => id !== null) ?? null
        : params.machineId ?? params.pluginUiMachineId ?? null;
    const pickerDraftInput = requests[0]?.draftInput;
    // The open picker owns the choices it was given. Only its inputs and admitted target retire it.
    const pickerContextKey = JSON.stringify([
        optionServerId, accountScope?.accountId, params.accountLifetime?.revision, params.sessionId,
        pickerMachineId, params.hostedDeploymentTarget, fieldTargets, producerRoutes.map(route => route?.occurrenceId),
        requests.map(request => [request.field.path, request.field.inputType, request.actionId, request.consumer,
            projectInputOptionsDependencies(request.draftInput ?? {}, request.consumer, request.actionId, request.field.optionsDraftDependencies)]),
        pickerDraftInput,
    ]);
    const resolveOptions: ResolveSessionActionFieldOptions = React.useMemo(() => Object.assign(
        (field: Parameters<ResolveSessionActionFieldOptions>[0], context?: InputFieldOptionsContext) => state({ ...field, path: field.path ?? '' }, context).options,
        { state, retry, pickerContext: { machineId: pickerMachineId, sessionId: params.sessionId,
            fieldTargets,
            ...(params.pluginUiProjection === undefined ? {} : { pluginUiProjection: params.pluginUiProjection,
                pluginUiMachineId: params.pluginUiMachineId }),
            draftInput: pickerDraftInput,
            ...(params.accountLifetime ? { accountLifetime: params.accountLifetime } : {}),
            serverId: optionServerId,
            contextKey: pickerContextKey } },
    ), [state, retry, pickerContextKey, pickerMachineId, fieldTargets, pickerDraftInput, optionServerId,
        params.sessionId, params.pluginUiProjection, params.pluginUiMachineId, params.accountLifetime]);
    return { resolveOptions, state, retry, loadMore, snapshot };
}
