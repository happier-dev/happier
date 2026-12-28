// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import { PluginDragSourceContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/entityDragDrop';
import { invokeTestInstanceHandler, renderScreen, type RenderScreenResult } from '@/dev/testkit';
import { HappierRowOperationContext } from '@happier-dev/plugin-ui/presentation';
import type { PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { Modal, ModalProvider } from '@/modal';
import { SelectionList } from '@/components/ui/selectionList';
import type { TestGestureChain } from '@/dev/testkit/mocks/gestureHandler';
import { createEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropRuntime';
import { TreeDropOutline } from '@/components/ui/treeDragDrop/ui/TreeDropOutline';
import { EntityDragCarriedPreview } from '@/components/ui/treeDragDrop/ui/EntityDragCarriedPreview';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { createPluginEntityDragDropBinding } from './pluginEntityDragDropBinding';
import { PluginEntityDragSourceView, PluginEntityDropTargetView } from './PluginEntityDragDropView';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-gesture-handler', async () => (await import('@/dev/testkit/mocks/gestureHandler')).createGestureHandlerMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
vi.mock('@/utils/web/reactDomCjs', () => ({ requireReactDOM: () => ({ createPortal: (children: React.ReactNode) => children }) }));

const screens: RenderScreenResult[] = [];
afterEach(async () => { for (const screen of screens.splice(0)) await screen.unmount(); });

function fixture() {
    const runtime = createEntityDragDropRuntime();
    const writes: PluginUiJsonValueV1[] = [];
    let admissions = 0;
    let current = true;
    const source = { descriptor: PluginDragSourceContributionV1Schema.parse({ id: 'pr', title: 'Pull request', client: { artifactId: 'ui', exportName: 'activate' }, platforms: ['web'],
        referenceSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false } }),
        describe: () => ({ title: 'Review PR' }), isCurrent: () => current };
    const target = { descriptor: { id: 'detail', title: 'Detail', client: { artifactId: 'ui', exportName: 'activate' }, platforms: ['web' as const],
        acceptedKinds: ['plugin:acme.review/pr' as const], actions: [{ kind: 'plugin' as const, action: 'open' }] },
        resolve: ({ targetInput }: { targetInput: PluginUiJsonValueV1 }) => {
            admissions++;
            return { status: 'allowed' as const, effect: { actionId: 'plugin:acme.review/open', input: targetInput ?? {},
                preview: { verb: 'Open', target: typeof targetInput === 'string' ? targetInput : 'Detail' } } };
        },
        isCurrent: () => current };
    const binding = createPluginEntityDragDropBinding({ runtime, pluginId: 'acme.review', mountKey: 'view', scope: { serverId: 'home', accountId: 'account' },
        isCurrent: () => current, readSource: () => source, readTarget: () => target,
        executeAction: async (_action, input) => { writes.push(input); return { status: 'applied' }; } });
    return { runtime, binding, writes: () => writes.length, writtenDestinations: writes, admissions: () => admissions, retire: () => { current = false; } };
}

function event(type: string) {
    const result = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(result, { clientX: { value: 25 }, clientY: { value: 25 } });
    return result;
}

describe('mounted plugin entity presentation', () => {
    it('refreshes native target geometry as one owner pass per pointer frame, independent of target count', async () => {
        Reflect.set(Platform, 'OS', 'ios');
        const f = fixture();
        let targetX = 0;
        const source = f.binding.mountSource({ mountId: 'source', sourceId: 'pr', reference: { id: '42' } })!;
        const screen = await renderScreen(<><EntityDragCarriedPreview runtime={f.runtime} />{Array.from({ length: 50 }, (_, index) =>
            <PluginEntityDropTargetView key={index} binding={f.binding} targetId="detail" testID={`target-${index}`}><span>Detail</span></PluginEntityDropTargetView>)}</>,
        { createNodeMock: node => typeof node.props?.testID === 'string' && node.props.testID.startsWith('target-') ? {
            measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(targetX, 0, 100, 100),
        } : null });
        screens.push(screen);
        try {
            await act(async () => { await f.binding.refreshMeasurements(); });
            const carry = source.begin('pointer')!;
            const before = f.admissions();
            await act(async () => { carry.move({ x: 25, y: 25 }); });
            // One synchronous hit test and one completed measurement batch, rather than
            // a whole-realm hit test for each of the 50 native measure completions.
            expect(f.admissions() - before).toBeLessThanOrEqual(2);
            expect(f.runtime.getSnapshot().admission?.status).toBe('allowed');
            // A scroll/ancestor move need not send this leaf another onLayout.
            // The shared measurement pass must admit its new current location.
            targetX = 200;
            await act(async () => { carry.move({ x: 225, y: 25 }); });
            expect(f.runtime.getSnapshot().admission?.status).toBe('allowed');
            expect(f.writes()).toBe(0);
        } finally { f.runtime.cancel(); f.binding.dispose(); }
    });
    it('refreshes an open chooser when a mounted destination disappears or returns', async () => {
        Reflect.set(Platform, 'OS', 'ios');
        const f = fixture();
        const tree = (targetMounted: boolean) => <>
            <PluginEntityDragSourceView binding={f.binding} sourceId="pr" reference={{ id: '42' }} organizing testID="source"><span>PR</span></PluginEntityDragSourceView>
            {targetMounted ? <PluginEntityDropTargetView binding={f.binding} targetId="detail" testID="target"><span>Detail</span></PluginEntityDropTargetView> : null}
        </>;
        const screen = await renderScreen(tree(true));
        screens.push(screen);
        await act(async () => { screen.findByType(DropdownMenu).props.onOpenChange(true); });
        expect(screen.findByType(DropdownMenu).props.items.filter((item: { disabled?: boolean }) => !item.disabled)).toHaveLength(1);
        await screen.update(tree(false));
        expect(screen.findByType(DropdownMenu).props.items).toEqual([expect.objectContaining({ disabled: true })]);
        expect(f.writes()).toBe(0);
        await screen.update(tree(true));
        expect(screen.findByType(DropdownMenu).props.items.filter((item: { disabled?: boolean }) => !item.disabled)).toHaveLength(1);
        await act(async () => { screen.findByType(DropdownMenu).props.onSelect('0'); });
        expect(f.writes()).toBe(1);
        await act(async () => { f.binding.dispose(); });
    });
    it('applies the second destination from a native row Move menu and can cancel the next move', async () => {
        Reflect.set(Platform, 'OS', 'ios');
        const f = fixture();
        let selectMove: (() => void) | undefined;
        function Row() {
            selectMove = React.useContext(HappierRowOperationContext)?.onSelect;
            return <span>PR</span>;
        }
        const screen = await renderScreen(<ModalProvider active>
            <PluginEntityDragSourceView binding={f.binding} sourceId="pr" reference={{ id: '42' }}><Row /></PluginEntityDragSourceView>
            <PluginEntityDropTargetView binding={f.binding} targetId="detail" input="Detail A"><span>Detail A</span></PluginEntityDropTargetView>
            <PluginEntityDropTargetView binding={f.binding} targetId="detail" input="Detail B"><span>Detail B</span></PluginEntityDropTargetView>
        </ModalProvider>);
        screens.push(screen);
        const first = 'session-list-move-sheet:root:option:0';
        const second = 'session-list-move-sheet:root:option:1';
        const open = async () => {
            await act(async () => { selectMove!(); });
            await vi.waitFor(() => expect(screen.findByTestId(second)).not.toBeNull());
        };
        try {
            await open();
            expect(screen.findByTestId(first)).not.toBeNull();
            expect(f.writes()).toBe(0);
            await act(async () => { invokeTestInstanceHandler(screen.findByTestId(second), 'onPress'); });
            expect(f.writtenDestinations).toEqual(['Detail B']);
            expect(screen.findByTestId(second)).toBeNull();

            await open();
            await act(async () => { screen.findByType(SelectionList).props.onRequestClose(); });
            expect(screen.findByTestId(second)).toBeNull();
            expect(f.writtenDestinations).toEqual(['Detail B']);
        } finally {
            await act(async () => { Modal.hideAll(); f.binding.dispose(); });
        }
    });
    it.each(['ios', 'android'])('offers %s carry only in Organize mode and cancels unsuccessful input', async platform => {
        Reflect.set(Platform, 'OS', platform);
        const f = fixture();
        const tree = (organizing: boolean) => <>
            <PluginEntityDragSourceView binding={f.binding} sourceId="pr" reference={{ id: '42' }} organizing={organizing} testID="source"><span>PR</span></PluginEntityDragSourceView>
            <PluginEntityDropTargetView binding={f.binding} targetId="detail" testID="target"><span>Detail</span></PluginEntityDropTargetView>
        </>;
        const screen = await renderScreen(tree(false), { createNodeMock: node => {
            const testID = node.props && typeof node.props === 'object' && 'testID' in node.props ? node.props.testID : null;
            return testID === 'target' ? {
                measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(0, 0, 100, 100),
            } : null;
        } });
        screens.push(screen);
        expect(screen.findAllByType('GestureDetector')).toHaveLength(0);
        await screen.update(tree(true));
        const pan = screen.findAllByType('GestureDetector')[0]!.props.gesture as TestGestureChain;
        await act(async () => {
            pan.__handlers.onStart!({ absoluteX: 25, absoluteY: 25 });
            pan.__handlers.onEnd!({ absoluteX: 25, absoluteY: 25 }, false);
            pan.__handlers.onFinalize!();
        });
        expect(f.runtime.getSnapshot().phase).toBe('idle');
        expect(f.writes()).toBe(0);
        await act(async () => { pan.__handlers.onStart!({ absoluteX: 25, absoluteY: 25 }); });
        await screen.update(tree(false));
        expect(f.runtime.getSnapshot().phase).toBe('idle');
        await act(async () => { pan.__handlers.onEnd!({ absoluteX: 25, absoluteY: 25 }, true); await Promise.resolve(); });
        expect(f.writes()).toBe(0);
        await screen.update(tree(true));
        const next = screen.findAllByType('GestureDetector')[0]!.props.gesture as TestGestureChain;
        await act(async () => {
            next.__handlers.onStart!({ absoluteX: 25, absoluteY: 25 });
            next.__handlers.onEnd!({ absoluteX: 25, absoluteY: 25 }, true);
            next.__handlers.onFinalize!();
            await Promise.resolve(); await Promise.resolve();
        });
        expect(f.writes()).toBe(1);
        expect(screen.findAllByType(TreeDropOutline)).toHaveLength(0);
        await act(async () => { f.binding.dispose(); });
    });
    it('carries a primary Collection row but leaves secondary controls alone and retires without a write', async () => {
        Reflect.set(Platform, 'OS', 'web');
        const f = fixture();
        const row = document.createElement('div');
        const primary = document.createElement('button');
        const overflow = document.createElement('button');
        primary.textContent = 'Review'; overflow.textContent = 'More';
        row.append(primary, overflow);
        const destination = document.createElement('div');
        destination.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100, toJSON() {} });
        const screen = await renderScreen(<>
            <PluginEntityDragSourceView binding={f.binding} sourceId="pr" reference={{ id: '42' }} testID="source"><span>PR</span></PluginEntityDragSourceView>
            <PluginEntityDropTargetView binding={f.binding} targetId="detail" testID="target"><span>Detail</span></PluginEntityDropTargetView>
        </>, { createNodeMock: node => {
            const testID = node.props && typeof node.props === 'object' && 'testID' in node.props ? node.props.testID : null;
            return testID === 'source' ? row : testID === 'target' ? destination : null;
        } });
        screens.push(screen);
        await act(async () => { overflow.dispatchEvent(event('dragstart')); });
        expect(f.runtime.getSnapshot().phase).toBe('idle');
        await act(async () => { primary.dispatchEvent(event('dragstart')); });
        expect(f.runtime.getSnapshot().phase).toBe('carrying');
        expect(f.runtime.getSnapshot().item).toMatchObject({ kind: 'plugin', contribution: { pluginId: 'acme.review', localId: 'pr' }, reference: { id: '42' } });
        f.retire();
        await act(async () => { destination.dispatchEvent(event('drop')); await Promise.resolve(); });
        expect(f.writes()).toBe(0);
        await act(async () => { f.binding.dispose(); });
    });
});
