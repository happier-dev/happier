import { useEffect, useReducer, useState } from 'react';
import { connectedEditorChoices, OFFICE_EDITOR_WORKSPACE_SERVICE, type OfficeEditorOpenInput } from '@happier-dev/plugins-office-editor';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveUiConnectedAccountAppRuntime } from '@/sync/ops/connectedAccounts/connectedAccountAppRuntime';
import { readScopedConnectedAccountActionFormOptions } from '@/sync/ops/connectedAccounts/connectedAccountFormOptions';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';

import type { ConnectedOfficeEditorInput } from './useConnectedOfficeEditor';

type Connection = Readonly<{ selection: OfficeEditorOpenInput['selection']; destination: string; label: string }>;
const EMPTY: readonly Connection[] = Object.freeze([]);

async function readConnections(lifetime: ServerAccountScopeLifetime, signal: AbortSignal): Promise<readonly Connection[]> {
    const service = OFFICE_EDITOR_WORKSPACE_SERVICE;
    const eligible = await readScopedConnectedAccountActionFormOptions(lifetime, service, signal);
    const own = eligible.flatMap(option => 'service' in option.value ? [{ account: option.value, label: option.label }] : []);
    if (!own.length) return EMPTY;

    // The catalog's Team selection carries the resource identity, without the
    // normal settings values of its credential owner.
    const runtime = await resolveUiConnectedAccountAppRuntime(lifetime, service, signal);
    if (!runtime) return EMPTY;
    const established = await runtime.acquire();
    const accounts = await Promise.all(own.map(async ({ account, label }) => {
        const endpoints = await established.readConfiguredEndpoints({ account, signal }).catch(() => []);
        return {
            account,
            displayName: label,
            state: 'connected' as const,
            connectedAccountOrigins: endpoints.map(endpoint => endpoint.origin),
            connectedAccountBases: endpoints.map(endpoint => endpoint.base),
        };
    }));
    signal.throwIfAborted();
    return connectedEditorChoices(accounts).map(choice => ({
        selection: choice.selection, destination: choice.server, label: choice.displayName,
    }));
}

export function useConnectedOfficeEditorConnections(
    input: Pick<ConnectedOfficeEditorInput, 'serverId' | 'accountId'> | null,
): readonly Connection[] {
    const presented = useLayoutPresentationActive();
    const active = useActiveServerAccountScopeLifetime(input !== null);
    const lifetime = input && active && areServerAccountScopesEqual(active.scope, input) ? active : null;
    const [result, setResult] = useState<Readonly<{ lifetime: ServerAccountScopeLifetime; options: readonly Connection[] }>>();
    const [revision, refresh] = useReducer(value => value + 1, 0);
    useEffect(() => {
        if (!lifetime || !presented) return;
        return subscribeHomeAccountChange(event => {
            if (event.connectedAccountProfileAffects) refresh();
        }, { serverIds: [lifetime.scope.serverId] });
    }, [lifetime, presented]);
    useEffect(() => {
        if (!lifetime || !presented) return;
        const controller = new AbortController();
        const retire = lifetime.onRetire(() => controller.abort());
        void readConnections(lifetime, controller.signal).then(options => {
            if (!controller.signal.aborted && lifetime.isCurrent()) setResult({ lifetime, options });
        }, () => {
            if (!controller.signal.aborted && lifetime.isCurrent()) setResult({ lifetime, options: EMPTY });
        });
        return () => {
            controller.abort();
            retire.dispose();
        };
    }, [lifetime, presented, revision]);
    return result?.lifetime === lifetime ? result.options : EMPTY;
}
