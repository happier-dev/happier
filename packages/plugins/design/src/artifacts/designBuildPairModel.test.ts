import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { expect, it } from 'vitest';

import { loadDesignBuildPairModel, projectDesignBuildPair } from './designBuildPairModel.js';
import type { DesignBuildManifestV1 } from './designBuildManifestV1.js';

const design = { serverId: 'home', artifactId: 'design' };
const picture = { blobId: 'f86876b8-2fa5-44bc-8cb3-c1d938d59f18', sha256: 'a'.repeat(64), mime: 'image/png' as const, sizeBytes: 10, width: 10, height: 10 };
const phone = { id: 'phone', frameId: 'checkout', viewportId: 'narrow', modeId: 'light', state: 'empty', reference: picture, built: picture };
const desktop = { ...phone, id: 'desktop', viewportId: 'wide' };
const observations = [
    { id: 'fixed', number: 1, viewId: 'phone', text: 'Original alignment words', next: 'repair' as const,
        continuity: { placeId: 'label', conditionId: 'alignment' } },
    { id: 'dropped', number: 2, viewId: 'phone', text: 'Original height words',
        continuity: { placeId: 'label', conditionId: 'height' } },
    { id: 'left', number: 3, viewId: 'desktop', text: 'Original spacing words', next: 'repair' as const,
        continuity: { placeId: 'label', conditionId: 'spacing' } },
];
const first = { number: 1, manifest: { views: [desktop, phone], observations } };
const second = { number: 2, manifest: {
    views: [{ ...phone, id: 'new-phone' }, { ...desktop, built: undefined }],
} satisfies Pick<DesignBuildManifestV1, 'views' | 'observations'> };

it('projects every previous observation with its exact size, words, and comparison pictures', () => {
    const cards = projectDesignBuildPair(design, second, first);
    expect(cards.map(card => [card.state, card.observation?.text])).toEqual([
        ['repaired', observations[0].text], ['dropped', observations[1].text], ['left', observations[2].text],
    ]);
    expect(cards[0]).toMatchObject({
        previous: { view: phone, reference: { designArtifactRef: design, number: 1, picture: { viewId: 'phone', kind: 'reference' } },
            built: { designArtifactRef: design, number: 1, picture: { viewId: 'phone', kind: 'built' } } },
        current: { view: { id: 'new-phone', viewportId: 'narrow' }, built: { number: 2, picture: { viewId: 'new-phone' } } },
    });
    expect(cards[2]?.current?.built).toBeUndefined();
});

it('matches a renamed observation by its continuity in the same view', () => {
    const continued = { ...observations[0], id: 'new-observation', viewId: 'new-phone', text: 'It still shifts' };
    const cards = projectDesignBuildPair(design, { ...second, manifest: { ...second.manifest, observations: [continued] } }, first);
    expect(cards[0]).toMatchObject({ state: 'left', observation: observations[0], continuedObservation: continued });
    expect(projectDesignBuildPair(design, first)).toMatchObject([{ state: 'first', current: { view: desktop } }]);
});

function openAfterReadFailure(failedNumber: number, code: string | null) {
    const manifest = {
        v: 1, design, author: { kind: 'agent', accountId: 'viewer' },
        selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } }, views: [phone],
    } satisfies DesignBuildManifestV1;
    return loadDesignBuildPairModel({ designArtifactRef: design, number: 2 }, {
        // The Actions boundary returns the viewer's manifest or a typed refusal from the Home.
        async readBuild({ number }) {
            if (number === failedNumber) {
                if (code === null) return { number, manifest: null };
                throw new PluginError({ code, message: 'Build could not be opened' });
            }
            return { number, manifest };
        },
        canOpenDesign: async () => true,
    });
}

it.each(['artifact_design_build_deleted', 'artifact_design_build_not_found', 'artifact_content_unavailable', 'artifact_access_forbidden', null])(
    'shows only this Build and its two pictures when the predecessor is unavailable (%s)', async code => {
    const card = await openAfterReadFailure(1, code);
    expect(card).toMatchObject({ kind: 'ready', cards: [{ state: 'first', current: {
        number: 2,
        reference: { designArtifactRef: design, number: 2, picture: { viewId: 'phone', kind: 'reference' } },
        built: { designArtifactRef: design, number: 2, picture: { viewId: 'phone', kind: 'built' } },
    } }] });
    if (card.kind === 'ready') expect(card.cards[0]).not.toHaveProperty('previous');
});

it.each([
    [2, 'artifact_design_build_deleted'],
    [2, 'artifact_access_forbidden'],
    [2, null],
])('keeps the card unavailable when read %i reports %s', async (number, code) => {
    await expect(openAfterReadFailure(number, code)).resolves.toEqual({ kind: 'unavailable' });
});

it.each([
    { targets: ['phone', 'reference-only', 'built-only', 'unnamed'], names: ['Design only', 'Built only', 'narrow'] },
    { targets: ['phone'], names: [] },
])('reopens a numbered Build with its legacy warning for $targets', async ({ targets, names }) => {
    const warning = { kind: 'failedLook', at: 1, sessionId: 'save-session', title: 'Some sizes did not open', reason: 'Simulator unavailable',
        viewIds: targets } as const;
    const manifest = {
        v: 1, design, author: { kind: 'agent', accountId: 'viewer' },
        selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } },
        views: [phone,
            { ...phone, id: 'reference-only', label: 'Design only', built: undefined },
            { ...phone, id: 'built-only', label: 'Built only', reference: undefined },
            { ...phone, id: 'unnamed', label: undefined, reference: undefined, built: undefined },
            { ...phone, id: 'unaffected', label: 'Other size', reference: undefined, built: undefined }],
    } satisfies DesignBuildManifestV1;
    const reads: [number, string][] = [];
    const card = await loadDesignBuildPairModel({ designArtifactRef: design, number: 2, readStoredFailedLook: true }, {
        async readBuild({ number, projection }) {
            reads.push([number, projection]);
            return { number, manifest, ...(projection === 'failedLook' ? { failedLook: warning } : {}) };
        },
        canOpenDesign: async () => true,
    });
    expect(card).toMatchObject({ kind: 'ready', failed: { names, title: warning.title, reason: warning.reason } });
    expect(reads).toEqual([[2, 'failedLook'], [1, 'manifest']]);
});

it('keeps a saved pair apart from a failed attempt on an older Build', async () => {
    const reason = 'The simulator did not start';
    const missing = { reference: 'Not captured', built: 'Simulator unavailable' };
    const manifest = {
        v: 1, design, author: { kind: 'agent', accountId: 'viewer' },
        selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } },
        views: [phone,
            { ...phone, id: 'tablet', label: 'Tablet landscape', reference: undefined, built: undefined, missing },
            { ...phone, id: 'watch', frameId: 'watch', frameTitle: 'Watch checkout', reference: undefined, built: undefined, missing },
            { ...phone, id: 'wide', built: undefined, reference: { ...picture, width: 1440 }, missing },
            { ...phone, id: 'built-only', label: 'Built only', reference: undefined },
            { ...phone, id: 'unnamed', viewportId: 'narrow', reference: undefined, built: undefined, missing }],
    } satisfies DesignBuildManifestV1;
    const load = (viewIds: string[], savedPair?: true, targets?: { selection: typeof manifest.selection; views: { id: string; frameId: string; viewportId: string; modeId: string }[] }) => loadDesignBuildPairModel(
        { designArtifactRef: design, number: 1, failedLook: { title: 'Some sizes did not open', reason, viewIds, ...(targets ? { targets } : {}) }, ...(savedPair ? { savedPair } : {}) }, {
            readBuild: async ({ number }) => ({ number, manifest }),
            canOpenDesign: async () => true,
        });
    expect.soft(await load(['tablet', 'watch', 'wide', 'unnamed'], true)).toMatchObject({
        cards: [{ state: 'first', current: { number: 1, view: { id: 'phone' } } }],
        // The Built page names them the same way; the look's own title says what went wrong.
        failed: { names: ['Tablet landscape', 'Watch checkout', '1440', 'narrow'], title: 'Some sizes did not open', reason },
    });
    // A stored target is the selected size. Legacy decisions omit targets and use their view IDs.
    const targets = { selection: manifest.selection, views: [{ id: 'watch', frameId: 'watch', viewportId: phone.viewportId, modeId: phone.modeId }] };
    expect.soft(await load(['tablet'], true, targets)).toMatchObject({ failed: { names: ['Watch checkout'] } });
    expect.soft(await load(['tablet'], true)).toMatchObject({ failed: { names: ['Tablet landscape'] } });
    // Complete pairs stay out of the list, even when the warning still applies to the Build.
    expect.soft(await load(['phone'], true)).toMatchObject({ failed: { names: [], title: 'Some sizes did not open', reason } });
    expect.soft(await load([], true)).toMatchObject({ failed: { names: ['Tablet landscape', 'Watch checkout', '1440', 'Built only', 'narrow'] } });
    expect(await load(['unnamed'], true)).toMatchObject({ failed: { names: ['narrow'], title: 'Some sizes did not open', reason } });
    expect(await load(['tablet'])).toMatchObject({ cards: [{ state: 'failed-look' }] });
});
