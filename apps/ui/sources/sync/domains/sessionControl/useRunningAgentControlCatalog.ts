import * as React from 'react';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { ComposerOptionsInputV1 } from '@happier-dev/protocol/embed';
import {
    findCurrentSessionModel,
    SessionAgentControlCatalogReadResponseV1Schema,
    type SessionAgentControlCatalogReadResponseV1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { SessionTurnLifecycleStatusV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnLifecycleStatusV1';
import type { Metadata } from '@happier-dev/session-core/state';

import { sessionRpcWithServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readSessionConfigOptionsState, readSessionModelsState, readSessionModesState } from './readSessionControlMetadata';

type Observation = NonNullable<SessionAgentControlCatalogReadResponseV1>;

export function useRunningAgentControlCatalog(input: Readonly<{
    scope: ServerAccountScope | null;
    sessionId: string;
    active: boolean;
    turnStatus?: SessionTurnLifecycleStatusV1 | null;
    turnStatusObservedAt?: number | null;
    turnInputId?: string;
    ownerMetadata: Metadata | null;
    composerOptionsInput: ComposerOptionsInputV1 | null;
}>) {
    const { scope, sessionId, active, ownerMetadata, composerOptionsInput } = input;
    const needsModels = React.useMemo(
        () => !readSessionModelsState(composerOptionsInput) && !readSessionModelsState(ownerMetadata),
        [composerOptionsInput, ownerMetadata],
    );
    const needsModes = React.useMemo(() => !readSessionModesState(ownerMetadata), [ownerMetadata]);
    const needsOptions = React.useMemo(() => !readSessionConfigOptionsState(ownerMetadata), [ownerMetadata]);
    const serverId = scope?.serverId;
    const accountId = scope?.accountId;
    const scopeKey = scope && JSON.stringify([serverAccountScopeKeySuffix(scope), sessionId]);
    const [read, setRead] = React.useState<{ scopeKey: string; catalog: Observation } | null>(null);
    const pending = React.useRef<{ refresh(): void } | null>(null);
    const refreshOnControlOpen = React.useCallback(() => pending.current?.refresh(), []);
    const needsCatalog = needsModels || needsModes || needsOptions;

    React.useEffect(() => {
        if (!serverId || !accountId || !scopeKey || !active || !needsCatalog) return;
        const lifetime = new AbortController();
        let scheduled = false;
        let inFlight = false;
        let readAfterFlight = false;
        const refresh = () => {
            if (scheduled || lifetime.signal.aborted) return;
            scheduled = true;
            queueMicrotask(() => {
                scheduled = false;
                if (lifetime.signal.aborted) return;
                if (inFlight) {
                    readAfterFlight = true;
                    return;
                }
                inFlight = true;
                void sessionRpcWithServerAccountScope<unknown, Record<string, never>>({
                    sessionId,
                    scope: { serverId, accountId },
                    method: SESSION_RPC_METHODS.SESSION_AGENT_CONTROL_CATALOG_READ_V1,
                    payload: {},
                    signal: lifetime.signal,
                }).then(raw => {
                    const parsed = SessionAgentControlCatalogReadResponseV1Schema.safeParse(raw);
                    if (parsed.success && parsed.data && !lifetime.signal.aborted) setRead({ scopeKey, catalog: parsed.data });
                }).catch(() => {
                    // Older or unreachable computers leave the existing presentation in place.
                }).finally(() => {
                    inFlight = false;
                    if (readAfterFlight) {
                        readAfterFlight = false;
                        refresh();
                    }
                });
            });
        };
        pending.current = { refresh };
        refresh();
        return () => {
            pending.current = null;
            lifetime.abort();
        };
    }, [accountId, active, needsCatalog, scopeKey, serverId, sessionId]);

    const { turnStatus } = input;
    const endedAt = turnStatus === 'completed' || turnStatus === 'cancelled' || turnStatus === 'failed'
        ? input.turnStatusObservedAt : null;
    React.useEffect(() => {
        if (endedAt != null) refreshOnControlOpen();
    }, [endedAt, refreshOnControlOpen]);

    const { turnInputId } = input;
    React.useEffect(() => {
        if (turnInputId) refreshOnControlOpen();
    }, [turnInputId, refreshOnControlOpen]);

    const catalog = scopeKey && read?.scopeKey === scopeKey ? read.catalog : null;
    return React.useMemo(() => {
        const models = needsModels && catalog?.sessionModelsV1 ? catalog.sessionModelsV1 : null;
        const modes = needsModes && catalog?.sessionModesV2 ? catalog.sessionModesV2 : null;
        const options = needsOptions && catalog?.sessionConfigOptionsV1 ? catalog.sessionConfigOptionsV1 : null;
        const currentModel = !active ? findCurrentSessionModel(models) : undefined;
        const modelsForComposer = models && (active ? models : {
            ...models,
            currentModel: currentModel && { id: currentModel.id, name: currentModel.name },
            availableModels: [],
        });
        const modesForComposer = modes && (active ? modes : { ...modes, availableModes: [] });
        const optionsForComposer = options && (active ? options : {
            ...options,
            configOptions: options.configOptions.map(({ options: _choices, groups: _groups, ...observation }) => observation),
        });
        const pickerMetadata = {
            ...(modelsForComposer ? { sessionModelsV1: modelsForComposer } : {}),
            ...(optionsForComposer ? { sessionConfigOptionsV1: optionsForComposer } : {}),
        };
        return {
            refreshOnControlOpen,
            readOnlyConfigOptions: !active && optionsForComposer !== null,
            composerOptionsInput: modelsForComposer || optionsForComposer
                ? { ...composerOptionsInput, ...pickerMetadata }
                : composerOptionsInput,
            presentationMetadata: ownerMetadata && (modelsForComposer || modesForComposer || optionsForComposer)
                ? { ...ownerMetadata, ...pickerMetadata, ...(modesForComposer ? { sessionModesV2: modesForComposer } : {}) }
                : ownerMetadata,
        };
    }, [active, catalog, composerOptionsInput, needsModels, needsModes, needsOptions, ownerMetadata, refreshOnControlOpen]);
}
