import { expect, it, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1, writeZipEntriesV1 } from '@happier-dev/plugin-sdk/resources';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { DesignSystemV1Schema } from '../artifacts/designSystemV1.js';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from './designActionIds.js';
import { designActions } from './designActions.js';
import { designFigmaImportActions } from './designFigmaImportActions.js';

// Exercise the real Account Action and native Artifact boundary without activating unrelated contributions.
const plugin = definePlugin({ id: DESIGN_PLUGIN_ID, version: '0.0.0', actions: {
    [DESIGN_ACTION_IDS.create]: designActions[DESIGN_ACTION_IDS.create],
    ...designFigmaImportActions,
} });

const red = { r: 1, g: 0, b: 0, a: 1 };
const design = {
    name: 'Checkout', version: '42',
    styles: { 'style:color': { name: 'Brand/Primary', styleType: 'FILL' } },
    document: { id: '0:0', type: 'DOCUMENT', name: 'Document', children: [
        { id: '0:1', type: 'CANVAS', name: 'Checkout page', children: [
            { id: '1:1', type: 'FRAME', name: 'Checkout card',
                absoluteBoundingBox: { x: 200, y: 120, width: 390, height: 240 },
                layoutMode: 'VERTICAL', paddingTop: 16, paddingRight: 20, itemSpacing: 12, clipsContent: true,
                children: [
                    { id: '1:2', type: 'TEXT', name: 'Heading', characters: '<Confirm>',
                        style: { fontFamily: 'Inter', fontWeight: 700, fontSize: 24, lineHeightPx: 28 },
                        fills: [{ type: 'SOLID', color: red }], styles: { fill: 'style:color' } },
                    { id: '1:3', type: 'RECTANGLE', name: 'Thumbnail', cornerRadius: 12, opacity: 0.8,
                        fills: [{ type: 'IMAGE', imageRef: 'https://private.example/picture.png' }],
                        strokes: [{ type: 'SOLID', color: red }], strokeWeight: 2, strokeAlign: 'INSIDE',
                        effects: [{ type: 'DROP_SHADOW', offset: { x: 1, y: 2 }, color: { ...red, a: 0.25 }, radius: 4, spread: 0 }] },
                    { id: '1:4', type: 'VECTOR', name: 'Check mark', size: { x: 20, y: 10 },
                        fills: [{ type: 'SOLID', color: red }], fillGeometry: [{ path: 'M 0 0 L 20 10 Z', windingRule: 'NONZERO' }] },
                    { id: '1:5', type: 'ELLIPSE', name: 'Indicator', absoluteBoundingBox: { x: 210, y: 128, width: 16, height: 16 },
                        fills: [{ type: 'SOLID', color: red }] },
                    { id: '1:6', type: 'COMPONENT', name: 'Button', children: [
                        { id: '1:7', type: 'INSTANCE', name: 'Button instance', componentId: '4:5', children: [
                            { id: '1:8', type: 'GROUP', name: 'Content', children: [] },
                        ] },
                    ] },
                ],
            },
            { id: '2:1', type: 'FRAME', name: 'Payment summary',
                absoluteBoundingBox: { x: 620, y: 120, width: 1440, height: 900 },
                fills: [{ type: 'SOLID', color: red }], styles: { fill: 'style:color' },
                children: [{ id: '2:2', type: 'TEXT', characters: 'Review payment' }],
            },
        ] },
    ] },
};

const revision = { headerVersion: 1, bodyVersion: 1 };
const accountScope = { serverId: 'home', accountId: 'requester' };
const restSource = { kind: 'figma-rest-json', text: JSON.stringify(design) } as const;

async function startFixture(failWrite = false) {
    const writes: unknown[] = [];
    const actions = {
        async execute(id: string, value: unknown) {
            if (id !== 'artifact.create') throw new Error(`Unexpected native Action ${id}`);
            writes.push(ArtifactActionInputSchemasV1[id].parse(value));
            if (failWrite) throw new PluginError({ code: 'artifact_forbidden', message: 'Artifact creation denied' });
            return ArtifactActionOutputSchemasV1[id].parse({ artifactId: 'imported-work', revision });
        },
    } as ActionsService;
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { actions } });
    return {
        writes,
        createWork: () => kit.invokeAction(DESIGN_ACTION_IDS.create, { title: 'Control' }, { accountScope }),
        invoke(source: { kind: 'figma-rest-json'; text: string } | { kind: 'fig-file'; base64: string }) {
            return kit.invokeAction(DESIGN_ACTION_IDS.importFigma, { source, projectKey: 'checkout' }, { accountScope });
        },
        dispose: () => kit.dispose(),
    };
}

it('imports independent REST frames and their shared style into one private Work, with explicit asset loss', async () => {
    const fixture = await startFixture();
    try {
        await expect(fixture.createWork()).resolves.toMatchObject({ artifactId: 'imported-work', revision });
        expect(fixture.writes).toHaveLength(1);
        fixture.writes.length = 0;
        const result = await fixture.invoke(restSource);
        expect(result).toMatchObject({ artifactId: 'imported-work', revision, diagnostics: expect.arrayContaining([
            expect.objectContaining({ code: 'external_asset_omitted', sourceNodeId: '1:3' }),
            expect.objectContaining({ code: 'component_instance_detached', sourceNodeId: '1:7' }),
        ]) });
        const { designSystem } = result as { designSystem: unknown };
        expect(DesignSystemV1Schema.parse(designSystem)).toMatchObject({ tokenModes: [{ tokens: { '--sc-brand-primary': '#ff0000' } }],
            provenance: [{ source: 'figma', revision: '42' }], assets: [] });
        expect(fixture.writes).toEqual([{ header: { kind: 'design_work.v1', title: 'Checkout' }, filing: { projectKey: 'checkout' }, body: expect.any(String) }]);
        const saved = fixture.writes[0] as { body: string };
        const work = DesignWorkV1Schema.parse(JSON.parse(saved.body));
        expect(work.assets).toEqual([]);
        expect(work.viewports).toEqual([expect.objectContaining({ name: 'Checkout card', width: 390, height: 240 }),
            expect.objectContaining({ name: 'Payment summary', width: 1440, height: 900 })]);
        const [frame, summary] = Object.values(work.frames);
        expect([frame?.viewportId, summary?.viewportId]).toEqual(work.viewports.map(viewport => viewport.id));
        expect(Object.values(summary!.layerTree.nodes)).toEqual(expect.arrayContaining([
            { kind: 'text', text: 'Review payment' },
            expect.objectContaining({ styles: expect.objectContaining({ 'background-color': '#ff0000' }) }),
        ]));
        expect(work.themeModes[0]?.tokens).toEqual({ '--sc-brand-primary': '#ff0000' });
        expect(Object.values(frame!.layerTree.nodes)).toEqual(expect.arrayContaining([
            expect.objectContaining({ styles: expect.objectContaining({ display: 'flex', 'flex-direction': 'column', 'padding-top': '16px', gap: '12px', overflow: 'hidden' }) }),
            expect.objectContaining({ styles: expect.objectContaining({ 'font-family': '"Inter"', 'font-size': '24px', 'font-weight': '700', 'line-height': '28px', color: '#ff0000' }) }),
            { kind: 'text', text: '<Confirm>' },
            expect.objectContaining({ styles: expect.objectContaining({ 'border-radius': '12px', opacity: '0.8', 'border-width': '2px', 'box-shadow': expect.stringContaining('4px') }) }),
            expect.objectContaining({ tag: 'path', attributes: expect.objectContaining({ d: 'M 0 0 L 20 10 Z' }) }),
            expect.objectContaining({ styles: expect.objectContaining({ 'border-radius': '50%' }) }),
        ]));
        expect(saved.body).not.toContain('private.example');
        await fixture.invoke({ kind: 'fig-file', base64: Buffer.from(restSource.text, 'utf8').toString('base64') });
        expect(fixture.writes[1]).toEqual(fixture.writes[0]);
    } finally { await fixture.dispose(); }
});

it('refuses malformed and proprietary input without creating a partial Work', async () => {
    const fixture = await startFixture();
    try {
        await expect(fixture.invoke({ kind: 'figma-rest-json', text: '{' })).rejects.toMatchObject({ code: 'design_figma_invalid_document' });
        await expect(fixture.invoke({ kind: 'figma-rest-json', text: JSON.stringify({ document: { type: 'DOCUMENT', id: '0:0', children: [null] } }) }))
            .rejects.toMatchObject({ code: 'design_figma_invalid_document' });
        await expect(fixture.invoke({ kind: 'fig-file', base64: Buffer.from('fig-kiwi\u0000\u0000', 'utf8').toString('base64') }))
            .rejects.toMatchObject({ code: 'design_figma_binary_unsupported' });
        expect(fixture.writes).toEqual([]);
    } finally { await fixture.dispose(); }
});

it('preserves the Artifact refusal and makes only one write attempt', async () => {
    const fixture = await startFixture(true);
    try {
        await expect(fixture.invoke(restSource)).rejects.toMatchObject({ code: 'artifact_forbidden' });
        expect(fixture.writes).toHaveLength(1);
    } finally { await fixture.dispose(); }
});

/** A .fig container: the REST document beside one auxiliary entry, stored as Figma stores its images. */
async function figArchive(auxiliaryPath: string) {
    const bytes = (text: string) => new TextEncoder().encode(text);
    return encodeBase64(await writeZipEntriesV1([
        { path: 'document.json', bytes: bytes(JSON.stringify({ document: { id: '0:0', type: 'DOCUMENT', children: [
            { type: 'CANVAS', id: '0:1', children: [{ id: '1:1', type: 'TEXT', characters: 'Archive copy' }] },
        ] } })) },
        { path: auxiliaryPath, bytes: bytes('<svg><script>alert(1)</script></svg>') },
    ]));
}

it('imports only the document entry in a supported archive', async () => {
    const fixture = await startFixture();
    try {
        await expect(fixture.invoke({ kind: 'fig-file', base64: await figArchive('images/ignored-image.svg') })).resolves.toMatchObject({
            diagnostics: [{ code: 'archive_assets_omitted' }],
        });
        expect(fixture.writes).toHaveLength(1);
        const { body } = fixture.writes[0] as { body: string };
        expect(body).toContain('Archive copy');
        expect(body).not.toContain('ignored-image');
        expect(body).not.toContain('alert(1)');
    } finally { await fixture.dispose(); }
});

it('refuses an archive that names an entry outside itself', async () => {
    const fixture = await startFixture();
    try {
        await expect(fixture.invoke({ kind: 'fig-file', base64: await figArchive('../ignored-image.svg') }))
            .rejects.toMatchObject({ code: 'design_figma_invalid_document' });
        expect(fixture.writes).toEqual([]);
    } finally { await fixture.dispose(); }
});

it('imports selected REST node documents and their local styles', async () => {
    const fixture = await startFixture();
    try {
        const frame = design.document.children[0]!.children[0]!;
        const text = JSON.stringify({ nodes: { '1:1': { document: frame, styles: design.styles }, missing: null } });
        await expect(fixture.invoke({ kind: 'figma-rest-json', text })).resolves.toMatchObject({
            designSystem: { tokenModes: [{ tokens: { '--sc-brand-primary': '#ff0000' } }] },
        });
        expect(fixture.writes).toHaveLength(1);
    } finally { await fixture.dispose(); }
});

it('allocates colliding style names with work proportional to the imported styles', async () => {
    const fixture = await startFixture();
    const styleCount = 128;
    const styles: Record<string, { name: string }> = {};
    const children = Array.from({ length: styleCount }, (_, index) => {
        const id = `style-${index}`;
        styles[id] = { name: index === 1 ? 'Shared/Color 3' : 'Shared/Color' };
        const color = { r: (index === 4 ? 1 : index) / 255, g: 0, b: 0 };
        return { id: `layer-${index}`, type: 'RECTANGLE', styles: { fill: id }, fills: [{ type: 'SOLID', color }] };
    });
    const text = JSON.stringify({ styles, document: { id: 'page', type: 'CANVAS', children } });
    let tokenLookups = 0;
    const hasOwn = Object.hasOwn;
    // Observe the real key lookups while preserving the language primitive and the import path.
    const observeTokenLookups = vi.spyOn(Object, 'hasOwn').mockImplementation((object, key) => {
        if (typeof key === 'string' && key.startsWith('--sc-shared-color')) tokenLookups++;
        return hasOwn(object, key);
    });
    try {
        const result = await fixture.invoke({ kind: 'figma-rest-json', text }) as {
            designSystem: { tokenModes: { tokens: Record<string, string> }[] };
        };
        const tokens = result.designSystem.tokenModes[0]!.tokens;
        expect(Object.keys(tokens)).toHaveLength(styleCount - 1);
        expect(tokens).toMatchObject({ '--sc-shared-color': '#000000', '--sc-shared-color-2': '#020000',
            '--sc-shared-color-3': '#010000', '--sc-shared-color-4': '#030000' });
        expect(tokenLookups).toBeLessThanOrEqual(styleCount * 2);
        expect(fixture.writes).toHaveLength(1);
    } finally {
        observeTokenLookups.mockRestore();
        await fixture.dispose();
    }
});
