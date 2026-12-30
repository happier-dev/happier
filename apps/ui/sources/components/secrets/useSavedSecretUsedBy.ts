import * as React from 'react';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useShallow } from 'zustand/react/shallow';
import type { AccountSettingsSavedSecretReference } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { retainMachinePresets } from '@/sync/engine/machines/machinePresetsResource';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { observeSavedSecretUsedByAccountSources, observeSavedSecretUsedBySources, projectSavedSecretUsedBy, readSavedSecretUsedBySources,
    subscribeSavedSecretUsedBySources } from '@/sync/store/settings/savedSecretUsedBy';

/** One selected secret, from held metadata. Null = unknown coverage; [] = known unused. */
export function useSavedSecretUsedBy(scope: ServerAccountScope | null, ref: string | null): readonly AccountSettingsSavedSecretReference[] | null {
    const presented = useLayoutPresentationActive();
    const serverId = scope?.serverId;
    const accountId = scope?.accountId;
    const captured = React.useMemo(() => serverId && accountId ? { serverId, accountId } : null, [serverId, accountId]);
    const readShallow = useShallow(() => readSavedSecretUsedBySources(captured, ref));
    const active = presented && Boolean(ref && captured);
    const read = React.useCallback(() => active ? readShallow(undefined) : null, [active, readShallow]);
    const subscribe = React.useCallback((listener: () => void) => subscribeSavedSecretUsedBySources(listener, captured, ref), [captured, ref]);
    const source = React.useSyncExternalStore(active ? subscribe : noSubscription, read, read);
    // The census scans referrer slots, once per selected secret or actual source change, never per render.
    const current = React.useMemo(() => source ? projectSavedSecretUsedBy(captured, ref, source) : null, [captured, ref, source]);
    // A catalog revalidating drops coverage for a moment; the same secret keeps its last settled census.
    const key = `${serverId}\n${accountId}\n${ref}\n${source?.hideConnectedAccountIdentities === true}`;
    const settled = React.useRef<Readonly<{ key: string; value: readonly AccountSettingsSavedSecretReference[] }> | null>(null);
    if (current?.status === 'ready') settled.current = { key, value: current.references };
    else if (current?.status === 'unavailable') settled.current = null;
    const references = current?.references ?? (settled.current?.key === key ? settled.current.value : null);
    const [opened, setOpened] = React.useState<Readonly<{ key: string; source: typeof references; references: typeof references }> | null>(null);
    React.useEffect(() => {
        if (!active || !captured || !ref || !references?.some(row => row.owner === 'deploymentEnvironment')) {
            setOpened(null);
            return;
        }
        const operation = new AbortController();
        void import('@/sync/ops/actions/frontDoorRuntimeActionExecutor').then(async ({ createFrontDoorUiActionExecutor }) => {
            const execute = createFrontDoorUiActionExecutor(undefined, { serverId: captured.serverId, expectedAccountId: captured.accountId });
            const result = await execute('secrets.usedBy', { ref }, { signal: operation.signal });
            if (operation.signal.aborted) return;
            const parsed = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.usedBy'].safeParse(result);
            if (parsed.success && parsed.data.references) setOpened({ key, source: references, references: parsed.data.references });
        }).catch(() => { /* Keep the settled coarse presentation when private content cannot be opened. */ });
        return () => operation.abort();
    }, [active, captured, key, ref, references]);
    return active && opened?.key === key && opened.source === references ? opened.references : references;
}
const noSubscription = () => () => {};

/** Asks each catalog's owner for the census inputs while the secret's page is open. */
export function useSavedSecretUsedBySourcesDemand(scope: ServerAccountScope | null): void {
    const presented = useLayoutPresentationActive();
    const serverId = scope?.serverId;
    const accountId = scope?.accountId;
    React.useEffect(() => presented && serverId && accountId ? observeSavedSecretUsedBySources({ serverId, accountId }) : undefined, [presented, serverId, accountId]);
    // These sources are held by the Home's credential, which settles independently of the page.
    const { binding } = useServerCredentialAccountScopeBinding(presented ? serverId : null);
    React.useEffect(() => {
        if (!binding || binding.scope.accountId !== accountId) return;
        const homeId = serverId ? getServerProfileById(serverId)?.serverIdentityId : undefined;
        const stopAccountSources = observeSavedSecretUsedByAccountSources(binding);
        const stopPresets = homeId ? retainMachinePresets(binding, homeId) : undefined;
        return () => { stopAccountSources(); stopPresets?.(); };
    }, [accountId, binding, serverId]);
}
