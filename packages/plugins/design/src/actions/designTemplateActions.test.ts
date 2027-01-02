import { expect, it } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/plugin-sdk/resources';

import * as design from '../manifest.js';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';

it('declares parameters on an existing Work and creates validated copies for a Session requester', async () => {
    const accountScope = { serverId: 'home', accountId: 'requester' };
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const ref = { serverId: 'home', artifactId: 'template' };
    const header = { kind: 'design_work.v1', title: 'Template' };
    const tree = importDesignHtml('<h1 data-design-param="headline">Before</h1>'
        + '<p data-design-param="legal" data-design-lock="full" data-design-target="story">Legal text</p>'
        + '<p data-design-param="caption">Source caption</p>');
    const locked = tree.nodes[tree.roots[1]!]!;
    if (locked.kind !== 'element') throw new Error('Expected a locked text layer.');
    let body = JSON.stringify({
        v: 1, kind: 'design_work.v1', roots: ['card', 'story'], nodes: {
            card: { kind: 'frame', title: 'Card', children: [] },
            story: { kind: 'frame', title: 'Story', children: [] },
        },
        frames: {
            card: { frameId: 'card', frameRevision: 1, layerTree: tree, stylesheet: '', styles: {} },
            story: { frameId: 'story', frameRevision: 1, layerTree: importDesignHtml('<p>Story</p>'), stylesheet: '', styles: {} },
        },
        assets: [], themeModes: [], viewports: [],
    });
    const copies: string[] = [];
    const attempts: unknown[] = [];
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
                attempts.push(input.header.title);
                if (input.header.title === 'Refused') {
                    throw new PluginError({ code: 'artifact_blob_stage_unavailable', message: 'Upload expired.', effectAttempted: false });
                }
                if (input.header.title === 'Unconfirmed') {
                    copies.push(input.body);
                    throw new PluginError({ code: 'artifact_content_unavailable' });
                }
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
            { kind: 'text', key: 'legal', label: 'Legal copy' },
            { kind: 'text', key: 'caption', label: 'Caption', defaultValue: 'Declared caption' }];
        await kit.invokeAction(ids.update, { ref, expectedRevision: { ...revision }, parameters }, context);
        expect(JSON.parse(body).parameters).toEqual(parameters);
        const openedBeforeDeclaration = { ...revision };
        await kit.invokeAction(ids.update, { ref, expectedRevision: { ...revision }, parameters: [
            ...parameters, { kind: 'text', key: 'tagline', label: 'Tagline' },
        ] }, context);
        await expect(kit.invokeAction(ids.edit, {
            ref, frameId: 'card', expectedRevision: openedBeforeDeclaration, expectedFrameRevision: 1,
            mutationId: 'stale-parameter-declarations', operations: [{ op: 'set_parameters', parameters }],
        }, context)).rejects.toMatchObject({ code: 'version_mismatch' });
        expect(JSON.parse(body).parameters).toContainEqual({ kind: 'text', key: 'tagline', label: 'Tagline' });
        const edit = { ref, frameId: 'card', expectedRevision: { ...revision }, expectedFrameRevision: 1, mutationId: 'locked-edit',
            operations: [{ op: 'set_text', nodeId: locked.children[0]!, text: 'Replace legal text' }] };
        await expect(kit.invokeAction(ids.edit, edit, context)).rejects.toMatchObject({ code: 'design_layer_locked' });
        const input = { ref, title: 'Launch', output: 'per-row', rows: [{ values: { headline: 'After', legal: 'Replace legal text' } }] };
        const result = await kit.invokeAction(ids.templateApply, input, context);
        expect(result).toMatchObject({ works: [{ ref: { serverId: 'home', artifactId: 'copy-1' },
            revision: { headerVersion: 1, bodyVersion: 1 }, frames: [{ rowIndex: 0, sourceFrameId: 'card', frameRevision: 1 },
                { rowIndex: 0, sourceFrameId: 'story', frameRevision: 1 }] }] });
        const saved = JSON.parse(copies[0]!);
        const [copiedCard, copiedStory] = saved.roots;
        expect(saved.frames[copiedCard].layerTree.nodes[tree.roots[1]!].attributes)
            .toMatchObject({ 'data-design-lock': 'full', 'data-design-target': copiedStory });
        expect(copies[0]).toContain('"text":"After"');
        expect(copies[0]).toContain('"text":"Legal text"');
        expect(copies[0]).toContain('"text":"Source caption"');
        expect(body).toContain('"text":"Source caption"');
        expect(body).toContain('"text":"Before"');
        await expect(kit.invokeAction(ids.templateApply, { ...input, rows: [...input.rows, { values: { headline: '' } }] }, context))
            .rejects.toMatchObject({ code: 'design_template_invalid_values', details: { rowIndex: 1, key: 'headline' } });
        await expect(kit.invokeAction(ids.templateApply, { ...input, ref: { ...ref, serverId: 'other-home' } }, context))
            .rejects.toMatchObject({ code: 'design_content_unavailable' });
        expect(copies).toHaveLength(1);

        const writes = await kit.invokeAction(ids.templateApply, { ...input, rows: [
            { title: 'Saved', values: { headline: 'Save me' } },
            { title: 'Refused', values: { headline: 'Try me again' } },
            { title: 'Unconfirmed', values: { headline: 'Check the destination' } },
            { title: 'Also saved', values: { headline: 'Save me too' } },
        ] }, context).catch(error => ({ rejected: error.code }));
        expect(writes).toMatchObject({
            works: [{ ref: { serverId: 'home', artifactId: 'copy-2' } }, { ref: { serverId: 'home', artifactId: 'copy-4' } }],
            outcomes: [
                { rowIndex: 0, status: 'created', ref: { serverId: 'home', artifactId: 'copy-2' } },
                { rowIndex: 1, status: 'failed', title: 'Refused', failure: { code: 'artifact_blob_stage_unavailable', message: 'Upload expired.' } },
                { rowIndex: 2, status: 'unknown', title: 'Unconfirmed', failure: { code: 'artifact_content_unavailable' } },
                { rowIndex: 3, status: 'created', ref: { serverId: 'home', artifactId: 'copy-4' } },
            ],
        });
        expect(attempts).toEqual(['Launch', 'Saved', 'Refused', 'Unconfirmed', 'Also saved']);
        expect(copies).toHaveLength(4);
        await expect(kit.invokeAction(ids.edit, { ...edit, allowLocked: true }, context)).resolves.toMatchObject({ verdict: 'committed' });
        expect(body).toContain('"text":"Replace legal text"');
    } finally { await kit.dispose(); }
});

it('keeps a Design openable when an edit names a default image or mode it does not have', async () => {
    const accountScope = { serverId: 'home', accountId: 'requester' };
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const ref = { serverId: 'home', artifactId: 'template' };
    const text = { kind: 'text', key: 'headline', label: 'Headline' };
    const image = { kind: 'image', key: 'hero', label: 'Hero', required: true };
    const mode = { kind: 'mode', key: 'appearance', label: 'Appearance' };
    const work = {
        v: 1, kind: 'design_work.v1', roots: ['card'], nodes: { card: { kind: 'frame', title: 'Card', children: [] } },
        frames: { card: { frameId: 'card', frameRevision: 1, layerTree: importDesignHtml('<h1>Before</h1>'), stylesheet: '', styles: {} } },
        assets: [], themeModes: [{ id: 'dark', kind: 'dark', name: 'Dark', tokens: {} }], viewports: [],
    };
    let body = JSON.stringify(work);
    // The testkit runs the real plugin Account Action. Only the Home Artifact transport is replaced.
    const actions = {
        async execute(id: string, value: unknown) {
            if (id === 'artifact.get') {
                return { artifact: { artifactId: ref.artifactId, revision: { ...revision }, body, header: { kind: 'design_work.v1', title: 'Template' } } };
            }
            if (id === 'artifact.update') {
                const input = ArtifactActionInputSchemasV1[id].parse(value);
                if (typeof input.body !== 'string') throw new Error('Expected an inline Design');
                body = input.body;
                revision.bodyVersion++;
                return { artifactId: ref.artifactId, revision: { ...revision } };
            }
            throw new Error(`Unexpected Home Action ${id}`);
        },
    } as ActionsService;
    const storage = { account: { kv: { async get() { return { value: {} }; } } } } as unknown as import('@happier-dev/plugin-sdk/storage').StorageService;
    const kit = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
    try {
        const context = { surface: 'agent', sessionId: 'design-session', accountScope } as const;
        const frameRevision = () => JSON.parse(body).frames.card.frameRevision as number;
        const edit = (parameters: unknown[]) => kit.invokeAction(ids.edit, { ref, frameId: 'card', expectedRevision: { ...revision },
            expectedFrameRevision: frameRevision(), mutationId: 'one-frame', operations: [{ op: 'set_parameters', parameters }] }, context);
        const editMany = (parameters: unknown[]) => kit.invokeAction(ids.edit, { ref, expectedRevision: { ...revision },
            mutationId: 'many-frames', edits: [{ frameId: 'card', operations: [{ op: 'set_parameters', parameters }] }] }, context);
        const open = () => kit.invokeAction(ids.read, { ref }, context);

        const before = body;
        for (const missing of [{ ...image, defaultAssetId: 'missing' }, { ...mode, defaultModeId: 'missing' }]) {
            await expect(edit([text, missing])).rejects.toMatchObject({ code: 'design_invalid_edit' });
            await expect(editMany([text, missing])).rejects.toMatchObject({ code: 'design_invalid_edit' });
            await expect(kit.invokeAction(ids.edit, { ref, frameId: 'card', expectedRevision: { ...revision }, expectedFrameRevision: 1,
                mutationId: 'insert', operations: [{ op: 'insert_layers', parentId: null, index: 1,
                    layerTree: importDesignHtml('<p>Copied</p>'), copiedParameters: [missing] }] }, context))
                .rejects.toMatchObject({ code: 'design_invalid_edit' });
        }
        expect(body).toBe(before);
        await expect(edit([text, { ...mode, defaultModeId: 'dark' }])).resolves.toMatchObject({ verdict: 'committed' });
        await expect(open()).resolves.toMatchObject({ work: { parameters: [text, { ...mode, defaultModeId: 'dark' }] } });

        // A Design saved before this was refused opens without the default it never had, and the next save keeps it that way.
        body = JSON.stringify({ ...work, parameters: [text, { ...image, defaultAssetId: 'missing' }, { ...mode, defaultModeId: 'missing' }] });
        await expect(open()).resolves.toMatchObject({ work: { parameters: [text, image, mode] } });
        await expect(kit.invokeAction(ids.edit, { ref, frameId: 'card', expectedRevision: { ...revision }, expectedFrameRevision: 1,
            mutationId: 'after-reopening', operations: [{ op: 'set_stylesheet', stylesheet: 'h1{color:red}' }] }, context))
            .resolves.toMatchObject({ verdict: 'committed' });
        expect(JSON.parse(body).parameters).toEqual([text, image, mode]);

        // Any other broken reference still refuses to open.
        body = JSON.stringify({ ...work, roots: ['card', 'gone'], parameters: [{ ...mode, defaultModeId: 'missing' }] });
        await expect(open()).rejects.toMatchObject({ code: 'design_invalid_snapshot' });
    } finally { await kit.dispose(); }
});

it('creates per-row template copies concurrently while preserving row order and overlaps independent read/restore IO', async () => {
    const accountScope = { serverId: 'home', accountId: 'requester' };
    const revision = { headerVersion: 1, bodyVersion: 2 };
    const ref = { serverId: 'home', artifactId: 'template' };
    const header = { kind: 'design_work.v1', title: 'Template' };
    const tree = importDesignHtml('<h1 data-design-param="headline">Before</h1>');
    const body = JSON.stringify({
        v: 1, kind: 'design_work.v1', roots: ['card'], nodes: { card: { kind: 'frame', title: 'Card', children: [] } },
        frames: { card: { frameId: 'card', frameRevision: 1, layerTree: tree, stylesheet: '', styles: {} } },
        parameters: [{ kind: 'text', key: 'headline', label: 'Headline', required: true }],
        assets: [], themeModes: [], viewports: [],
    });

    let activeCreates = 0;
    let maxConcurrentCreates = 0;
    let activeReadAndSettings = 0;
    let maxConcurrentReadAndSettings = 0;
    let activeRestoreReads = 0;
    let maxConcurrentRestoreReads = 0;
    let restorePhase = false;
    let createSeq = 0;
    const releaseTick = () => new Promise<void>(resolve => setTimeout(resolve, 10));

    const actions = {
        async execute(id: string, value: unknown) {
            if (id === 'artifact.get') {
                const input = ArtifactActionInputSchemasV1[id].parse(value);
                if (restorePhase) {
                    activeRestoreReads += 1;
                    maxConcurrentRestoreReads = Math.max(maxConcurrentRestoreReads, activeRestoreReads);
                    await releaseTick();
                    activeRestoreReads -= 1;
                } else {
                    activeReadAndSettings += 1;
                    maxConcurrentReadAndSettings = Math.max(maxConcurrentReadAndSettings, activeReadAndSettings);
                    await releaseTick();
                    activeReadAndSettings -= 1;
                }
                return { artifact: { artifactId: input.artifactId, revision: input.revision ?? revision, body, header } };
            }
            if (id === 'artifact.create') {
                activeCreates += 1;
                maxConcurrentCreates = Math.max(maxConcurrentCreates, activeCreates);
                const myId = ++createSeq;
                await releaseTick();
                activeCreates -= 1;
                return { artifactId: `copy-${myId}`, revision: { headerVersion: 1, bodyVersion: 1 } };
            }
            if (id === 'artifact.update') {
                return { artifactId: ref.artifactId, revision: { headerVersion: 1, bodyVersion: 3 } };
            }
            throw new Error(`Unexpected Home Action ${id}`);
        },
    } as ActionsService;
    const storage = {
        account: {
            kv: {
                async get() {
                    activeReadAndSettings += 1;
                    maxConcurrentReadAndSettings = Math.max(maxConcurrentReadAndSettings, activeReadAndSettings);
                    await releaseTick();
                    activeReadAndSettings -= 1;
                    return null;
                },
            },
        },
    } as unknown as import('@happier-dev/plugin-sdk/storage').StorageService;
    const kit = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
    try {
        const uiContext = { surface: 'ui', accountScope } as const;

        // 1. ids.read overlaps artifact.get with account preferences read.
        await kit.invokeAction(ids.read, { ref }, uiContext);
        expect(maxConcurrentReadAndSettings).toBeGreaterThanOrEqual(2);

        // 2. ids.templateApply creates per-row copies concurrently while preserving exact row order.
        const applied = await kit.invokeAction(ids.templateApply, {
            ref,
            title: 'Campaign',
            output: 'per-row',
            rows: [
                { title: 'Row 0', values: { headline: 'Zero' } },
                { title: 'Row 1', values: { headline: 'One' } },
                { title: 'Row 2', values: { headline: 'Two' } },
                { title: 'Row 3', values: { headline: 'Three' } },
            ],
        }, uiContext) as { works: Array<{ title: string }> };
        expect(maxConcurrentCreates).toBeGreaterThanOrEqual(4);
        expect(applied.works.map(work => work.title)).toEqual(['Row 0', 'Row 1', 'Row 2', 'Row 3']);

        // 3. ids.restore overlaps current-revision check with historical bodyVersion fetch.
        restorePhase = true;
        await kit.invokeAction(ids.restore, { ref, expectedRevision: revision, bodyVersion: 1 }, uiContext);
        expect(maxConcurrentRestoreReads).toBe(2);
    } finally { await kit.dispose(); }
});
