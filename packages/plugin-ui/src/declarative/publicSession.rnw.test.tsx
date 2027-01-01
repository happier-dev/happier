import { act, createElement } from 'react';
import { describe, expect, it } from 'vitest';

import { buildPublicSessionDeclarativeView, mountPublicSessionDeclarative } from '../../../../apps/server/sources/app/api/routes/share/publicDeclarativeViewer.js';
import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { PluginDeclarativeNodeV2Schema } from '@happier-dev/protocol/plugins/contributions/ui/v2';
import { projectWidgetSnapshotPreviewV1, WidgetSnapshotDocumentV1Schema } from '@happier-dev/protocol/widgets';
import { publicSessionDeclarativeDocument as document } from './publicSession.fixture.testSupport.js';
import { createDeclarativeTextResolver } from './declarativeNodes.js';
import { HappierCountedGroups } from '../presentation/data/CountedGroups.js';
import { projectHappierUiEnvironment } from '../environment/projectEnvironment.js';
import { buildArtifactHtmlDocumentV1 } from '@happier-dev/plugin-sdk/ui';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { externalTableVisual, externalChartVisual, externalHtmlVisual, externalHtmlBundle } from '../../fixtures/external-authoring/src/sessionVisuals.js';

describe('public Session portable declarative rendering', () => {
    it('substitutes scalar label data in frozen text and the current surface locale', () => {
        const title = { key: 'review.continue', fallback: 'Continue {count} more · {pullRequest}',
            params: { count: 7, pullRequest: 'example/repository#1' } };
        const root = PluginDeclarativeNodeV2Schema.parse({ kind: 'state', state: 'empty', title });
        const context = createSurfaceContext();
        const mounted = mountThroughReactNativeWeb(createElement('div', null,
            buildPublicSessionDeclarativeView({ version: 1, root }, context.theme)));
        try { expect(mounted.container.textContent).toContain('Continue 7 more · example/repository#1'); }
        finally { mounted.unmount(); }
        const environment = projectHappierUiEnvironment({ ...context,
            translations: { 'review.continue': '{pullRequest} : encore {count}' } });
        expect(createDeclarativeTextResolver(environment.localization.translate)(title))
            .toBe('example/repository#1 : encore 7');
    });
    it('admits and renders source-driven external author visuals through public bundle and Action contracts', () => {
        const schema = getActionSpec('session.board.item.upsert').inputSchema;
        expect(schema.safeParse(externalTableVisual).success).toBe(true);
        expect(schema.safeParse(externalHtmlVisual).success).toBe(true);
        const mounted = mountThroughReactNativeWeb(createElement('div', null,
            buildPublicSessionDeclarativeView(externalTableVisual.item.source.document, createSurfaceContext().theme)));
        try {
            expect(mounted.container.textContent).toContain('Copper');
            expect(mounted.container.textContent).toContain('0.000017');
            expect(mounted.container.querySelectorAll('button, [role="button"]')).toHaveLength(0);
        } finally { mounted.unmount(); }
        const html = buildArtifactHtmlDocumentV1(externalHtmlBundle);
        expect(html).toContain('External author visual');
        expect(html).toContain('Content-Security-Policy');
        expect(html).not.toContain('unsafe-eval');
    });
    it.each([
        { counts: [24, 13, 3, 0], reportedTotal: undefined, total: '40', unit: 1, marks: [24, 13, 3, 0] },
        { counts: [24, 13, 3, 0], reportedTotal: 51, total: '51', unit: 1, marks: [24, 13, 3, 0] },
        { counts: [2140, 312, 3, 0], reportedTotal: undefined, total: '2,455', unit: 50, marks: [43, 7, 1, 0] },
    ])('draws $total in all with exact accessible group counts and $unit per mark', ({ counts, reportedTotal, total, unit, marks }) => {
        const groups = [
            { name: 'Ready', state: 'known', example: 'Unit tests' },
            { name: 'Needs review', state: 'needsYou', example: 'Billing' },
            { name: 'Follow-up', state: 'asks', example: 'Rollout' },
            { name: 'Deferred', state: 'known', example: 'Backlog' },
        ];
        const authored = getActionSpec('session.board.item.upsert').inputSchema.parse({
            ...externalTableVisual,
            item: { ...externalTableVisual.item, source: { kind: 'declarative', document: { version: 1, root: {
                kind: 'countedGroups', label: 'Work items', rows: [],
                ...(reportedTotal === undefined ? {} : { total: reportedTotal }),
                data: { kind: 'value', value: groups.map((group, index) => ({ ...group, count: counts[index] })) },
                name: { path: ['name'], type: 'string' },
                count: { path: ['count'], type: 'number' },
                state: { path: ['state'], type: 'string' },
                example: { path: ['example'], type: 'string' },
            } } } },
        });
        if (authored.item.source.kind !== 'declarative') throw new Error('Expected the admitted counted groups document');
        const mounted = mountThroughReactNativeWeb(createElement('div', null,
            buildPublicSessionDeclarativeView(authored.item.source.document, createSurfaceContext().theme)));
        try {
            const list = mounted.container.querySelector('[role="list"]')!;
            expect(list.getAttribute('aria-label')).toBe(`Work items, ${total} in all`);
            const legend = list.querySelector('[data-testid="plugin-declarative-countedGroups-total"]');
            expect(legend?.textContent).toBe(unit === 1 ? `${total} in all` : `${total} in all · each mark is ${unit}`);
            const rows = [...list.querySelectorAll('[role="listitem"]')];
            expect(rows.map(row => row.getAttribute('aria-label'))).toEqual([
                `Ready, ${counts[0].toLocaleString('en-US')}, I know this, Unit tests`,
                `Needs review, ${counts[1]}, I need you here, Billing`,
                'Follow-up, 3, I’ll ask you, Rollout',
                'Deferred, 0, I know this, Backlog',
            ]);
            // On screen an example stands in quotation marks; its name for assistive technology needs none.
            expect(rows[0].textContent).toContain('“Unit tests”');
            // The SVG packs the marks into one path. Each closed subpath draws one mark.
            expect(rows.map(row => {
                // Every drawing is decoration; the state's check mark is a line, the counted marks are filled.
                for (const drawing of row.querySelectorAll('svg')) expect(drawing.getAttribute('aria-hidden')).toBe('true');
                return [...row.querySelectorAll('svg path[fill]:not([fill="none"])')]
                    .reduce((count, path) => count + (path.getAttribute('d')?.match(/z/giu)?.length ?? 0), 0);
            })).toEqual(marks);
        } finally { mounted.unmount(); }
    });
    it('names the source, says that it still reads instead of a sum, and calls an answered group known', () => {
        const group = { count: 3, example: 'My teapot arrived with a broken lid.', state: 'needsYou' as const };
        const words = { states: { known: 'I know this', needsYou: 'I need you here', asks: 'I’ll ask you' }, knownNow: 'I know this now', reading: 'Reading…',
            total: (count: string) => `${count} in all`, example: (line: string) => `“${line}”`, markUnit: (count: string) => `each mark is ${count}` };
        const draw = (reading?: true) => mountThroughReactNativeWeb(createElement(HappierCountedGroups, { label: 'Questions', sourceName: 'Email', words, theme: createSurfaceContext().theme,
            ...(reading ? { reading } : {}), groups: [
                { ...group, name: 'Waiting', request: { id: 'q1', state: 'pending' } },
                { ...group, name: 'Broken', request: { id: 'q2', state: 'answered' } },
            ] }));
        const read = draw();
        try {
            const list = read.container.querySelector('[role="list"]')!;
            expect(list.getAttribute('aria-label')).toBe('Questions, Email, 6 in all');
            expect(list.textContent).toContain('Email · 6 in all');
            expect([...list.querySelectorAll('[role="listitem"]')].map(row => row.getAttribute('aria-label'))).toEqual([
                'Waiting, 3, I need you here, My teapot arrived with a broken lid.', 'Broken, 3, I know this now, My teapot arrived with a broken lid.']);
        } finally { read.unmount(); }
        const reading = draw(true);
        try {
            expect(reading.container.textContent).toContain('Email · Reading…');
            expect(reading.container.textContent).not.toContain('in all');
        } finally { reading.unmount(); }
    });
    it('renders the authored multi-series chart after snapshot projection while excluding undisplayed data', () => {
        const authored = getActionSpec('session.board.item.upsert').inputSchema.parse({ ...externalChartVisual,
            item: { ...externalChartVisual.item, source: { kind: 'declarative', document: {
                ...externalChartVisual.item.source.document,
                root: { ...externalChartVisual.item.source.document.root, data: { kind: 'value', value:
                    [
                        { day: 'Monday', station: 'North', rain: 0.00004 },
                        { day: 'Tuesday', station: 'South', rain: 0 },
                        { day: 'Wednesday', station: 'North', rain: 3 },
                        { day: 'Monday', station: 'South', rain: 7 },
                    ].map(row => ({ ...row, privateNote: 'undisplayed-secret' })) } },
            } } },
        });
        if (authored.item.source.kind !== 'declarative') throw new Error('Expected the admitted chart document');
        const preview = projectWidgetSnapshotPreviewV1({ document: authored.item.source.document,
            frozenByPath: new Map(), asOf: '2026-10-12T00:00:00.000Z', provenance: [{ label: 'Rainfall measurements' }] });
        expect(preview).not.toBeNull();
        const document = WidgetSnapshotDocumentV1Schema.parse(preview!.document);
        expect(JSON.stringify(document)).not.toContain('undisplayed-secret');
        expect(JSON.stringify(document)).not.toContain('privateNote');
        const mounted = mountThroughReactNativeWeb(createElement('div', null,
            buildPublicSessionDeclarativeView(document, createSurfaceContext().theme)));
        try {
            const chart = mounted.container.querySelector('[data-testid="plugin-declarative-chart"]');
            expect(chart?.getAttribute('aria-label')).toContain('North 0.00004');
            expect(chart?.getAttribute('aria-label')).toContain('South 7');
            act(() => mounted.container.querySelector<HTMLButtonElement>('[data-testid="plugin-declarative-chart-values-toggle"]')!.click());
            const rows = [...mounted.container.querySelectorAll('[data-testid^="plugin-declarative-chart-values-row-"]')]
                .map(row => row.getAttribute('aria-label'));
            expect(rows.map(row => row?.split(':')[0])).toEqual(['Monday', 'Tuesday', 'Wednesday']);
            expect(rows[0]).toEqual(expect.stringContaining('North: 0.00004'));
            expect(rows[0]).toEqual(expect.stringContaining('South: 7'));
            expect(rows[1]).toEqual(expect.stringContaining('North: —'));
            expect(rows[1]).toEqual(expect.stringContaining('South: 0'));
            expect(rows[2]).toEqual(expect.stringContaining('North: 3'));
            expect(rows[2]).toEqual(expect.stringContaining('South: —'));
            expect(mounted.container.textContent).not.toContain('undisplayed-secret');
        } finally { mounted.unmount(); }
    });
    it('writes its plain words in the face of the page around it, not the browser\'s own', () => {
        const { theme } = createSurfaceContext();
        const root = PluginDeclarativeNodeV2Schema.parse({ kind: 'stack', children: [
            { kind: 'text', text: 'Source: Database query' }, { kind: 'status', label: 'Data as of', value: 'noon' },
        ] });
        const mounted = mountThroughReactNativeWeb(createElement('div', null, buildPublicSessionDeclarativeView({ version: 1, root },
            { ...theme, typography: { ...theme.typography, body: { ...theme.typography.body, fontFamily: 'PageFace' } } })));
        try {
            const faces = ['Source: Database query', 'Data as of', 'noon'].map(words => {
                const element = [...mounted.container.querySelectorAll('*')].filter(node => node.textContent === words).at(-1)!;
                return getComputedStyle(element).fontFamily;
            });
            expect(faces).toEqual(['PageFace', 'PageFace', 'PageFace']);
        } finally { mounted.unmount(); }
    });
    it('gives each child of a vertical stack the full width and lets only a horizontal stack wrap', () => {
        const child = { kind: 'state', state: 'empty', title: 'Orders' };
        const mounted = mountThroughReactNativeWeb(createElement('div', null, buildPublicSessionDeclarativeView({ version: 1,
            root: PluginDeclarativeNodeV2Schema.parse({ kind: 'stack', children: [child, { kind: 'stack', direction: 'horizontal', children: [child, child] }] }),
        }, createSurfaceContext().theme)));
        try {
            const stacks = [...mounted.container.querySelectorAll<HTMLElement>('[data-testid="plugin-declarative-stack"]')];
            expect(stacks.map(stack => getComputedStyle(stack).flexWrap)).toEqual(['nowrap', 'wrap']);
        } finally { mounted.unmount(); }
    });
    it('keeps every SQL result column reachable inside a 390 px table', () => {
        const columns = ['label', 'value', 'note'];
        const result = {
            label: 'Long synthetic label for a SQL result',
            value: '-9007199254740993',
            note: 'A note beside the value returned by the saved query',
        };
        const root = PluginDeclarativeNodeV2Schema.parse({ kind: 'table', rows: [],
            data: { kind: 'value', value: [result] },
            columns: columns.map(label => ({ label, field: { path: [label], type: 'string' } })),
        });
        const mounted = mountThroughReactNativeWeb(createElement('div', { style: { width: 390 } },
            buildPublicSessionDeclarativeView({ version: 1, root }, createSurfaceContext().theme)));
        try {
            const table = mounted.container.querySelector('[role="table"]')!;
            const measure = Reflect.get(table, '__reactLayoutHandler') as (event: unknown) => void;
            act(() => measure({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 100 } } }));
            expect([...table.querySelectorAll('[role="columnheader"]')].map(cell => cell.textContent)).toEqual(columns);
            expect([...table.querySelectorAll('[role="cell"]')].map(cell => cell.textContent)).toEqual(Object.values(result));
            const cells = [...table.querySelectorAll('[role="columnheader"], [role="cell"]')];
            const viewport = [...table.querySelectorAll('div')].find(element =>
                ['auto', 'scroll'].includes(getComputedStyle(element).overflowX) && cells.every(cell => element.contains(cell)));
            expect(viewport).toBeDefined();
        } finally { mounted.unmount(); }
    });

    it('renders Markdown, exact table values and state semantics through the portable owner', () => {
        const mounted = mountThroughReactNativeWeb(createElement('div', null,
            buildPublicSessionDeclarativeView(document, createSurfaceContext().theme)));
        try {
            expect(mounted.container.textContent).toContain('**Experiment result**');
            expect(mounted.container.textContent).toContain('Copper');
            expect(mounted.container.textContent).toContain('0.000017');
            expect(mounted.container.querySelector('[role="alert"]')?.textContent).toContain('Source unavailable');
            expect(mounted.container.querySelectorAll('button, [role="button"]')).toHaveLength(0);
        } finally { mounted.unmount(); }
    });

    it('rejects a private Resource source at Session admission and disposes a mounted public body', async () => {
        const privateResource = PluginDeclarativeNodeV2Schema.parse({
            kind: 'metric', label: 'Private spend', value: { path: ['cost'], type: 'number' },
            data: { kind: 'resource', resource: { pluginId: 'com.acme.private', localId: 'spend' },
                inputSchema: { type: 'object', properties: {}, additionalProperties: false },
                outputSchema: { type: 'object', properties: { cost: { type: 'number' } }, required: ['cost'], additionalProperties: false } },
        });
        expect(() => buildPublicSessionDeclarativeView({ version: 1, root: privateResource }, createSurfaceContext().theme)).toThrow();
        const root = globalThis.document.createElement('div');
        globalThis.document.body.append(root);
        let dispose: (() => void) | undefined;
        try {
            await act(async () => { dispose = mountPublicSessionDeclarative(root, document); });
            expect(root.textContent).toContain('Copper');
            act(() => dispose?.());
            dispose = undefined;
            expect(root.childElementCount).toBe(0);
        } finally { act(() => dispose?.()); root.remove(); }
    });
});
