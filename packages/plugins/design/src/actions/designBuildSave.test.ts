import { expect, it, vi } from 'vitest';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';

import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { designBuildActions } from './designBuildActions.js';

it('refuses duplicate view IDs, observation IDs, and observation numbers before handing off any pictures', async () => {
    const save = vi.fn(async () => ({ number: 1 }));
    const context = { services: { designBuilds: { save } } } as PluginAccountActionContext;
    const picture = {
        mediaId: 'image', mediaKind: 'image', width: 1, height: 1, sizeBytes: 16,
        file: { sessionId: 'session', storage: 'session', path: 'image.png', sha256: 'a'.repeat(64), mimeType: 'image/png' },
    };
    const view = { id: 'desktop', frameId: 'page', viewportId: 'desktop', modeId: 'default', reference: picture, built: picture };
    const mobile = { ...view, id: 'mobile', viewportId: 'mobile' };
    const observation = { id: 'header', number: 1, viewId: view.id, text: 'Header' };
    const next = { id: 'footer', number: 2, viewId: mobile.id, text: 'Footer' };
    const input = {
        designArtifactRef: { serverId: 'home', artifactId: 'design' },
        requestId: '1ab8c598-7d82-4c36-ab89-38a553a9053f',
        sessionId: 'session',
        selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } },
        views: [view, mobile],
        observations: [observation, next],
    };
    const action = designBuildActions[DESIGN_ACTION_IDS.builtSave];
    await expect(action.run(input, context)).resolves.toEqual({ number: 1 });
    save.mockClear();
    const refusal = { code: 'artifact_design_build_input_invalid', data: { effectAttempted: false } };
    await expect.soft(async () => action.run({ ...input, views: [{ ...view, built: { ...picture, width: 'private-value' } }] }, context))
        .rejects.toMatchObject({ ...refusal, message: 'views[0].built.width: Expected number' });
    await expect.soft(action.run({ ...input, views: [{ ...view, reference: undefined }], observations: [] }, context))
        .rejects.toMatchObject({ ...refusal, message: 'views[0].reference: Provide a reference picture or declare it missing' });
    await expect.soft(async () => designBuildActions[DESIGN_ACTION_IDS.builtRead].run({ designArtifactRef: input.designArtifactRef, number: 'private-value' }, context))
        .rejects.toMatchObject({ ...refusal, message: 'number: Expected number' });
    await expect.soft(action.run({ ...input, views: [view, { ...mobile, id: view.id }], observations: [observation] }, context))
        .rejects.toMatchObject(refusal);
    await expect.soft(action.run({ ...input, observations: [observation, { ...next, id: observation.id }] }, context))
        .rejects.toMatchObject(refusal);
    await expect.soft(action.run({ ...input, observations: [observation, { ...next, number: observation.number }] }, context))
        .rejects.toMatchObject(refusal);
    expect(save).not.toHaveBeenCalled();
});

it('reopens cross-size evidence and lists who saved and who supplied the picture', async () => {
    type BuildService = NonNullable<PluginAccountActionContext['services']['designBuilds']>;
    type SavedBuild = Awaited<ReturnType<BuildService['read']>>;
    const retained: SavedBuild[] = [];
    const author = { kind: 'person', accountId: 'publisher' } as const;
    const designBuilds = {
        async save(input) {
            const number = retained.length + 1;
            const manifest = input.manifest(author, input.images.map((image, index) => ({
                blobId: `3a2eb97c-be3e-4547-bf38-86f6f006cd3${index}`, sha256: image.file.sha256,
                mime: 'image/png', width: image.width, height: image.height, sizeBytes: image.sizeBytes,
            })));
            retained.push({ number, createdAt: number, bytes: 64, manifest });
            return { number };
        },
        async list() { return [...retained].reverse(); },
        async read(_design, number) { return retained[number - 1]!; },
        async delete(_design, number) { return { number }; },
    } satisfies Pick<BuildService, 'save' | 'list' | 'read' | 'delete'>;
    const context = { services: { designBuilds } } as PluginAccountActionContext;
    const picture = {
        mediaId: 'image', mediaKind: 'image', width: 320, height: 640, sizeBytes: 16,
        file: { sessionId: 'session', storage: 'session', path: 'image.png', sha256: 'a'.repeat(64), mimeType: 'image/png' },
    };
    const desktop = { id: 'desktop', frameId: 'page', viewportId: 'desktop', modeId: 'default', reference: picture, built: picture };
    const mobile = { ...desktop, id: 'mobile', viewportId: 'mobile' };
    const observation = {
        id: 'header', number: 1, viewId: mobile.id, text: 'Header', at: { x: 0.2, y: 0.4 },
        look: { x: 0.1, y: 1.3, width: 0.5 }, designLook: { x: 0.2, y: 0.7, width: 0.6 },
        also: [{ viewId: desktop.id, place: { x: 0.2, y: 0.1, width: 0.25, height: 0.2 } }],
    };
    const capture = { kind: 'simulator', platform: 'ios', deviceId: 'phone', targetLabel: 'iPhone 17 Pro' };
    const designArtifactRef = { serverId: 'home', artifactId: 'design' };
    const input = {
        designArtifactRef, requestId: '1ab8c598-7d82-4c36-ab89-38a553a9053f', sessionId: 'session',
        selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } }, views: [desktop, mobile],
    };
    const save = designBuildActions[DESIGN_ACTION_IDS.builtSave];
    await expect(save.run(input, context)).resolves.toEqual({ number: 1 });
    await expect(save.run({ ...input, requestId: '1ab8c598-7d82-4c36-ab89-38a553a90540',
        pictureBy: 'person', observations: [observation], views: [desktop, { ...mobile, capture }] }, context))
        .resolves.toEqual({ number: 2 });
    await expect(designBuildActions[DESIGN_ACTION_IDS.builtRead].run({ designArtifactRef, number: 2 }, context))
        .resolves.toMatchObject({ manifest: { pictureBy: 'person', observations: [observation], views: [{}, { built: { capture } }] } });
    await expect(designBuildActions[DESIGN_ACTION_IDS.builtList].run({ designArtifactRef }, context))
        .resolves.toEqual({ builds: [{ number: 2, createdAt: 2, bytes: 64, author, pictureBy: 'person' },
            { number: 1, createdAt: 1, bytes: 64, author }] });
});
