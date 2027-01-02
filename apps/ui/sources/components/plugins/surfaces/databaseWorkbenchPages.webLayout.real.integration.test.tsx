// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';
import {
    DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1, DATABASE_RELATIONS_LIST_ACTION_ID_V1, DATABASE_ROWS_READ_ACTION_ID_V1,
    DATABASE_SCHEMAS_LIST_ACTION_ID_V1, DATABASE_STATS_READ_ACTION_ID_V1, DATABASE_STRUCTURE_READ_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1,
} from '@happier-dev/database-protocol';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import { PluginError, computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkitExecuteActionInput } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import { renderSurface } from '../../../../../../packages/plugins/database-workbench/src/ui/surface/WorkbenchPage';
import { PluginPageColumnEdges } from '../shared/PluginPageIdentityHeader';
import { pluginPageContentFrameStyle } from '../shared/pluginPageColumn';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
installWebLayoutBridge();
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fixture = createDatabaseDescriptorV1Fixture();
if (fixture.target.kind !== 'worktree') throw new Error('Expected a worktree database');
const { accountId, installationId, projectKey, workspace } = fixture.target;
const descriptor = { ...fixture, label: 'billing_dev', origin: { label: 'web' }, access: { canRead: true, canWrite: false } };
const complete = { complete: true };
const names = (stem: string, count: number) => Array.from({ length: count }, (_unused, index) => `${stem}_${index + 1}`);
const invoices = { schema: 'public', name: 'invoices' };
const RAIL_TABLES = [['customers', '12000'], ['subscriptions', '388000'], ['plans', '9']] as const;
const columns = names('column', 18).map(name => ({ name, nativeType: 'text', semanticType: 'text', nullable: true }));

/** A database with more of everything than one screen holds. */
async function answer({ action, input }: PluginUiTestkitExecuteActionInput) {
    const is = (id: string) => action === databaseActionLocalIdV1(id as never);
    if (is(DATABASE_TARGETS_LIST_ACTION_ID_V1)) return projectNativeJsonValueForTransport({ targets: [descriptor], completeness: complete });
    if (is(DATABASE_SCHEMAS_LIST_ACTION_ID_V1)) return { ok: true, operation: 'schemas.list', schemas: [{ name: 'public' }], completeness: complete };
    if (is(DATABASE_RELATIONS_LIST_ACTION_ID_V1)) return projectNativeJsonValueForTransport({ ok: true, operation: 'relations.list', completeness: complete,
        relations: [...RAIL_TABLES, ...['invoices', ...names('table', 24)].map(name => [name, '40'] as const)]
            .map(([name, estimatedRows]) => ({ relation: { schema: 'public', name }, kind: 'table', estimatedRows })) });
    if (is(DATABASE_STRUCTURE_READ_ACTION_ID_V1)) return projectNativeJsonValueForTransport({ ok: true, operation: 'relation.structure', structure: {
        relation: invoices, kind: 'table', columns: columns.map(column => ({ ...column, generated: false })), primaryKey: ['column_1'],
        foreignKeys: [], incomingForeignKeys: [], capabilities: [],
        indexes: names('index', 8).map(name => ({ name, unique: false, primary: false, columns: [{ kind: 'column', column: 'column_2' }] })) } });
    if (is(DATABASE_ROWS_READ_ACTION_ID_V1)) return projectNativeJsonValueForTransport({ ok: true, operation: 'rows.read', result: { columns,
        rows: names('row', 60).map(row => ({ cells: columns.map(column => ({ type: 'text', value: `${row} ${column.name}` })) })), estimate: '60', completeness: complete } });
    const group = is(DATABASE_STATS_READ_ACTION_ID_V1) ? (input as { request?: { group?: string } }).request?.group : undefined;
    if (group === 'tables' || group === 'indexes') return projectNativeJsonValueForTransport({ ok: true, operation: 'stats.read', observation: {
        v: 1, observedAtMs: 1_797_000_000_000, engineId: descriptor.engine, scope: { database: 'billing_dev' },
        intervalBasis: { bindingKey: 'binding', databaseIdentity: 'billing_dev', selectionKey: group },
        status: 'available', group, coverage: { status: 'complete' }, completeness: complete,
        data: group === 'tables' ? names('stats', 24).map(name => ({ relation: { schema: 'public', name }, estimatedRows: '40' }))
            : names('unused', 8).map(name => ({ name, relation: invoices, unique: false, primary: false, constraint: false, scans: '0' })) } });
    if (is(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1)) return projectNativeJsonValueForTransport({ ok: true, completeness: complete,
        observation: { v: 1, sourceRef: { pluginId: 'happier.database', localId: action },
            sourceScope: { machineId: workspace.machineId, serverId: workspace.serverId }, evidenceIdentity: 'observation-a', kind: 'statements',
            observedWindow: { fromMs: 1_797_000_000_000, toMs: 1_797_000_000_000 }, coverage: { status: 'complete' }, summary: { records: 24 } },
        findings: names('f', 24).map((recordKey, index) => ({ recordKey, reason: 'slow',
            normalizedShape: `TABLE ${recordKey}`, summary: { records: 1, calls: String(1001 + index), totalTimeMs: 225_000 } })) });
    throw new PluginError({ code: 'database_target_unavailable' });
}

/** The page inside the app's own page frame, which clips, at the size the shell leaves it. */
async function openPage(subPath: string, size: Readonly<{ width: number; height: number }>, textScale = 1) {
    const text = JSON.stringify({ descriptor, ownWriteRevision: 0, relationRevisions: [] });
    const digest = `sha256:${computeSha256HexDigest(text)}`;
    return createPluginUiTestkit({
        identity: { instanceId: `cut-${subPath}-${size.width}-${textScale}`, mountNonce: `cut-${subPath}-${size.width}-${textScale}` },
        authorPlugin: { id: 'happier.database', version: '0.0.0' },
        surface: context => <View testID="page-frame" style={[pluginPageContentFrameStyle, { flex: undefined, boxSizing: 'border-box', overflow: 'hidden', ...size }]}>
            <PluginPageColumnEdges>{renderSurface(context)}</PluginPageColumnEdges>
        </View>,
        launchInput: projectNativeJsonValueForTransport({ scope: { kind: 'worktree', accountId, installationId, projectKey, workspace }, descriptor }), subPath,
        surfaceContext: createSurfaceContextFixture({ textScale, mount: { kind: 'destination',
            destination: { pluginId: 'happier.database', localId: 'database-workbench' }, container: 'appPage' }, target: { kind: 'app' } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        handlers: { executeAction: answer, readResource: async () => ({ contentType: 'application/json', digest, bytes: new TextEncoder().encode(text) }),
            watchResource: async () => ({ digest }), deviceState: () => ({ status: 'ready', value: null }), notify: () => {}, setUnsavedChanges: async () => {},
            replacePageLocation: async ({ subPath: next }) => next },
    });
}

/** The boxes between a row and the page frame that hold more than they show, and whether each can be scrolled. */
function overflowingAround(row: Element): readonly Readonly<{ scrolls: boolean; hiddenPx: number }>[] {
    const found = [];
    for (let box = row.parentElement; box !== null; box = box.parentElement) {
        const overflow = getComputedStyle(box).overflowY;
        const hiddenPx = box.scrollHeight - box.offsetHeight;
        if (overflow !== 'visible' && hiddenPx > 1) found.push({ scrolls: overflow === 'auto' || overflow === 'scroll', hiddenPx });
        if (box.getAttribute('data-testid') === 'page-frame') break;
    }
    return found;
}

const withText = (pattern: RegExp) => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="page-frame"] *'))
    .filter(element => Array.from(element.childNodes).some(node => node.nodeType === 3 && pattern.test(node.textContent ?? '')));
const lastWithText = (pattern: RegExp) => withText(pattern).at(-1);

// The room a page has beside the sidebar at 1440×900, and between the phone's bars at 390×844.
const SIZES = [{ width: 1180, height: 840 }, { width: 390, height: 720 }];
const PAGES: readonly Readonly<{ page: string; subPath: string; tab?: string; first?: RegExp; last: RegExp }>[] = [
    { page: 'Overview', subPath: 'overview', last: /^table_24$/u },
    { page: 'Structure', subPath: 'structure/public/invoices', last: /^index_8$/u },
    // These already scroll their own rows: the page must not put a second scroller around them.
    { page: 'Browse', subPath: 'data/public/invoices', last: /^row_\d+ column_1$/u },
    { page: 'Findings', subPath: 'insights', tab: 'Findings', first: /^TABLE f_1$/u, last: /^TABLE f_24$/u },
    { page: 'Tables and indexes', subPath: 'insights', tab: 'Tables and indexes', last: /^stats_24$/u },
    { page: 'Tables and indexes, indexes', subPath: 'insights', tab: 'Tables and indexes', last: /^unused_8$/u },
];

it.each(PAGES.flatMap(page => SIZES.map(size => ({ ...page, ...size }))))('reaches the last row of $page at $width px with one scroll', async ({ page, subPath, tab, first, last, width, height }) => {
    const opened = await openPage(subPath, { width, height });
    try {
        const settle = async () => { for (let tick = 0; tick < 12; tick += 1) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
        const evidence = process.env.HAPPIER_TEST_WEB_LAYOUT_SHOTS;
        const measure = () => measureWebLayout(document.body, { viewport: { width, height }, settle: replay => act(replay),
            ...(evidence ? { screenshotPath: `${evidence}/${page}-${width}.png` } : {}) });
        await settle();
        await measure();
        await settle();
        if (tab !== undefined) { await opened.press(await opened.getByRole('tab', { name: tab })); await settle(); }
        await measure();
        if (first && !lastWithText(last)) {
            // Findings can mount just the current window. Scroll its measured container to reach the last row.
            let scroller = lastWithText(first)?.parentElement;
            while (scroller && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
            expect(scroller).toBeTruthy();
            await act(async () => {
                scroller!.scrollTop = scroller!.scrollHeight - scroller!.offsetHeight;
                scroller!.dispatchEvent(new Event('scroll'));
            });
            await settle();
            await measure();
        }
        const row = lastWithText(last);
        expect(row, document.body.textContent?.slice(0, 1500)).toBeDefined();
        const around = overflowingAround(row!);
        expect(around).toEqual([{ scrolls: true, hiddenPx: expect.any(Number) }]);
    } finally { await opened.dispose(); }
}, 300_000);

/** Whether a text of the rail holds all of its words, and whether it shows inside every box that clips it. */
function railText(pattern: RegExp): Readonly<{ whole: boolean; shown: boolean }> {
    // The page lists its tables a second time beside the rail, which comes first.
    const element = withText(pattern)[0]!;
    const box = element.getBoundingClientRect();
    let shown = box.width > 0 && box.height > 0;
    for (let parent = element.parentElement; parent !== null && shown; parent = parent.parentElement) {
        if (getComputedStyle(parent).overflowY !== 'hidden') continue;
        const frame = parent.getBoundingClientRect();
        shown = box.top < frame.bottom - 1 && box.left < frame.right - 1;
    }
    return { whole: element.offsetWidth > 0 && element.scrollWidth <= element.offsetWidth + 1, shown };
}

it('keeps a table name whole in the rail at 2x text; the row count is what gives way', async () => {
    const size = SIZES[0]!;
    const draw = async (textScale: number) => {
        const opened = await openPage('overview', size, textScale);
        try {
            const settle = async () => { for (let tick = 0; tick < 12; tick += 1) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
            const evidence = process.env.HAPPIER_TEST_WEB_LAYOUT_SHOTS;
            const measure = () => measureWebLayout(document.body, { viewport: size, settle: replay => act(replay),
                ...(evidence ? { screenshotPath: `${evidence}/rail-${textScale}x.png` } : {}) });
            // Larger text widens the rail, which the page answers with another layout pass or two.
            for (let pass = 0; pass < 4; pass += 1) { await settle(); await measure(); }
            return { names: ['customers', 'subscriptions', 'plans'].map(name => railText(new RegExp(`^${name}$`, 'u'))),
                counts: [/^~?388K$/u, /^9$/u].map(railText) };
        } finally { await opened.dispose(); }
    };
    const whole = { whole: true, shown: true };
    expect(await draw(1)).toEqual({ names: [whole, whole, whole], counts: [whole, whole] });
    expect(await draw(2)).toEqual({ names: [whole, whole, whole], counts: [{ whole: true, shown: false }, whole] });
}, 300_000);
