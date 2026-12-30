import * as React from 'react';
import { GestureDetector } from 'react-native-gesture-handler';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { publishAppliedActiveServerRuntimeAvailability, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { t } from '@/text';

const platform = vi.hoisted(() => ({ os: 'web' as 'web' | 'ios' | 'android' }));
vi.mock('react-native', async () => {
    const base = await (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock();
    return { ...base, Platform: { ...base.Platform, get OS() { return platform.os; } } };
});
// Portal placement is a platform boundary; lens state, command admission and row selection stay real.
vi.mock(import('@/components/ui/popover/Popover'), async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

let home: Awaited<ReturnType<typeof serveActionHomes>> | undefined;
const serveLensHome = () => serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-lens.test', accountId: 'account-a' }],
    route: request => request.path === '/v1/kv/bulk' ? Response.json({ values: [] }) : undefined });
// Restore the real Home before runtime imports; cold graph transformation is collection work.
const storage = installLocalStorageMock();
afterAll(() => storage.restore());
home = await serveLensHome();
const { useCurrentUiContextComposedCommands } = await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
const { ScrubLens } = await import('./UsageScrubLens');
const { SeriesPlotLens } = await import('./usageSeriesPresentation');
const { readCurrentUiContextActionReader } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { Popover } = await import('@/components/ui/popover');
await home.dispose();
home = undefined;

afterEach(async () => {
    platform.os = 'web';
    standardCleanup();
    retireActiveServerAccountScopeLifetime();
    await home?.dispose();
    home = undefined;
});

it.each([['ios', 44], ['android', 48]] as const)('extends the held action to the %s touch target at its original height', async (os, target) => {
    platform.os = os;
    home = await serveLensHome();
    const server = home.homes.a!;
    publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
    const onPress = vi.fn();
    const { HappierUiPlatformProvider } = await import('@happier-dev/plugin-ui/environment');
    const screen = await renderMountedCurrentUiContext(<HappierUiPlatformProvider platform={{ platform: os, colorScheme: 'light' }}>
        <ScrubLens testID="touch" layout={{ centers: [20] }}
        accentColor="#123456" resolveContent={() => ({ id: 'day', title: 'Day', rows: [
            { id: 'source', label: 'Source', value: '12M', onPress },
        ] })} />
    </HappierUiPlatformProvider>);
    try {
        const tap = screen.findByType(GestureDetector).props.gesture.gestures[1].gestures[1].__handlers.onEnd;
        await act(async () => { tap({ x: 20 }); });
        const action = () => screen.findHostByTestId('touch-lens-row-source')!;
        const drawnHeight = 24;
        await act(async () => {
            action().props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 120, height: drawnHeight } } });
        });
        expect(action().props.hitSlop).toMatchObject({ top: (target - drawnHeight) / 2, bottom: (target - drawnHeight) / 2 });
        await screen.pressByTestIdAsync('touch-lens-row-source');
        expect(onPress).toHaveBeenCalledOnce();
    } finally {
        await screen.unmount();
    }
});

it('keeps the tapped day when a wider period moves it and clears it when that day leaves the period', async () => {
    home = await serveLensHome();
    const server = home.homes.a!;
    publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
    const dec4 = { id: '2026-12-04', x: '2026-12-04', label: 'Dec 4',
        values: [{ seriesId: 'claude', label: 'Claude', value: 5360076, lower: 0, upper: 5360076 }] };
    const nov11 = { id: '2026-11-11', x: '2026-11-11', label: 'Nov 11', values: [] };
    const narrow = [dec4];
    let updateBuckets: (buckets: readonly (typeof dec4 | typeof nov11)[]) => void = () => {};
    function DailyChart() {
        const [buckets, setBuckets] = React.useState<readonly (typeof dec4 | typeof nov11)[]>(narrow);
        updateBuckets = setBuckets;
        return <SeriesPlotLens accentColor="#123456" testID="daily" plot={{ width: 120, height: 100, buckets,
            centers: buckets.map((_, index) => 20 + index * 40), seriesColors: ['#123456'],
            selectedBucketId: null, format: String,
            scale: { min: 0, max: 5360076, yAt: value => 100 - (value / 5360076) * 100 } }} />;
    }
    const screen = await renderMountedCurrentUiContext(<DailyChart />);
    const tap = screen.findByType(GestureDetector).props.gesture.gestures[1].gestures[1].__handlers.onEnd;
    await act(async () => { tap({ x: 20 }); });
    expect(screen.getTextContent()).toContain('5360076');

    await act(async () => { updateBuckets([nov11, dec4]); });
    expect(screen.getTextContent()).toContain('Dec 4');
    expect(screen.getTextContent()).toContain('5360076');
    expect(screen.getTextContent()).not.toContain('Nov 11');

    await act(async () => { tap({ x: 60 }); });
    expect(screen.findHostByTestId('daily-lens')).toBeNull();
    await act(async () => { tap({ x: 60 }); });
    expect(screen.getTextContent()).toContain('Dec 4');
    await act(async () => { updateBuckets([nov11]); });
    expect(screen.findHostByTestId('daily-lens')).toBeNull();
    await act(async () => { updateBuckets([nov11, dec4]); });
    expect(screen.findHostByTestId('daily-lens')).toBeNull();
    await screen.unmount();
});

it('keeps declarations and current-context publications fixed across new vitals buckets while reading their latest exact values', async () => {
    home = await serveLensHome();
    const server = home.homes.a!;
    publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
    let append: () => void = () => {};
    let rename: () => void = () => {};
    let declarations = 0;
    let publications = 0;
    function Observe() {
        const commands = useCurrentUiContextComposedCommands();
        const reader = useOptionalCurrentUiContextReader();
        React.useLayoutEffect(() => { declarations++; }, [commands]);
        React.useEffect(() => reader?.subscribe(() => { publications++; }), [reader]);
        return null;
    }
    function LiveChart() {
        const [values, setValues] = React.useState(['69.8811%']);
        const [label, setLabel] = React.useState('CPU');
        append = () => setValues(previous => [...previous, `${previous.length}.12345%`]);
        rename = () => setLabel('Memory');
        return <ScrubLens label={label} layout={{ centers: values.map((_, index) => index * 20) }} accentColor="#123456"
            resolveContent={index => ({ id: String(index), title: `Sample ${index}`, rows: [{ label: 'Mean', value: values[index]! }] })} />;
    }
    const screen = await renderMountedCurrentUiContext(<><Observe /><LiveChart /></>);
    const port = readCurrentUiContextActionReader({ surface: 'agent' })!;
    const snapshot = port.readCurrentUiContext()!;
    declarations = 0;
    publications = 0;
    for (let index = 0; index < 3; index++) await act(async () => append());
    expect(declarations, 'new samples must not change the command inventory').toBe(0);
    expect(publications, 'new samples must not publish the UI context').toBe(0);
    expect(port.readCurrentUiContext()).toBe(snapshot);
    const command = snapshot.commands.find(entry => entry.title === `CPU: ${t('usage.board.charts.commandValues')}`)!;
    expect(command).toBeDefined();
    const executor = createDefaultActionExecutor();
    const result = await executor.execute('ui.current_context.command.invoke', { commandId: command.id }, { surface: 'agent' });
    expect(result).toMatchObject({ ok: true, result: { value: { buckets: [
        { index: 0, rows: [{ value: '69.8811%' }] }, { index: 1, rows: [{ value: '1.12345%' }] },
        { index: 2, rows: [{ value: '2.12345%' }] }, { index: 3, rows: [{ value: '3.12345%' }] },
    ] } } });
    await act(async () => rename());
    expect(declarations, 'a real chart identity change publishes once').toBe(1);
    expect(port.readCurrentUiContext()).not.toBe(snapshot);
    expect(publications, 'a real chart identity change publishes once').toBe(1);
    await screen.unmount();
});

it('reveals the same bucket, chooses its rows and dismisses through mounted agent commands and gestures', async () => {
    // Global test isolation clears device storage after collection; restore fresh actual credentials.
    home = await serveLensHome();
    const server = home.homes.a!;
    publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
    let contentReads = 0;
    const contentResolvers: WeakRef<object>[] = [];
    function Fixture() {
        const [selected, setSelected] = React.useState(false);
        const resolveContent = (index: number) => {
            contentReads += 1;
            return index === 1 ? null : {
                id: index === 0 ? '2026-11-06' : '2026-11-07',
                title: index === 0 ? 'Nov 6' : 'Nov 7', total: index === 0 ? '12M' : '19M',
                rows: [{ id: 'source', label: 'Main source', value: selected ? 'Selected' : 'Available', selected,
                    pressLabel: 'Choose main source', onPress: () => setSelected(value => !value) }],
            };
        };
        contentResolvers.push(new WeakRef(resolveContent));
        return <ScrubLens testID="usage.scrub" layout={{ centers: [20, 80, 140] }} accentColor="#123456"
            resolveContent={resolveContent} />;
    }
    const screen = await renderMountedCurrentUiContext(<Fixture />);
    const executor = createDefaultActionExecutor();
    const read = () => readCurrentUiContextActionReader({ surface: 'agent' })!.readCurrentUiContext()!;
    const invoke = async (title: string, input?: { bucket?: number; mode?: string; row?: string }) => {
        const command = read().commands.find(candidate => candidate.title === title);
        expect(command).toBeDefined();
        await act(async () => {
            expect(await executor.execute('ui.current_context.command.invoke', { commandId: command!.id, input }, { surface: 'agent' }))
                .toMatchObject({ ok: true });
        });
    };
    const reveal = read().commands.find(command => command.title === t('usage.board.charts.commandValues'));
    expect(reveal).toBeDefined();
    expect(screen.findAllHostsByTestId('usage.scrub-lens')).toHaveLength(0);
    await act(async () => {
        expect(await executor.execute('ui.current_context.command.invoke', {
            commandId: reveal!.id, input: { bucket: 1, mode: 'select' },
        }, { surface: 'agent' })).toMatchObject({ ok: false });
    });
    expect(screen.findAllHostsByTestId('usage.scrub-lens')).toHaveLength(0);
    await act(async () => {
        expect(await executor.execute('ui.current_context.command.invoke', {
            commandId: reveal!.id, input: { bucket: 2, mode: 'select' },
        }, { surface: 'agent' })).toMatchObject({ ok: true, result: { value: { buckets: [
            { index: 2, title: 'Nov 7', total: '19M', rows: [{ id: 'source', value: 'Available', selectable: true }] },
        ] } } });
    });
    expect(screen.getTextContent()).toContain('Nov 7');
    expect(screen.getTextContent()).toContain('19M');
    expect(screen.findHostByTestId('usage.scrub-lens-row-source')?.props.accessibilityLabel).toBe('Choose main source');
    await invoke(t('usage.board.charts.commandChoose'), { row: 'source' });
    expect(screen.findHostByTestId('usage.scrub-lens-row-source')?.findAll(node => node.children.includes('Selected')).length).toBeGreaterThan(0);
    await screen.pressByTestIdAsync('usage.scrub-lens-row-source');
    expect(screen.findHostByTestId('usage.scrub-lens-row-source')?.findAll(node => node.children.includes('Available')).length).toBeGreaterThan(0);
    await act(async () => { screen.findByType(Popover).props.onRequestClose(); });
    expect(screen.findAllHostsByTestId('usage.scrub-lens')).toHaveLength(0);

    // The canonical gesture boundary records the composed hover / pan / tap callbacks.
    const gesture: { gestures: [{ __handlers: Record<string, (event?: { x: number }) => void> },
        { gestures: [{ __handlers: Record<string, (event?: { x: number }) => void> },
            { __handlers: Record<string, (event?: { x: number }) => void> }] }] } = screen.findByType(GestureDetector).props.gesture;
    contentReads = 0;
    await act(async () => { gesture.gestures[1].gestures[1].__handlers.onEnd!({ x: 20 }); });
    expect(screen.findAllHostsByTestId('usage.scrub-lens')).toHaveLength(1);
    expect(screen.getTextContent()).toContain('Nov 6');
    expect(screen.getTextContent()).toContain('12M');
    await act(async () => { gesture.gestures[1].gestures[1].__handlers.onEnd!({ x: 20 }); });
    expect(screen.findAllHostsByTestId('usage.scrub-lens')).toHaveLength(0);
    await act(async () => { gesture.gestures[1].gestures[1].__handlers.onEnd!({ x: 20 }); });
    expect(screen.findAllHostsByTestId('usage.scrub-lens')).toHaveLength(1);
    const close = read().commands.find(command => command.title === t('common.close'));
    expect(close).toBeDefined();
    await invoke(close!.title);
    expect(screen.findAllHostsByTestId('usage.scrub-lens')).toHaveLength(0);
    await act(async () => { gesture.gestures[0].__handlers.onBegin!({ x: 140 }); });
    expect(screen.findAllHostsByTestId('usage.scrub-lens')).toHaveLength(1);
    expect(screen.getTextContent()).toContain('Nov 7');
    expect(screen.findAllHostsByTestId('usage.scrub-lens-row-source')).toHaveLength(0);
    await act(async () => {
        const choose = read().commands.find(command => command.title === t('usage.board.charts.commandChoose'))!;
        expect(await executor.execute('ui.current_context.command.invoke', {
            commandId: choose.id, input: { row: 'source' },
        }, { surface: 'agent' })).toMatchObject({ ok: false });
    });
    await act(async () => { gesture.gestures[0].__handlers.onFinalize!(); });
    expect(screen.findAllHostsByTestId('usage.scrub-lens')).toHaveLength(0);
    await act(async () => { gesture.gestures[1].gestures[0].__handlers.onStart!({ x: 140 }); });
    expect(screen.findAllHostsByTestId('usage.scrub-lens')).toHaveLength(1);
    await act(async () => { gesture.gestures[1].gestures[0].__handlers.onFinalize!(); });
    expect(screen.findAllHostsByTestId('usage.scrub-lens')).toHaveLength(0);
    // Pointer movement and held-state changes reuse the same resolved series data.
    expect(contentReads).toBe(0);
    // The UI has the same mounted authority as its commands; no direct gesture fallback survives retirement.
    await act(async () => { publishAppliedActiveServerRuntimeAvailability(false); });
    await act(async () => { gesture.gestures[1].gestures[1].__handlers.onEnd!({ x: 140 }); });
    expect(screen.findAllHostsByTestId('usage.scrub-lens')).toHaveLength(0);
    await screen.unmount();
    // Gesture hosts can retain their callbacks after the lens unmounts.
    // Those callbacks must release the chart data closed over by its resolver.
    const { Session } = await import('node:inspector');
    const inspector = new Session();
    inspector.connect();
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        await new Promise<void>((resolve, reject) => inspector.post('HeapProfiler.collectGarbage', error => error ? reject(error) : resolve()));
        expect(contentResolvers.length).toBeGreaterThan(0);
        expect(contentResolvers.filter(resolver => resolver.deref() !== undefined).length,
            'retained native gesture callbacks release every retired content resolver').toBe(0);
        expect(gesture.gestures[0].__handlers.onBegin).toBeTypeOf('function');
    } finally { inspector.disconnect(); }
});
