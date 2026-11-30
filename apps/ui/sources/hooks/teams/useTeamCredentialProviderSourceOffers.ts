import * as React from 'react';
import type {
    DaemonProviderConnectionViewV1,
    DaemonProviderConnectionsDescribeResponseV1,
} from '@happier-dev/protocol/rpc';

import { describeProviderConnections, providerErrorFromRpcFailure } from '@/providers/actions/client';
import type { ProviderSettingsMachineRowV1 } from '@/providers/hooks/targetMachine';
import {
    captureActiveServerAccountScopeLifetime,
    type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';

type ProviderConnectionsError = Extract<DaemonProviderConnectionsDescribeResponseV1, { status: 'error' }>['error'];

/**
 * One Provider Connection this Account may offer a Team, and the computer whose
 * daemon can actually serve it.
 *
 * Provider Connections are Account-scoped, but whether one is *offerable* is a
 * per-computer fact: the daemon only publishes the witness once the credential
 * slot resolves and the endpoint is reachable there. The machine is carried so
 * the model catalog of a chosen source is read from a computer that has it,
 * rather than from whichever computer Provider Settings happens to be pointed
 * at.
 */
export type TeamCredentialProviderSourceOfferV1 =
    NonNullable<DaemonProviderConnectionViewV1['teamCredentialSourceOffer']>
    & Readonly<{ machineId: string; serverId: string | null; machineDisplayName: string | null }>;

export type TeamCredentialProviderSourceOffersProjection = Readonly<{
    offers: readonly TeamCredentialProviderSourceOfferV1[];
    loading: boolean;
    machines: readonly ProviderSettingsMachineRowV1[];
    selectedMachine: ProviderSettingsMachineRowV1 | null;
    selectMachine: (machineId: string) => void;
    error: ProviderConnectionsError | null;
    refresh: () => Promise<readonly TeamCredentialProviderSourceOfferV1[] | null>;
}>;

const NO_OFFERS: readonly TeamCredentialProviderSourceOfferV1[] = Object.freeze([]);

type OffersState = Readonly<{
    scopeKey: string | null;
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    offers: readonly TeamCredentialProviderSourceOfferV1[];
    error: ProviderConnectionsError | null;
    loading: boolean;
}>;

function offerRouteKey(offer: TeamCredentialProviderSourceOfferV1): string {
    return JSON.stringify([
        offer.serverId,
        offer.machineId,
        offer.connectionId,
        offer.credentialSlotId,
        offer.connectionSecurityFingerprint,
    ]);
}

/** Reads offerability on the Machine selected in this Team credential editor. */
export function useTeamCredentialProviderSourceOffers(input: Readonly<{
    enabled: boolean;
    machines: readonly ProviderSettingsMachineRowV1[];
    preferredMachineId?: string | null;
}>): TeamCredentialProviderSourceOffersProjection {
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    const { enabled, machines } = input;
    const [selection, setSelection] = React.useState<{
        lifetime: ActiveServerAccountScopeLifetime | null;
        machineId: string;
    } | null>(null);
    const selectedMachineId = selection?.lifetime === accountLifetime ? selection?.machineId : null;
    const selectedMachine = machines.find(row => row.target.machineId === selectedMachineId)
        ?? machines.find(row => row.online && row.target.machineId === input.preferredMachineId)
        ?? machines.find(row => row.online)
        ?? null;
    const selectMachine = React.useCallback((machineId: string) => {
        setSelection({ lifetime: accountLifetime, machineId });
    }, [accountLifetime]);
    const scopeKey = JSON.stringify([enabled, selectedMachine?.target.serverIdentityId,
        selectedMachine?.serverId, selectedMachine?.target.machineId, selectedMachine?.online]);
    const [state, setState] = React.useState<OffersState>({
        scopeKey: null,
        accountLifetime: null,
        offers: NO_OFFERS,
        error: null,
        loading: false,
    });
    const generation = React.useRef(0);
    const pendingRead = React.useRef<AbortController | null>(null);
    const currentAccountLifetimeRef = React.useRef(accountLifetime);
    currentAccountLifetimeRef.current = accountLifetime;
    // A heartbeat can rebuild the row without changing its addressed Machine.
    const machineRef = React.useRef(selectedMachine);
    machineRef.current = selectedMachine;

    const stateMatchesScope = state.scopeKey === scopeKey && state.accountLifetime === accountLifetime;
    const active = enabled && selectedMachine?.online === true;

    React.useEffect(() => {
        const registration = accountLifetime?.onRetire(() => {
            if (currentAccountLifetimeRef.current !== accountLifetime) return;
            generation.current += 1;
            pendingRead.current?.abort();
            setState((current) => current.accountLifetime === accountLifetime
                ? { scopeKey: null, accountLifetime: null, offers: NO_OFFERS, error: null, loading: false }
                : current);
        });
        return () => registration?.dispose();
    }, [accountLifetime]);

    const refresh = React.useCallback(async () => {
        const requestGeneration = ++generation.current;
        pendingRead.current?.abort();
        const requestStillCurrent = (): boolean => (
            currentAccountLifetimeRef.current === accountLifetime
            && (accountLifetime?.isCurrent() ?? true)
            && requestGeneration === generation.current
        );
        if (!requestStillCurrent()) return null;
        const row = machineRef.current;
        if (!enabled || !row?.online) {
            setState({ scopeKey, accountLifetime, offers: NO_OFFERS, error: null, loading: false });
            return NO_OFFERS;
        }
        const controller = new AbortController();
        pendingRead.current = controller;
        setState((current) => current.scopeKey === scopeKey && current.accountLifetime === accountLifetime
            ? { ...current, loading: true }
            : { scopeKey, accountLifetime, offers: NO_OFFERS, error: null, loading: true });

        const machineId = row.target.machineId;
        const response = await describeProviderConnections({
            machineId,
            serverId: row.serverId,
            signal: controller.signal,
        }).catch((caught: unknown) => ({
            status: 'error' as const,
            error: providerErrorFromRpcFailure(caught, { machineId }),
        }));
        if (pendingRead.current === controller) pendingRead.current = null;
        if (!requestStillCurrent()) return null;

        if (response.status !== 'success') {
            setState(current => ({
                scopeKey,
                accountLifetime,
                offers: current.scopeKey === scopeKey && current.accountLifetime === accountLifetime
                    ? current.offers
                    : NO_OFFERS,
                error: response.error,
                loading: false,
            }));
            return null;
        }

        const offers = new Map<string, TeamCredentialProviderSourceOfferV1>();
        for (const connection of response.connections) {
            if (!connection.teamCredentialSourceOffer) continue;
            const offer = Object.freeze({
                ...connection.teamCredentialSourceOffer,
                machineId,
                serverId: row.serverId,
                machineDisplayName: row.displayName?.trim() || null,
            });
            const key = offerRouteKey(offer);
            if (!offers.has(key)) offers.set(key, offer);
        }
        const freshOffers = offers.size === 0 ? NO_OFFERS : Object.freeze([...offers.values()]);
        setState({ scopeKey, accountLifetime, offers: freshOffers, error: null, loading: false });
        return freshOffers;
    }, [accountLifetime, enabled, scopeKey]);

    React.useEffect(() => {
        void refresh();
        return () => {
            generation.current += 1;
            pendingRead.current?.abort();
            pendingRead.current = null;
        };
    }, [refresh]);

    return React.useMemo(() => Object.freeze({
        offers: stateMatchesScope ? state.offers : NO_OFFERS,
        // A scope that has not answered yet is loading, not empty: an empty
        // chooser would tell the creator they have nothing to offer.
        loading: active && (!stateMatchesScope || state.loading),
        error: stateMatchesScope ? state.error : null,
        refresh,
        machines,
        selectedMachine,
        selectMachine,
    }), [active, machines, refresh, selectedMachine, selectMachine, state.error, state.loading, state.offers, stateMatchesScope]);
}
