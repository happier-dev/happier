// @vitest-environment jsdom
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeAll, expect, it } from 'vitest';

import { projectDesignLinkReview, type DesignLinkReviewComment } from '../../actions/designCommentActions.js';
import { DesignWorkV1Schema } from '../../artifacts/designWorkV1.js';
import { DesignPhotosPage } from './DesignPhotosPage.js';
import { readDesignReviewAlbum } from './designWorkProjection.js';

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const work = (frameIds: readonly string[]) => DesignWorkV1Schema.parse({
    v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: frameIds, viewports: [], themeModes: [], assets: frameIds.map(id => `asset-${id}`),
    nodes: Object.fromEntries(frameIds.map(id => [id, { kind: 'frame', title: id, children: [] }])),
    frames: Object.fromEntries(frameIds.map(id => [id, {
        frameId: id, frameRevision: 1, stylesheet: '', styles: {},
        layerTree: { roots: ['image'], nodes: { image: {
            kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: {}, styles: {}, assetId: `asset-${id}`,
        } } },
    }])),
});
const answer = (id: string, name: string, words: string, frameIds: readonly string[]): DesignLinkReviewComment => {
    const pins = frameIds.map(frameId => ({ frameId, nodeId: 'image', x: 0.5, y: 0.5 }));
    return { id, createdAt: 1, hidden: false, author: 'guest', content: {
        parts: [{ t: 'text', text: words }],
        publicReview: { name, ...(pins[0] ? { pin: pins[0] } : {}), ...(pins.length > 1 ? { pins } : {}) },
    } };
};

it('shows what each guest answered and the photos that answer ticked', async () => {
    const photos = work(['Vase', 'Pot', 'Bowl', 'Candle']);
    const comments = projectDesignLinkReview([
        answer('first', 'Lea', 'These three I’d take again.', ['Vase', 'Pot', 'Gone']),
        answer('second', 'Ada', 'Lovely.', []),
    ], { artifactId: 'photos', shareId: 'share' }, photos);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<DesignPhotosPage title="Photos for the shop" work={photos} photos={readDesignReviewAlbum(photos)!}
            comments={comments} shared onShare={() => {}} onEdit={() => {}} />));
        const names = () => [...container.querySelectorAll('li')].map(photo => photo.getAttribute('aria-label'));
        const answers = [...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')];
        expect(container.textContent).toContain('4 pictures');
        expect(answers).toHaveLength(2);
        const lea = answers.find(button => button.textContent?.includes('These three I’d take again.'))!;
        expect(lea.textContent).toContain('Lea, about the two with a tick · One photo isn’t here anymore');
        await act(async () => lea.click());
        expect(names()).toEqual(['Vase, ticked', 'Pot, ticked', 'Bowl', 'Candle']);
        await act(async () => answers.find(button => button !== lea)!.click());
        expect(names()).toEqual(['Vase', 'Pot', 'Bowl', 'Candle']);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
