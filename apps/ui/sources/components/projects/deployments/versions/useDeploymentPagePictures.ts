import * as React from 'react';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { captureBrowserPagePictureViaMachineRpc } from '@/sync/domains/browser/control/machineRpc';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { selectMostRecentSourceCheckout } from '@/sync/domains/workspaces/workspaceRefs';
import { useServerScopedMachine, useWorkspaceRefsSelector } from '@/sync/store/hooks';

import { readDeploymentMachineOnline } from '../deploymentPresentation';

export type DeploymentPagePicture = Readonly<{ uri: string; title: string | null }>;

type PictureCache = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    results: ReadonlyMap<string, DeploymentPagePicture | null>;
}>;

type PictureRequest = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    machineId: string;
    address: string;
    cancellation: AbortController;
}>;

/** The connected computer with this Project's latest folder takes the pictures; without one there are none. */
export function useDeploymentPictureMachineId(serverId: string, projectSourceId: string): string | null {
    const machineId = useWorkspaceRefsSelector((refs) => selectMostRecentSourceCheckout(refs, projectSourceId, serverId, 'machine')?.machineId ?? null);
    return useServerScopedMachine(serverId, machineId, readDeploymentMachineOnline) === true ? machineId : null;
}

/** The page supplies its connected Machine and the addresses currently on screen. An address without a picture answers null, one still on its way is missing. */
export function useDeploymentPagePictures(
    lifetime: ServerAccountScopeLifetime | null,
    machineId: string | null,
    visibleAddresses: readonly string[],
): ReadonlyMap<string, DeploymentPagePicture | null> {
    const presented = useLayoutPresentationActive();
    const active = React.useRef<PictureRequest | null>(null);
    const mounted = React.useRef(false);
    const [cache, setCache] = React.useState<PictureCache | null>(null);
    const results = cache?.lifetime === lifetime ? cache?.results : undefined;

    React.useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            active.current?.cancellation.abort();
        };
    }, []);

    React.useEffect(() => {
        if (!lifetime) return;
        const subscription = lifetime.onRetire(() => {
            if (active.current?.lifetime === lifetime) active.current.cancellation.abort();
            setCache(previous => previous?.lifetime === lifetime ? null : previous);
        });
        return () => subscription.dispose();
    }, [lifetime]);

    React.useEffect(() => {
        const current = active.current;
        if (current) {
            if (!presented || current.lifetime !== lifetime || current.machineId !== machineId || !visibleAddresses.includes(current.address)) {
                current.cancellation.abort();
            }
            return;
        }
        if (!presented || !machineId || !lifetime?.isCurrent()) return;
        const address = visibleAddresses.find(url => !results?.has(url));
        if (address === undefined) return;

        const cancellation = new AbortController();
        const { signal } = cancellation;
        active.current = { lifetime, machineId, address, cancellation };
        void captureBrowserPagePictureViaMachineRpc({ ...lifetime.scope, machineId, url: address, signal }).then(result => {
            active.current = null;
            if (!mounted.current) return;
            setCache(previous => {
                if (signal.aborted || !lifetime.isCurrent()) return previous ? { ...previous } : { lifetime, results: new Map() };
                const next = new Map(previous?.lifetime === lifetime ? previous.results : undefined);
                next.set(address, result.ok ? { uri: `data:image/png;base64,${result.pngBase64}`, title: result.title } : null);
                return { lifetime, results: next };
            });
        });
    }, [cache, results, lifetime, machineId, presented, visibleAddresses]);

    return React.useMemo(() => {
        const visible = new Map<string, DeploymentPagePicture | null>();
        if (presented && machineId && results) {
            for (const address of visibleAddresses) {
                const picture = results.get(address);
                if (picture !== undefined) visible.set(address, picture);
            }
        }
        return visible;
    }, [machineId, presented, results, visibleAddresses]);
}
