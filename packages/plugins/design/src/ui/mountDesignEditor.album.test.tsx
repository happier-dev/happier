// @vitest-environment jsdom
import { DiscussionCreateInputV1Schema, type DiscussionOpenedMessageV1 } from '@happier-dev/plugin-sdk/actions';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { buildDiscussionPublicReviewDisplayV1 } from '@happier-dev/protocol/discussions/content';
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { publishedDiscussions } from '../testkit/publishedDiscussions.js';
import { prepareDesignComment } from './designFeedback.js';
import { mountDesignEditor, type DesignEditorMountInput } from './mountDesignEditor.js';

const ref = { serverId: 'home', artifactId: 'photos' };
const revision = { headerVersion: 3, bodyVersion: 1 };
const frames = ['Vase', 'Pot', 'Bowl', 'Candle'];
const work = DesignWorkV1Schema.parse({
    v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: frames, viewports: [], themeModes: [], assets: frames.map(id => `asset-${id}`),
    nodes: Object.fromEntries(frames.map(id => [id, { kind: 'frame', title: id, children: [] }])),
    frames: Object.fromEntries(frames.map(id => [id, {
        frameId: id, frameRevision: 1, stylesheet: '', styles: {},
        layerTree: { roots: ['image'], nodes: { image: {
            kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: {}, styles: {}, assetId: `asset-${id}`,
        } } },
    }])),
});

async function openAlbum(input: Pick<DesignEditorMountInput, 'executeAction' | 'openWorkShare' | 'opened'>) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const element = document.createElement('main');
    document.body.append(element);
    const lifetime = new AbortController();
    let detach: (() => void) | undefined;
    onTestFinished(async () => {
        await act(async () => detach?.());
        lifetime.abort();
        element.remove();
        vi.unstubAllGlobals();
    });
    await act(async () => {
        detach = mountDesignEditor({ ...input, element, signal: lifetime.signal, serverId: ref.serverId,
            selfAccountId: 'owner', opensPhotos: true, onStatus: () => {} });
    });
    return element;
}

function readAlbum(home: ReturnType<typeof publishedDiscussions>, author?: NonNullable<DiscussionOpenedMessageV1['accountActor']>):
    DesignEditorMountInput['executeAction'] {
    return async (id) => {
        if (id === DESIGN_ACTION_IDS.builtList) return { builds: [] };
        if (id === DESIGN_ACTION_IDS.previewList) return { previews: [] };
        if (id === 'discussion.list') {
            const listed = home.list(ref.artifactId);
            return { ...listed, discussions: listed.discussions.map(discussion => ({
                ...discussion,
                firstMessage: discussion.firstMessage && author ? { ...discussion.firstMessage, accountActor: author } : discussion.firstMessage,
            })) };
        }
        throw new Error(`Unexpected Home action ${id}`);
    };
}

it.each([false, true])('opens the actual album with editor controls only for an editor (%s)', async (canEdit) => {
    const home = publishedDiscussions(ref.serverId, 'answerer');
    const element = await openAlbum({ opened: { artifactId: ref.artifactId, revision, title: 'Market photos', work, canEdit, ...(canEdit ? {} : { shared: true }) },
        executeAction: readAlbum(home), ...(canEdit ? { openWorkShare: async () => {} } : {}) });
    expect(element.querySelector('h1')?.textContent).toBe('Market photos');
    expect(element.querySelectorAll('li')).toHaveLength(4);
    expect([...element.querySelectorAll('button')].flatMap(button => button.textContent?.trim() || [])).toEqual(canEdit ? ['Edit', 'Share'] : ['Send']);
});

it.each([{ chosen: ['Vase', 'Pot', 'Bowl'] }, { chosen: [] }])('reopens one Account answer with its own author and selected photos ($chosen)', async ({ chosen }) => {
    const home = publishedDiscussions(ref.serverId, 'answerer');
    const text = 'These are the ones I would take again.';
    const authored = prepareDesignComment({ v: 1, ref, baseRevision: revision }, text, undefined, ref.serverId, 'one-answer', undefined,
        buildDiscussionPublicReviewDisplayV1('Earlier profile', chosen.map(frameId => ({ frameId, nodeId: 'image', x: 0.5, y: 0.5 }))));
    const input = DiscussionCreateInputV1Schema.parse(authored.input);
    home.create(input, null);

    const element = await openAlbum({
        opened: { artifactId: ref.artifactId, revision, title: 'Market photos', work, canEdit: true },
        executeAction: readAlbum(home, {
            v: 1, accountId: 'answerer', profile: { username: 'lea', firstName: 'Lea', lastName: null, avatarUrl: null },
            accessibility: 'current',
        }),
    });
    expect([...element.querySelectorAll('q')].map(quote => quote.textContent)).toEqual([text]);
    expect(element.querySelector('q')?.parentElement?.textContent).toContain('Lea');
    expect(element.textContent).not.toContain('Earlier profile');
    expect([...element.querySelectorAll('li[role="img"]')].map(photo => photo.getAttribute('aria-label')))
        .toEqual(frames.map(frameId => chosen.includes(frameId) ? `${frameId}, ticked` : frameId));
});
