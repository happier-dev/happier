import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { ArtifactCardPreview } from './ArtifactCardPreview';
import type { ArtifactPreview } from './artifactBrowserModel';
import { getWidgetSizeFootprintV1, type WidgetSizeV1 } from '@happier-dev/protocol/widgets';

function boardWidgetPreview(title: string, size: WidgetSizeV1, position?: { x: number; y: number }) {
    const footprint = getWidgetSizeFootprintV1('workBoard', size);
    if (!footprint) throw new Error('WorkBoard preview requires a supported footprint');
    return { title, size, footprint: { columns: footprint.columns, columnSpan: footprint.columnSpan, rowSpan: footprint.rowSpan },
        ...(position ? { position } : {}) };
}

function boardArtifact(preview: Extract<ArtifactPreview, { kind: 'board' }>): React.ComponentProps<typeof ArtifactCardPreview>['artifact'] {
    return { id: 'board', title: 'Board', header: { title: 'Board', kind: 'work-board.v1', v: 1, previewLayout: preview.layout } };
}

async function measurePreview(screen: Awaited<ReturnType<typeof renderScreen>>, summaryHeight?: number) {
    const band = screen.tree.findByTestId('preview');
    if (!band?.props.onLayout) return;
    await act(async () => band.props.onLayout({ nativeEvent: { layout: { height: 128, width: 260, x: 0, y: 0 } } }));
    if (summaryHeight !== undefined) {
        const summary = band.findAll(node => typeof node.type === 'string' && node.props.style?.gap === 6
            && node.props.style?.flexDirection === undefined)[0];
        await act(async () => summary?.props.onLayout({ nativeEvent: { layout: { height: summaryHeight, width: 228, x: 16, y: 14 } } }));
    }
    const rows = () => band.findAll(node => typeof node.type === 'string' && node.props.style?.flexDirection === 'row');
    let measured = 0;
    while (measured < rows().length) {
        const row = rows()[measured]!;
        await act(async () => row.props.onLayout({ nativeEvent: { layout: { height: 16, width: 228, x: 16, y: 14 + measured * 22 } } }));
        measured += 1;
    }
}

describe('ArtifactCardPreview', () => {
    it('names a binary file by its presented kind rather than its MIME identifier', async () => {
        const screen = await renderScreen(<ArtifactCardPreview kind="pdf" artifact={{ id: 'pdf', title: 'Report.pdf', body: {
            blobId: '00000000-0000-4000-8000-000000000001', sha256: 'a'.repeat(64), mime: 'application/pdf', sizeBytes: 605 } }} />);
        try {
            expect(screen.getTextContent()).toContain('PDF document');
            expect(screen.getTextContent()).toContain('605\u00A0B');
            expect(screen.getTextContent()).not.toContain('application/pdf');
        } finally { await screen.unmount(); }
    });
    it('reuses unchanged palette, translated labels and host bindings when a saved preview is reprojected', async () => {
        const preview: Extract<ArtifactPreview, { kind: 'board' }> = { kind: 'board', layout: { mode: 'canvas',
            source: { sections: ['needs_you'], hasFilter: false, pickedCount: 0 },
            widgets: [boardWidgetPreview('Notes', 'full')],
        } };
        const screen = await renderScreen(<ArtifactCardPreview kind="board" artifact={boardArtifact(preview)} />);
        try {
            const first = screen.tree.root.find(node => node.props.preview?.kind === 'board' && node.props.host).props;
            const nextPreview = { ...preview, layout: { ...preview.layout } };
            await screen.update(<ArtifactCardPreview kind="board" artifact={boardArtifact(nextPreview)} />);
            const next = screen.tree.root.find(node => node.props.preview?.kind === 'board' && node.props.host).props;
            expect(next.colors).toBe(first.colors);
            expect(next.boardLabels).toBe(first.boardLabels);
            expect(next.host).toBe(first.host);
            await screen.update(<ArtifactCardPreview kind="board" artifact={boardArtifact({ ...preview, layout: {
                ...preview.layout, widgets: [...preview.layout.widgets, boardWidgetPreview('Links', 'medium')],
            } })} />);
            expect(JSON.stringify(screen.tree.toJSON())).toContain('2 widgets');
        } finally { await screen.unmount(); }
    });
    it('shows the saved Board source names, widget count and layout without widget execution', async () => {
        const screen = await renderScreen(<ArtifactCardPreview testID="preview" kind="board" artifact={boardArtifact({ kind: 'board', layout: {
            mode: 'canvas', source: { sections: ['needs_you', 'my_machines'], hasFilter: true, pickedCount: 7 },
            widgets: [boardWidgetPreview('Notes', 'full', { x: 24, y: 48 }), boardWidgetPreview('Links', 'medium')],
        } })} />);
        try {
            await measurePreview(screen, 36);
            const rendered = JSON.stringify(screen.tree.toJSON());
            for (const label of ['Canvas', 'Needs you', 'My machines', 'Sessions', '2 widgets', 'Notes', 'Links', '(24, 48)']) expect(rendered).toContain(label);
            expect(rendered.indexOf('Notes')).toBeLessThan(rendered.indexOf('Links'));
        } finally { await screen.unmount(); }
    });
    it('shows saved Workflow step labels in their authored order rather than only a generic kind mark', async () => {
        const screen = await renderScreen(<ArtifactCardPreview testID="preview" kind="workflow"
            artifact={{ id: 'workflow', title: 'Workflow', header: { title: 'Workflow', kind: 'workflow-definition.v1',
                previewSteps: ['Read new issues', 'Ask before posting'] } }} />);
        try {
            await measurePreview(screen);
            const rendered = JSON.stringify(screen.tree.toJSON());
            expect(rendered).toContain('Read new issues');
            expect(rendered).toContain('Ask before posting');
            expect(rendered.indexOf('Read new issues')).toBeLessThan(rendered.indexOf('Ask before posting'));
        } finally { await screen.unmount(); }
    });
});

/** Every drawn text in order; a table's cells one by one. */
async function drawnTexts(body: string): Promise<readonly Readonly<{ text: string; right: boolean; bold: boolean }>[]> {
    const screen = await renderScreen(<ArtifactCardPreview testID="preview" kind="document" artifact={{ id: 'doc', title: 'Delivery prices', header: { title: 'Delivery prices' }, body }} />);
    try {
        return screen.tree.findByTestId('preview')!.findAll(node => String(node.type) === 'Text').map(node => {
            const style = Object.assign({}, ...[node.props.style].flat(Infinity));
            return { text: [node.props.children].flat(Infinity).join(''), right: style.textAlign === 'right', bold: style.fontWeight === '600' || /semi/i.test(style.fontFamily ?? '') };
        });
    } finally { await screen.unmount(); }
}

describe('the small picture of a document', () => {
    it('draws a table as a table, with the numbers at the right edge where the document has them there', async () => {
        const drawn = await drawnTexts('Prices since **March**.\n\n| Before | After |\n| --- | ---: |\n| [Standard](https://example.com) | 4.90 |\n| `Express` | **9.90** |\n\nAsk Ada.');
        expect(drawn.map(({ text }) => text)).toEqual(['Prices since March.', 'Before', 'After', 'Standard', '4.90', 'Express', '9.90', 'Ask Ada.']);
        expect(drawn.map(({ right }) => right)).toEqual([false, false, true, false, true, false, true, false]);
        expect(drawn[1]!.bold && drawn[2]!.bold).toBe(true);
        expect(drawn[3]!.bold).toBe(false);
    });
    it('draws the first columns of a very wide table and only the rows the picture holds', async () => {
        const row = (name: string) => `| ${Array.from({ length: 12 }, (_, column) => `${name}${column}`).join(' | ')} |`;
        const drawn = await drawnTexts([row('h'), `|${' --- |'.repeat(12)}`, ...Array.from({ length: 40 }, () => row('c'))].join('\n'));
        expect(drawn.slice(0, 6).map(({ text }) => text)).toEqual(['h0', 'h1', 'h2', 'c0', 'c1', 'c2']);
        expect(drawn.length).toBeLessThan(28);
    });
    it('shows no raw marks: broken tables, cells with headings, code, lists, quotes, links and pictures', async () => {
        const texts = async (body: string) => (await drawnTexts(body)).map(({ text }) => text);
        expect(await texts('| Before | After |\nNothing else')).toEqual(['Before After', 'Nothing else']);
        expect(await texts('| --- | --- |\n| 4.90 | 5.90 |')).toEqual(['4.90 5.90']);
        expect(await texts('| ## Before | |\n|---|---|\n| a \\| b |')).toEqual(['Before', '', 'a | b', '']);
        expect(await texts('```ts\nconst a = "| b |";\n```\nDone')).toEqual(['const a = "| b |";', 'Done']);
        expect(await texts('- [x] Ship **it**\n- See [the plan](https://example.com)\n* Star\n3. Third')).toEqual(
            ['check-square', 'Ship it', '•', 'See the plan', '•', 'Star', '3.', 'Third'].filter(text => text !== 'check-square'));
        expect(await texts('> Quoted\n\n***\n\n![The shop](shop.png)')).toEqual(['Quoted', 'The shop']);
        expect(await texts('Run READY_FLAG || RETRY_FLAG when _needed_, with `MY_APP_PORT`.')).toEqual(['Run READY_FLAG || RETRY_FLAG when needed, with MY_APP_PORT.']);
    });
});
