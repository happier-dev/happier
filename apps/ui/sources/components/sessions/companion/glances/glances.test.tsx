import { projectSessionTaskProgressV1, type SessionWorkDisplayItemV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import * as React from 'react';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import { getWidgetSizeFootprintV1 } from '@happier-dev/protocol/widgets';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import type { ScmWorkingEntry, ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import type { LocalServiceInventoryRow } from '@/sync/domains/local/services/inventory/store';
import type { LocalServiceLaunchTarget } from '@/sync/domains/local/services/launch';
import { buildSessionScmSummary } from '@/components/sessions/sourceControl/status/statusSummary';
import { buildLocalServiceRows, selectLocalServiceRunningCount } from '@/sync/domains/local/services/serviceRow';

import { ChangesGlanceView } from './ChangesGlance';
import { resolveChangesGlanceFiles, resolveLocalServicesGlanceRows } from './glanceModels';
import { LocalServicesGlance, LocalServicesGlanceView } from './LocalServicesGlance';
import { PaneLinkRowView } from './PaneLinkRow';
import { SessionAgentPlanCard } from '../plan/SessionAgentPlanCard';
import { projectSessionAgentPlan } from '../plan/sessionAgentPlan';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

// These glance contracts never access the Session-envelope HTTP API.
vi.mock('@/sync/api/session/sessionDataKeyEnvelopesApi', () => {
    const unused = () => { throw new Error('Session-envelope HTTP API is outside this glance test'); };
    return { createSessionDataKeyEnvelopeClient: unused, readSessionDataKeyEnvelopeCollectionPage: unused,
        prepareSessionDataKeyEnvelopesForScope: unused, prepareSessionDataKeyEnvelopesDetached: unused };
});

// No Markdown is rendered here; preserve the external SDK boundary if reached.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Markdown SDK is outside this glance test'); },
}));

afterEach(() => {
    standardCleanup();
});

describe('Sized agent plan', () => {
    it('shows whole-body scenes for an empty Plan and Changes in a Board card', async () => {
        const screen = await renderScreen(
            <SurfaceStateSizeProvider size="details" actions="quiet">
                <SessionAgentPlanCard plan={null} agentLabel="Codex" activity="idle" presentation="body" testID="board-plan" />
                <ChangesGlanceView testID="board-changes" frameStyle="plain" presentation="body" state={{ kind: 'notRepo' }} />
            </SurfaceStateSizeProvider>,
        );
        expect.soft(screen.findByTestId('board-plan-empty-scene')).toBeTruthy();
        expect.soft(screen.findByTestId('board-changes.empty-scene')).toBeTruthy();
    });

    it('retains every media Changes glance row without its line counts', () => {
        const files = ['a.pdf', 'b.png', 'c.mp4', 'd.mp3', 'e.dat', 'f.ts'].map(path => {
            const file = entry(path, 'modified', 12, 4);
            return { ...file, stats: { ...file.stats, isBinary: path === 'e.dat' } };
        });
        const summary = buildSessionScmSummary(snapshot({ entries: files }))!;
        const result = resolveChangesGlanceFiles(summary, files.length);
        expect(result.remaining).toBe(0);
        expect(result.rows.map(row => [row.name, row.linesAdded, row.linesRemoved])).toEqual([
            ['a.pdf', 0, 0], ['b.png', 0, 0], ['c.mp4', 0, 0], ['d.mp3', 0, 0], ['e.dat', 0, 0], ['f.ts', 12, 4],
        ]);
    });

    it('leads a compact body with the current step and restores source order in a tall body without dropping steps', async () => {
        const planTasks: readonly SessionWorkDisplayItemV1[] = [
            { id: 'done', title: 'Prepared', status: 'complete', kind: 'todo' },
            { id: 'now', title: 'Verifying', status: 'active', kind: 'todo' },
            { id: 'next', title: 'Handing off', status: 'pending', kind: 'todo' },
        ];
        const plan = projectSessionAgentPlan(planTasks, projectSessionTaskProgressV1(planTasks));
        const render = (size: 'small' | 'tall') => <WidgetPresentationProvider value={{ size,
            footprint: { columns: 2, columnSpan: 1, rowSpan: size === 'small' ? 1 : 4,
                width: 'half', height: size === 'small' ? 'compact' : 'tall' } }}>
            <SessionAgentPlanCard plan={plan} agentLabel="Codex" activity="working" presentation="body" testID="sized-plan" />
        </WidgetPresentationProvider>;
        const screen = await renderScreen(render('small'));
        expect(screen.getTextContent().indexOf('Verifying')).toBeLessThan(screen.getTextContent().indexOf('Prepared'));
        expect(screen.getTextContent()).toContain('Handing off');
        await screen.update(render('tall'));
        expect(screen.getTextContent().indexOf('Prepared')).toBeLessThan(screen.getTextContent().indexOf('Verifying'));
    });
});

function entry(path: string, kind: ScmWorkingEntry['kind'], added: number, removed: number): ScmWorkingEntry {
    return {
        path,
        previousPath: null,
        kind,
        includeStatus: ' ',
        pendingStatus: 'M',
        hasIncludedDelta: false,
        hasPendingDelta: true,
        stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: added, pendingRemoved: removed, isBinary: false },
    };
}

function snapshot(overrides: Partial<ScmWorkingSnapshot> = {}): ScmWorkingSnapshot {
    const entries = [
        entry('relay/client.ts', 'modified', 42, 6),
        entry('relay/backoff.ts', 'untracked', 88, 0),
        entry('relay/client.test.ts', 'modified', 118, 3),
        entry('docs/relay.md', 'modified', 12, 2),
        entry('README.md', 'modified', 1, 1),
    ];
    return {
        projectKey: 'machine:/repo',
        fetchedAt: 1_700_000_000_000,
        repo: { isRepo: true, rootPath: '/repo' },
        branch: { head: 'relay-retry', upstream: null, ahead: 0, behind: 0, detached: false },
        stashCount: 0,
        hasConflicts: false,
        entries,
        totals: { includedFiles: 0, pendingFiles: 5, untrackedFiles: 1, includedAdded: 0, includedRemoved: 0, pendingAdded: 261, pendingRemoved: 12 },
        ...overrides,
    };
}

function launchTarget(overrides: Partial<LocalServiceLaunchTarget>): LocalServiceLaunchTarget {
    return {
        id: 'inventory:web',
        source: 'inventory_entry',
        machineId: 'machine-a',
        sessionId: 'session-a',
        title: 'web',
        subtitle: 'localhost:8081',
        confidence: 'high',
        state: 'available',
        actions: ['open'],
        browserTarget: {
            kind: 'externalUrl',
            targetId: 'inventory-loopback:web',
            url: 'http://127.0.0.1:8081/',
            display: { title: 'web', addressLabel: 'localhost:8081' },
        },
        ...overrides,
    } as LocalServiceLaunchTarget;
}

function inventoryRow(id: string, port: number): LocalServiceInventoryRow {
    return {
        id,
        machineId: 'machine-a',
        address: { kind: 'loopback', host: '127.0.0.1', family: 'ipv4' },
        port,
        protocol: 'tcp',
        state: 'listening',
        source: 'detected',
        confidence: 'high',
        provenance: { process: { pid: 400, lineagePids: [400], command: 'vite', cwd: '/repo', redacted: true }, workspace: { path: '/repo', association: 'process_tree' } },
        presentation: { addressLabel: `localhost:${port}`, displayName: id },
    } as LocalServiceInventoryRow;
}

describe('Sized local services', () => {
    it('fits a Home preview and opens the first omitted machine’s Services list', async () => {
        const onOpenList = vi.fn();
        const rows = Array.from({ length: 40 }, (_, index) => ({ id: `row-${index}`, title: `Service ${index}`,
            machineId: `machine-${index}`, machineName: `Machine ${index}`, status: 'running' as const,
            detail: '', openTarget: null }));
        const screen = await renderScreen(<WidgetPresentationProvider value={{ size: 'tall', bodyAllowance: 220,
            footprint: { columns: 2, columnSpan: 1, rowSpan: 4, width: 'half', height: 'tall' } }}>
            <LocalServicesGlanceView testID="fit-services" frameStyle="plain" presentation="body" machineName={null}
                state={{ kind: 'ready', scope: 'app', rows, degraded: [], runningCount: rows.length, listedMachineCount: rows.length }}
                onOpenList={onOpenList} />
        </WidgetPresentationProvider>);
        expect(screen.findByTestId('fit-services.row.row-3')).not.toBeNull();
        expect(screen.findByTestId('fit-services.row.row-4')).toBeNull();
        await screen.pressByTestIdAsync('fit-services.more');
        expect(onOpenList).toHaveBeenCalledWith('machine-4');
        await screen.unmount();
    });

    it('leads a Home card with how many services run and on which machine, over one mast per running service that opens it', async () => {
        const { WidgetSummary } = await import('@/components/widgets/frame/WidgetSummary');
        const open = vi.fn();
        const target = launchTarget({});
        const on = { machineId: 'studio', machineName: 'Studio Mac' };
        const rows = [
            { id: 'shop', title: 'Storefront', detail: ':5173', openTarget: target, status: 'running' as const, ...on },
            { id: 'billing', title: 'Billing API', detail: ':8080', openTarget: null, status: 'running' as const, ...on },
            { id: 'docs', title: 'docs', detail: 'storybook', openTarget: null, status: 'stopped' as const, ...on },
            { id: 'worker', title: 'worker', detail: ':9000', openTarget: null, status: 'starting' as const, ...on },
        ];
        const screen = await renderScreen(<WidgetPresentationProvider value={{ size: 'small', bodyAllowance: 96,
            geometry: { width: 470, height: 144 }, footprint: { columns: 2, columnSpan: 1, rowSpan: 1, width: 'half', height: 'compact' } }}>
            <LocalServicesGlanceView testID="home-services" frameStyle="plain" presentation="body" machineName={null}
                state={{ kind: 'ready', scope: 'app', rows, degraded: [], runningCount: 2, listedMachineCount: 1 }} onOpen={open} />
        </WidgetPresentationProvider>);
        expect(screen.findAllByType(WidgetSummary)[0]?.props).toMatchObject({ figure: '2', unit: 'widgetGlances.runningOn(machine=Studio Mac)',
            sentence: 'widgetGlances.pressOneToOpen' });
        // The masts measure their own width; what each stands for and opens is the composition's.
        const { ListeningMasts } = await import('@happier-dev/plugin-ui/presentation');
        const masts = screen.findAllByType(ListeningMasts)[0]?.props.masts ?? [];
        expect(masts.map((mast: { key: string; detail?: string | null }) => [mast.key, mast.detail]))
            .toEqual([['shop', ':5173'], ['billing', ':8080']]);
        expect(screen.findByTestId('home-services.row.shop')).toBeNull();
        masts[0]?.onPress?.();
        expect(open).toHaveBeenCalledWith(target);
        expect(masts[1]?.onPress).toBeUndefined();
        await screen.unmount();
    });

    it('compacts status into a spoken service row and restores richer status lines without losing facts or Open', async () => {
        const open = vi.fn();
        const target = launchTarget({});
        const state = { kind: 'ready' as const, runningCount: 1, rows: [
            { id: 'web', title: 'web', detail: 'localhost:8081', status: 'running' as const, openTarget: target },
            { id: 'docs', title: 'docs', detail: 'storybook', status: 'stopped' as const, openTarget: null },
        ] };
        const render = (size: 'small' | 'tall') => <WidgetPresentationProvider value={{ size,
            footprint: { columns: 2, columnSpan: 1, rowSpan: size === 'small' ? 1 : 4, width: 'half', height: size === 'small' ? 'compact' : 'tall' } }}>
            <LocalServicesGlanceView testID="sized-services" frameStyle="plain" presentation="body" machineName="Mac" state={state} onOpen={open} />
        </WidgetPresentationProvider>;
        const screen = await renderScreen(render('small'));
        expect(screen.findByTestId('sized-services.row.web')?.props.accessibilityLabel).toBe('web, localhost:8081, localServices.rowStatus.running');
        expect(screen.findByTestId('sized-services.row.web.status')).toBeNull();
        const openControl = screen.findByTestId('sized-services.row.web.open');
        await screen.update(render('tall'));
        expect(screen.findByTestId('sized-services.row.web.status')).not.toBeNull();
        expect(screen.findByTestId('sized-services.row.web.open')).toBe(openControl);
        expect(screen.getTextContent()).toContain('localhost:8081');
        expect(screen.getTextContent()).toContain('storybook');
        expect(screen.getTextContent()).toContain('widgetGlances.notRunning');
        await screen.pressByTestIdAsync('sized-services.row.web.open');
        expect(open).toHaveBeenCalledWith(target);
    });
});

describe('Changes glance', () => {
    it('recomposes compact and tall sizes without losing the real changed total or review action', async () => {
        const summary = buildSessionScmSummary(snapshot())!;
        const review = vi.fn();
        const render = (size: 'small' | 'tall', rowSpan: number) => <WidgetPresentationProvider value={{ size,
            footprint: { columns: 2, columnSpan: 1, rowSpan, height: size === 'small' ? 'compact' : 'tall', width: 'half' } }}>
            <ChangesGlanceView testID="sized-changes" frameStyle="plain" state={{ kind: 'ready', summary }} onReviewChanges={review} />
        </WidgetPresentationProvider>;
        const screen = await renderScreen(render('small', 1));
        expect(screen.findAll(node => node.props?.testID === 'sized-changes.file')).toHaveLength(1);
        expect(screen.getTextContent()).toContain('widgetGlances.moreFiles');
        await screen.update(render('tall', 4));
        expect(screen.findAll(node => node.props?.testID === 'sized-changes.file')).toHaveLength(5);
        await screen.pressByTestIdAsync('sized-changes.open');
        expect(review).toHaveBeenCalledOnce();
    });
    it('offers walkthrough beside review without replacing the review footer', async () => {
        const review = vi.fn();
        const walk = vi.fn();
        const screen = await renderScreen(
            <ChangesGlanceView testID="changes" frameStyle="plain" state={{ kind: 'ready', summary: buildSessionScmSummary(snapshot())! }}
                onReviewChanges={review} onWalkThrough={walk} />,
        );
        await screen.pressByTestIdAsync('changes.secondary-open');
        await screen.pressByTestIdAsync('changes.open');
        expect(walk).toHaveBeenCalledTimes(1);
        expect(review).toHaveBeenCalledTimes(1);
    });

    it('shows the branch, the real changed count and the first files, and says how many more there are', async () => {
        const review = vi.fn();
        const summary = buildSessionScmSummary(snapshot())!;
        const screen = await renderScreen(
            <ChangesGlanceView testID="changes" frameStyle="plain" state={{ kind: 'ready', summary }} onReviewChanges={review} />,
        );
        await flushHookEffects({ cycles: 2 });
        const text = screen.getTextContent();
        expect(text).toContain('relay-retry');
        expect(text).toContain('widgetGlances.changedCount');
        // The first three files in the summary owner's own order; the fourth is left to "N more".
        for (const file of summary.files.slice(0, 3)) expect(text).toContain(file.fileName);
        expect(text).not.toContain(summary.files[3]!.fileName);
        // Five changed, three drawn: the remainder is the real total minus the rows shown.
        expect(screen.findByTestId('changes.more')).toBeTruthy();
        expect(text).toContain('widgetGlances.moreFiles');
        screen.pressByTestId('changes.open');
        expect(review).toHaveBeenCalledTimes(1);
    });

    it('says quietly that the folder is not a Git repository, with nothing to review', async () => {
        const screen = await renderScreen(<ChangesGlanceView testID="changes" frameStyle="plain" state={{ kind: 'notRepo' }} onReviewChanges={vi.fn()} />);
        await flushHookEffects({ cycles: 2 });
        expect(screen.getTextContent()).toContain('widgetGlances.notARepo');
        expect(screen.findByTestId('changes.open')).toBeNull();
    });
});

describe('Local services glance', () => {
    it('counts the running services, offers Open on them, and lists a stopped script as Not running with no action', async () => {
        const rows = buildLocalServiceRows({
            inventoryRows: [inventoryRow('web', 8081), inventoryRow('relay', 3011)],
            launchTargets: [
                launchTarget({ id: 'inventory:web', sourceClass: { kind: 'inventory_entry', inventoryEntryId: 'web' } } as Partial<LocalServiceLaunchTarget>),
                launchTarget({
                    id: 'inventory:relay',
                    title: 'relay',
                    sourceClass: { kind: 'inventory_entry', inventoryEntryId: 'relay' },
                    browserTarget: { kind: 'externalUrl', targetId: 'inventory-loopback:relay', url: 'http://127.0.0.1:3011/', display: { title: 'relay', addressLabel: 'localhost:3011' } },
                } as Partial<LocalServiceLaunchTarget>),
                launchTarget({
                    id: 'package:storybook',
                    source: 'package_script',
                    title: 'storybook',
                    state: 'unavailable',
                    unavailableReason: 'package_script_start_unavailable',
                    actions: [],
                    browserTarget: undefined,
                    sourceClass: { kind: 'package_script', runTargetId: 'storybook', packageName: 'web', scriptName: 'storybook', cwd: '/repo' },
                } as Partial<LocalServiceLaunchTarget>),
            ],
            sessionId: 'session-a',
            scope: 'workspace',
        });
        const open = vi.fn();
        const screen = await renderScreen(
            <LocalServicesGlanceView
                testID="services"
                frameStyle="plain"
                machineName="MacBook Pro"
                state={{ kind: 'ready', rows: resolveLocalServicesGlanceRows(rows), runningCount: selectLocalServiceRunningCount(rows) }}
                onOpen={open}
            />,
        );
        await flushHookEffects({ cycles: 2 });
        const text = screen.getTextContent();
        expect(text).toContain('widgetGlances.runningCount');
        expect(text).toContain('storybook');
        expect(text).toContain('widgetGlances.notRunning');
        expect(screen.findByTestId('services.row.package:storybook.open')).toBeNull();
        screen.pressByTestId('services.row.inventory:web.open');
        expect(open).toHaveBeenCalledTimes(1);
    });

    it('names a starting and a stale service as such and counts only the running one', async () => {
        const rows = buildLocalServiceRows({
            inventoryRows: [],
            launchTargets: (['available', 'starting', 'stale'] as const).map(state => launchTarget({
                id: `inventory:${state}`, title: state, state, sourceClass: { kind: 'inventory_entry', inventoryEntryId: state },
            } as Partial<LocalServiceLaunchTarget>)),
            sessionId: 'session-a',
            scope: 'workspace',
        });
        const runningCount = selectLocalServiceRunningCount(rows);
        expect(runningCount).toBe(1);
        const screen = await renderScreen(<LocalServicesGlanceView testID="services" frameStyle="plain" machineName={null}
            state={{ kind: 'ready', rows: resolveLocalServicesGlanceRows(rows), runningCount }} onOpen={vi.fn()} />);
        await flushHookEffects({ cycles: 2 });
        const spoken = (id: string) => screen.findByTestId(`services.row.inventory:${id}`)?.props.accessibilityLabel;
        expect(spoken('available')).toContain('localServices.rowStatus.running');
        expect(spoken('starting')).toContain('localServices.rowStatus.starting');
        expect(spoken('stale')).toContain('localServices.rowStatus.stale');
    });

    it('says nothing is running in one quiet line when the session runs no service', async () => {
        const screen = await renderScreen(
            <LocalServicesGlanceView testID="services" frameStyle="plain" machineName={null} state={{ kind: 'ready', rows: [], runningCount: 0 }} onOpen={vi.fn()} />,
        );
        await flushHookEffects({ cycles: 2 });
        expect(screen.getTextContent()).toContain('widgetGlances.nothingRunning');
    });

    it('uses one line for empty Home Services and names the missing machine if its services could not be read', async () => {
        const app = (degraded: Extract<React.ComponentProps<typeof LocalServicesGlanceView>['state'], { scope: 'app' }>['degraded'], listedMachineCount = 0) => ({
            kind: 'ready' as const, scope: 'app' as const, rows: [], runningCount: 0, degraded, listedMachineCount });
        const empty = await renderScreen(<LocalServicesGlanceView testID="services" frameStyle="plain" machineName={null} state={app([])} />);
        await flushHookEffects({ cycles: 2 });
        expect(empty.findByTestId('services.empty')?.props).toMatchObject({ numberOfLines: 1, children: 'widgetGlances.appEmptyTitle' });
        const outage = { kind: 'machineOutage' as const, machineId: 'm1',
            outage: { kind: 'offline' as const, sentence: 'studio-mac is offline.' } };
        // An offline machine replaces the promise with the reason, said once.
        const offline = await renderScreen(<LocalServicesGlanceView testID="offline" frameStyle="plain" machineName={null}
            state={app([outage])} />);
        await flushHookEffects({ cycles: 2 });
        expect(offline.findByTestId('offline.empty')?.props).toMatchObject({ numberOfLines: 1, children: outage.outage.sentence });
        const partial = await renderScreen(<LocalServicesGlanceView testID="partial" frameStyle="plain" machineName={null}
            state={app([outage], 1)} />);
        await flushHookEffects({ cycles: 2 });
        expect(partial.findByTestId('partial.empty')?.props).toMatchObject({ numberOfLines: 1, children: outage.outage.sentence });
    });

    it('draws the empty state its neighbours draw in a regular Home card, and keeps one line for a short card or an unread machine', async () => {
        const unread = [{ kind: 'machineOutage' as const, machineId: 'm1', outage: { kind: 'offline' as const, sentence: 'studio-mac is offline.' } }];
        const card = async (testID: string, room: 'small' | 'medium', degraded: typeof unread) => {
            const screen = await renderScreen(<WidgetFrame testID={testID} frameStyle="card" placement="home" mark="hard-drives" title="Local services"
                widgetPresentation={{ size: 'small', footprint: getWidgetSizeFootprintV1('home', room)! }}
                body={{ kind: 'content', children: <LocalServicesGlanceView testID={`${testID}.body`} frameStyle="plain" presentation="body" machineName={null}
                    state={{ kind: 'ready', scope: 'app', rows: [], runningCount: 0, degraded, listedMachineCount: 1 }} /> }} />);
            await flushHookEffects({ cycles: 2 });
            return screen;
        };
        const regular = await card('regular', 'medium', []);
        expect(regular.findByTestId('regular.body.empty-scene')).toBeTruthy();
        expect(regular.getTextContent()).toContain('widgetGlances.appEmptyTitle');
        expect(regular.getTextContent()).toContain('widgetGlances.appEmptyReason');
        const short = await card('short', 'small', []);
        expect(short.findByTestId('short.body.empty-scene')).toBeNull();
        expect(short.findByTestId('short.body.empty')?.props).toMatchObject({ numberOfLines: 1, children: 'widgetGlances.appEmptyTitle' });
        const offline = await card('offline', 'medium', unread);
        expect(offline.findByTestId('offline.body.empty-scene')).toBeNull();
        expect(offline.findByTestId('offline.body.empty')?.props).toMatchObject({ numberOfLines: 1, children: 'studio-mac is offline.' });
    });

    it('starts no machine feed while the Companion only measures its cards', async () => {
        // A measuring pass has no store, no machine and no pane: the glance must not reach for any.
        const screen = await renderScreen(
            <LocalServicesGlance testID="services" sessionId="session-a" serverId="server-a" frameStyle="plain" measurementOnly />,
        );
        await flushHookEffects({ cycles: 2 });
        expect(screen.findByTestId('services.live')).toBeNull();
        expect(screen.findByTestId('services')).toBeTruthy();
    });
});

describe('Pane link row', () => {
    it('opens its pane from the row', async () => {
        const open = vi.fn();
        const screen = await renderScreen(
            <PaneLinkRowView testID="pane" frameStyle="plain" label="Agents" icon="tree-structure" fact="1 running" onOpen={open} />,
        );
        await flushHookEffects({ cycles: 2 });
        expect(screen.getTextContent()).toContain('Agents');
        expect(screen.getTextContent()).toContain('1 running');
        screen.pressByTestId('pane.open');
        expect(open).toHaveBeenCalledTimes(1);
    });
});
