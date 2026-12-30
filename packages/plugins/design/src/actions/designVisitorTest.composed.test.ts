import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { SessionInputHandoffInputV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { expect, it } from 'vitest';

import { createDesignMixFixture, pinned, revision, session, work } from '../../testkit/designMixFixture.js';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { prepareSavedDesignVisitorTest } from './designVisitorTest.js';

const visitorTest = {
    key: 'checkout_delivery',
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
        expect(send!.input.text).toContain('deployment.version.save');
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

it('gives a saved Design one key for its Environment, whatever ID a device knows the Home by', () => {
    const saved = (environmentId: string, serverId: string) => prepareSavedDesignVisitorTest({ serverId, projectSourceId: 'storefront', environmentId }, {
        artifactId: 'first', revision, header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Delivery' }, body: JSON.stringify(work('First selected section')),
    });
    const here = saved('checkout-production', session.serverId);
    expect(here?.key).toMatch(/^design_.{12}$/);
    expect(saved('checkout-production', 'home-on-another-device')?.key).toBe(here?.key);
    expect(saved('checkout-staging', session.serverId)?.key).not.toBe(here?.key);
});
