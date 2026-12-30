import * as React from 'react';
import type { BrowserPagePictureRequestV1, BrowserPagePictureResultV1 } from '@happier-dev/protocol/browser/control/v1';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { captureBrowserPagePictureViaMachineRpc } from '@/sync/domains/browser/control/machineRpc';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { selectMostRecentSourceCheckout } from '@/sync/domains/workspaces/workspaceRefs';
import { useServerScopedMachine, useWorkspaceRefsSelector } from '@/sync/store/hooks';

import { readDeploymentMachineOnline } from '../deploymentPresentation';

export type DeploymentPagePicture = Readonly<{ uri: string; title: string | null }>;
type CapturedPicture = Extract<BrowserPagePictureResultV1, { ok: true }>;
type Results = ReadonlyMap<string, CapturedPicture | null>;

type PictureScope = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    machineId: string;
    revisionKey: string | null;
}>;

type PictureRequest = Readonly<{
    scope: PictureScope;
    id: string;
    cancellation: AbortController;
}>;

export function deploymentPagePicture(picture: CapturedPicture | null | undefined): DeploymentPagePicture | null {
    return picture ? { uri: `data:image/png;base64,${picture.pngBase64}`, title: picture.title } : null;
}

/** The connected computer with this Project's latest folder takes the pictures; without one there are none. */
export function useDeploymentPictureMachineId(serverId: string, projectSourceId: string): string | null {
    const machineId = useWorkspaceRefsSelector((refs) => selectMostRecentSourceCheckout(refs, projectSourceId, serverId, 'machine')?.machineId ?? null);
    return useServerScopedMachine(serverId, machineId, readDeploymentMachineOnline) === true ? machineId : null;
}

/** One finite capture at a time until the Machine reports completion, including after cancellation. */
export function useDeploymentPagePictureQueue(
    lifetime: ServerAccountScopeLifetime | null,
    machineId: string | null,
    revisionKey: string | null,
    visibleIds: readonly string[],
    request: (id: string, results: Results | undefined) => BrowserPagePictureRequestV1 | null,
): Results | undefined {
    const presented = useLayoutPresentationActive();
    const scope = React.useMemo(() => lifetime && machineId ? { lifetime, machineId, revisionKey } : null,
        [lifetime, machineId, revisionKey]);
    const active = React.useRef<PictureRequest | null>(null);
    const mounted = React.useRef(false);
    const [cache, setCache] = React.useState<{ scope: PictureScope; results: Results } | null>(null);
    const results = cache?.scope === scope ? cache?.results : undefined;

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
            if (active.current?.scope.lifetime === lifetime) active.current.cancellation.abort();
            setCache(previous => previous?.scope.lifetime === lifetime ? null : previous);
        });
        return () => subscription.dispose();
    }, [lifetime]);

    React.useEffect(() => {
        const current = active.current;
        if (current) {
            if (!presented || current.scope !== scope || !visibleIds.includes(current.id)) current.cancellation.abort();
            return;
        }
        if (!presented || !scope?.lifetime.isCurrent()) return;
        const id = visibleIds.find(candidate => !results?.has(candidate));
        if (id === undefined) return;

        const cancellation = new AbortController();
        const { signal } = cancellation;
        const input = request(id, results);
        const capture = { id, scope, cancellation };
        active.current = capture;
        const picture = input ? captureBrowserPagePictureViaMachineRpc({
            ...scope.lifetime.scope, machineId: scope.machineId, ...input, signal,
        }) : Promise.resolve(null);
        void picture.then(result => {
            active.current = null;
            if (!mounted.current) return;
            setCache(previous => {
                if (signal.aborted || !scope.lifetime.isCurrent()) return previous ? { ...previous } : { scope, results: new Map() };
                const next = new Map(previous?.scope === scope ? previous.results : undefined);
                next.set(id, result?.ok ? result : null);
                return { scope, results: next };
            });
        });
    }, [cache, presented, request, results, scope, visibleIds]);

    return presented ? results : undefined;
}

const captureAddress = (url: string) => ({ url });

/** An address without a picture answers null, one still on its way is missing. */
export function useDeploymentPagePictures(
    lifetime: ServerAccountScopeLifetime | null,
    machineId: string | null,
    visibleAddresses: readonly string[],
): ReadonlyMap<string, DeploymentPagePicture | null> {
    const results = useDeploymentPagePictureQueue(lifetime, machineId, null, visibleAddresses, captureAddress);
    return React.useMemo(() => {
        const visible = new Map<string, DeploymentPagePicture | null>();
        for (const address of visibleAddresses) {
            if (results?.has(address)) visible.set(address, deploymentPagePicture(results.get(address)));
        }
        return visible;
    }, [results, visibleAddresses]);
}
