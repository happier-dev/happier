import * as React from 'react';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { COMPUTER_PROVIDER_INSTALLABLE_KEYS,
    type ComputerProviderIdV1, type ComputerUseSettingsV1 } from '@happier-dev/protocol/computer/v1';
import { BUILT_IN_INSTALLABLES_REGISTRY } from '@happier-dev/protocol/installables';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useMachineCapabilitiesCache } from '@/hooks/server/useMachineCapabilitiesCache';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { changeComputerUseSettings, installComputerProvider, projectComputerProviderRows } from './computerProviderSettings';

export type ComputerProviderSettingsMutation =
    | Readonly<{ phase: 'idle' }>
    | Readonly<{ phase: 'installing'; provider: ComputerProviderIdV1 }>
    | Readonly<{ phase: 'saving' }>
    /** `provider` names the provider whose installation failed; a failed save names none. */
    | Readonly<{ phase: 'failed'; failure: ActionExecuteFailure; provider?: ComputerProviderIdV1 }>;

export function isComputerProviderSettingsMutationBusy(mutation: ComputerProviderSettingsMutation): boolean {
    return mutation.phase === 'installing' || mutation.phase === 'saving';
}

const request = { requests: Object.values(COMPUTER_PROVIDER_INSTALLABLE_KEYS).map(key => ({
    id: BUILT_IN_INSTALLABLES_REGISTRY.descriptorsByKey[key].descriptor.capabilityId,
})) };

type ComputerProviderRowsArgs = Readonly<{
    machineId: string;
    serverId: string;
    accountLifetime: ServerAccountScopeLifetime | null;
    preferences: ComputerUseSettingsV1 | null;
    enabled: boolean;
}>;

/** Each provider's preference and availability on the machine, from the one shared capability read (no mutations). */
export function useComputerProviderRows(args: ComputerProviderRowsArgs) {
    const { state, refresh } = useMachineCapabilitiesCache({ machineId: args.machineId, serverId: args.serverId,
        accountLifetime: args.accountLifetime ?? undefined, enabled: args.enabled && args.accountLifetime !== null, request });
    const { preferences } = args;
    const providers = React.useMemo(() => projectComputerProviderRows(preferences, state), [preferences, state]);
    return { providers, refresh };
}

/** The caller supplies only its exact Account's selected Machine preferences. */
export function useComputerProviderSettings(args: ComputerProviderRowsArgs) {
    const { execute } = useMountedActionExecution(args.accountLifetime?.scope ?? null);
    const { providers, refresh } = useComputerProviderRows(args);
    const { preferences } = args;
    const target = React.useMemo(() => ({ machineId: args.machineId, serverId: args.serverId, lifetime: args.accountLifetime }),
        [args.machineId, args.serverId, args.accountLifetime]);
    const [mutationState, setMutationState] = React.useState<{ target: typeof target; mutation: ComputerProviderSettingsMutation }>(
        () => ({ target, mutation: { phase: 'idle' } }));
    const current = React.useRef(mutationState);
    if (current.current.target !== target) current.current = { target, mutation: { phase: 'idle' } };
    const mutation = mutationState.target === target ? mutationState.mutation : current.current.mutation;
    const run = React.useCallback(async (operation: (publish: (value: ComputerProviderSettingsMutation) => void) => Promise<ActionExecuteResult>): Promise<ActionExecuteResult | null> => {
        if (current.current.target !== target || isComputerProviderSettingsMutationBusy(current.current.mutation)) return null;
        if (!target.lifetime) return { ok: false, errorCode: 'setting_value_unavailable', error: 'Machine preferences are unavailable' };
        let installing: ComputerProviderIdV1 | undefined;
        const publish = (value: ComputerProviderSettingsMutation) => {
            installing = value.phase === 'installing' ? value.provider : undefined;
            if (current.current.target === target) {
                current.current = { target, mutation: value };
                setMutationState(current.current);
            }
        };
        const failed = (failure: ActionExecuteFailure): ComputerProviderSettingsMutation =>
            ({ phase: 'failed', failure, ...(installing ? { provider: installing } : {}) });
        try {
            const result = await operation(publish);
            publish(result.ok ? { phase: 'idle' } : failed(result));
            if (result.ok && current.current.target === target) refresh({ bypassCache: true });
            return result;
        } catch (error) {
            const result = readActionFailureEnvelope(error) ?? { ok: false as const, errorCode: 'action_outcome_unknown',
                error: 'Computer provider settings could not be changed' };
            publish(failed(result));
            return result;
        }
    }, [refresh, target]);
    const change = React.useCallback((next: ComputerUseSettingsV1 | null): Promise<ActionExecuteResult | null> => {
        if (!preferences || !next) return Promise.resolve({ ok: false, errorCode: 'setting_value_unavailable', error: 'Machine preferences are unavailable' });
        return run(publish => changeComputerUseSettings({ execute, machineId: target.machineId, serverId: target.serverId,
            current: preferences, next, onPhase: publish }));
    }, [execute, preferences, run, target]);
    const installProvider = React.useCallback((provider: ComputerProviderIdV1) => run(publish => {
        publish({ phase: 'installing', provider });
        return installComputerProvider({ execute, machineId: target.machineId, serverId: target.serverId, provider });
    }), [execute, run, target]);
    const setProviderEnabled = React.useCallback((provider: ComputerProviderIdV1, enabled: boolean) => {
        if (!preferences) return change(null);
        return change({ ...preferences, enabledProviders: enabled
            ? preferences.enabledProviders.includes(provider) ? preferences.enabledProviders : [...preferences.enabledProviders, provider]
            : preferences.enabledProviders.filter(value => value !== provider) });
    }, [change, preferences]);
    const setDefaultProvider = React.useCallback((provider: ComputerProviderIdV1) => change(preferences ? {
        enabledProviders: preferences.enabledProviders, defaultProvider: provider,
    } : null), [change, preferences]);
    return { preferences, providers, mutation, setProviderEnabled, setDefaultProvider, installProvider, refresh };
}
