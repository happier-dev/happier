// @vitest-environment jsdom
import { act, useState } from 'react';
import { Text } from 'react-native';
import { expect, it, onTestFinished } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { UiHost } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import type { AppMapReadResult } from './appMapReadContract.js';
import type { QaProject } from './overview.js';
import { useAppMap } from './useAppMap.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function checkoutProject(key: string): QaProject {
    const machineId = `computer-${key}`;
    return {
        key, label: key, workspaceId: `checkout-${key}`, offline: false,
        target: { kind: 'machine', machineId, project: { machineId, directory: `/work/${key}`, workspaceRefId: `checkout-${key}` } },
    };
}

it('reads nothing on Tests and batches visible pictures independently for each Project', async () => {
    const ledger = checkoutProject('ledger');
    const shop = checkoutProject('shop');
    type Request = { action: unknown; input: unknown; machine: unknown };
    const requests: Request[] = [];
    const scope = { serverId: 'home', accountId: 'requester' };
    const executeAction = (async (action: unknown, input: { workspaceId: string; pictures?: string[] }, options?: Parameters<UiHost['executeAction']>[2]) => {
        requests.push({ action, input, machine: options?.externalActionTarget });
        const pages = ['filter', 'export', 'search'].map(name => ({
            name, title: `${input.workspaceId}: ${name}`, way: [], tests: [], picture: { file: `${name}.png` },
        }));
        return { state: 'ready', pages, unreadable: 0,
            ...(input.pictures ? { pictures: input.pictures.map(name => ({ name, pngBase64: 'iVBORw==' })) } : {}),
        } satisfies AppMapReadResult;
    }) as UiHost['executeAction'];
    const initial = { visible: false, offline: false };
    let update!: (next: typeof initial) => void;

    function MapProbe({ project, visible }: { project: QaProject; visible: boolean }) {
        const map = useAppMap(project, visible, ['filter', 'export', 'filter']);
        return <Text testID={project.key}>{JSON.stringify({
            first: map.ready?.pages[0]?.title,
            pictures: [...map.pictures.keys()],
            unavailable: map.unavailable?.reason,
        })}</Text>;
    }
    const surface = defineUiSurface(function Probe() {
        const [view, setView] = useState(initial);
        update = setView;
        return <>
            <MapProbe project={{ ...ledger, offline: view.offline }} visible={view.visible} />
            <MapProbe project={shop} visible={view.visible} />
        </>;
    });
    const mount = { current: undefined as Awaited<ReturnType<typeof createPluginUiTestkit>> | undefined };
    onTestFinished(async () => { await act(async () => { await mount.current?.dispose(); }); });
    await act(async () => {
        mount.current = await createPluginUiTestkit({
            identity: { instanceId: 'qa', mountNonce: 'app-map' },
            authorPlugin: { id: 'happier.qa', version: '0.1.0' },
            surface: context => surface({ ...context, hostApi: { ...context.hostApi, executeAction } }),
            surfaceContext: createSurfaceContextFixture({ accountScope: scope, locale: 'en-US', platform: 'web' }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        });
    });
    expect(requests).toEqual([]);

    const request = (project: QaProject, names?: string[]): Request => ({
        action: { pluginId: 'happier.qa', localId: 'app-map/read' },
        input: { workspaceId: project.workspaceId, machineId: project.target && 'machineId' in project.target ? project.target.machineId : undefined,
            ...(names ? { pictures: names } : {}) },
        machine: project.target,
    });
    const shown = (project: QaProject) => JSON.parse(document.querySelector(`[data-testid="${project.key}"]`)?.textContent ?? '{}');
    await act(async () => update({ visible: true, offline: false }));
    expect(requests).toEqual([request(ledger), request(shop), request(ledger, ['filter', 'export']), request(shop, ['filter', 'export'])]);
    expect(shown(ledger)).toEqual({ first: 'checkout-ledger: filter', pictures: ['filter', 'export'] });
    expect(shown(shop)).toMatchObject({ first: 'checkout-shop: filter' });

    await act(async () => update({ visible: true, offline: true }));
    expect(shown(ledger)).toEqual({ first: 'checkout-ledger: filter', pictures: ['filter', 'export'], unavailable: 'no_checkout' });
    expect(requests).toHaveLength(4);
    await act(async () => update({ visible: false, offline: false }));
    expect(requests).toHaveLength(4);
    await act(async () => update({ visible: true, offline: false }));
    expect(requests.slice(4)).toEqual([request(ledger), request(shop), request(ledger, ['filter', 'export']), request(shop, ['filter', 'export'])]);
});

it('keeps every picture that was read and asks a scroll only for new names', async () => {
    const names = Array.from({ length: 9 }, (_, index) => `tile-${index + 1}`);
    const asked: (string[] | undefined)[] = [];
    const executeAction = (async (_action: unknown, input: { pictures?: string[] }) => {
        asked.push(input.pictures);
        return { state: 'ready', unreadable: 0, pages: names.map(name => ({ name, title: name, way: [], tests: [], picture: { file: `${name}.png` } })),
            // The file of the second one is gone.
            ...(input.pictures ? { pictures: input.pictures.filter(name => name !== 'tile-2').map(name => ({ name, pngBase64: 'iVBORw==' })) } : {}),
        } satisfies AppMapReadResult;
    }) as UiHost['executeAction'];
    let scroll!: (next: readonly string[]) => void;
    let retry!: () => void;
    const project = checkoutProject('ledger');
    const renders: string[][] = [];
    const surface = defineUiSurface(function Probe() {
        const [inView, setInView] = useState<readonly string[]>(names.slice(0, 6));
        const map = useAppMap(project, true, inView);
        scroll = setInView;
        retry = map.retry;
        renders.push(names.filter(name => map.pictures.get(name)));
        return <Text testID="missing">{names.filter(name => map.pictures.get(name) === null).join()}</Text>;
    });
    const mount = { current: undefined as Awaited<ReturnType<typeof createPluginUiTestkit>> | undefined };
    onTestFinished(async () => { await act(async () => { await mount.current?.dispose(); }); });
    await act(async () => {
        mount.current = await createPluginUiTestkit({
            identity: { instanceId: 'qa', mountNonce: 'app-map-scroll' }, authorPlugin: { id: 'happier.qa', version: '0.1.0' },
            surface: context => surface({ ...context, hostApi: { ...context.hostApi, executeAction } }),
            surfaceContext: createSurfaceContextFixture({ accountScope: { serverId: 'home', accountId: 'requester' }, locale: 'en-US', platform: 'web' }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        });
    });
    const first = names.slice(0, 6).filter(name => name !== 'tile-2');
    expect(asked).toEqual([undefined, names.slice(0, 6)]);
    expect(renders.at(-1)).toEqual(first);
    const before = renders.length;
    await act(async () => scroll(names.slice(3, 9)));
    expect(asked.slice(2)).toEqual([names.slice(6, 9)]);
    for (const shown of renders.slice(before)) expect(shown).toEqual(expect.arrayContaining(first));
    expect(renders.at(-1)).toHaveLength(8);
    // Back at the top: nothing is read again, also not the one that couldn't be opened.
    await act(async () => scroll(names.slice(0, 6)));
    expect(asked).toHaveLength(3);
    expect(document.querySelector('[data-testid="missing"]')?.textContent).toBe('tile-2');
    await act(async () => retry());
    expect(asked.slice(3)).toEqual([undefined, names.slice(0, 6)]);
});

it('retains the Action refusal code in the mounted map hook', async () => {
    const project = checkoutProject('ledger');
    const executeAction: UiHost['executeAction'] = async () => {
        throw new PluginError({ code: 'plugin_action_unavailable', message: 'Plugin action is not available on the requested surface' });
    };
    const surface = defineUiSurface(function Probe() {
        const { unavailable } = useAppMap(project, true);
        return <Text testID="map-outcome">{JSON.stringify(unavailable)}</Text>;
    });
    const mount = { current: undefined as Awaited<ReturnType<typeof createPluginUiTestkit>> | undefined };
    onTestFinished(async () => { await act(async () => { await mount.current?.dispose(); }); });
    await act(async () => {
        mount.current = await createPluginUiTestkit({
            identity: { instanceId: 'qa', mountNonce: 'app-map-refusal' }, authorPlugin: { id: 'happier.qa', version: '0.1.0' },
            surface: context => surface({ ...context, hostApi: { ...context.hostApi, executeAction } }),
            surfaceContext: createSurfaceContextFixture({ accountScope: { serverId: 'home', accountId: 'requester' }, locale: 'en-US', platform: 'web' }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        });
    });
    expect(JSON.parse(document.querySelector('[data-testid="map-outcome"]')?.textContent ?? '{}')).toMatchObject({
        state: 'unavailable', code: 'plugin_action_unavailable',
    });
});
