// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Dimensions, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowBlock, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { getBuiltinWorkflowCatalogV1, resolveBuiltinWorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { createDeepWorkflowDefinition } from '../../../../../../packages/protocol/src/workflows/workflowDefinition.testkit';
import { HAPPIER_WORK_MAP_LANE_MIN_WIDTH } from '@happier-dev/plugin-ui/presentation';
import { installWebLayoutBridge, measureWebLayout, resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { WorkflowFlowView, type WorkflowFlowCanvasEdit } from './WorkflowFlowView';
import { projectWorkflowFlow } from './workflowFlowProjection';
import { resolveWorkflowCanvasNodeList } from './workflowCanvasSlots';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
// Gestures are exercised by the real recognizer suite. Chromium measures the layout below this boundary.
vi.mock('react-native-gesture-handler', async importOriginal => ({
    ...await importOriginal<typeof import('react-native-gesture-handler')>(),
    GestureDetector: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock('react-native-reanimated', async () => {
    const { useState } = await import('react');
    const { createReanimatedWebHostsMock } = await import('@/dev/testkit/mocks/reanimated');
    const runtime = await createReanimatedWebHostsMock({ reactiveReactions: true });
    return { ...runtime, useAnimatedStyle: <T,>(read: () => T) => {
        const [style, setStyle] = useState(read);
        runtime.useAnimatedReaction(read, next => {
            setStyle(current => JSON.stringify(current) === JSON.stringify(next) ? current : next);
        });
        return style;
    } };
});
const colorScheme = vi.hoisted(() => ({ current: 'light' as 'light' | 'dark' }));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const { darkTheme } = await import('@/theme');
    const light = await createUnistylesMock();
    const dark = await createUnistylesMock({ theme: darkTheme, rt: { themeName: 'dark', colorScheme: 'dark' } });
    return {
        ...light,
        useUnistyles: () => (colorScheme.current === 'dark' ? dark : light).useUnistyles(),
        StyleSheet: {
            ...light.StyleSheet,
            create: (input: unknown) => {
                const variants = { light: light.StyleSheet.create(input), dark: dark.StyleSheet.create(input) };
                return new Proxy(variants.light as object, {
                    get: (_target, key) => Reflect.get(variants[colorScheme.current] as object, key),
                });
            },
        },
    };
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});
vi.mock('@/components/ui/media/zoom/useWheelZoom', async () => vi.importActual('@/components/ui/media/zoom/useWheelZoom.web'));
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));

installWebLayoutBridge();
let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    host?.remove();
    host = null;
    colorScheme.current = 'light';
    vi.restoreAllMocks();
});

it.each(['saved', 'new'] as const)('keeps Starts actions and zoom reachable on a %s Workflow in landscape browser layout', async source => {
    const viewport = { width: 844, height: 390 };
    vi.spyOn(Dimensions, 'get').mockReturnValue({ ...viewport, scale: 1, fontScale: 1 });
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    const { ArtifactCreateOwnerField } = await import('@/components/artifacts/owner/ArtifactCreateOwnerField');
    const { AppShellMaterialFrame } = await import('@/components/navigation/shell/AppShellMaterialFrame');
    const { AppShellTitleStrip } = await import('@/components/navigation/shell/appRail/AppShellTitleStrip');
    const { WorkflowTriggerSection } = await import('../triggers/WorkflowTriggerSection');
    const { EMPTY_WORKFLOW_TRIGGER_DRAFT } = await import('../triggers/workflowTriggerDraft');
    const { WorkflowEditorBody } = await import('../screens/WorkflowEditorBody');
    const { NavigationBackChromeProvider } = await import('@/components/ui/layout/NavigationBackChrome');
    const { usePageBackControl } = await import('@/components/ui/layout/usePageBackControl');
    const { createWorkflowEditorReadable } = await import('../editor/workflowEditorDraftStore');
    const { buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
        { kind: 'step', id: 'check', name: 'Check the notes', input: [], result: { kind: 'text' },
            document: { text: 'Check the notes', references: [], attachments: [] } },
    ] };
    const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({
        draftId: source, name: 'Review the notes', definition,
    }));
    function Editor() {
        const back = usePageBackControl('workflow-back', () => {});
        return <NavigationBackChromeProvider control={back}>
            <WorkflowEditorBody draftStore={draftStore} view="flow" machineName="Desktop" onChangeView={() => {}}
                onChange={() => {}} selectedBlockId={null} onSelectBlock={() => {}} onCustomizeBlock={() => {}}
                currentWorkflowRef={source === 'new' ? null : 'workflow-id'} onSave={() => {}} onRunNow={() => {}}
                triggersSentence={<WorkflowTriggerSection testIDPrefix="workflow-editor" presentation="sentence"
                    set={null} draft={EMPTY_WORKFLOW_TRIGGER_DRAFT} onChangeDraft={() => {}}
                    status="ready" onRetry={() => {}} whereTarget={null} whereSummary={null} inputs={[]} />}
                composerScope={{ kind: 'machine', serverId: 'home', machineId: 'desktop', directory: '/workspace', machineHomeDir: null }}
                createOwnerField={source === 'new' ? <ArtifactCreateOwnerField
                    serverId={null} owner={undefined} onChange={() => {}} testID="workflow-editor:create-owner" /> : undefined}
                saveStatus={source === 'new' ? { kind: 'unsaved' } : { kind: 'saved', savedAtMs: null }} />
        </NavigationBackChromeProvider>;
    }
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(
        <View style={viewport}>
            <SafeAreaInsetsContext.Provider value={{ top: 0, bottom: 0, left: 0, right: 0 }}>
                <AppShellMaterialFrame showChrome dragEnabled={false} leftOffsetPx={0} sidebarWidth={0}
                    titleStrip={<AppShellTitleStrip columnVisible={false} columnToggleAvailable={false} onToggleColumn={() => {}} />}
                    rail={<View />} column={null} peek={null}>
                    <AppPaneProvider><Editor /></AppPaneProvider>
                </AppShellMaterialFrame>
            </SafeAreaInsetsContext.Provider>
        </View>,
    ));
    const layout = await measureWebLayout(host, { viewport, settle: replay => act(replay) });
    const rect = (id: string) => layout.rect(`workflow-editor-flow-${id}`);
    const zoom = rect('zoom-in');
    expect(zoom.receivesPointer).toBe(true);
    for (const id of ['starts-inputs', 'starts-defaults']) {
        const action = rect(id);
        expect(action.receivesPointer, `${id}: ${JSON.stringify({ action, zoom })}`).toBe(true);
    }
});

describe('Phone Workflow Canvas', () => {
    it.each(['light', 'dark'] as const)('fits the authored branches and keeps the editor controls in reach in %s', async mode => {
        colorScheme.current = mode;
        const viewport = { width: 390, height: 844 };
        vi.spyOn(Dimensions, 'get').mockReturnValue({ ...viewport, scale: 1, fontScale: 1 });
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { WorkflowEditorBody } = await import('../screens/WorkflowEditorBody');
        const { NavigationBackChromeProvider } = await import('@/components/ui/layout/NavigationBackChrome');
        const { usePageBackControl } = await import('@/components/ui/layout/usePageBackControl');
        const { createWorkflowEditorReadable } = await import('../editor/workflowEditorDraftStore');
        const { buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
        const check = (id: string, name: string): WorkflowBlock => ({
            kind: 'step', id, name, document: { text: name, references: [], attachments: [] }, input: [], result: { kind: 'text' },
        });
        const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
            { kind: 'parallel', id: 'review', failurePolicy: 'collect_outcomes', branches: [
                { id: 'copy', blocks: [check('copy-check', 'Check the copy')] },
                { id: 'links', blocks: [check('links-check', 'Check the links')] },
            ] },
            check('publish', 'Publish the notes'),
        ] };
        const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({
            draftId: 'phone', name: 'Review and converge', definition,
        }));
        const projection = projectWorkflowFlow(definition);
        const edit = vi.fn();
        const save = vi.fn();
        function Editor() {
            const back = usePageBackControl('workflow-back', () => {});
            return <NavigationBackChromeProvider control={back}>
                <WorkflowEditorBody draftStore={draftStore} view="flow" onChangeView={() => {}}
                    onChange={edit} selectedBlockId={null} onSelectBlock={() => {}} onCustomizeBlock={() => {}}
                    machineName="Desktop"
                    composerScope={{ kind: 'machine', serverId: 'home', machineId: 'desktop', directory: '/workspace', machineHomeDir: null }}
                    onSave={save} saveStatus={{ kind: 'unsaved' }} />
            </NavigationBackChromeProvider>;
        }
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => root!.render(
            <View style={viewport}>
                <SafeAreaInsetsContext.Provider value={{ top: 0, bottom: 0, left: 0, right: 0 }}>
                    <AppPaneProvider><Editor /></AppPaneProvider>
                </SafeAreaInsetsContext.Provider>
            </View>,
        ));
        const control = (id: string) => {
            const element = host!.querySelector<HTMLElement>(`[data-testid="workflow-editor-${id}"]`);
            expect(element, id).not.toBeNull();
            return element!;
        };
        // Replay the browser's layout events to the mounted RN Web tree before invoking Fit.
        const measure = () => measureWebLayout(host!, {
            viewport, settle: replay => act(replay),
        });
        const opened = await measure();
        const drawing = (layout: typeof opened) => layout.rect('workflow-editor-flow');
        // It opens at reading size from the start of the Workflow, with its small controls big enough for a finger.
        expect(drawing(opened).top).toBeGreaterThanOrEqual(opened.rect('workflow-editor-flow-viewport').top - 1);
        await act(async () => control('flow-zoom-in').click());
        const zoomed = await measure();
        expect(drawing(zoomed).width).toBeGreaterThan(drawing(opened).width);
        // A narrow window on a computer has a wheel: it moves along the steps, and zooms with Ctrl or a trackpad pinch.
        const wheel = (init: WheelEventInit) => act(async () => {
            control('flow-viewport').dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init }));
        });
        await wheel({ deltaY: 60 });
        const moved = await measure();
        expect(drawing(moved).width).toBeCloseTo(drawing(zoomed).width, 0);
        expect(drawing(moved).top).toBeLessThan(drawing(zoomed).top);
        await wheel({ deltaY: -100, ctrlKey: true });
        expect(drawing(await measure()).width).toBeGreaterThan(drawing(zoomed).width);
        await act(async () => control('flow-zoom-fit').click());
        await wheel({ deltaY: 60 });
        const layout = await measure();
        expect(drawing(layout).width).toBeLessThan(drawing(opened).width);
        const rect = (id: string) => layout.rect(`workflow-editor-${id}`);
        const camera = rect('flow-viewport');
        expect(camera.width).toBeGreaterThan(0);
        expect(camera.height).toBeGreaterThan(0);
        expect(rect('flow-node-copy-check').right).toBeLessThanOrEqual(rect('flow-node-links-check').left);
        for (const id of ['flow', ...projection.nodes.map(node => `flow-node-${node.nodeId}`)]) {
            const item = rect(id);
            expect(item.width, id).toBeGreaterThan(0);
            expect(item.left, id).toBeGreaterThanOrEqual(camera.left - 1);
            expect(item.top, id).toBeGreaterThanOrEqual(camera.top - 1);
            expect(item.right, id).toBeLessThanOrEqual(camera.right + 1);
            expect(item.bottom, id).toBeLessThanOrEqual(camera.bottom + 1);
        }
        for (const id of ['header', 'workflow-back', 'save', 'menu', 'view:steps', 'view:sentence', 'view:flow', 'flow-zoom-fit']) {
            const item = id === 'workflow-back' ? layout.rect(id) : rect(id);
            expect(item.width, id).toBeGreaterThan(0);
            expect(item.left, id).toBeGreaterThanOrEqual(0);
            expect(item.top, id).toBeGreaterThanOrEqual(0);
            expect(item.right, id).toBeLessThanOrEqual(viewport.width);
            expect(item.bottom, id).toBeLessThanOrEqual(viewport.height);
        }
        expect(edit).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });
});

function createLoopDefinition(depth: number): WorkflowDefinitionV1 {
    let body: readonly WorkflowBlock[] = [{ kind: 'step', id: 'leaf', name: 'Write the release notes',
        document: { text: 'Write the notes.', references: [], attachments: [] }, input: [], result: { kind: 'text' } }];
    for (let level = depth; level > 0; level--) {
        body = [{ kind: 'loop', id: `loop-${level}`, name: `Review level ${level}`,
            repetition: { kind: 'count', count: { kind: 'literal', value: 1 } }, body }];
    }
    return { version: 1, inputs: [], defaults: {}, blocks: body };
}

async function expectSamePixels(actualPath: string, expectedPath: string) {
    const actual = readFileSync(actualPath);
    const expected = readFileSync(expectedPath);
    if (actual.equals(expected)) return;
    // PNG compression bytes are not the pixel contract. Decode using the real browser boundary.
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    try {
        const page = await browser.newPage();
        const comparison = await page.evaluate(async ({ actual, expected }) => {
            const decode = async (data: string) => createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
            const [a, b] = await Promise.all([decode(actual), decode(expected)]);
            if (a.width !== b.width || a.height !== b.height) return { equal: false, dimensions: [a.width, a.height, b.width, b.height] };
            const pixels = (bitmap: ImageBitmap) => {
                const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
                const context = canvas.getContext('2d')!;
                context.drawImage(bitmap, 0, 0);
                return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
            };
            const ap = pixels(a);
            const bp = pixels(b);
            let changed = 0;
            let first: number | undefined;
            for (let index = 0; index < ap.length; index++) {
                if (ap[index] === bp[index]) continue;
                changed++;
                first ??= index;
            }
            return { equal: changed === 0, changed, firstPixel: first === undefined ? null
                : { x: Math.floor(first / 4) % a.width, y: Math.floor(first / 4 / a.width) } };
        }, { actual: actual.toString('base64'), expected: expected.toString('base64') });
        expect(comparison.equal, JSON.stringify(comparison)).toBe(true);
    } finally { await browser.close(); }
}

async function measureFlow(definition: WorkflowDefinitionV1, viewportWidth: number, screenshotName?: 'deep' | 'shallow' | 'builtin') {
    // The default docked Flow pane is 296px, with the host's 12px content inset.
    // A phone gives the same map the available page width, not a pan/zoom canvas.
    const paneWidth = viewportWidth === 1440 ? 296 : viewportWidth;
    const close1Phase = process.env.HAPPIER_FIN_CLOSE1_SHOTS_PHASE;
    const phase = close1Phase ?? process.env.HAPPIER_FIN_N3DEEP_SHOTS_PHASE;
    // Public UI scripts run from apps/ui; the root runner keeps the checkout cwd.
    const directory = path.resolve(existsSync('apps/ui/package.json') ? '.' : '../..',
        close1Phase ? '.project/tmp/fin-close1' : '.project/tmp/fin-n3deep');
    if (phase) mkdirSync(directory, { recursive: true });
    const screenshotPath = phase && screenshotName ? path.join(directory, `${screenshotName}-${viewportWidth}-${phase}.png`) : undefined;
    const projection = projectWorkflowFlow(definition);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<View testID="flow-pane" style={{ width: paneWidth, padding: 12 }}>
        <WorkflowFlowView projection={projection} selectedNodeId={null} testIDPrefix="flow" />
    </View>));
    let layout = await measureWebLayout(host, { viewport: { width: viewportWidth, height: 1800 },
        texts: projection.nodes.map(node => node.label), settle: replay => act(replay),
        screenshotPath: screenshotName === 'builtin' ? undefined : screenshotPath });
    if (screenshotName === 'builtin' && screenshotPath) {
        // Capture the measured full outline, including its final otherwise branch; no guessed crop.
        const captureHeight = Math.max(1800, Math.ceil(Math.max(layout.rect('flow-pane').bottom,
            ...projection.nodes.map(node => layout.rect(`flow-node-${node.nodeId}`).bottom + 12))));
        layout = await measureWebLayout(host, { viewport: { width: viewportWidth,
            height: captureHeight },
            texts: projection.nodes.map(node => node.label), settle: replay => act(replay), screenshotPath });
        for (const node of projection.nodes) {
            expect(layout.rect(`flow-node-${node.nodeId}`).bottom, node.label).toBeLessThanOrEqual(captureHeight);
        }
    }
    if (screenshotName === 'shallow' && phase === 'after') {
        // Exact pixels include connectors, frame padding, typography and every shallow pixel.
        await expectSamePixels(screenshotPath!, path.join(directory, `shallow-${viewportWidth}-before.png`));
    }
    return { layout, projection };
}

describe('Flow readability in the actual browser layout (FF-N3DEEP)', () => {
    it.each([1440, 390])('keeps all twenty loop levels and their leaf readable at %spx', async width => {
        const { layout, projection } = await measureFlow(createLoopDefinition(20), width, 'deep');
        const pane = layout.rect('flow-pane');
        expect(projection.nodes).toHaveLength(21);
        for (const node of projection.nodes) {
            const row = layout.rect(`flow-node-${node.nodeId}`);
            expect(row.width, node.label).toBeGreaterThanOrEqual(HAPPIER_WORK_MAP_LANE_MIN_WIDTH);
            expect(row.right, node.label).toBeLessThanOrEqual(pane.right - 12);
            const text = layout.textRects(node.label);
            expect(text, node.label).toHaveLength(1);
            expect(text[0].clipped, `${node.label}: ${JSON.stringify(text[0])}`).toBe(false);
        }
        for (let level = 2; level <= 20; level++) {
            const rail = layout.rect(`flow-rail-loop-${level}`);
            const childRail = layout.rect(`flow-rail-${level === 20 ? 'leaf' : `loop-${level + 1}`}`);
            expect(childRail.left, `level ${level} keeps its own rail`).toBeGreaterThan(rail.left);
        }
    });
    it.each([1440, 390])('preserves the approved shallow frame anatomy at %spx', async width => {
        const { layout, projection } = await measureFlow(createLoopDefinition(1), width, 'shallow');
        const loop = layout.rect(`flow-node-${projection.nodes[0].nodeId}`);
        const leaf = layout.rect('flow-node-leaf');
        expect(leaf.left - loop.left).toBe(36);
        expect(leaf.width).toBe(loop.width - 36);
    });
    it.each([1440, 390])('keeps deep mixed conditions, parallel branches and loops inside the pane at %spx', async width => {
        const { layout, projection } = await measureFlow(createDeepWorkflowDefinition(20), width);
        const pane = layout.rect('flow-pane');
        for (const node of projection.nodes) {
            const row = layout.rect(`flow-node-${node.nodeId}`);
            expect(row.width, node.nodeId).toBeGreaterThanOrEqual(HAPPIER_WORK_MAP_LANE_MIN_WIDTH);
            expect(row.right, node.nodeId).toBeLessThanOrEqual(pane.right - 12);
        }
        for (const label of new Set(projection.nodes.map(node => node.label))) {
            const texts = layout.textRects(label);
            expect(texts.length, label).toBeGreaterThan(0);
            for (const text of texts) expect(text.clipped, label).toBe(false);
        }
        // Nested condition rails remain distinct after the ordinary indent budget runs out (FF-CLOSE1).
        const branches = projection.nodes.filter(node => node.kind === 'thenBranch' || node.kind === 'otherwiseBranch');
        const railsWithAncestors = branches.flatMap(branch => {
            let ancestor = branch.parentNodeId === null ? undefined : projection.nodesById.get(branch.parentNodeId);
            while (ancestor && ancestor.kind !== 'thenBranch' && ancestor.kind !== 'otherwiseBranch') {
                ancestor = ancestor.parentNodeId === null ? undefined : projection.nodesById.get(ancestor.parentNodeId);
            }
            return ancestor ? [{ branch, ancestor }] : [];
        });
        expect(railsWithAncestors.length).toBeGreaterThan(1);
        for (const { branch, ancestor } of railsWithAncestors) {
            expect(layout.rect(`flow-rail-${branch.nodeId}`).left, `${ancestor.nodeId} → ${branch.nodeId}`)
                .toBeGreaterThan(layout.rect(`flow-rail-${ancestor.nodeId}`).left);
        }
    });
    it.each([1440, 390])('keeps Review & converge readable at the default Flow width at %spx', async width => {
        const builtin = getBuiltinWorkflowCatalogV1().find(entry => entry.id === 'builtin:review-and-converge');
        expect(builtin).toBeDefined();
        const { layout, projection } = await measureFlow(builtin!.definition, width, 'builtin');
        const pane = layout.rect('flow-pane');
        for (const node of projection.nodes) {
            const row = layout.rect(`flow-node-${node.nodeId}`);
            expect(row.width, node.nodeId).toBeGreaterThanOrEqual(HAPPIER_WORK_MAP_LANE_MIN_WIDTH);
            expect(row.right, node.nodeId).toBeLessThanOrEqual(pane.right - 12);
        }
        for (const label of new Set(projection.nodes.map(node => node.label))) {
            const texts = layout.textRects(label);
            expect(texts.length, label).toBeGreaterThan(0);
            for (const text of texts) expect(text.clipped, label).toBe(false);
        }
    });

    it.each([[468, 'stacked'], [760, 'side by side']] as const)('lays three lanes holding a loop out by the map\'s own width (%spx: %s, DESIGN-16 D1)', async (mapWidth, expected) => {
        const step = (id: string, name: string): WorkflowBlock => ({ kind: 'step', id, name,
            document: { text: name, references: [], attachments: [] }, input: [], result: { kind: 'text' } });
        const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'parallel', id: 'lanes', failurePolicy: 'collect_outcomes', branches: [
                { id: 'changelog', blocks: [step('draft', 'Review the changelog draft')] },
                { id: 'issues', blocks: [{ kind: 'loop', id: 'each', name: 'For each issue',
                    repetition: { kind: 'count', count: { kind: 'literal', value: 3 } }, body: [step('check', 'Check the fix')] }] },
                { id: 'tests', blocks: [step('confirm', 'Confirm the test run')] },
            ] }] };
        const projection = projectWorkflowFlow(definition);
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => root!.render(<View testID="flow-pane" style={{ width: mapWidth }}>
            <WorkflowFlowView projection={projection} selectedNodeId={null} testIDPrefix="flow" />
        </View>));
        const layout = await measureWebLayout(host, { viewport: { width: 1440, height: 1400 },
            texts: projection.nodes.map(node => node.label), settle: replay => act(replay) });
        const pane = layout.rect('flow-pane');
        const draft = layout.rect('flow-node-draft');
        const check = layout.rect('flow-node-check');
        // Side by side, the Issues lane starts right of the Changelog lane; stacked, it sits under it.
        expect(check.left >= draft.right, 'lanes side by side').toBe(expected === 'side by side');
        for (const nodeId of ['draft', 'check', 'confirm']) {
            const card = layout.rect(`flow-node-${nodeId}`);
            expect(card.width, nodeId).toBeGreaterThanOrEqual(HAPPIER_WORK_MAP_LANE_MIN_WIDTH);
            expect(card.right, nodeId).toBeLessThanOrEqual(pane.right);
        }
        for (const label of ['Review the changelog draft', 'Check the fix', 'Confirm the test run']) {
            for (const text of layout.textRects(label)) expect(text.clipped, label).toBe(false);
        }
    });

    it('stacks a Run step\'s state under its name when the state beside it would leave the name a sliver (QA-LAYOUT V1)', async () => {
        // A phone at 200% text: beside the ordinal the name still had the lane floor, but the trailing
        // "10 min ✓" took most of it and "Validate workflow" was cut to fragments.
        const name = 'Validate workflow';
        const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'validate', name,
            document: { text: name, references: [], attachments: [] }, input: [], result: { kind: 'text' } }] };
        const projection = projectWorkflowFlow(definition);
        const runStates = new Map([['validate', [{ nodeId: 'validate', invocationId: 'validate-1', lifecycle: 'completed' as const,
            timing: { startedAt: '2026-11-15T01:31:00.000Z', finishedAt: '2026-11-15T01:43:00.000Z' } }]]]);
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => root!.render(<View testID="flow-pane" style={{ width: 236 }}>
            <WorkflowFlowView projection={projection} selectedNodeId={null} testIDPrefix="flow" runStates={runStates as never} />
        </View>));
        const layout = await measureWebLayout(host, { viewport: { width: 1440, height: 600 },
            texts: [name, '12 min'], settle: replay => act(replay) });
        const card = layout.rect('flow-node-validate');
        const texts = layout.textRects(name);
        const state = layout.textRects('12 min');
        expect(texts).toHaveLength(1);
        expect(state).toHaveLength(1);
        expect(state[0].clipped).toBe(false);
        expect(state[0].top).toBeGreaterThanOrEqual(texts[0].bottom);
        expect(texts[0].clipped, JSON.stringify(texts[0])).toBe(false);
        expect(texts[0].width + 1, JSON.stringify({ text: texts[0], card })).toBeGreaterThanOrEqual(Math.min(HAPPIER_WORK_MAP_LANE_MIN_WIDTH, card.width - 24));
    });

    it.each([228, 240, 258])('keeps the names of a small map\'s deepest cards beside their marks (%spx, a phone\'s Session)', async width => {
        const projection = projectWorkflowFlow(resolveBuiltinWorkflowDefinitionV1('keep-going')!.definition);
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => root!.render(<View style={{ width }}>
            <WorkflowFlowView projection={projection} selectedNodeId={null} testIDPrefix="flow" density="compact" />
        </View>));
        const layout = await measureWebLayout(host, { viewport: { width: 390, height: 1200 }, settle: replay => act(replay) });
        const cards = projection.nodes.filter(node => node.stepOrdinal !== undefined);
        expect(cards.length).toBeGreaterThan(4);
        for (const { nodeId, label } of cards) {
            const mark = layout.rect(`flow-node-${nodeId}-mark`);
            const name = layout.rect(`flow-node-${nodeId}-label`);
            expect(name.left, label).toBeGreaterThanOrEqual(mark.right);
            expect(name.top, label).toBeLessThan(mark.bottom);
            expect(name.clipped, label).toBe(false);
        }
    });

    it('keeps a narrow lane card\'s name beside its ordinal and mark, wrapping there (lab map-M1, QA-DESIGN-R2 M1)', async () => {
        // Three lanes in a Run map beside an open details pane: each lane is about 190 px. Beside an ordinal and
        // its mark the name has well over the narrowest lane's name width, so it wraps there instead of dropping
        // under the mark and leaving "2 ⚡" alone on the card's first line.
        const step = (id: string, name: string): WorkflowBlock => ({ kind: 'step', id, name,
            document: { text: name, references: [], attachments: [] }, input: [], result: { kind: 'text' } });
        const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'parallel', id: 'lanes', failurePolicy: 'collect_outcomes', branches: [
                { id: 'one', blocks: [step('wait', 'Wait for you')] },
                { id: 'two', blocks: [step('validate', 'Validate workflow')] },
                { id: 'three', blocks: [step('again', 'Validate workflow again')] },
            ] }] };
        const projection = projectWorkflowFlow(definition);
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => root!.render(<View testID="flow-pane" style={{ width: 600 }}>
            <WorkflowFlowView projection={projection} selectedNodeId={null} testIDPrefix="flow" />
        </View>));
        const layout = await measureWebLayout(host, { viewport: { width: 1440, height: 800 },
            texts: ['Validate workflow', 'Validate workflow again'], settle: replay => act(replay) });
        for (const [nodeId, name] of [['validate', 'Validate workflow'], ['again', 'Validate workflow again']] as const) {
            const card = layout.rect(`flow-node-${nodeId}`);
            expect(card.width, nodeId).toBeLessThan(220);
            const [text] = layout.textRects(name);
            expect(text?.clipped, name).toBe(false);
            // Beside the mark: the name starts right of the ordinal and mark, on the card's first line.
            expect(text!.left - card.left, JSON.stringify({ text, card })).toBeGreaterThan(40);
            expect(text!.top - card.top, JSON.stringify({ text, card })).toBeLessThan(24);
        }
    });

    it('draws the editable Canvas on one centred spine: lab-width cards, lanes side by side, a step\'s error branch beside it (lab canvas-authoring)', async () => {
        const step = (id: string, name: string, extra: Partial<Extract<WorkflowBlock, { kind: 'step' }>> = {}): WorkflowBlock => ({ kind: 'step', id, name,
            document: { text: name, references: [], attachments: [] }, input: [], result: { kind: 'text' }, ...extra });
        const notify = (id: string, name: string): WorkflowBlock => ({ kind: 'action', id, name, actionId: 'notifications.notify_me',
            input: { title: { kind: 'literal', value: name }, message: { kind: 'literal', value: name } } });
        const notesLane = 'Draft release notes and verify the change log against all published version tags';
        const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
            step('fetch', 'Fetch release board', { onFailure: { then: 'stop', steps: [notify('notify', 'Notify me')] } }),
            step('extract', 'Extract cards'),
            { kind: 'parallel', id: 'lanes', failurePolicy: 'collect_outcomes', branches: [
                { id: 'notes', name: notesLane, blocks: [step('draft', 'Draft release notes')] },
                { id: 'ci', name: 'CI', blocks: [step('check', 'Check CI on main', {
                    onFailure: { then: 'continue', steps: [notify('tell', 'Tell #release CI is unknown')] } })] },
            ] },
            { kind: 'if', id: 'risk', name: 'Any high-risk cards?', when: { kind: 'exists', value: { kind: 'literal', value: true } },
                then: [step('ask', 'Ask before posting')], otherwise: [step('post', 'Post the digest')] },
        ] };
        const projection = projectWorkflowFlow(definition, {}, {}, { editableLists: true });
        const canvasEdit: WorkflowFlowCanvasEdit = {
            holdsList: node => resolveWorkflowCanvasNodeList(projection, node) !== null,
            blockForNode: () => undefined,
            renderSlot: slot => <View testID={`slot-${slot.parentNodeId ?? 'root'}-${slot.index}`} style={{ width: 24, height: 24 }} />,
            renderLabel: () => undefined,
            onNodeKeyDown: () => false,
            header: <View testID="starts" style={{ width: '100%', maxWidth: 360, height: 120 }} />,
            footer: <View testID="reports" style={{ width: 380, height: 44 }} />,
        };
        // The desktop Canvas at 1440: the window less the app rail and the canvas's own gutters.
        const mapWidth = 1320;
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => root!.render(<View testID="canvas" style={{ width: mapWidth }}>
            <WorkflowFlowView projection={projection} selectedNodeId={null} testIDPrefix="flow"
                onSelectNode={() => {}} onEditStep={() => {}} canvasEdit={canvasEdit} />
        </View>));
        const layout = await measureWebLayout(host, { viewport: { width: 1440, height: 2000 },
            texts: projection.nodes.map(node => node.label), settle: replay => act(replay) });
        const canvas = layout.rect('canvas');
        const spine = canvas.left + mapWidth / 2;
        const centre = (rect: { left: number; right: number }) => (rect.left + rect.right) / 2;
        // Starts when heads the spine at its own width; it no longer stretches across the column.
        expect(layout.rect('starts').width).toBe(360);
        expect(centre(layout.rect('starts'))).toBeCloseTo(spine, 0);
        // A step is a lab-width card centred on the one spine.
        for (const nodeId of ['fetch', 'extract']) {
            const card = layout.rect(`flow-node-${nodeId}`);
            expect(card.width, nodeId).toBeCloseTo(264, 0);
            expect(centre(card), nodeId).toBeCloseTo(spine, 0);
        }
        // Side by side lanes stand as columns under the bus at 1440.
        const draft = layout.rect('flow-node-draft');
        const check = layout.rect('flow-node-check');
        expect(draft.width).toBeCloseTo(264, 0);
        expect(check.left - draft.right, JSON.stringify({ draft, check })).toBeGreaterThanOrEqual(24);
        const [notesCaption] = layout.textRects(notesLane);
        const [ciCaption] = layout.textRects('CI');
        expect(notesCaption?.textFragments?.length ?? 0).toBeGreaterThanOrEqual(3);
        expect(notesCaption!.bottom).toBeLessThanOrEqual(draft.top);
        expect(ciCaption!.bottom).toBeLessThanOrEqual(check.top);
        expect(draft.top).toBeGreaterThan(check.top);
        // A step's own error branch is drawn to the right of its step, level with it, not under it.
        for (const [owner, handler] of [['fetch', 'notify'], ['check', 'tell']] as const) {
            const card = layout.rect(`flow-node-${owner}`);
            const branch = layout.rect(`flow-item-${owner}#onFailure`);
            expect(branch.left - card.right, owner).toBeGreaterThanOrEqual(24);
            expect(branch.top, owner).toBeLessThan(card.bottom);
            expect(layout.rect(`flow-node-${handler}`).left, handler).toBeGreaterThan(card.right);
            // Its heading leads straight into its first step: the only place to add is after it.
            expect(host.querySelector(`[data-testid="slot-${owner}#onFailure-0"]`), owner).toBeNull();
            expect(host.querySelector(`[data-testid="slot-${owner}#onFailure-1"]`), owner).not.toBeNull();
        }
        // What runs after the run (when it fails, always at the end) sits side by side under the Reports.
        const reports = layout.rect('reports');
        const runFailure = layout.rect('flow-item-#onRunFailure');
        const always = layout.rect('flow-item-#alwaysAtEnd');
        expect(runFailure.top).toBeGreaterThan(reports.bottom);
        expect(Math.abs(always.top - runFailure.top)).toBeLessThanOrEqual(1);
        expect(always.left - runFailure.right, JSON.stringify({ runFailure, always })).toBeGreaterThanOrEqual(24);
        expect((runFailure.left + always.right) / 2).toBeCloseTo(spine, 0);
        // A condition splits into Yes and Otherwise, side by side.
        const yes = layout.rect('flow-node-ask');
        const otherwise = layout.rect('flow-node-post');
        expect(otherwise.left - yes.right).toBeGreaterThanOrEqual(24);
        expect(centre(layout.rect('flow-node-risk'))).toBeCloseTo(spine, 0);
        // Its card reads like a step's: its mark, its name, and what it tests on the line under the name (lab `5 Any high-risk cards?`).
        const question = host.querySelector('[data-testid="flow-node-risk"]')!;
        expect(question.querySelector('[data-testid="flow-node-risk-mark"]')).not.toBeNull();
        const name = layout.rect('flow-node-risk-label');
        const tested = layout.rect('flow-node-risk-detail');
        expect(tested.top).toBeGreaterThanOrEqual(name.bottom - 1);
        expect(tested.left).toBeCloseTo(name.left, 0);
        // What runs after the run carries its mark too.
        for (const nodeId of ['#onRunFailure', '#alwaysAtEnd', 'fetch#onFailure']) {
            expect(host.querySelector(`[data-testid="flow-node-${nodeId}-mark"]`), nodeId).not.toBeNull();
        }
        // Nothing leaves the canvas.
        for (const node of projection.nodes) {
            const row = layout.rect(`flow-node-${node.nodeId}`);
            expect(row.left, node.nodeId).toBeGreaterThanOrEqual(canvas.left);
            expect(row.right, node.nodeId).toBeLessThanOrEqual(canvas.right);
        }
    });

    it('ends the editable Canvas rail at Result before the run-end handlers across zoom widths', async () => {
        const wait = (id: string) => ({ kind: 'wait' as const, id, document: { text: id, references: [], attachments: [] } });
        const definition: WorkflowDefinitionV1 = {
            version: 1, inputs: [], defaults: {}, blocks: [wait('fetch'), wait('post')],
            onRunFailure: [wait('notify')], alwaysAtEnd: [wait('cleanup')],
        };
        const projection = projectWorkflowFlow(definition, {}, {}, { editableLists: true });
        const canvasEdit: WorkflowFlowCanvasEdit = {
            holdsList: node => resolveWorkflowCanvasNodeList(projection, node) !== null,
            blockForNode: () => undefined,
            renderSlot: ({ parentNodeId, index }) => <View testID={`slot-${parentNodeId ?? 'root'}-${index}`} style={{ width: 24, height: 24 }} />,
            renderLabel: () => undefined,
            onNodeKeyDown: () => false,
            header: <View style={{ height: 40 }} />,
            footer: <View testID="result" style={{ height: 44 }} />,
        };
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        for (const [width, stacked] of [[960, false], [960 / 1.3, true], [960, false]] as const) {
            await act(async () => root!.render(<View style={{ width }}>
                <WorkflowFlowView projection={projection} selectedNodeId={null} testIDPrefix="zoom-flow"
                    onSelectNode={() => {}} onEditStep={() => {}} canvasEdit={canvasEdit} />
            </View>));
            const layout = await measureWebLayout(host, { viewport: { width: 1000, height: 1000 }, settle: replay => act(replay) });
            const map = host.querySelector<HTMLElement>('[data-testid="zoom-flow"]')!;
            const group = map.querySelector('[data-testid="zoom-flow-after-run"]')!;
            expect(map.dataset.layout).toBe(stacked ? 'map' : 'spine');
            expect(layout.rect('slot-root-2').top).toBeLessThan(layout.rect('result').top);
            expect(layout.rect('zoom-flow-after-run').top).toBeGreaterThan(layout.rect('result').bottom);
            for (const handler of ['#onRunFailure', '#alwaysAtEnd']) {
                expect(group.querySelector(`[data-testid="zoom-flow-item-${handler}"]`)).not.toBeNull();
                expect(layout.rect(`zoom-flow-item-${handler}`).top).toBeGreaterThan(layout.rect('result').bottom);
            }
        }
    });

    it.each([200, 240])('drops a numbered step\'s name under its ordinal and mark rather than clip a word (%spx map, large text)', async mapWidth => {
        // A phone at 200% text gives the Run map about this width. Beside the step's ordinal and Agent mark
        // the name would have less than its readable width, so it takes the card's full width under them.
        const name = 'Internationalization';
        const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'i18n', name,
            document: { text: name, references: [], attachments: [] }, input: [], result: { kind: 'text' } }] };
        const projection = projectWorkflowFlow(definition);
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => root!.render(<View testID="flow-pane" style={{ width: mapWidth }}>
            <WorkflowFlowView projection={projection} selectedNodeId={null} testIDPrefix="flow" />
        </View>));
        const layout = await measureWebLayout(host, { viewport: { width: 1440, height: 600 },
            texts: [name], settle: replay => act(replay) });
        const card = layout.rect('flow-node-i18n');
        expect(card.right).toBeLessThanOrEqual(layout.rect('flow-pane').right);
        const texts = layout.textRects(name);
        expect(texts).toHaveLength(1);
        expect(texts[0].clipped, JSON.stringify(texts[0])).toBe(false);
        // The name keeps the readable width the map promises a lane, never a sliver beside the mark.
        expect(texts[0].width + 1, JSON.stringify(texts[0])).toBeGreaterThanOrEqual(Math.min(HAPPIER_WORK_MAP_LANE_MIN_WIDTH, card.width - 24));
    });
});
