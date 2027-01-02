import * as React from 'react';
import { deploymentInProgressStates } from '@happier-dev/protocol/deployments/deploymentStateV1';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { useDeploymentProject } from '../useDeploymentProject';
import { useDeploymentCollection } from '../useDeploymentReads';
import { useDeploymentPictureMachineId } from './useDeploymentPagePictures';
import { pageChangePictureId, usePageChangePictures, type PageChangePictureTarget } from './usePageChangePictures';
import { VersionPictureChoicesContext, type VersionPictureChoices } from './useDeploymentVersionPicture';
import { pictureBinding, type VersionPictureBinding } from './versionPictureBinding';

type PictureSource = Omit<PageChangePictureTarget, 'pageAddress'> & Readonly<{ pageAddress?: string }>;
const inProgress = deploymentInProgressStates();

/** The one capture queue of a screen. What it takes reaches only the tiles that show it, never the screen around them. */
export function DeploymentVersionPictures({ lifetime, projectSourceId, children }: Readonly<{ lifetime: ServerAccountScopeLifetime; projectSourceId: string; children: React.ReactNode }>) {
    const presented = useLayoutPresentationActive();
    const demand = React.useMemo(() => ({ mounted: true, visible: presented, focused: presented }), [presented]);
    const { controller } = useDeploymentProject(lifetime, projectSourceId, demand);
    const machine = useDeploymentPictureMachineId(lifetime.scope.serverId, projectSourceId);
    const [visible, setVisible] = React.useState<readonly PictureSource[]>([]);
    const rows = useDeploymentCollection(machine && visible.length > 0 ? controller : null, demand, { allPages: true }).snapshot.value;
    const addresses = React.useMemo(() => new Map(rows?.items.flatMap(row => {
        if (row.currentDeployment ? inProgress.includes(row.currentDeployment.state) : rows.coverage === 'partial') return [];
        return [[row.environment.id, row.liveAddress] as const];
    })), [rows]);
    const targets = React.useMemo(() => visible.flatMap(source => {
        if (!addresses.has(source.environmentId)) return [];
        const pageAddress = source.pageAddress ?? addresses.get(source.environmentId);
        return pageAddress ? [{ ...source, pageAddress }] : [];
    }), [addresses, visible]);
    const taken = usePageChangePictures(lifetime, machine, targets);
    const projection = React.useRef({ addresses, taken });
    const listeners = React.useRef(new Set<() => void>());
    React.useLayoutEffect(() => {
        projection.current = { addresses, taken };
        for (const listener of listeners.current) listener();
    }, [addresses, taken]);

    const reachable = machine !== null;
    // Only which Environments have an address counts for a tile's room, not every new read of them.
    const live = [...addresses].filter(([, address]) => address).map(([id]) => id).sort().join('\n');
    const addressed = React.useMemo(() => new Set(live.split('\n')), [live]);
    const choicesFor = React.useCallback<VersionPictureChoices>((record, choices) => {
        const { environmentId, key, revision, pageAddress, pageEditor } = record;
        if (!pageEditor && !choices.some(({ value }) => value.kind === 'page')) return choices;
        return choices.map(choice => {
            if (choice.value.kind === 'branch') return choice;
            const entries = choice.original ? null : pageEditor?.versions.find(({ id }) => id === choice.id)?.entries;
            if (entries === undefined) return choice;
            const source: PictureSource = { environmentId, key, revision, pageAddress, id: choice.id, entries };
            return { ...choice, [pictureBinding]: {
                expected: reachable && (pageAddress !== undefined || addressed.has(environmentId)),
                observe: () => {
                    // More than one tile can show the same version. Each tile retires only its own demand.
                    const observed = { ...source };
                    setVisible(previous => [...previous, observed]);
                    return () => setVisible(previous => previous.filter(candidate => candidate !== observed));
                },
                subscribe: (listener: () => void) => {
                    listeners.current.add(listener);
                    return () => { listeners.current.delete(listener); };
                },
                read: () => {
                    const { addresses, taken } = projection.current;
                    const address = pageAddress ?? addresses.get(environmentId);
                    return address ? taken?.get(pageChangePictureId({ ...source, pageAddress: address })) : undefined;
                },
            } satisfies VersionPictureBinding[typeof pictureBinding] };
        });
    }, [addressed, reachable]);
    return <VersionPictureChoicesContext.Provider value={choicesFor}>{children}</VersionPictureChoicesContext.Provider>;
}
