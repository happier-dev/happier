import { expect, it, onTestFinished } from 'vitest';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/plugin-sdk/resources';

import { createDesignMixFixture, frameId, pinned, work } from '../../testkit/designMixFixture.js';
import { createPricingWork } from '../testkit/pricingWork.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { designPanelResultActions } from './designPanelResultActions.js';

it('opens each distinct same-Home judge candidate in one read wave and preserves candidate order', async () => {
    const work = createPricingWork();
    const frameId = Object.keys(work.frames)[0]!;
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const candidate = (artifactId: string, serverId = 'home') => ({
        variant: { artifactId, serverId, revision }, frameIds: [frameId],
    });
    const variants = [candidate('first'), candidate('second'), candidate('first'), candidate('foreign', 'other'), candidate('missing')]
        .map((variant, index) => ({ index, status: 'completed', results: { variant } }));
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const reads: string[] = [];
    const signal = new AbortController().signal;
    const context = {
        accountScope: { serverId: 'home', accountId: 'requester' }, signal,
        services: { actions: { async execute(id: string, input: unknown) {
            expect(id).toBe('artifact.get');
            const opened = ArtifactActionInputSchemasV1['artifact.get'].parse(input);
            expect(opened.revision).toEqual(revision);
            reads.push(opened.artifactId);
            if (opened.artifactId === 'first') await held;
            if (opened.artifactId === 'missing') throw new PluginError({ code: 'artifact_not_found' });
            return { artifact: { artifactId: opened.artifactId, revision, header: { kind: work.kind }, body: JSON.stringify(work) } };
        } } },
    } as unknown as PluginAccountActionContext;
    const pending = designPanelResultActions[DESIGN_ACTION_IDS.panelJudgeCandidates].run({ variants }, context);
    const startedWhileFirstWasHeld = [...reads];
    release();
    expect(await pending).toMatchObject({ judgeCandidates: [candidate('first'), candidate('second'), candidate('first')] });
    expect(reads).toEqual(['first', 'second', 'missing']);
    expect(startedWhileFirstWasHeld).toEqual(reads);
});

it.each([
    { base: false, draft: false, basis: 'structure' },
    { base: true, draft: false, basis: 'best-rendered' },
    { base: false, draft: true, basis: 'draft-rendered' },
    { base: true, draft: true, basis: 'rendered' },
])('labels the improvement review $basis with base=$base and draft=$draft captures', async ({ base, draft, basis }) => {
    const home = await createDesignMixFixture();
    onTestFinished(home.dispose);
    const { ref, revision } = pinned('destination');
    await expect(home.invoke(DESIGN_ACTION_IDS.panelSaveVariant, {
        source: { ref, revision, frameId, rounds: 1 },
        bestRef: ref, bestRevision: revision, draft: work('Proposed copy'),
        title: 'Pricing',
        ...(base ? { bestImage: { ...ref, artifactId: 'base-capture', revision } } : {}),
        ...(draft ? { draftImage: { ...ref, artifactId: 'draft-capture', revision } } : {}),
        decision: { consumedImageCount: Number(base) + Number(draft),
            value: { decision: 'done', better: false, reason: 'Keep the earlier copy.', notes: [] } },
    })).resolves.toMatchObject({ basis });
});
