import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { usePluginHostApi, useSurfaceContext } from '@happier-dev/plugin-ui';

import { APP_MAP_ACTION_IDS, QA_PLUGIN_ID } from './appMapActionIds.js';
import { AppMapReadResultSchema, type AppMapReadResult } from './appMapReadContract.js';
import type { QaHostApi, QaProject } from './overview.js';

type Ready = Extract<AppMapReadResult, { state: 'ready' }>;
type Unavailable = Extract<AppMapReadResult, { state: 'unavailable' }> & Readonly<{ code?: string }>;
type Reply = Readonly<{ checkout: string; result: Ready | Unavailable }>;
/** A page's picture as base64. `null`: it was asked for and couldn't be opened. Missing: not read yet. */
type Pictures = Readonly<{ checkout: string; byName: ReadonlyMap<string, string | null> }>;
/** One read of the pages, and the pictures that were asked for since. */
type PageRead = Readonly<{ result: Ready; signal: AbortSignal; asked: Set<string> }>;

const action = { pluginId: QA_PLUGIN_ID, localId: APP_MAP_ACTION_IDS.read } as const;
const NO_PICTURES: Pictures['byName'] = new Map();

async function read(
    host: QaHostApi,
    workspaceId: string,
    target: Extract<NonNullable<QaProject['target']>, { kind: 'machine' }>,
    signal: AbortSignal,
    pictures?: string[],
): Promise<AppMapReadResult> {
    const reply = await host.executeAction(action, { workspaceId, machineId: target.machineId, ...(pictures ? { pictures } : {}) },
        { externalActionTarget: target, machineAvailability: 'current', signal });
    return AppMapReadResultSchema.parse(reply);
}

/** The pages of one Project's app. The screen supplies the names of the tiles currently in view. */
export function useAppMap(
    project: QaProject | undefined,
    visible: boolean,
    visiblePictures: readonly string[] = [],
    featureName?: string,
) {
    const host = usePluginHostApi();
    const account = useSurfaceContext().accountScope;
    const target = project?.target?.kind === 'machine' ? project.target : undefined;
    const machineId = target?.machineId;
    const directory = target?.project?.directory;
    const workspaceId = project?.workspaceId;
    const offline = project?.offline === true;
    const checkout = JSON.stringify([account?.serverId, account?.accountId, project?.key, workspaceId, machineId, directory]);
    const [reply, setReply] = useState<Reply>();
    const [retained, setRetained] = useState<Reply>();
    const [pictures, setPictures] = useState<Pictures>();
    const [reading, setReading] = useState(0);
    const pageRead = useRef<PageRead | undefined>(undefined);
    const external = useMemo(() => machineId && directory && workspaceId
        ? { kind: 'machine', machineId, project: { machineId, directory, workspaceRefId: workspaceId } } as const : undefined,
    [directory, machineId, workspaceId]);

    // Map and feature addresses share the mounted page. Read again when its selection changes.
    useEffect(() => {
        if (!visible || offline || !external || !workspaceId) return;
        const controller = new AbortController();
        void read(host, workspaceId, external, controller.signal).catch((error: unknown): Unavailable => ({
            state: 'unavailable', reason: 'unreadable',
            ...(isPluginError(error) ? { code: error.code } : {}),
        })).then(result => {
            if (controller.signal.aborted) return;
            const next = { checkout, result };
            if (result.state === 'ready') {
                pageRead.current = { result, signal: controller.signal, asked: new Set() };
                setRetained(next);
            }
            setReply(next);
        });
        return () => {
            controller.abort();
            pageRead.current = undefined;
        };
    }, [checkout, external, featureName, host, offline, reading, visible, workspaceId]);

    const current = reply?.checkout === checkout ? reply.result : undefined;
    const prior = retained?.checkout === checkout && retained.result.state === 'ready' ? retained.result : undefined;
    const latest = current?.state === 'ready' ? current : undefined;
    const ready = latest ?? prior;
    useEffect(() => {
        const since = pageRead.current;
        if (!external || !workspaceId || !since || since.result !== latest) return;
        const inView = new Set(visiblePictures);
        const names = latest.pages.filter(({ name, picture }) => picture && inView.has(name) && !since.asked.has(name)).map(({ name }) => name);
        if (names.length === 0) return;
        for (const name of names) since.asked.add(name);
        // A picture that went out of view on the way is still kept: only a new read of the pages ends this one.
        void read(host, workspaceId, external, since.signal, names).then(result => result.state === 'ready' ? result.pictures ?? [] : [],
            () => []).then(found => { // The text is still available while a picture cannot be opened.
            if (since.signal.aborted) return;
            const answered = new Map(found.map(picture => [picture.name, picture.pngBase64]));
            setPictures(before => ({ checkout, byName: new Map([...before?.checkout === checkout ? before.byName : [],
                ...names.map(name => [name, answered.get(name) ?? null] as const)]) }));
        });
    }, [checkout, external, host, latest, visiblePictures, workspaceId]);

    const unavailable: Unavailable | undefined = !external || offline
        ? { state: 'unavailable', reason: 'no_checkout' }
        : current?.state === 'unavailable' ? current : undefined;
    return {
        ready: useMemo(() => ready && { ...ready, unreadable: { count: ready.unreadable, files: ready.unreadableFiles } }, [ready]),
        unavailable,
        loading: visible && !current && !unavailable,
        pictures: pictures?.checkout === checkout ? pictures.byName : NO_PICTURES,
        /** Reads the pages again and keeps what is shown until the answer is here. */
        retry: useCallback(() => setReading(count => count + 1), []),
    };
}
