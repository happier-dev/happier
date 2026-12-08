import { expect, it } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/plugin-sdk/resources';

import * as design from '../manifest.js';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';

it('declares parameters on an existing Work and creates validated copies for a Session requester', async () => {
    const accountScope = { serverId: 'home', accountId: 'requester' };
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const ref = { serverId: 'home', artifactId: 'template' };
    const header = { kind: 'design_work.v1', title: 'Template' };
    const tree = importDesignHtml('<h1 data-design-param="headline">Before</h1><p data-design-param="legal" data-design-lock="full">Legal text</p>');
    const locked = tree.nodes[tree.roots[1]!]!;
    if (locked.kind !== 'element') throw new Error('Expected a locked text layer.');
    let body = JSON.stringify({
        v: 1, kind: 'design_work.v1', roots: ['card'], nodes: { card: { kind: 'frame', title: 'Card', children: [] } },
        frames: { card: { frameId: 'card', frameRevision: 1, layerTree: tree,
            stylesheet: '', styles: {} } },
        assets: [], themeModes: [], viewports: [],
    });
    const copies: string[] = [];
    // The testkit runs the real plugin Account Action. Only the Home Artifact transport is replaced.
    const actions = {
        async execute(id: string, value: unknown) {
            if (id === 'artifact.get') {
                const input = ArtifactActionInputSchemasV1[id].parse(value);
                expect(input.artifactId).toBe(ref.artifactId);
                return { artifact: { artifactId: ref.artifactId, revision, body, header } };
            }
            if (id === 'artifact.update') {
                const input = ArtifactActionInputSchemasV1[id].parse(value);
                if (typeof input.body !== 'string') throw new Error('Expected an inline template');
                body = input.body;
                revision.bodyVersion++;
                return { artifactId: ref.artifactId, revision };
            }
            if (id === 'artifact.create') {
                const input = ArtifactActionInputSchemasV1[id].parse(value);
                if (typeof input.body !== 'string') throw new Error('Expected an inline copy');
                copies.push(input.body);
                return { artifactId: `copy-${copies.length}`, revision: { headerVersion: 1, bodyVersion: 1 } };
            }
            throw new Error(`Unexpected Home Action ${id}`);
        },
    } as ActionsService;
    const kit = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions } });
    try {
        const context = { surface: 'agent', sessionId: 'design-session', accountScope } as const;
        const parameters = [{ kind: 'text', key: 'headline', label: 'Headline', required: true },
            { kind: 'text', key: 'legal', label: 'Legal copy' }];
        await kit.invokeAction(ids.update, { ref, expectedRevision: { ...revision }, parameters }, context);
        expect(JSON.parse(body).parameters).toEqual(parameters);
        const edit = { ref, frameId: 'card', expectedRevision: { ...revision }, expectedFrameRevision: 1, mutationId: 'locked-edit',
            operations: [{ op: 'set_text', nodeId: locked.children[0]!, text: 'Replace legal text' }] };
        await expect(kit.invokeAction(ids.edit, edit, context)).rejects.toMatchObject({ code: 'design_layer_locked' });
        const input = { ref, title: 'Launch', output: 'per-row', rows: [{ values: { headline: 'After', legal: 'Replace legal text' } }] };
        const result = await kit.invokeAction(ids.templateApply, input, context);
        expect(result).toMatchObject({ works: [{ ref: { serverId: 'home', artifactId: 'copy-1' },
            revision: { headerVersion: 1, bodyVersion: 1 }, frames: [{ rowIndex: 0, sourceFrameId: 'card', frameRevision: 1 }] }] });
        expect(copies[0]).toContain('"text":"After"');
        expect(copies[0]).toContain('"text":"Legal text"');
        expect(body).toContain('"text":"Before"');
        await expect(kit.invokeAction(ids.templateApply, { ...input, rows: [...input.rows, { values: {} }] }, context))
            .rejects.toMatchObject({ code: 'design_template_invalid_values', details: { rowIndex: 1, key: 'headline' } });
        await expect(kit.invokeAction(ids.templateApply, { ...input, ref: { ...ref, serverId: 'other-home' } }, context))
            .rejects.toMatchObject({ code: 'design_content_unavailable' });
        expect(copies).toHaveLength(1);
        await expect(kit.invokeAction(ids.edit, { ...edit, allowLocked: true }, context)).resolves.toMatchObject({ verdict: 'committed' });
        expect(body).toContain('"text":"Replace legal text"');
    } finally { await kit.dispose(); }
});
