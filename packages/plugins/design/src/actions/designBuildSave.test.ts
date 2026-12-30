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
    const refusal = { code: 'artifact_design_build_input_invalid' };
    await expect.soft(action.run({ ...input, views: [view, { ...mobile, id: view.id }], observations: [observation] }, context))
        .rejects.toMatchObject(refusal);
    await expect.soft(action.run({ ...input, observations: [observation, { ...next, id: observation.id }] }, context))
        .rejects.toMatchObject(refusal);
    await expect.soft(action.run({ ...input, observations: [observation, { ...next, number: observation.number }] }, context))
        .rejects.toMatchObject(refusal);
    expect(save).not.toHaveBeenCalled();
});
