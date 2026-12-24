import { describe, expect, it, vi } from 'vitest';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { designActions } from './designActions.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';

const ref = { serverId: 'home', artifactId: 'work' };
const initial = {
    v: 1, kind: 'design_work.v1', roots: ['frame', 'mobile'],
    nodes: { frame: { kind: 'frame', title: 'Desktop', children: [] }, mobile: { kind: 'frame', title: 'Mobile', children: [] } },
    frames: Object.fromEntries(['frame', 'mobile'].map(id => [id, {
        frameId: id, frameRevision: 1, styles: {}, stylesheet: '.card { color: #ff0000 }', modeId: 'light',
        layerTree: { roots: ['card'], nodes: { card: { kind: 'element', namespace: 'html', tag: 'section', children: [],
            attributes: { class: 'card' }, styles: { 'background-color': '#ff0000' } } } },
    }])),
    assets: [], viewports: [], themeModes: [{ id: 'light', name: 'Light', kind: 'light', tokens: {} }],
};

function fixture(input: unknown = initial) {
    const header = { kind: initial.kind };
    let work = DesignWorkV1Schema.parse(input);
    let revision = { headerVersion: 1, bodyVersion: 1 };
    const persist = vi.fn();
    const context = {
        accountScope: { serverId: ref.serverId, accountId: 'designer' },
        signal: new AbortController().signal,
        services: { actions: { async execute(action: string, input: { body: string; expectedRevision: typeof revision }) {
            if (action === 'artifact.get') return { artifact: { header, artifactId: ref.artifactId, revision, body: JSON.stringify(work) } };
            if (action !== 'artifact.update') throw new Error('Unexpected Artifact operation');
            expect(input.expectedRevision).toEqual(revision);
            work = DesignWorkV1Schema.parse(JSON.parse(input.body));
            revision = { headerVersion: revision.headerVersion, bodyVersion: revision.bodyVersion + 1 };
            persist();
            return { artifactId: ref.artifactId, revision };
        } } },
    } as unknown as PluginAccountActionContext;
    return {
        persist,
        read: () => work,
        edit: async (operations: import('@happier-dev/plugin-sdk').JsonValue) => designActions[DESIGN_ACTION_IDS.edit].run({
            ref, expectedRevision: revision, expectedFrameRevision: work.frames.frame!.frameRevision,
            frameId: 'frame', mutationId: 'inspector-test', operations,
        }, context),
    };
}

describe('Design Inspector Action', () => {
    it('saves stylesheet, full CSS properties and token binding in one revision and undoes them', async () => {
        const app = fixture();
        const styles = {
            background: 'linear-gradient(90deg, oklch(70% 0.1 40), oklch(80% 0.1 50)), #ff0000',
            border: '2px solid #ff0000', 'border-radius': '4px 8px 12px 16px',
            'box-shadow': '0 1px 3px #000, inset 0 0 1px #fff', filter: 'blur(2px)', 'backdrop-filter': 'blur(3px)',
            display: 'grid', 'grid-template-columns': 'repeat(2, minmax(0, 1fr))', gap: '8px',
            'font-family': 'Inter', 'font-size': '16px', 'font-variation-settings': '"wght" 540', 'font-feature-settings': '"ss01" 1',
            opacity: '0.8', 'mix-blend-mode': 'multiply', rotate: '4deg',
        };
        const before = app.read();
        const response = await app.edit([
            { op: 'set_styles', nodeId: 'card', styles },
            { op: 'set_stylesheet', stylesheet: '.card { color: #ff0000 } @container (width < 400px) { .card { display: flex } }' },
            { op: 'make_token', nodeId: 'card', modeId: 'light', token: '--sc-accent', value: '#FF0000' },
        ]);
        expect(app.persist).toHaveBeenCalledTimes(1);
        const work = app.read();
        expect(work.themeModes[0]?.tokens).toEqual({ '--sc-accent': '#FF0000' });
        expect(work.frames.mobile?.frameRevision).toBe(2);
        expect(work.frames.frame?.stylesheet).toContain('@container');
        expect(work.frames.frame?.layerTree.nodes.card).toMatchObject({ styles: {
            ...styles, color: 'var(--sc-accent)', 'background-color': 'var(--sc-accent)',
            background: styles.background.replace('#ff0000', 'var(--sc-accent)'), border: '2px solid var(--sc-accent)',
        } });
        const { result } = response as { result: { inverse: import('@happier-dev/plugin-sdk').JsonValue } };
        await app.edit(result.inverse);
        expect(app.persist).toHaveBeenCalledTimes(2);
        expect(app.read().frames.frame?.layerTree).toEqual(before.frames.frame?.layerTree);
        expect(app.read().frames.frame?.stylesheet).toBe(before.frames.frame?.stylesheet);
        expect(app.read().themeModes).toEqual(before.themeModes);
    });

    it('restyles and undoes a hundred and fifty selected layers at once', async () => {
        const work = DesignWorkV1Schema.parse(initial);
        const tree = work.frames.frame!.layerTree;
        const card = tree.nodes.card!;
        if (card.kind !== 'element') throw new Error('Expected the fixture card');
        for (let index = 0; index < 150; index++) {
            const id = `child-${index}`;
            card.children.push(id);
            tree.nodes[id] = { ...card, children: [] };
        }
        const app = fixture(work);
        const ids = card.children.slice(-150);
        const styled = await app.edit(ids.map(nodeId => ({ op: 'set_styles' as const, nodeId, styles: { opacity: '0.5' } })));
        expect(ids.map(id => app.read().frames.frame?.layerTree.nodes[id])).toEqual(ids.map(() => expect.objectContaining({ styles: expect.objectContaining({ opacity: '0.5' }) })));
        await app.edit((styled as { result: { inverse: import('@happier-dev/plugin-sdk').JsonValue } }).result.inverse);
        expect(app.read().frames.frame?.layerTree).toEqual(tree);
        const bound = await app.edit([{ op: 'make_token', nodeId: 'card', modeId: 'light', token: '--sc-accent', value: '#FF0000' }]);
        const { result } = bound as { result: { inverse: import('@happier-dev/plugin-sdk').JsonValue } };
        await app.edit(result.inverse);
        expect(app.read().frames.frame?.layerTree).toEqual(tree);
        expect(app.read().themeModes).toEqual(work.themeModes);
    });

    it('refuses unsafe declarations and mismatched token binding without writing', async () => {
        const app = fixture();
        await expect(app.edit([{ op: 'set_styles', nodeId: 'card', styles: { filter: 'url(https://example.test/a)' } }]))
            .rejects.toMatchObject({ code: 'design_invalid_edit' });
        await expect(app.edit([{ op: 'make_token', nodeId: 'card', modeId: 'light', token: '--sc-accent', value: '#000000' }]))
            .rejects.toMatchObject({ code: 'design_invalid_edit' });
        expect(app.persist).not.toHaveBeenCalled();
    });
});
