/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Install the Socket transport boundary before the area imports Sync.
await vi.hoisted(async () => {
    const { installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    installDisconnectedServerSocketBoundary();
});
import type { PluginUiWidgetAreaResultV1 } from '@happier-dev/protocol/plugins/ui';
import { applyWidgetAreaLayoutIntentV1, flattenWidgetLayoutWidgetsV1, WidgetAreaLayoutV1Schema, type WidgetAreaLayoutV1 } from '@happier-dev/protocol/widgets';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createMountedCurrentUiContextWrapper } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import type { HomeHubLayout } from '@/components/hub/layout/useHomeHubLayout';
import type { HomeHubSection } from '@/components/hub/layout/homeHubLayout';
import { HubSectionMenu } from '@/components/hub/layout/HubSectionMenu';
import { WidgetRemovalFocusProvider } from '../widgetRemovalFocus';
import { readWidgetDescriptor, type WidgetCandidate } from '../widgetCatalog';
import type { WidgetAreaPort } from './useWidgetAreaLayout';
import { WidgetArea } from './WidgetArea';
import { Modal } from '@/modal';

vi.mock('react-native', async () => {
    const actual = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return { ...actual, Platform: { ...actual.Platform, OS: 'web' } };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('@/utils/web/reactDomCjs', async () => {
    const dom = await import('react-dom');
    return { requireReactDOM: () => dom };
});
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
await import('@/sync/syncEngine');

let home: Awaited<ReturnType<typeof serveActionHomes>> | undefined;
let serverId = '';
let root: ReturnType<typeof createRoot>;
let container: HTMLElement;
beforeEach(async () => {
    home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://removal-focus.test', accountId: 'viewer' }], route: request =>
        request.path === '/v1/kv/bulk' ? Response.json({ values: [] }) : undefined });
    const server = home.homes.a!;
    serverId = server.id;
    publishAppliedActiveServerSnapshot({ serverId, serverUrl: server.serverUrl, generation: 0 });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 200, 40));
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
});
afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    retireActiveServerAccountScopeLifetime();
    await home?.dispose();
    home = undefined;
});

const candidate = readWidgetDescriptor(null, { kind: 'builtin', id: 'usage_period_summary' })!;
const instance = (id: string) => ({ v: 1 as const, id, definition: candidate.definition!, bindings: {}, displayName: id });
const focused = () => document.activeElement?.getAttribute('data-testid');
const byId = (testID: string) => document.querySelector<HTMLElement>(`[data-testid="${testID}"]`);

/** Opens a card's menu from its button and chooses its last entry, as a person without a mouse does. */
async function chooseRemove(trigger: string, entry: string) {
    await vi.waitFor(async () => { await act(async () => {}); expect(byId(trigger)).not.toBeNull(); }, { timeout: 10_000 });
    await act(async () => { byId(trigger)!.focus(); byId(trigger)!.click(); });
    await vi.waitFor(async () => { await act(async () => {}); expect(byId(entry)).not.toBeNull(); }, { timeout: 10_000 });
    await act(async () => byId(entry)!.click());
}

it('moves focus from a removed card to the next one, then the previous one, then Add', async () => {
    const surface = { serverId, accountId: 'viewer', owner: { kind: 'corePage' as const, pageId: 'usage', area: 'main' } };
    let layout: WidgetAreaLayoutV1 = WidgetAreaLayoutV1Schema.parse({ v: 1, surface, items: [
        { kind: 'widget', instance: instance('first') },
        { kind: 'group', id: 'pair', title: 'Pair', width: 'full', children: [{ kind: 'widget', instance: instance('second') }, { kind: 'widget', instance: instance('third') }] },
    ] });
    // The host's bound area: the Protocol's own reducer over one saved layout.
    const port: WidgetAreaPort = { surface, execute: async (operation): Promise<PluginUiWidgetAreaResultV1> => {
        if (operation.actionId === 'widgets.item.remove') layout = applyWidgetAreaLayoutIntentV1(layout, { kind: 'remove', instanceId: operation.instanceId });
        return { ok: true, result: { surface, items: layout.items, instances: flattenWidgetLayoutWidgetsV1(layout.items).map(({ kind: _kind, ...placement }) => placement), canEdit: true } };
    } };
    const context = {};
    const Wrapper = await createMountedCurrentUiContextWrapper();
    await act(async () => root.render(<Wrapper><CorePluginUiPresentationScope>
        <WidgetArea port={port} context={context} geometry="grid" title="Widgets" surfaceName="Usage" testID="area" />
    </CorePluginUiPresentationScope></Wrapper>));

    await chooseRemove('area.widget.second.menuTrigger', 'remove');
    await vi.waitFor(async () => { await act(async () => {}); expect(focused()).toBe('area.widget.third.menuTrigger'); });
    await chooseRemove('area.widget.third.menuTrigger', 'remove');
    await vi.waitFor(async () => { await act(async () => {}); expect(focused()).toBe('area.widget.first.menuTrigger'); });
    await chooseRemove('area.widget.first.menuTrigger', 'remove');
    await vi.waitFor(async () => { await act(async () => {}); expect(focused()).toBe('area.add'); });
});

it('preserves the Host explanation when it refuses a rename and a removal', async () => {
    const surface = { serverId, accountId: 'viewer', owner: { kind: 'corePage' as const, pageId: 'usage', area: 'main' } };
    const placement = instance('first');
    const renameReason = 'The owner is editing this name. Ask them to finish first.';
    const removeReason = 'This card must remain while the report is open.';
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    const execute = vi.fn<WidgetAreaPort['execute']>(async operation => {
        if (operation.actionId === 'widgets.item.rename') return { ok: false, errorCode: 'host_refused', error: renameReason };
        if (operation.actionId === 'widgets.item.remove') return { ok: false, errorCode: 'host_refused', error: removeReason };
        return { ok: true, result: { surface, items: [{ kind: 'widget', instance: placement }], instances: [{ instance: placement }], canEdit: true } };
    });
    const port: WidgetAreaPort = { surface, execute };
    const Wrapper = await createMountedCurrentUiContextWrapper();
    await act(async () => root.render(<Wrapper><CorePluginUiPresentationScope>
        <WidgetArea port={port} context={{}} geometry="grid" title="Widgets" surfaceName="Usage" testID="area" />
    </CorePluginUiPresentationScope></Wrapper>));

    const trigger = 'area.widget.first.menuTrigger';
    await chooseRemove(trigger, 'rename');
    const field = byId('area.widget.first-title-input') as HTMLInputElement;
    expect(field).not.toBeNull();
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Renamed');
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
        field.focus();
        byId(trigger)!.focus();
    });
    await vi.waitFor(() => expect(execute.mock.calls.map(([operation]) => operation)).toContainEqual(
        expect.objectContaining({ actionId: 'widgets.item.rename', instanceId: 'first', displayName: 'Renamed' }),
    ));
    await vi.waitFor(() => expect(alert).toHaveBeenCalled());
    expect.soft(alert.mock.calls.at(-1)?.[1]).toBe(renameReason);

    await chooseRemove(trigger, 'remove');
    expect(execute.mock.calls.some(([operation]) => operation.actionId === 'widgets.item.remove')).toBe(true);
    await vi.waitFor(() => expect(byId(trigger)).not.toBeNull());
    expect.soft(container.textContent).toContain(removeReason);
    expect(byId(trigger)).not.toBeNull();
});

it('follows the same rule from a Home card, and leaves focus with a person who has moved on', async () => {
    const section = (id: string) => ({ kind: 'widget' as const, id, hidden: false, hideable: true, instance: instance(id), widget: candidate }) as unknown as HomeHubSection<WidgetCandidate>;
    const other = document.body.appendChild(document.createElement('button'));
    let saved: () => void = () => {};
    function Home() {
        const [ids, setIds] = React.useState(['one', 'two', 'three']);
        const layout = { sections: ids.map(section), remove: (id: string) => new Promise<void>(resolve => {
            saved = () => { setIds(current => current.filter(entry => entry !== id)); resolve(); };
        }) } as unknown as HomeHubLayout;
        return <WidgetRemovalFocusProvider order={ids} fallbackRef={null}>
            {ids.map((id, index) => <HubSectionMenu key={id} section={layout.sections[index]!} index={index} layout={layout} onCustomize={() => {}} />)}
        </WidgetRemovalFocusProvider>;
    }
    const Wrapper = await createMountedCurrentUiContextWrapper();
    await act(async () => root.render(<Wrapper><CorePluginUiPresentationScope><Home /></CorePluginUiPresentationScope></Wrapper>));
    try {
        await chooseRemove('home-hub.one.menuTrigger', 'hide');
        await act(async () => saved());
        expect(focused()).toBe('home-hub.two.menuTrigger');
        await chooseRemove('home-hub.two.menuTrigger', 'hide');
        await act(async () => other.focus());
        await act(async () => saved());
        expect(document.activeElement).toBe(other);
    } finally { other.remove(); }
});
