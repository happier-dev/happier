/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/publicTypes';

installPopoverCommonModuleMocks({
    reactNative: async () => ({
        ...await vi.importActual<typeof import('react-native-web')>('react-native-web'),
        useWindowDimensions: () => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 }),
    }),
});
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { TextInput } = await import('react-native');
const { ESCAPE_LAYER_PRIORITIES, useEscapeLayer } = await import('@/keyboard/escape');
const { AutomationEventFilterFields } = await import('@/components/automations/editor/AutomationEventFilterFields');
const { useAutomationEventFilterDraft } = await import('@/components/automations/editor/useAutomationEventFilterDraft');
const { SCREEN_OVERLAY_Z_INDEX, POPOVER_Z_INDEX, MODAL_Z_INDEX } = await import('@/components/ui/overlays/overlayLayers');
const { RetainedPanelSurface } = await import('@/components/ui/panels/RetainedPanelSurface');
const { OverlayPortalHost, OverlayPortalProvider } = await import('@/components/ui/popover/OverlayPortal');
const { useLayoutPresentationActive } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { WorkflowCanvasTriggerChips, WorkflowCanvasTriggerInspectorHost, WorkflowTriggerSentenceLines } = await import('./WorkflowTriggerSentenceLines');
const { WorkflowStepPaneHost } = await import('../editor/stepIo/WorkflowStepPaneHost');

const taskPayload: PluginJsonSchemaV2 = { type: 'object', properties: { label: { type: 'string' } } };

function TaskEventRows() {
    const filter = useAutomationEventFilterDraft({
        payloadSchema: taskPayload,
        initialClauses: [{ id: 'label', field: '/label', op: 'eq', valueText: 'agent-ok' }],
    });
    const [source, setSource] = React.useState('');
    return <>
        <AutomationEventFilterFields model={filter} />
        <select aria-label="Source" data-testid="task-source" value={source} onChange={(event) => setSource(event.currentTarget.value)}>
            <option value="">Choose a source</option>
            <option value="this-home">This Home</option>
        </select>
    </>;
}

function Canvas({ folder }: Readonly<{ folder: boolean }>) {
    const layoutActive = useLayoutPresentationActive();
    return layoutActive ? (
        <WorkflowCanvasTriggerChips>
            <WorkflowTriggerSentenceLines testIDPrefix="canvas" startOptions={[]} onAdd={() => {}}
                onStartsOpenChange={() => {}} editable={false}
                lines={[{ key: 'trigger', startId: null, startTitle: folder ? 'Folder Watch' : 'Task Event',
                    detail: null, enabled: true, incomplete: true, folderSetup: folder,
                    onSelectStart: () => {}, onRemove: () => {},
                    renderRows: () => folder
                        ? <TextInput testID="watch-folder" defaultValue="" />
                        : <TaskEventRows />,
                }]} />
        </WorkflowCanvasTriggerChips>
    ) : null;
}

function OtherTab({ active, onEscape }: Readonly<{ active: boolean; onEscape?: () => void }>) {
    useEscapeLayer({ enabled: active && onEscape !== undefined, priority: ESCAPE_LAYER_PRIORITIES.pane, onEscape: () => onEscape?.() });
    return null;
}

function Tabs({ active, folder = false, onOtherTabEscape }: Readonly<{
    active: boolean;
    folder?: boolean;
    onOtherTabEscape?: () => void;
}>) {
    return <OverlayPortalProvider>
        <RetainedPanelSurface isActive={active} mode="flow" hiddenMode="activity">
            <WorkflowCanvasTriggerInspectorHost canvasAvailable>
                <Canvas folder={folder} />
            </WorkflowCanvasTriggerInspectorHost>
        </RetainedPanelSurface>
        <OtherTab active={!active} onEscape={onOtherTabEscape} />
        <OverlayPortalHost />
    </OverlayPortalProvider>;
}

function byTestId<T extends HTMLElement>(id: string): T {
    const node = document.querySelector<T>(`[data-testid="${id}"]`);
    if (!node) throw new Error(`Missing ${id}`);
    return node;
}

const detail = 'canvas-sentence-trigger:trigger-detail';
const labelField = 'automation-event-filter-clause-label-value';
const inspector = `${detail}-step-io`;
const readTaskDraft = () => ({
    label: byTestId<HTMLInputElement>(labelField).value,
    source: byTestId<HTMLSelectElement>('task-source').value,
});

it('keeps the typed label and chosen source in the same open Canvas panel across Activity withdrawal', async () => {
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const onOtherTabEscape = vi.fn();
    try {
        await act(async () => root.render(<Tabs active onOtherTabEscape={onOtherTabEscape} />));
        await act(async () => byTestId(detail).click());
        const input = byTestId<HTMLInputElement>(labelField);
        const frame = byTestId(inspector);
        expect(readTaskDraft()).toEqual({ label: 'agent-ok', source: '' });

        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'ship-it');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            const source = byTestId<HTMLSelectElement>('task-source');
            source.value = 'this-home';
            source.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(readTaskDraft()).toEqual({ label: 'ship-it', source: 'this-home' });

        await act(async () => root.render(<Tabs active={false} onOtherTabEscape={onOtherTabEscape} />));
        expect(getComputedStyle(frame).display).toBe('none');
        await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
        expect(onOtherTabEscape).toHaveBeenCalledOnce();
        await act(async () => root.render(<Tabs active onOtherTabEscape={onOtherTabEscape} />));
        expect(readTaskDraft()).toEqual({ label: 'ship-it', source: 'this-home' });
        expect(byTestId(labelField) === input).toBe(true);
        expect(frame.parentElement).toBe(document.body);
        const layer = getComputedStyle(frame);
        expect(layer.position).toBe('fixed');
        expect(Number(layer.zIndex)).toBe(SCREEN_OVERLAY_Z_INDEX);
        expect(Number(layer.zIndex)).toBeLessThan(POPOVER_Z_INDEX);
        expect(Number(layer.zIndex)).toBeLessThan(MODAL_Z_INDEX);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it('keeps the open Folder Watch popover and its typed path across Activity withdrawal', async () => {
    vi.useFakeTimers();
    const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        return this.dataset.testid === detail ? new DOMRect(100, 200, 160, 40) : new DOMRect(0, 0, 360, 300);
    });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const settle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(400); }); };
    try {
        await act(async () => root.render(<Tabs active folder />));
        await act(async () => byTestId(detail).click());
        await settle();
        const path = byTestId<HTMLInputElement>('watch-folder');
        path.value = '/home/me/incoming';
        await act(async () => root.render(<Tabs active={false} folder />));
        await settle();
        await act(async () => root.render(<Tabs active folder />));
        await settle();
        expect(byTestId<HTMLInputElement>('watch-folder').value).toBe('/home/me/incoming');
        expect(byTestId('watch-folder') === path).toBe(true);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        geometry.mockRestore();
        vi.useRealTimers();
    }
});

it('fills the Sentence builder overlay box when it is open in a wide popover', async () => {
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
        await act(async () => root.render(
            <div data-testid="builder-box">
                <WorkflowStepPaneHost>
                    <WorkflowCanvasTriggerInspectorHost canvasAvailable>
                        <Canvas folder={false} />
                    </WorkflowCanvasTriggerInspectorHost>
                </WorkflowStepPaneHost>
            </div>,
        ));
        await act(async () => byTestId(detail).click());
        const frame = byTestId(inspector);
        expect(byTestId('builder-box').contains(frame)).toBe(true);
        expect(getComputedStyle(frame).position).toBe('absolute');
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
