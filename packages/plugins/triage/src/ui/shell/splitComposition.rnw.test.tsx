// @vitest-environment jsdom
import { act } from 'react';
import { pressToolbarMenuItem } from './toolbarMenus.test-support.js';
import { invokeSourcePanelFixtureAction } from '../sourcePanelActions.test-support.js';
import { TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1 } from '../../actions/mountedUiProtocol.js';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, describe, expect, it } from 'vitest';

import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginUiTargetedContributionsV1 } from '@happier-dev/plugin-sdk/ui';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1, TriageSourceDescriptorV1Schema } from '@happier-dev/triage-protocol/v1';

import { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1 } from '../../actions/entryDetailProtocol.js';
import { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1, TriageReobserveEntryResultV1Schema } from '../../actions/reobserveEntryProtocol.js';
import {
    TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1,
    TriageListEntriesResultV1Schema,
    type TriageListEntriesResultV1,
} from '../../actions/listEntriesProtocol.js';
import { TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1 } from '../../actions/savedViewsProtocol.js';
import { TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1 } from '../../actions/userMarksProtocol.js';
import {
    testkitLocator,
    testkitSnapshot,
    testkitViewer,
} from '../../corpus/testkit/observations.test-support.js';
import { renderSurface as renderShellSurface } from '../surface.js';
import { refreshTriageListWindow } from '../window/mountedWindow.js';
import { createTriageEphemeralSharedScopeFixture } from '../window/ephemeralSharedScope.test-support.js';
import {
    TRIAGE_SHELL_DETAIL_REGION_TEST_ID_V1,
    TRIAGE_SHELL_FILL_TEST_ID_V1,
    TRIAGE_SHELL_LIST_REGION_TEST_ID_V1,
} from './root.js';
import { resolveTriageDetailPaneMinimumWidthV1, resolveTriageListPaneMinimumWidthV1 } from './layout.js';

/**
 * `core/SURFACE.md` §2.1's split composition, driven by the shell's own
 * measurement of its fill region.
 *
 * Triage supplies its reading measures to the public ListDetailLayout owner.
 * These cases mount the real surface and supply the one measurement the
 * platform would, keeping the product-level selection and retention contract
 * covered across that shared composition.
 *
 * jsdom ships no `ResizeObserver`, so React Native Web's shared observer never
 * fires here. It does install the author's callback on the real host node under
 * `__reactLayoutHandler` (the same fact `plugin-ui`'s own layout mount asserts),
 * so these cases invoke that installed handler with the measurement the observer
 * would have carried. Everything between it and the rendered composition —
 * the text scaling, both pane minima, the ratio clamp and the render — is the
 * production path.
 */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE = Object.freeze({ pluginId: 'happier.example.source', localId: 'example-forge' });
const INSTANCE = '11111111-1111-4111-8111-111111111111';
const ENTRY_TITLE = 'Replace the duplicated normalizer';

const ENTRY_REF = Object.freeze({
    source: SOURCE,
    kindId: 'pull-request',
    collisionScope: 'example/repository',
    entryId: '17',
});

/**
 * Widths derived from the fixture theme's own type and spacing, not guessed.
 *
 * At `textScale: 1` the fixture's pane minima sum to ~599; at `textScale: 2`
 * they sum to ~1133. `SPLIT_WIDTH` therefore splits at ordinary text and must
 * stack at the largest, which is the exact §2.1 rule that a device breakpoint
 * cannot express.
 */
const SPLIT_WIDTH = 900;
const STACK_WIDTH = 420;

function listResult(): TriageListEntriesResultV1 {
    const observation = {
        sourceInstanceId: INSTANCE,
        observedAtMs: 1_760_000_100_000,
        outcome: {
            kind: 'present',
            locator: testkitLocator(),
            snapshot: testkitSnapshot({ title: ENTRY_TITLE }),
            viewer: testkitViewer({ involvement: ['reviewRequested'] }),
        },
    };
    return TriageListEntriesResultV1Schema.parse({
        v: 1,
        configuredSources: [{
            sourceInstanceId: INSTANCE, configurationRowId: INSTANCE,
            source: SOURCE,
            displayLabel: 'Example account',
            available: true,
        }],
        configuredSourcesStatus: 'complete',
        window: {
            v: 1,
            rows: [{
                entryRef: ENTRY_REF,
                lane: '1-open',
                sortAtMs: 1_760_000_100_000,
                presence: { kind: 'present', observedAtMs: 1_760_000_100_000 },
                attention: {
                    level: 'required',
                    fromSourceInstanceId: INSTANCE,
                    reasonId: 'involvement/review-requested',
                    reasonLabel: 'Review requested',
                },
                selected: { kind: 'selected', sourceInstanceId: INSTANCE, reason: 'onlyPresent' },
                observation,
                otherObservations: [],
                observedByCount: 1,
            }],
            lanes: [{
                sourceInstanceId: INSTANCE,
                source: SOURCE,
                health: { kind: 'walkFinished' },
                exhausted: true,
            }],
            coverage: 'complete',
            assembledAtMs: 1_760_000_100_000,
        },
    });
}

async function executeAction(action: string): Promise<JsonValue> {
    if (action === TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1) {
        return listResult() as unknown as JsonValue;
    }
    if (action === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) {
        return { v: 1, pins: [] };
    }
    if (action === TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1) {
        return { v: 1, availability: 'absent', views: [], revision: 'revision-1' };
    }
    if (action === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) {
        return TriageReobserveEntryResultV1Schema.parse({
            kind: 'observed', entryRef: ENTRY_REF, observation: listResult().window.rows[0]!.observation,
        }) as unknown as JsonValue;
    }
    if (action === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) {
        return { kind: 'unavailable' };
    }
    throw new Error(`unexpected action ${action}`);
}

const mounted: PluginUiTestkit[] = [];

type ShellMountOptions = Readonly<{
    textScale?: number;
    /** The app page's details pane, as the host places a Triage page (`PluginAppPageScreen`). */
    detailsPane?: Readonly<{ available: boolean }>;
    /** The host's page facts: whether Triage's own views column is on screen beside the page. */
    page?: Readonly<{ columnVisible: boolean }>;
    /** The admitted sources the page reads its kinds from. */
    targetedContributions?: PluginUiTargetedContributionsV1;
}>;

const requestedActions: string[] = [];
const pageLocations: string[] = [];

async function mountShell(options: number | ShellMountOptions = {}): Promise<PluginUiTestkit> {
    const { textScale = 1, detailsPane, page, targetedContributions } = typeof options === 'number' ? { textScale: options } : options;
    const ephemeralSharedScope = createTriageEphemeralSharedScopeFixture();
    let fixture!: PluginUiTestkit;
    await act(async () => {
        fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-180', mountNonce: 'fixture-mount-180' },
            authorPlugin: { id: 'happier.triage', version: '0.0.0' },
            surface: renderShellSurface,
            surfaceContext: createSurfaceContextFixture({
                mount: {
                    kind: 'destination',
                    destination: { pluginId: 'happier.triage', localId: 'triage' },
                    container: 'appPage',
                },
                textScale,
                ...(page === undefined ? {} : { page }),
                ...(targetedContributions === undefined ? {} : { targetedContributions }),
            }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true,
                ephemeralSharedScope,
                ...(detailsPane === undefined ? {} : { detailsPane }),
            }),
            handlers: {
                publishCurrentUiContext: () => undefined,
                executeAction: async ({ action, input }) => {
                    requestedActions.push(action);
                    if (action === TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1) {
                        return await invokeSourcePanelFixtureAction(ephemeralSharedScope, action, input, fixture.context, new AbortController().signal);
                    }
                    return await executeAction(action);
                },
                replacePageLocation: ({ subPath }) => {
                    pageLocations.push(subPath);
                    return subPath;
                },
            },
        });
    });
    mounted.push(fixture);
    await act(async () => {
        await refreshTriageListWindow('view', fixture.context.hostApi, ephemeralSharedScope);
    });
    return fixture;
}

type LayoutHandler = (event: Readonly<{
    nativeEvent: Readonly<{ layout: Readonly<{ x: number; y: number; width: number; height: number }> }>;
}>) => void;

/**
 * Supply the measurement React Native Web's own observer would have carried.
 *
 * The handler is read off the mounted host node rather than reached through the
 * surface's props, so a shell that never asked to be measured fails here instead
 * of silently receiving a width nothing in production would have produced.
 */
async function measureFillRegion(width: number): Promise<void> {
    // The Collection measures its stage: the region below the page's own toolbar that holds both panes.
    const node = document.querySelector(`[data-testid="${TRIAGE_SHELL_FILL_TEST_ID_V1}:stage"]`);
    if (node === null) throw new Error('The Triage shell rendered no measured fill region.');
    const handler = (node as unknown as Record<string, unknown>).__reactLayoutHandler;
    if (typeof handler !== 'function') {
        throw new Error('The Triage shell fill region asked for no layout measurement.');
    }
    await act(async () => {
        (handler as LayoutHandler)({
            nativeEvent: { layout: { x: 0, y: 0, width, height: 800 } },
        });
    });
}

async function openTheRow(shell: PluginUiTestkit): Promise<void> {
    await act(async () => {
        await shell.press(await shell.getByRole('button', { name: ENTRY_TITLE }));
    });
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await Promise.resolve(); });
}

/**
 * The list region's own box, read from the DOM rather than through a semantic
 * query — because while a stacked entry is open the whole point is that the
 * region is correctly ABSENT from the accessibility tree, and an assertion that
 * could see it there would be asserting the defect.
 */
function listRegionNode(): HTMLElement {
    const node = document.querySelector(`[data-testid="${TRIAGE_SHELL_LIST_REGION_TEST_ID_V1}"]`);
    if (node === null) throw new Error('The Triage shell rendered no list region.');
    return node as HTMLElement;
}

function fillRegionNode(): HTMLElement {
    const node = document.querySelector(`[data-testid="${TRIAGE_SHELL_FILL_TEST_ID_V1}"]`);
    if (node === null) throw new Error('The Triage shell rendered no fill region.');
    return node as HTMLElement;
}

/** The virtualized collection's own host element — the thing a remount replaces. */
function collectionNode(): Element | null {
    return document.querySelector('[role="grid"]');
}

// A pushed detail names the page its back control returns to (Collection's public backLabel contract).
async function closeTheDetail(shell: PluginUiTestkit, control: 'Close' | 'PRs & Issues' = 'Close'): Promise<void> {
    await act(async () => {
        await shell.press(await shell.getByRole('button', { name: control }));
    });
    await act(async () => { await Promise.resolve(); });
}

afterEach(async () => {
    for (const fixture of mounted.splice(0)) await fixture.dispose();
    requestedActions.length = 0;
    pageLocations.length = 0;
});

describe('the Triage shell composition under its own measurement', () => {
    it('gives the native virtualizer a bounded flex viewport through the shell fill chain', async () => {
        await mountShell();

        const fill = fillRegionNode();
        const listRegion = listRegionNode();
        const collectionBox = collectionNode()?.parentElement as HTMLElement | undefined;
        expect(collectionBox, 'the virtualized collection must have its shared List box').toBeDefined();

        // These are the shrink boundaries that make the SectionList own a real
        // viewport instead of growing the page to its content height.
        expect(fill.style.flexGrow).toBe('1');
        expect(fill.style.minHeight).toBe('0px');
        expect(fill.style.overflowX).toBe('hidden');
        expect(fill.style.overflowY).toBe('hidden');
        expect(listRegion.style.flexGrow).toBe('1');
        expect(listRegion.style.minHeight).toBe('0px');
        // The pane clips on web without creating a second scroll container.
        expect(listRegion.style.overflowX).toBe('clip');
        expect(listRegion.style.overflowY).toBe('clip');
        expect(collectionBox?.style.flexGrow).toBe('1');
        expect(collectionBox?.style.minHeight).toBe('0px');
        expect(collectionBox?.style.overflowX).toBe('hidden');
        expect(collectionBox?.style.overflowY).toBe('hidden');
    });

    it('keeps the list beside the detail once the measured region can honour both pane minima', async () => {
        const shell = await mountShell();
        await measureFillRegion(SPLIT_WIDTH);

        await openTheRow(shell);

        // The selected entry is open — Close belongs to the detail header and
        // to nothing else on this page.
        await expect(shell.getByRole('button', { name: 'Close' })).resolves.toBeDefined();
        // ...and the list it was opened FROM is still on screen and still
        // selectable. Replacing the page at this width loses the reader's scroll
        // position and their place in the queue they were working through.
        await expect(shell.getByRole('button', { name: ENTRY_TITLE })).resolves.toBeDefined();
    });

    it('stacks — replacing the list — when the measured region cannot honour both minima', async () => {
        const shell = await mountShell();
        await measureFillRegion(STACK_WIDTH);

        await openTheRow(shell);

        await expect(shell.getByRole('button', { name: 'PRs & Issues' })).resolves.toBeDefined();
        // §2.1's stacked rule: the selection replaces the list rather than
        // appearing beside it, and the list is not duplicated underneath.
        await expect(shell.queryByRole('button', { name: ENTRY_TITLE })).resolves.toBeUndefined();
    });

    it('splits only once both readable panes fit side by side', async () => {
        // The panes meet at a hairline, not a gutter, so the two minima are the whole requirement.
        const shell = await mountShell();
        const { theme } = createSurfaceContextFixture();
        const input = { type: theme.typography, spacing: theme.spacing };
        const justTooNarrow = resolveTriageListPaneMinimumWidthV1(input)
            + resolveTriageDetailPaneMinimumWidthV1(input) - 1;
        await measureFillRegion(justTooNarrow);

        await openTheRow(shell);

        await expect(shell.getByRole('button', { name: 'PRs & Issues' })).resolves.toBeDefined();
        await expect(shell.queryByRole('button', { name: ENTRY_TITLE })).resolves.toBeUndefined();
    });

    it('stacks until it has actually been measured, rather than guessing a desktop width', async () => {
        // No measurement at all: the platform has not laid the region out yet.
        // Splitting here would be the device guess §2.1 forbids, and on a phone
        // it would clip both panes on the very first frame.
        const shell = await mountShell();

        await openTheRow(shell);

        await expect(shell.getByRole('button', { name: 'PRs & Issues' })).resolves.toBeDefined();
        await expect(shell.queryByRole('button', { name: ENTRY_TITLE })).resolves.toBeUndefined();
    });

    it('crosses back to stacked on accessibility text alone, at one unchanged measured width', async () => {
        const shell = await mountShell(2);
        // The SAME width that splits at ordinary text. The panes no longer fit
        // the reader's own type size, so the composition — not the type — gives.
        await measureFillRegion(SPLIT_WIDTH);

        await openTheRow(shell);

        await expect(shell.getByRole('button', { name: 'PRs & Issues' })).resolves.toBeDefined();
        await expect(shell.queryByRole('button', { name: ENTRY_TITLE })).resolves.toBeUndefined();
    });

    it('keeps the stacked list MOUNTED rather than tearing it out of the tree', async () => {
        const shell = await mountShell();
        await measureFillRegion(STACK_WIDTH);
        const collection = collectionNode();
        expect(collection, 'the shell must mount a virtualized collection').not.toBeNull();

        await openTheRow(shell);

        // §2.1's stacked rule is about the SCREEN: the entry owns the region and
        // the list is not duplicated underneath it. It is not a rule about the
        // React tree, and answering it by unmounting throws away the very state
        // the split arm keeps — the collection instance, its virtualizer window,
        // the row the reader's keyboard was on, their place in the queue. On a
        // phone, the only composition that ever stacks, that is every reader.
        expect(listRegionNode().style.display).toBe('none');
        expect(collectionNode()).toBe(collection);
        // Hidden is hidden: no announcement, no tab stop, nothing to press.
        await expect(shell.queryByRole('button', { name: ENTRY_TITLE })).resolves.toBeUndefined();

        await closeTheDetail(shell, 'PRs & Issues');

        // The reader comes back to the list they left, not a rebuilt one.
        expect(collectionNode()).toBe(collection);
        expect(listRegionNode().style.display).toBe('');
        await expect(shell.getByRole('button', { name: ENTRY_TITLE })).resolves.toBeDefined();
    });

    it('brings the list back beside an already-open entry when the region grows', async () => {
        const shell = await mountShell();
        await measureFillRegion(STACK_WIDTH);
        await openTheRow(shell);
        // Stacked: the entry has the whole region.
        await expect(shell.queryByRole('button', { name: ENTRY_TITLE })).resolves.toBeUndefined();

        // The window is widened — a resize, a rotation, or the reader closing a
        // sidebar — with the entry still open.
        await measureFillRegion(SPLIT_WIDTH);

        // §2.1: the composition crosses without the reader losing what they had
        // open. Recomputing the composition must not clear the selection, and
        // the list has to come back beside it rather than instead of it.
        await expect(shell.getByRole('button', { name: 'Close' })).resolves.toBeDefined();
        await expect(shell.getByRole('button', { name: ENTRY_TITLE })).resolves.toBeDefined();
    });
});

/**
 * Shell extensibility O8 (`shell-extensibility.md` §3.4): on its app page Triage opens an entry in the page's app
 * details pane — the host pane drawn beside the page, OUTSIDE the plugin's React tree — through the Collection's one
 * `renderDetail`. The table narrows beneath it and keeps the entry selected; where no pane is beside the page the
 * detail is pushed inside the page. There is no in-page split on a page the host placed in a pane host.
 */
const DESKTOP_WIDTH = 1440;
const PHONE_WIDTH = 390;

/** The host's pane, beside the page; `null` while nothing is open in it. */
function detailsPaneNode(): HTMLElement | null {
    return document.querySelector<HTMLElement>('[role="group"][aria-label="Details pane"]');
}

/**
 * The table's column header titles. The title column is the order menu's trigger (a real control, named
 * "Entry: Newest" for assistive tech); the other titles are presentation, hidden from assistive tech, as each row says it.
 */
function columnTitles(): string[] {
    const trigger = listRegionNode().querySelector<HTMLElement>(`[data-testid="${TRIAGE_SHELL_FILL_TEST_ID_V1}:sort:title"]`);
    if (trigger === null) return [];
    const title = (trigger.getAttribute('aria-label') ?? '').split(':')[0]!;
    const row = trigger.closest('[aria-sort]')?.parentElement ?? null;
    const others = [...(row?.querySelectorAll('[aria-hidden="true"] [dir="auto"], [aria-hidden="true"][dir="auto"]') ?? [])]
        .map((node) => node.textContent ?? '');
    return [title, ...others];
}

/** The entry's list row element — its own node, whichever composition holds it. */
function entryRowNode(): HTMLElement | null {
    return document.querySelector<HTMLElement>(`[data-testid^="triage-entry-row:"]`);
}

/**
 * The open entry, as the page holds it: its location names the entry. (In Triage's multi-selectable table
 * `aria-selected` is the bulk selection; the open entry keeps the row's tab stop and its location.)
 */
function openEntryInLocation(): boolean {
    return pageLocations.at(-1)?.includes('17') === true;
}

describe('the Triage entry detail in the host details pane', () => {
    it('opens the entry in the pane beside the two-line list, with the entry kept selected and the plugin context intact', async () => {
        const shell = await mountShell({ detailsPane: { available: true } });
        await measureFillRegion(DESKTOP_WIDTH);
        const wideColumns = columnTitles();
        expect(wideColumns).toContain('Entry');

        await openTheRow(shell);

        const pane = detailsPaneNode();
        expect(pane, 'the entry opens in the host details pane').not.toBeNull();
        // The detail lives in the pane: its heading and the shared pane's close control, and the read it made there
        // through the plugin's Host API — the context the pane carries across (a lost context throws instead).
        expect(pane?.textContent).toContain(ENTRY_TITLE);
        expect(pane?.querySelector('[aria-label="Close details"]')).not.toBeNull();
        expect(requestedActions).toContain(TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1);
        // Nothing of it stays in the page: no in-page split, no second copy.
        expect(document.querySelectorAll('[aria-label="Close details"]')).toHaveLength(1);
        expect(document.querySelector(`[data-testid="${TRIAGE_SHELL_DETAIL_REGION_TEST_ID_V1}"]`)?.textContent ?? '').toBe('');
        // The rows stay on screen beside it as the two-line list (the lab's Desk list beside its detail, not a
        // squeezed table), with the entry selected; the location names it.
        expect(listRegionNode().style.display).toBe('');
        expect(columnTitles()).not.toEqual(wideColumns);
        expect(listRegionNode().textContent).toContain(ENTRY_TITLE);
        expect(openEntryInLocation()).toBe(true);

        // The pane docks and the page narrows: still the list, and the selection holds.
        await measureFillRegion(SPLIT_WIDTH - 300);
        expect(listRegionNode().textContent).toContain(ENTRY_TITLE);
        expect(openEntryInLocation()).toBe(true);
        expect(detailsPaneNode()?.textContent).toContain(ENTRY_TITLE);
    });

    it('closes from the pane: the location drops the entry and focus returns to its row', async () => {
        const shell = await mountShell({ detailsPane: { available: true } });
        await measureFillRegion(DESKTOP_WIDTH);
        await openTheRow(shell);
        const openedAt = pageLocations.at(-1);

        // The host's own close (its close control, or Escape, which the host routes to the same close).
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Close details' }));
        });
        await act(async () => { await Promise.resolve(); });

        expect(detailsPaneNode()).toBeNull();
        expect(pageLocations.at(-1)).not.toBe(openedAt);
        expect(openEntryInLocation()).toBe(false);
        const row = entryRowNode();
        expect(row).not.toBeNull();
        expect(row?.contains(document.activeElement)).toBe(true);
    });

    it('keeps every lane of the board on screen when only one of them has entries', async () => {
        // A status board is read by position: an empty "Needs you" is the good news, and a board that drops it
        // reflows the remaining lane across the page into a list of wide cards.
        const shell = await mountShell({ detailsPane: { available: true } });
        await measureFillRegion(DESKTOP_WIDTH);

        await pressToolbarMenuItem(shell, 'View', 'menuitemradio', 'Board');
        const lanes = [...document.querySelectorAll('[data-testid*=":column:"]')]
            .map((column) => column.getAttribute('data-testid')?.split(':column:')[1]);
        // Pinned is the reader's own lane: it appears once something is pinned, never as an empty column.
        expect(lanes).toEqual(['needsYou', 'withAgent', 'inReview', 'everythingElse']);
    });

    it('opens a board card into the same pane, the board staying on screen', async () => {
        const shell = await mountShell({ detailsPane: { available: true } });
        await measureFillRegion(DESKTOP_WIDTH);

        await pressToolbarMenuItem(shell, 'View', 'menuitemradio', 'Board');
        const boardCollection = collectionNode();
        expect(boardCollection).not.toBeNull();
        await openTheRow(shell);

        expect(detailsPaneNode()?.textContent).toContain(ENTRY_TITLE);
        expect(collectionNode()).toBe(boardCollection);
        await expect(shell.getByRole('button', { name: ENTRY_TITLE })).resolves.toBeDefined();

        // Back to List: the same open entry, still in the pane, beside the table.
        await pressToolbarMenuItem(shell, 'View', 'menuitemradio', 'List');
        expect(collectionNode()).not.toBeNull();
        expect(detailsPaneNode()?.textContent).toContain(ENTRY_TITLE);
    });

    it('pushes the detail inside the page where no pane is beside it (a phone)', async () => {
        const shell = await mountShell({ detailsPane: { available: false } });
        await measureFillRegion(PHONE_WIDTH);

        await openTheRow(shell);

        expect(detailsPaneNode()).toBeNull();
        await expect(shell.getByRole('button', { name: 'PRs & Issues' })).resolves.toBeDefined();
        expect(listRegionNode().style.display).toBe('none');

        await closeTheDetail(shell, 'PRs & Issues');
        await expect(shell.getByRole('button', { name: ENTRY_TITLE })).resolves.toBeDefined();
    });

    it('pushes rather than splitting in the page when side panes are turned off, however wide the page', async () => {
        const shell = await mountShell({ detailsPane: { available: false } });
        await measureFillRegion(DESKTOP_WIDTH);

        await openTheRow(shell);

        // The page's pane host decides where details go; with its pane off there is no second, in-page geometry.
        expect(detailsPaneNode()).toBeNull();
        await expect(shell.getByRole('button', { name: 'PRs & Issues' })).resolves.toBeDefined();
        expect(listRegionNode().style.display).toBe('none');
        await expect(shell.queryByRole('button', { name: ENTRY_TITLE })).resolves.toBeUndefined();
    });

    it('keeps the list page beside its own views column and opens the entry in the same pane', async () => {
        // `page.columnVisible` (channels-integration): Triage's column lists saved views, so its page stays the
        // Collection whether or not the column is on screen — no selection prompt replaces it.
        const shell = await mountShell({ detailsPane: { available: true }, page: { columnVisible: true } });
        await measureFillRegion(DESKTOP_WIDTH);
        expect(columnTitles()).toContain('Entry');

        await openTheRow(shell);

        expect(detailsPaneNode()?.textContent).toContain(ENTRY_TITLE);
        expect(openEntryInLocation()).toBe(true);
    });
});

/**
 * The page that opens a detail decides where a tabbed issue's task controls sit (lab merged-detail-issue): on
 * PRs & Issues the work leads and the status change waits in ⋯. The host pane draws the detail outside the page's
 * tree, so the decision must travel with the one `renderDetail`, the same for the pane and the pushed page.
 */
function tabbedTaskSource(): PluginUiTargetedContributionsV1 {
    const protocol = { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 };
    const contributor = { pluginId: SOURCE.pluginId, contributionId: SOURCE.localId, occurrenceId: 'source-one',
        sourceCustody: { kind: 'development' as const, registeredRootId: 'task-source' } };
    return {
        target: { pluginId: 'happier.triage', occurrenceId: 'triage-one', sourceCustody: { kind: 'development', registeredRootId: 'triage-source' } },
        points: [{ pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocols: [{ protocol, contributions: [{
            contributor, protocol,
            descriptor: TriageSourceDescriptorV1Schema.parse({ ...createTriageSourceV1Fixture().descriptor,
                kinds: [{ id: ENTRY_REF.kindId, task: true, workflowSubject: 'issue', displayName: 'Issue',
                    detailTabs: [{ kind: 'shared', id: 'overview' }],
                    taskCapabilities: { editFields: ['labelIds'], transitions: [
                        { id: 'close', label: 'Closed', state: { presentation: 'resolved', nativeLabel: 'Closed', completionReason: 'completed' } },
                    ] } }] }),
            operations: ['edit', 'get', 'transition'].map((role) => ({ point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol },
                contributor, role, action: { pluginId: SOURCE.pluginId, localId: role } })),
            surfaces: [],
        }] }] }],
    };
}

describe('the PRs & Issues placement of a task issue\'s controls', () => {
    it.each([
        ['in the host details pane', { available: true }, DESKTOP_WIDTH],
        ['in the pushed page', { available: false }, PHONE_WIDTH],
    // Lab polish-1130 §2 (owner-approved 11-30 (5); delta check 30 R2a): the issue's state leads its action row on
    // PRs & Issues as on Tasks, before the work, in the pane and pushed alike.
    ] as const)('leads the action row with the issue\'s state %s, before the work', async (_where, detailsPane, width) => {
        const shell = await mountShell({ detailsPane, targetedContributions: tabbedTaskSource() });
        await measureFillRegion(width);
        await openTheRow(shell);
        const detail = detailsPane.available ? detailsPaneNode() : document.body;
        expect(detail?.textContent).toContain(ENTRY_TITLE);
        expect(detail?.querySelectorAll('[aria-label="Change status, Open"]')).toHaveLength(1);
    });
});
