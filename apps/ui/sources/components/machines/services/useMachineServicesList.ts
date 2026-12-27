import * as React from 'react';
import type { PluginUiHostReadReferenceV1 } from '@happier-dev/protocol/plugins/ui/client';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retryServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { hasRetainedMachineServiceResource, useMachineServiceResource } from '@/components/machines/resources/useMachineServiceResource';
import type { MachineServicesListState } from './useMachineServices';
import { machineServicesListProjection, type MachineServiceNativeConflicts } from './machineServicesListProjection';

type ListReference = Extract<PluginUiHostReadReferenceV1, { hostRead: 'machines.services.list' }>;
type ListQuery = Readonly<ListReference['input'] & { active: boolean }>;

/** Visible list demand uses the one admitted list Resource; no second Action effect or timer. */
export function useMachineServicesList(input: ListQuery) {
    const { resolution, binding } = useServerCredentialAccountScopeBinding(input.serverId);
    const resolving = resolution.kind === 'resolving' || resolution.kind === 'bound' && binding === null;
    const list = useAdmittedMachineServicesList(input, binding, resolving);
    if (!input.active || resolution.kind === 'resolving' || resolution.kind === 'bound') return list;
    const code = resolution.kind;
    const retryable = code === 'unavailable';
    return { ...list, unavailable: null, error: { code, message: code, retryable },
        refresh: retryable ? async () => { retryServerCredentialAccountScope(input.serverId); } : list.refresh };
}

/** Allows a surface that already admitted its Account scope to consume the same list Resource. */
export function useAdmittedMachineServicesList(input: ListQuery | null, lifetime: ServerAccountScopeLifetime | null, resolving = false):
    MachineServicesListState & Readonly<{ firstInventoryCount: number | null; coverage: 'managed_services' | null;
        nativeConflicts: MachineServiceNativeConflicts | null; refresh(): Promise<void> }> {
    const { serverId, machineId, environmentId, composeService, preflight } = input ?? {};
    const active = input?.active ?? false;
    const unfilteredReference = React.useMemo<ListReference | null>(() => serverId === undefined || machineId === undefined ? null : ({
        hostRead: 'machines.services.list', input: { serverId, machineId },
    }), [serverId, machineId]);
    const reuseUnfiltered = Boolean(environmentId && !composeService && !preflight
        && hasRetainedMachineServiceResource(lifetime, unfilteredReference));
    const reference = React.useMemo<ListReference | null>(() => serverId === undefined || machineId === undefined ? null : (
        reuseUnfiltered ? unfilteredReference : {
            hostRead: 'machines.services.list', input: { serverId, machineId,
                ...(environmentId ? { environmentId } : {}),
                ...(composeService ? { composeService } : {}),
                ...(preflight ? { preflight } : {}) },
        }
    ), [serverId, machineId, environmentId, composeService, preflight, reuseUnfiltered, unfilteredReference]);
    const resource = useMachineServiceResource({ accountLifetime: lifetime, reference,
        resolving, active, follow: true, projection: machineServicesListProjection });
    const value = resource?.value;
    const rows = React.useMemo(() => {
        if (value?.kind !== 'snapshot') return null;
        return reuseUnfiltered && environmentId
            ? value.services.filter(row => row.environmentId === environmentId)
            : value.services;
    }, [value, reuseUnfiltered, environmentId]);
    const readAt = React.useMemo(() => value ? Date.now() : null, [value]);
    // The live watch needs additional access. A successful finite read still supplies current rows.
    const snapshotOnly = value?.kind === 'snapshot' && resource?.freshness === 'fresh'
        && resource.subscription !== 'live' && resource.error?.code === 'admission_unavailable';
    return {
        rows,
        firstInventoryCount: value?.firstInventoryCount ?? null,
        coverage: value?.kind === 'snapshot' ? value.coverage ?? null : null,
        nativeConflicts: value?.kind === 'snapshot' ? value.nativeConflicts ?? null : null,
        unavailable: value?.kind === 'unavailable' ? value.reason
            : active && !lifetime && !resolving ? 'admission_unavailable' : null,
        readAt,
        snapshotOnly,
        pending: active && (resolving || lifetime !== null && (!resource || resource.pending !== 'idle'
            || resource.value === undefined && resource.error === undefined)),
        error: !snapshotOnly && resource?.error ? { ...resource.error, code: resource.error.code ?? 'action_failed' } : null,
        refresh: resource?.refresh ?? (() => Promise.resolve()),
    };
}
