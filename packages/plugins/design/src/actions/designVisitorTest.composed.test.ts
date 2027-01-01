import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { SessionInputHandoffInputV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { expect, it, vi } from 'vitest';

import { createDesignMixFixture, pinned, revision, session, work } from '../../testkit/designMixFixture.js';
import { DESIGN_ACTION_IDS as ids, designActionName } from './designActionIds.js';
import { DESIGN_MIX_ATTACHMENT } from './designMixActions.js';
import { prepareDesignLivePageRoundAttachment, prepareDesignVisitorTestHandoff } from './designVisitorTest.js';
import { prepareSavedDesignVisitorTest } from './designSavedVisitorTest.js';
import { designImproveSetup } from '../ui/designImproveResults.js';
import { readDesignStudioVisitorImprovement } from '../ui/designStudioRoutes.js';

const visitorTest = {
    key: 'checkout_delivery',
    comparisonVersionId: 'original-compact',
    environment: { serverId: session.serverId, projectSourceId: 'storefront', environmentId: 'checkout-production' },
    versions: [
        { versionId: 'compact', selection: pinned('first') },
        { versionId: 'detailed', selection: pinned('second') },
    ],
};

it('sends the selected private Design revisions and the Environment to the existing agent Session', async () => {
    const fixture = await createDesignMixFixture();
    try {
        fixture.advance('first', work('Changed after selection'), { packagePrevious: true });
        await expect(fixture.invoke(ids.mixHandoff, {
            visitorTest, sessionId: session.sessionId, idempotencyKey: 'build-checkout-test',
        })).resolves.toMatchObject({ kind: 'sendResult', session, result: { status: 'accepted' } });
        expect(fixture.sends).toMatchObject([{ session, idempotencyKey: 'build-checkout-test' }]);
        const [send] = fixture.sends as readonly { input: ReturnType<typeof SessionInputHandoffInputV1Schema.parse>['input'] }[];
        expect(send!.input.text).toContain('variant(');
        expect(send!.input.text).toContain(visitorTest.key);
        for (const sdkContract of ['initialAnswer', 'reportOutcome', 'assigned', 'shown', 'couldnt_show']) {
            expect.soft(send!.input.text).toContain(sdkContract);
        }
        expect(send!.input.text).toContain('deployment.version.save');
        expect(send!.input.text).toContain(JSON.stringify(visitorTest.comparisonVersionId));
        expect(send!.input.text).not.toContain('empty rules list');
        expect(send!.input.attachments).toHaveLength(1);
        const delivered = await fixture.resolveAttachment(send!.input.attachments![0]!);
        const context = delivered.attachments[0];
        if (context?.status !== 'ready') throw new Error('Missing visitor Design context');
        expect(JSON.parse(context.context!)).toEqual({ intent: 'visitor_test', ...visitorTest });
        const [{ selection: first }] = visitorTest.versions;
        await expect(fixture.invoke(ids.read, { ref: first!.ref, revision: first!.revision }))
            .resolves.toMatchObject({ work: work('First selected section') });
        fixture.inaccessible.add(first!.ref.artifactId);
        await expect(fixture.invoke(ids.read, { ref: first!.ref, revision: first!.revision }))
            .rejects.toMatchObject({ code: 'artifact_not_found' });
        await expect(fixture.invoke(ids.mixHandoff, {
            visitorTest, sessionId: session.sessionId, idempotencyKey: 'other-reader',
        })).rejects.toMatchObject({ code: 'artifact_not_found' });
        expect(fixture.sends).toHaveLength(1);
    } finally { await fixture.dispose(); }
});

it('hands the Agent ordered page versions for the private draft in the selected Environment', async () => {
    const fixture = await createDesignMixFixture();
    try {
        const pageTest = { ...visitorTest, reach: 'page', pageAddress: 'https://store.example/checkout',
            versions: visitorTest.versions.map((version, index) => ({ ...version, versionId: index ? 'b' : 'a' })) };
        await expect(fixture.invoke(ids.mixHandoff, {
            visitorTest: pageTest, sessionId: session.sessionId, idempotencyKey: 'build-checkout-page',
        })).resolves.toMatchObject({ kind: 'sendResult', session, result: { status: 'accepted' } });
        const [send] = fixture.sends as readonly { input: ReturnType<typeof SessionInputHandoffInputV1Schema.parse>['input'] }[];
        expect(send!.input.text).toContain('draft.pageEditor');
        expect(send!.input.text).toContain('deployment.version.save');
        expect(send!.input.text).toContain(pageTest.key);
        const context = (await fixture.resolveAttachment(send!.input.attachments![0]!)).attachments[0];
        if (context?.status !== 'ready') throw new Error('Missing visitor Design context');
        expect(JSON.parse(context.context!)).toEqual({ intent: 'visitor_test', ...pageTest });
    } finally { await fixture.dispose(); }
});

it('dispatches the live page comparison and panel instruction and refuses other reach or extra facts', async () => {
    const facts = { key: visitorTest.key, environment: visitorTest.environment, comparisonVersionId: 'b',
        reach: 'page', pageAddress: 'https://store.example/checkout' } as const;
    const { attachment, key, value, presentation } = prepareDesignLivePageRoundAttachment(facts, 'live-page-round');
    const schema = DESIGN_MIX_ATTACHMENT.value;
    expect(schema.safeParse({ ...value, visitorTest: { ...facts, reach: 'release' } }).success).toBe(false);
    expect(schema.safeParse({ ...value, visitorTest: { ...facts, extra: true } }).success).toBe(false);

    const fixture = await createDesignMixFixture();
    try {
        const result = await fixture.resolveAttachment({ attachmentLocalId: attachment.localId,
            value: { key, value: schema.parse(value), presentation } });
        const dispatched = result.attachments[0];
        if (dispatched?.status !== 'ready') throw new Error('Missing live page round context');
        expect(JSON.parse(dispatched.context!)).toEqual({ intent: 'draw_another_page_round', visitorTest: facts });
        expect(dispatched.instruction).toEqual(expect.stringContaining(designActionName(ids.panelStart)));
    } finally { await fixture.dispose(); }
});

it('leaves the compared page version where it is when another round goes onto the page', () => {
    const { versions: [version] } = visitorTest;
    const { visitorTest: handedOver } = prepareDesignVisitorTestHandoff({
        ...visitorTest, reach: 'page', pageAddress: 'https://store.example/checkout', comparisonVersionId: 'a', versions: [version!],
    }, session.sessionId);
    expect(handedOver.versions.map(({ versionId }) => versionId)).toEqual(['b']);
});

it('gives a saved Design one key for its Environment, whatever ID a device knows the Home by', () => {
    const saved = (environmentId: string, serverId: string) => prepareSavedDesignVisitorTest({ serverId, projectSourceId: 'storefront', environmentId }, {
        artifactId: 'first', revision, header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Delivery' }, body: JSON.stringify(work('First selected section')),
    });
    const here = saved('checkout-production', session.serverId);
    expect(here?.key).toMatch(/^design_.{12}$/);
    expect(saved('checkout-production', 'home-on-another-device')?.key).toBe(here?.key);
    expect(saved('checkout-staging', session.serverId)?.key).not.toBe(here?.key);
});

it('retains the judged frame in the private link and reads that frame using Design’s own access rules', async () => {
    const { DeploymentVersionDraftDesignLinkV1Schema } = await import('@happier-dev/protocol/deployments/deploymentVersionsV1');
    const fixture = await createDesignMixFixture();
    try {
        const { ref, revision, frameId } = pinned('first');
        const link = DeploymentVersionDraftDesignLinkV1Schema.parse({ versionId: 'b', ref, revision, frameId });
        const source = await fixture.invoke(ids.read, { ref: link.ref, revision: link.revision });
        expect(source).toMatchObject({ work: { frames: { [link.frameId!]: { frameId } } } });
        const { key, environment } = visitorTest;
        const launch = readDesignStudioVisitorImprovement({ visitorImprovement: {
            sessionId: session.sessionId, revision: link.revision, frameId: link.frameId,
            visitorTest: { key, environment, comparisonVersionId: link.versionId },
        } });
        if (!launch) throw new Error('Missing Keep improving launch');
        const executeAction = vi.fn(async () => ({ status: 'started' }));
        const signal = new AbortController().signal;
        const current = { ...revision, bodyVersion: revision.bodyVersion + 1 };
        const setupFor = (frameId: string) => designImproveSetup({ executeAction, signal, sessionId: launch.sessionId, from: { brief: 'Checkout' },
            visitorImprovement: launch,
            target: { ref: link.ref, frameId, name: 'Checkout', revision: async () => current },
        });
        const setup = setupFor(launch.frameId);
        await setup.start({ engine: 'improver', judge: 'judge', rounds: 2 });
        expect(executeAction).toHaveBeenCalledWith(ids.panelStart, expect.objectContaining({
            sessionId: session.sessionId, improve: { ref, revision, frameId, rounds: 2 },
            visitorTest: { key, environment, comparisonVersionId: 'b' },
        }), { signal });

        // Another frame picked in the same design is improved as it is now, and stays out of the test.
        await setupFor('another-frame').start({ engine: 'improver', judge: 'judge', rounds: 2 });
        const [, ordinary] = executeAction.mock.lastCall as unknown as [string, Readonly<Record<string, unknown>>];
        expect(ordinary.improve).toEqual({ ref, revision: current, frameId: 'another-frame', rounds: 2 });
        expect(ordinary).not.toHaveProperty('visitorTest');
        fixture.inaccessible.add(ref.artifactId);
        await expect(fixture.invoke(ids.read, { ref: link.ref, revision: link.revision }))
            .rejects.toMatchObject({ code: 'artifact_not_found' });
    } finally { await fixture.dispose(); }
});
