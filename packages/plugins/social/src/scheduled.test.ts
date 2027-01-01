import { describe, expect, it, vi } from 'vitest';
import { definePlugin, PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '@happier-dev/plugin-sdk/manifest';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { productAnalyticsCollectorActions } from '@happier-dev/plugin-sdk/database';
import { seoCollectorAnalyticsReadRef } from '@happier-dev/seo-protocol/v1';
import { AUTOMATION_PREFERRED_SLOT_ACTION_ID_V1, parseQualifiedPluginActionId, pluginActionDeclarationIsReadOnlyForInput } from '@happier-dev/plugin-sdk/actions';
import { getActionSpec } from '@happier-dev/plugin-sdk/actions';
import * as social from './manifest.js';
import { openNativeProvider } from './providers.js';
import { resolveDraft } from './postDraft.js';
import { part, scheduledPosts } from './postRecords.js';
import { socialProviderProtocol } from './providerProtocol.js';
type TargetedContributionsService = PluginInvocationContext['services']['targetedContributions'];
import { SOCIAL_ACTIONS } from './actionIds.js';
import { executeHostedScheduledPost } from './scheduled.js';
import { provider } from './posting.js';
import { countSocialNeedsYou, projectSocialCampaigns, projectSocialPublished, projectSocialQueue } from './ui/model.js';
import { scheduledRowOperand, type HistoryRow } from './ui/surfaceData.js';
import { account, harness, photo, project, scheduledCause, schedulePost } from './scheduled.test-support.js';

const cloudCredential = { resourceId: 'social-secret', revision: 1 };

it('refuses a personal credential before an Action saves a Social schedule', async () => {
    const fixture = harness();
    const host = await fixture.actionHost();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const input = { project, scheduledAt: 2000, parts: [{ text: 'Ready to ship' }] };
    const selection = { source: 'team_resource', resourceId: 'shared-resource', deliveryMode: 'brokered' };
    const team = { ...input, account: { teamId: 'team', selection } };
    const personal = { ...input, account: { teamId: null, selection } };
    const schedule = social.actions[SOCIAL_ACTIONS.schedule];
    const validate = compilePluginJsonSchema(schedule.inputSchema.jsonSchema);
    try {
        expect(isValidPluginJsonSchemaValue(validate, team)).toBe(true);
        const message = 'Use your own connected account or an account shared by a Team.';
        await expect(host.invokeAction(SOCIAL_ACTIONS.schedule, personal, fixture.context(1000)))
            .rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid', message });
        expect(fixture.automations.size).toBe(0);
        const first = await host.invokeAction(SOCIAL_ACTIONS.schedule, { ...input, account }, fixture.context(1000));
        expect(first).toHaveProperty('automationId');
        await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledUpdate, {
            scheduledPostId: (first as { scheduledPostId: string }).scheduledPostId, account: personal.account,
        }, fixture.context(1000))).rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid', message });
        expect(fixture.automations.size).toBe(1);
    } finally { clock.mockRestore(); await host.dispose(); }
});

it('treats a project file import as an effect while exact Artifact attachment remains a read', () => {
    const prepare = social.actions[SOCIAL_ACTIONS.mediaPrepare];
    expect(prepare.dangerLevel).toBe('writesRemote');
    expect(pluginActionDeclarationIsReadOnlyForInput(prepare, { path: photo.path, project })).toBe(false);
    expect(pluginActionDeclarationIsReadOnlyForInput(prepare, { path: photo.path })).toBe(true);
    expect(pluginActionDeclarationIsReadOnlyForInput(prepare, { artifactId: 'capture', artifactRevision: {
        headerVersion: 1, bodyVersion: 1,
    }, sha256: photo.sha256, mimeType: 'image/png', size: 3 })).toBe(true);
});

it.each(['current', 'legacy', 'grouped', 'retained attachment without alt text'] as const)(
    'reschedules %s Machine rows through strict Account Collection storage',
    async shape => {
        const fixture = harness();
        const validate = compilePluginJsonSchema(scheduledPosts.schema.jsonSchema);
        fixture.collection.put.mockImplementation((value, options) => {
            if (!isValidPluginJsonSchemaValue(validate, value)) {
                return Promise.reject(new PluginError({ code: 'plugin_collection_invalid_value' }));
            }
            return fixture.store.put(value, options);
        });
        const parts = [{ text: 'Ready to ship',
            ...(shape === 'retained attachment without alt text' ? { media: [{ ...photo, altText: 'Previous alt text' }] } : {}),
        }];
        const scheduled = shape === 'grouped' ? await social.actions[SOCIAL_ACTIONS.schedule].run({
            project, scheduledAt: 2000, targets: [
                { account, parts: [{ text: 'Ready to ship' }] },
                { account: { ...account, accountId: 'bob' }, parts: [{ text: 'Peer copy' }] },
            ],
        }, fixture.context(1000)) : await schedulePost(fixture, parts);
        const [selected, ...peers] = 'targets' in scheduled ? scheduled.targets.map(target => target.outcome) : [scheduled];
        const { scheduledPostId, automationId } = selected!;
        if (shape === 'legacy') {
            const saved = (await fixture.store.get(scheduledPostId))!;
            const { contentHash, ...legacy } = saved.value;
            expect(contentHash).toBeDefined();
            await fixture.store.put(legacy, { expectedRevision: saved.revision });
        }

        await expect(social.actions[SOCIAL_ACTIONS.scheduledUpdate].run({
            account, scheduledPostId, scheduledAt: 3000,
            ...(shape === 'retained attachment without alt text'
                ? { parts: [{ text: 'Ready to ship', media: [{ path: photo.path }] }] } : {}),
        }, fixture.context(1500))).resolves.toMatchObject({ scheduledPostId, scheduledAt: 3000 });

        const row = (await fixture.store.get(scheduledPostId))!.value;
        const trigger = fixture.automations.get(automationId)?.triggers[0];
        expect(trigger).toMatchObject({ revision: 1, schedule: { kind: 'once', scheduledAt: 3000 } });
        expect(row).toMatchObject({
            scheduledAt: 3000, activeDraftRevision: trigger?.revision,
            approvedDrafts: [
                { triggerRevision: 0, scheduledAt: 2000, parts: [{ text: 'Ready to ship' }] },
                { triggerRevision: 1, scheduledAt: 3000, parts: [{ text: 'Ready to ship' }] },
            ],
        });
        if (shape === 'retained attachment without alt text') {
            expect(row.approvedDrafts?.[0]?.parts[0]?.media?.[0]).toMatchObject({
                ...photo, altText: 'Previous alt text',
            });
            expect(row.parts[0]?.media?.[0]).toMatchObject(photo);
            expect(row.parts[0]?.media?.[0]).not.toHaveProperty('altText');
        }
        if (shape === 'grouped') {
            expect(peers).toHaveLength(1);
            const peer = (await fixture.store.get(peers[0]!.scheduledPostId))!.value;
            expect(peer).toMatchObject({
                scheduledAt: 3000, activeDraftRevision: trigger?.revision,
                approvedDrafts: [
                    { triggerRevision: 0, scheduledAt: 2000, parts: [{ text: 'Peer copy' }] },
                    { triggerRevision: 1, scheduledAt: 3000, parts: [{ text: 'Peer copy' }] },
                ],
            });
        }
        expect(fixture.calls).toHaveLength(0);
    },
);

it.each([true, false])('resumes the same interrupted group edit with copy change %s while refusing a competing edit', async changesCopy => {
    const fixture = harness();
    const peer = { ...account, accountId: 'bob' };
    const [selected, sibling] = (await social.actions[SOCIAL_ACTIONS.schedule].run({
        project, scheduledAt: 2000, targets: [
            { account, parts: [{ text: 'Original copy' }] },
            { account: peer, parts: [{ text: 'Peer copy' }] },
        ],
    }, fixture.context(1000)) as { targets: { outcome: { scheduledPostId: string; automationId: string } }[] })
        .targets.map(target => target.outcome);
    const scheduledPostId = selected!.scheduledPostId;
    const expectedRevision = (await fixture.store.get(scheduledPostId))!.revision;
    const updatedText = changesCopy ? 'Revised copy' : 'Original copy';
    const update = { scheduledPostId, account, expectedRevision, scheduledAt: 3000,
        ...(changesCopy ? { parts: [{ text: updatedText }] } : {}) };
    const actions = social.actions;
    fixture.collection.put.mockImplementationOnce(fixture.store.put)
        .mockRejectedValueOnce(new PluginError({ code: 'outcome_unknown' }));

    await expect(actions[SOCIAL_ACTIONS.scheduledUpdate].run(update, fixture.context(1500)))
        .rejects.toMatchObject({ code: 'outcome_unknown' });
    const read = () => actions[SOCIAL_ACTIONS.scheduledList].run({}, fixture.context(1500));
    const original = await read();
    expect(original.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: scheduledPostId, scheduledAt: 2000, parts: [{ text: 'Original copy' }] }),
        expect.objectContaining({ id: sibling!.scheduledPostId, scheduledAt: 2000, parts: [{ text: 'Peer copy' }] }),
    ]));
    expect(fixture.automations.get(selected!.automationId)?.triggers[0]?.revision).toBe(0);
    await expect(actions[SOCIAL_ACTIONS.scheduledUpdate].run({
        ...update, parts: [{ text: 'Competing copy' }],
    }, fixture.context(1500))).rejects.toMatchObject({ code: 'scheduled_post_revision_conflict' });
    fixture.getBinding.mockResolvedValueOnce({ purpose: 'social', service: peer.service, account: peer,
        target: { kind: 'account', displayName: 'Bob' } });
    await expect(actions[SOCIAL_ACTIONS.scheduledUpdate].run({
        scheduledPostId: sibling!.scheduledPostId, account: peer, scheduledAt: 3000, parts: [{ text: 'Competing peer copy' }],
    }, fixture.context(1500))).rejects.toMatchObject({ code: 'scheduled_post_revision_conflict' });
    expect(await read()).toEqual(original);

    await expect(actions[SOCIAL_ACTIONS.scheduledUpdate].run(update, fixture.context(1500)))
        .resolves.toMatchObject({ scheduledPostId, scheduledAt: 3000 });
    expect((await read()).items).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: scheduledPostId, scheduledAt: 3000, parts: [{ text: updatedText }] }),
        expect.objectContaining({ id: sibling!.scheduledPostId, scheduledAt: 3000, parts: [{ text: 'Peer copy' }] }),
    ]));
    expect(fixture.automations.get(selected!.automationId)?.triggers[0]?.revision).toBe(1);
});

it.each(['selected', 'sibling'] as const)(
    'reopens and edits a group after the %s projection fails following trigger activation', async failedProjection => {
        const fixture = harness();
        const actions = social.actions;
        const peer = { ...account, accountId: 'bob' };
        const scheduled = await actions[SOCIAL_ACTIONS.schedule].run({
            project, scheduledAt: 2000, targets: [
                { account, parts: [{ text: 'Original copy' }] },
                { account: peer, parts: [{ text: 'Sibling copy' }] },
            ],
        }, fixture.context(1000));
        if (!('targets' in scheduled)) throw new Error('Expected the group schedule');
        const [selected, sibling] = scheduled.targets.map(target => target.outcome);
        const { scheduledPostId, automationId } = selected!;
        const read = async () => {
            const result = await actions[SOCIAL_ACTIONS.scheduledList].run({}, fixture.context(1500));
            if (result === null || typeof result !== 'object' || !('items' in result) || !Array.isArray(result.items)) {
                throw new Error('Expected the scheduled list');
            }
            return result.items as (HistoryRow & { revision: number })[];
        };
        const save = async (text: string) => {
            const row = (await read()).find(row => row.id === scheduledPostId)!;
            return actions[SOCIAL_ACTIONS.scheduledUpdate].run({
                scheduledPostId, account: row.account, expectedRevision: row.revision, parts: [{ text }],
            }, fixture.context(1500));
        };
        const trigger = () => fixture.automations.get(automationId)!.triggers[0]!;
        const original = (await read()).find(row => row.id === scheduledPostId)!;
        fixture.collection.put.mockImplementationOnce(fixture.store.put).mockImplementationOnce(fixture.store.put);
        if (failedProjection === 'sibling') fixture.collection.put.mockImplementationOnce(fixture.store.put);
        fixture.collection.put.mockRejectedValueOnce(new PluginError({ code: 'outcome_unknown' }));

        await expect(save('Approved copy')).rejects.toMatchObject({ code: 'outcome_unknown' });
        expect(trigger().revision).toBe(1);
        expect(await read()).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: scheduledPostId, revision: expect.any(Number), parts: [{ text: 'Approved copy' }] }),
            expect.objectContaining({ id: sibling!.scheduledPostId, parts: [{ text: 'Sibling copy' }] }),
        ]));
        expect((await read()).find(row => row.id === scheduledPostId)!.revision).toBeGreaterThan(original.revision);
        await expect(save('Approved copy')).resolves.toMatchObject({ scheduledPostId });
        await expect(save('New copy')).resolves.toMatchObject({ scheduledPostId });
        expect(await read()).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: scheduledPostId, parts: [{ text: 'New copy' }] }),
            expect.objectContaining({ id: sibling!.scheduledPostId, parts: [{ text: 'Sibling copy' }] }),
        ]));

        const fire = actions[SOCIAL_ACTIONS.scheduledPublish];
        const inputs = fire.inputSchema.parse(fixture.automations.get(automationId)!.inputs);
        for (let attempt = 0; attempt < 2; attempt++) {
            await expect(fire.run(inputs, fixture.context(2000, true, trigger().revision, 2000)))
                .resolves.toMatchObject({ targets: [
                    { scheduledPostId, outcome: { status: 'published' } },
                    { scheduledPostId: sibling!.scheduledPostId, outcome: { status: 'published' } },
                ] });
        }
        expect(fixture.calls.map(request => JSON.parse(Buffer.from(request.body!).toString()).text).sort())
            .toEqual(['New copy', 'Sibling copy']);
    },
);

it('keeps the approved publication key when somebody edits a scheduled post', async () => {
    const fixture = harness();
    const host = await fixture.actionHost();
    const publicToken = 'launch.approved.post';
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
        const { scheduledPostId } = await host.invokeAction(SOCIAL_ACTIONS.schedule, {
            account, project, publicToken, parts: [{ text: 'Approved copy' }], scheduledAt: 2000,
        }, fixture.context(1000)) as { scheduledPostId: string };
        const before = await fixture.store.get(scheduledPostId);
        expect(before?.value).toMatchObject({ publicToken });
        const triggerWrites = () => fixture.trigger.mock.calls.filter(([id]) => id === 'workflow.trigger.update').length;

        const update = { scheduledPostId, account, scheduledAt: 3000, parts: [{ text: 'Revised copy' }] };
        await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledUpdate, { ...update, publicToken: 'replacement.post.key' },
            fixture.context(1500))).rejects.toMatchObject({ code: 'invalid_input' });
        expect(await fixture.store.get(scheduledPostId)).toEqual(before);
        expect(triggerWrites()).toBe(0);
        expect(fixture.calls).toHaveLength(0);

        await host.invokeAction(SOCIAL_ACTIONS.scheduledUpdate, { ...update, publicToken }, fixture.context(1500));
        expect((await fixture.store.get(scheduledPostId))?.value).toMatchObject({ publicToken });
        expect(triggerWrites()).toBe(1);
        expect(fixture.calls).toHaveLength(0);
    } finally {
        clock.mockRestore();
        await host.dispose();
    }
});

it('replays saved grouped outcomes without resending the settled prefix', async () => {
    const fixture = harness();
    const other = { ...account, accountId: 'bob' };
    const scheduled = await social.actions[SOCIAL_ACTIONS.schedule].run({ project, scheduledAt: 2000, targets: [
        { account, parts: [{ text: 'Alice copy' }, { text: 'Alice second' }] },
        { account: other, parts: [{ text: 'Bob copy' }, { text: 'Bob second' }] },
    ] }, fixture.context(1000));
    if (!('targets' in scheduled)) throw new Error('Expected the group schedule');
    const [alice, bob] = scheduled.targets.map(target => target.outcome);
    const partial = { status: 'partial' as const, posts: [{ id: 'alice-first', url: 'https://x.com/alice/status/first' }],
        failedIndex: 1, cause: { code: 'rate_limited' } };
    const unknown = { status: 'outcome_unknown' as const, posts: [{ id: 'bob-first', url: 'https://x.com/bob/status/first' }],
        failedIndex: 1, profileUrl: 'https://x.com/bob' };
    for (const [row, outcome] of [[alice, partial], [bob, unknown]] as const) {
        const saved = await fixture.store.get(row!.scheduledPostId);
        if (!saved) throw new Error('Expected the scheduled row');
        await fixture.store.put({ ...saved.value, outcome,
            approvedDrafts: saved.value.approvedDrafts?.map(draft => ({ ...draft, outcome })) }, { expectedRevision: saved.revision });
    }
    const [automation] = [...fixture.automations.values()];
    const fire = social.actions[SOCIAL_ACTIONS.scheduledPublish];
    const result = await fire.run(fire.inputSchema.parse(automation!.inputs), fixture.context(2000, true, 0, 2000));
    expect(result).toMatchObject({ targets: [
        { outcome: { status: 'partial', posts: partial.posts, failedIndex: 1 } },
        { outcome: { status: 'outcome_unknown', posts: unknown.posts, failedIndex: 1 } },
    ] });
    expect(fixture.calls).toHaveLength(0);
});

it('admits one Automation, retaining the exact approved Site and key per destination through a scheduled edit', async () => {
    const approvedKeys = ['launch.first.post', 'launch.second.post'];
    const isAlicePublication = (request: HttpRequest) =>
        Buffer.from(request.body!).toString().includes(approvedKeys[0]!);
    const fixture = harness(
        request => isAlicePublication(request) ? { data: { id: 'published-1' } } : { title: 'Bad Request' },
        request => isAlicePublication(request) ? 201 : 400,
    );
    const host = await fixture.actionHost();
    const other = { service: { ...account.service }, accountId: 'bob' };
    const attributionSiteId = 'lumen-site';
    const approvedLink = (index: number, path: string) =>
        `https://lumen.example/${path}?utm_campaign=launch&happier_post=${approvedKeys[index]}`;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
        const scheduled = host.invokeAction(SOCIAL_ACTIONS.schedule, {
            project,
            scheduledAt: 2000,
            attributionSiteId,
            targets: [
                { account, parts: [{ text: approvedLink(0, 'alice') }], publicToken: approvedKeys[0] },
                { account: other, parts: [{ text: approvedLink(1, 'bob') }], publicToken: approvedKeys[1] },
            ],
        }, fixture.context(1000));
        await expect(scheduled).resolves.toMatchObject({ targets: [
            { account, outcome: { status: 'scheduled', scheduledPostId: expect.any(String) } },
            { account: other, outcome: { status: 'scheduled' } },
        ] });
        const [automation] = [...fixture.automations.values()];
        expect([...fixture.automations.values()]).toMatchObject([
            { triggers: [{ schedule: { kind: 'once', scheduledAt: 2000 } }] },
        ]);
        expect(fixture.calls).toEqual([]);
        const fire = (at: number, revision = 0, scheduledFor = 2000) => {
            clock.mockReturnValue(at);
            return host.invokeAction(SOCIAL_ACTIONS.scheduledPublish, automation?.inputs, fixture.context(at, true, revision, scheduledFor));
        };
        clock.mockReturnValue(1900);
        const manual = fixture.context(1900);
        await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledPublish, automation?.inputs, {
            ...manual,
            caller: { kind: 'automationRun', automationId: 'automation-1', runId: 'manual-run',
                cause: { kind: 'manual', invokedAt: 1900 } },
        })).rejects.toMatchObject({ code: 'scheduled_automation_required' });
        expect(fixture.calls).toEqual([]);

        await expect(fire(1900)).resolves.toMatchObject({ targets: [
            { account, outcome: { status: 'failed', cause: { code: 'not_due' } } },
            { account: other, outcome: { status: 'failed', cause: { code: 'not_due' } } },
        ] });
        expect(fixture.calls).toEqual([]);
        const input = automation?.inputs as { targets: { scheduledPostId: string }[] };
        await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledUpdate, {
            scheduledPostId: input.targets[0]!.scheduledPostId, account, scheduledAt: 3000,
            parts: [{ text: approvedLink(0, 'updated-alice') }],
        }, fixture.context(1900))).resolves.toMatchObject({ scheduledAt: 3000 });
        expect([...fixture.automations.values()]).toMatchObject([
            { triggers: [{ revision: 1, schedule: { kind: 'once', scheduledAt: 3000 } }] },
        ]);
        await expect(fire(2000, 1, 3000)).resolves.toMatchObject({ targets: [
            { account, outcome: { status: 'failed', cause: { code: 'not_due' } } },
            { account: other, outcome: { status: 'failed', cause: { code: 'not_due' } } },
        ] });
        expect(fixture.calls).toEqual([]);
        await expect(fire(3000, 1, 3000)).resolves.toMatchObject({ targets: [
            { account, outcome: { status: 'published', posts: [{ id: 'published-1' }] } },
            { account: other, outcome: { status: 'failed', cause: { code: 'provider_rejected' } } },
        ] });
        await fire(3000, 1, 3000);
        expect(fixture.calls.map(request => JSON.parse(Buffer.from(request.body!).toString()).text).sort())
            .toEqual([approvedLink(0, 'updated-alice'), approvedLink(1, 'bob')].sort());
        const retained = await Promise.all(input.targets.map(({ scheduledPostId }) => fixture.store.get(scheduledPostId)));
        expect(retained.map(row => row?.value)).toMatchObject([
            { account, attributionSiteId, publicToken: approvedKeys[0], outcome: { status: 'published' } },
            { account: other, attributionSiteId, publicToken: approvedKeys[1], outcome: { status: 'failed' } },
        ]);
    } finally {
        clock.mockRestore();
        await host.dispose();
    }
});

it.each(['surviving target', 'last target'] as const)('cancels the selected destination of a grouped Machine occurrence: %s', async mode => {
    const fixture = harness();
    const host = await fixture.actionHost();
    const other = { ...account, accountId: 'bob' };
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
        await host.invokeAction(SOCIAL_ACTIONS.schedule, {
            project,
            scheduledAt: 2000,
            targets: [
                { account: other, parts: [{ text: 'Cancelled Bob' }] },
                { account, parts: [{ text: 'Queued Alice' }] },
            ],
        }, fixture.context(1000));
        const [automation] = [...fixture.automations.values()];
        const { targets: [first, second] } = automation!.inputs as { targets: { scheduledPostId: string }[] };
        const cancel = (scheduledPostId: string) => host.invokeAction(
            SOCIAL_ACTIONS.scheduledCancel, { scheduledPostId }, fixture.context(1000),
        );
        await expect(cancel(first!.scheduledPostId)).resolves.toMatchObject({ cancelled: true });
        expect((await fixture.store.get(first!.scheduledPostId))?.value.outcome).toEqual({ status: 'cancelled' });
        expect((await fixture.store.get(second!.scheduledPostId))?.value.outcome).toBeNull();
        expect(fixture.automations.get(automation!.automationId)?.enabled).toBe(true);
        expect(fixture.calls).toHaveLength(0);

        const disableCount = () => fixture.trigger.mock.calls.filter(([action, input]) =>
            action === 'workflow.trigger.update' && getActionSpec(action).inputSchema.parse(input).patch.enabled === false,
        ).length;
        if (mode === 'last target') {
            await expect(cancel(second!.scheduledPostId)).resolves.toMatchObject({ cancelled: true });
            expect((await fixture.store.get(second!.scheduledPostId))?.value.outcome).toEqual({ status: 'cancelled' });
            expect(fixture.automations.get(automation!.automationId)?.enabled).toBe(false);
            expect(disableCount()).toBe(1);
            expect(fixture.calls).toHaveLength(0);
            return;
        }

        await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledUpdate, {
            scheduledPostId: second!.scheduledPostId, account, scheduledAt: 3000,
        }, fixture.context(1000))).resolves.toMatchObject({ scheduledAt: 3000 });
        const fire = (at: number) => {
            clock.mockReturnValue(at);
            return host.invokeAction(SOCIAL_ACTIONS.scheduledPublish, automation!.inputs, fixture.context(at, true, 1, 3000));
        };
        await fire(2000);
        expect(fixture.calls).toHaveLength(0);
        await fire(3000);
        await fire(3000);
        expect((await fixture.store.get(first!.scheduledPostId))?.value.outcome).toEqual({ status: 'cancelled' });
        expect((await fixture.store.get(second!.scheduledPostId))?.value.outcome).toMatchObject({ status: 'published' });
        expect(fixture.calls.map(request => JSON.parse(Buffer.from(request.body!).toString()))).toEqual([{ text: 'Queued Alice' }]);
        expect(disableCount()).toBe(0);
    } finally {
        clock.mockRestore();
        await host.dispose();
    }
});


it('refuses to cancel a single Machine post after its occurrence was admitted', async () => {
    const fixture = harness();
    const { scheduledPostId, automationId } = await schedulePost(fixture);
    fixture.markMachineRunAdmitted({ automationId, state: 'queued' });
    await expect(social.actions['scheduled-cancel'].run({ scheduledPostId }, fixture.context(1999)))
        .rejects.toMatchObject({ code: 'scheduled_post_active', message: 'Sending has already started. This post can’t be cancelled.' });
    expect((await fixture.store.get(scheduledPostId))?.value.outcome).toBeNull();
    expect(fixture.automations.get(automationId)?.enabled).toBe(true);
});

it.each(['queued', 'claimed', 'running'] as const)(
    'refuses a grouped Machine withdrawal after its occurrence was admitted (%s)', async state => {
        const fixture = harness();
        const host = await fixture.actionHost();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
        const other = { ...account, accountId: 'bob' };
        try {
            await host.invokeAction(SOCIAL_ACTIONS.schedule, { project, scheduledAt: 2000, targets: [
                { account, parts: [{ text: 'Admitted Alice' }] },
                { account: other, parts: [{ text: 'Admitted Bob' }] },
            ] }, fixture.context(1000));
            const [automation] = [...fixture.automations.values()];
            const { targets: [first, second] } = automation!.inputs as { targets: { scheduledPostId: string }[] };
            fixture.markMachineRunAdmitted({ automationId: automation!.automationId, state });
            clock.mockReturnValue(2000);
            await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledCancel, { scheduledPostId: second!.scheduledPostId },
                fixture.context(2000))).rejects.toMatchObject({ code: 'scheduled_post_active', message: 'Sending has already started. This post can’t be cancelled.' });
            expect((await fixture.store.get(second!.scheduledPostId))?.value.outcome).toBeNull();
            await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledPublish, automation!.inputs, fixture.context(2000, true)))
                .resolves.toMatchObject({ targets: [
                    { scheduledPostId: first!.scheduledPostId, outcome: { status: 'published' } },
                    { scheduledPostId: second!.scheduledPostId, outcome: { status: 'published' } },
                ] });
        } finally {
            clock.mockRestore();
            await host.dispose();
        }
    },
);

it('keeps an admitted posting profile when a different account is refused', async () => {
    const refused = { ...account, accountId: 'refused' };
    const fixture = harness();
    const host = await fixture.actionHost();
    const context = fixture.context(1000);
    const aliceProfile = await host.invokeAction(SOCIAL_ACTIONS.accountInfo, { account }, context);
    fixture.trigger.mockImplementation(async (id, value) => {
        expect(id).toEqual({ pluginId: social.manifest.id, localId: SOCIAL_ACTIONS.accountInfo });
        if ((value as { account: typeof account }).account.accountId === refused.accountId) {
            throw new PluginError({ code: 'connected_account_not_authorized' });
        }
        return host.invokeAction(SOCIAL_ACTIONS.accountInfo, value, context);
    });
    await expect(host.invokeAction(SOCIAL_ACTIONS.accountInfoList, {
        targets: [{ account: refused }, { account }],
    }, context)).resolves.toEqual({ accounts: [{ account, info: aliceProfile }] });
});

describe('Social scheduled publication', () => {
    it('uses one Automation projection to skip a booked local time and preserve the preference across daylight saving', async () => {
        const fixture = harness();
        const now = Date.parse('2026-03-07T12:00:00Z');
        const booked = Date.parse('2026-03-07T14:00:00Z');
        const host = await fixture.actionHost();
        const context = fixture.context(now);
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        try {
            await host.invokeAction(SOCIAL_ACTIONS.schedule, {
                account, project, parts: [{ text: 'Already scheduled' }], scheduledAt: booked,
            }, context);

            fixture.trigger.mockClear();
            await expect(host.invokeAction(SOCIAL_ACTIONS.nextSlot, {
                targets: [{ account }], timeZone: 'America/New_York', preferredTimes: ['09:00'],
            }, context)).resolves.toEqual({ scheduledAt: Date.parse('2026-03-08T13:00:00Z') });
            expect(fixture.trigger.mock.calls.filter(([id]) => id === 'workflow.trigger.list')).toHaveLength(1);
            expect(fixture.trigger.mock.calls.filter(([id]) => id === AUTOMATION_PREFERRED_SLOT_ACTION_ID_V1)).toEqual([
                [AUTOMATION_PREFERRED_SLOT_ACTION_ID_V1, {
                    timeZone: 'America/New_York', preferredTimes: ['09:00'], occupied: [booked],
                }, expect.anything()],
            ]);
            expect(fixture.calls).toHaveLength(0);

            const notBefore = Date.parse('2026-03-20T04:00:00Z');
            await host.invokeAction(SOCIAL_ACTIONS.nextSlot, {
                targets: [{ account }], timeZone: 'America/New_York', preferredTimes: ['09:00'], notBefore,
            }, context);
            expect(fixture.trigger.mock.calls.at(-1)?.[1]).toMatchObject({ notBefore });
        } finally { clock.mockRestore(); await host.dispose(); }
    });

    it('skips the edited group’s other account’s booking until that account is cancelled', async () => {
        const fixture = harness();
        const host = await fixture.actionHost();
        const now = Date.parse('2026-03-07T12:00:00Z');
        const booked = Date.parse('2026-03-07T14:00:00Z');
        const peer = { ...account, accountId: 'bob' };
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        try {
            const group = await host.invokeAction(SOCIAL_ACTIONS.schedule, {
                project, scheduledAt: Date.parse('2026-03-07T15:00:00Z'),
                targets: [{ account, parts: [{ text: 'Alice copy' }] }, { account: peer, parts: [{ text: 'Bob copy' }] }],
            }, fixture.context(now)) as { targets: { outcome: { scheduledPostId: string } }[] };
            await host.invokeAction(SOCIAL_ACTIONS.schedule, {
                project, scheduledAt: booked, targets: [{ account: peer, parts: [{ text: 'Other booking' }] }],
            }, fixture.context(now));
            const excludeScheduledPostId = group.targets[0]!.outcome.scheduledPostId;
            for (const targets of [[{ account }, { account: peer }], [{ account }]]) {
                await expect(host.invokeAction(SOCIAL_ACTIONS.nextSlot, {
                    targets, excludeScheduledPostId, timeZone: 'America/New_York', preferredTimes: ['09:00'],
                }, fixture.context(now))).resolves.toEqual({ scheduledAt: Date.parse('2026-03-08T13:00:00Z') });
            }
            await host.invokeAction(SOCIAL_ACTIONS.scheduledCancel, {
                scheduledPostId: group.targets[1]!.outcome.scheduledPostId,
            }, fixture.context(now));
            await expect(host.invokeAction(SOCIAL_ACTIONS.nextSlot, {
                targets: [{ account }], excludeScheduledPostId, timeZone: 'America/New_York', preferredTimes: ['09:00'],
            }, fixture.context(now))).resolves.toEqual({ scheduledAt: booked });
            await expect(host.invokeAction(SOCIAL_ACTIONS.nextSlot, {
                targets: [{ account: peer }], timeZone: 'America/New_York', preferredTimes: ['10:00'],
            }, fixture.context(now))).resolves.toEqual({ scheduledAt: Date.parse('2026-03-07T15:00:00Z') });
        } finally { clock.mockRestore(); await host.dispose(); }
    });

    it('returns only the attention count for both Machine and Home history in one Action', async () => {
        const fixture = harness();
        await fixture.store.put({
            id: 'machine-failed', account, parts: [{ text: 'Machine post body' }], scheduledAt: 2000, automationId: null,
            outcome: { status: 'failed', posts: [], failedIndex: 0 },
        }, { expectedRevision: 'absent' });
        await fixture.store.put({
            id: 'machine-cancelled', account, parts: [{ text: 'Cancelled post body' }], scheduledAt: 2001, automationId: null,
            outcome: { status: 'cancelled' },
        }, { expectedRevision: 'absent' });
        const { scheduledPostId } = await social.actions['post-schedule'].run({
            account, project, siteId: 'site-1', cloudCredential,
            parts: [{ text: 'Cloud post body' }], scheduledAt: 2000,
        }, fixture.context(1000));
        const saved = fixture.cloudPosts.get(scheduledPostId)!;
        fixture.cloudPosts.set(scheduledPostId, {
            ...saved, value: { ...saved.value, outcome: { status: 'outcome_unknown', posts: [], failedIndex: 0 } },
        });

        const host = await fixture.actionHost();
        await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledList, { summary: true }, fixture.context(3000)))
            .resolves.toEqual({ needYou: 2 });
    });

    it('saves a Cloud post through the private Home transfer without creating a Collection row', async () => {
        const fixture = harness();
        const { scheduledPostId } = await social.actions['post-schedule'].run({ account, project,
            siteId: 'site-1', cloudCredential, parts: [{ text: 'Private draft' }], scheduledAt: 2000,
        }, fixture.context(1000));
        expect(await fixture.store.get(scheduledPostId)).toBeNull();
        expect(fixture.trigger).toHaveBeenCalledWith('growth.social.post.create', {
            scheduledPostId, siteId: 'site-1', teamId: null, cloudDisclosureAccepted: true,
        }, expect.objectContaining({ cloudSocialPost: { value: expect.objectContaining({
            id: scheduledPostId, parts: [{ text: 'Private draft' }], automationId: null,
        }) } }));
    });
    it('lists and cancels the same Cloud row through the private Home transfer', async () => {
        const fixture = harness();
        const { scheduledPostId } = await social.actions['post-schedule'].run({ account, project,
            siteId: 'site-1', cloudCredential,
            parts: [{ text: 'Private draft' }], scheduledAt: 2000,
        }, fixture.context(1000));
        const first = await social.actions[SOCIAL_ACTIONS.scheduledList].run({}, fixture.context(1000));
        expect(first.nextCursor).toBe('cloud:');
        const second = await social.actions[SOCIAL_ACTIONS.scheduledList].run({ cursor: first.nextCursor }, fixture.context(1000));
        expect(second.items).toEqual([expect.objectContaining({ id: scheduledPostId, parts: [{ text: 'Private draft' }] })]);
        await social.actions[SOCIAL_ACTIONS.scheduledCancel].run({ scheduledPostId }, fixture.context(1000));
        expect(fixture.cloudPosts.get(scheduledPostId)?.value.outcome).toEqual({ status: 'cancelled' });
        expect(await fixture.store.get(scheduledPostId)).toBeNull();
    });
    it('overlaps independent destination preparation and saves before publishing one schedule', async () => {
        const fixture = harness();
        const host = await fixture.actionHost();
        const other = { ...account, accountId: 'bob' };
        const preparation = Promise.withResolvers<void>();
        const storage = Promise.withResolvers<void>();
        const openCredential = fixture.materialize.getMockImplementation()!;
        fixture.materialize.mockImplementation(async () => {
            await preparation.promise;
            return openCredential();
        });
        const write = fixture.collection.put.getMockImplementation()!;
        fixture.collection.put.mockImplementation(async (row, options) => {
            if (options?.expectedRevision === 'absent') await storage.promise;
            return write(row, options);
        });
        const effects = () => fixture.trigger.mock.calls.filter(([id]) => id === 'workflow.trigger.add');
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
        try {
            const pending = host.invokeAction(SOCIAL_ACTIONS.schedule, { project, scheduledAt: 2000,
                targets: [{ account, parts: [{ text: 'Alice copy' }] }, { account: other, parts: [{ text: 'Bob copy' }] }],
            }, fixture.context(1000)).then(result => ({ result }), error => ({ error }));
            await new Promise<void>(resolve => setImmediate(resolve));
            const preparing = fixture.materialize.mock.calls.length;
            expect(fixture.collection.put).toHaveBeenCalledTimes(0);
            preparation.resolve();
            await new Promise<void>(resolve => setImmediate(resolve));
            const creating = fixture.collection.put.mock.calls.filter(([, options]) => options?.expectedRevision === 'absent').length;
            expect(effects()).toHaveLength(0);
            storage.resolve();
            const settled = await pending;
            if ('error' in settled) throw settled.error;
            const result = settled.result as { targets: { outcome: { automationId: string; scheduledPostId: string } }[] };
            expect(result.targets).toHaveLength(2);
            expect(result.targets.map(target => target.outcome.automationId)).toEqual(['automation-1', 'automation-1']);
            expect(effects()).toHaveLength(1);
            expect(await fixture.store.get(result.targets[0]!.outcome.scheduledPostId)).toMatchObject({ value: { parts: [{ text: 'Alice copy' }] } });
            expect(await fixture.store.get(result.targets[1]!.outcome.scheduledPostId)).toMatchObject({ value: { parts: [{ text: 'Bob copy' }] } });
            expect(fixture.calls).toHaveLength(0);
            expect([preparing, creating]).toEqual([2, 2]);
        } finally {
            preparation.resolve();
            storage.resolve();
            await host.dispose();
            clock.mockRestore();
        }
    });

    it('cleans up a completed destination save when its grouped peer is definitively refused', async () => {
        const fixture = harness();
        const host = await fixture.actionHost();
        const other = { ...account, accountId: 'bob' };
        let savedId: string | undefined;
        const lateSave = Promise.withResolvers<void>();
        const write = fixture.collection.put.getMockImplementation()!;
        fixture.collection.put.mockImplementation(async (row, options) => {
            if (row.account.accountId === 'bob') throw new PluginError({ code: 'plugin_collection_conflict' });
            await lateSave.promise;
            const saved = await write(row, options);
            savedId = saved.rowId;
            return saved;
        });
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
        try {
            const pending = host.invokeAction(SOCIAL_ACTIONS.schedule, { project, scheduledAt: 2000,
                targets: [{ account, parts: [{ text: 'Alice copy' }] }, { account: other, parts: [{ text: 'Bob copy' }] }],
            }, fixture.context(1000)).then(() => null, error => error);
            await new Promise<void>(resolve => setImmediate(resolve));
            const refusedWhilePeerPending = fixture.collection.put.mock.calls.length === 2;
            lateSave.resolve();
            expect(await pending).toMatchObject({ code: 'plugin_collection_conflict' });
            expect(refusedWhilePeerPending).toBe(true);
            expect(savedId).toBeDefined();
            expect(await fixture.store.get(savedId!)).toBeNull();
            expect(fixture.trigger.mock.calls.filter(([id]) => id === 'workflow.trigger.add')).toHaveLength(0);
        } finally {
            await host.dispose();
            clock.mockRestore();
        }
    });

    it('lists Machine and Home schedules even after older publication receipts', async () => {
        const fixture = harness();
        const calendar = { fromDay: '2026-12-21', throughDay: '2026-12-27', timeZone: 'America/New_York' };
        const host = await fixture.actionHost();
        const now = Date.parse('2026-12-19T12:00:00Z');
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        const publication = (id: string, scheduled: string, published?: string) => scheduledPosts.schema.parse({
            id, account, scheduledAt: Date.parse(scheduled), parts: [{ text: id }],
            automationId: published === undefined ? null : `automation-${id}`,
            outcome: published === undefined ? null : {
                status: 'published', publishedAt: Date.parse(published), posts: [{ id, url: 'https://social.example/1' }],
            },
        });
        try {
            const schedule = (cloud: boolean) => host.invokeAction(SOCIAL_ACTIONS.schedule, {
                account, project, scheduledAt: Date.parse('2026-12-27T18:00:00Z'), parts: [{ text: cloud ? 'Home' : 'Machine' }],
                ...(cloud ? { siteId: 'site-1', cloudCredential } : {}),
            }, fixture.context(now)) as Promise<{ scheduledPostId: string }>;
            const machine = await schedule(false);
            const home = await schedule(true);
            for (const row of [
                publication('old-page', '2026-12-19T13:00:00Z', '2026-12-19T13:00:00Z'),
                publication('cutoff', '2026-12-20T13:00:00Z', '2026-12-21T02:00:00Z'),
                publication('visible-publication', '2026-12-20T13:00:00Z', '2026-12-21T06:00:00Z'),
                publication('within-scanned-queue', '2026-12-26T18:00:00Z'),
                publication('after-range', '2026-12-28T16:00:00Z', '2026-12-28T17:00:00Z'),
            ]) await fixture.store.put(row, { expectedRevision: 'absent' });
            for (const row of [
                publication('cloud-outside', '2026-12-19T13:00:00Z', '2026-12-19T13:00:00Z'),
                publication('cloud-visible', '2026-12-22T13:00:00Z', '2026-12-22T13:00:00Z'),
            ]) fixture.cloudPosts.set(row.id, { value: row, revision: 1 });
            vi.spyOn(fixture.collection, 'query').mockImplementation(request => fixture.store.query({ ...request, limit: 2 }));
            const ids: string[] = [];
            let cursor: string | null = null;
            do {
                const page = await host.invokeAction(SOCIAL_ACTIONS.scheduledList, { calendar, ...(cursor ? { cursor } : {}) },
                    fixture.context(Date.parse('2026-12-21T18:00:00Z'))) as { items: { id: string }[]; nextCursor: string | null };
                ids.push(...page.items.map(row => row.id));
                cursor = page.nextCursor;
            } while (cursor);
            expect(ids.sort()).toEqual(['visible-publication', 'cloud-visible', machine.scheduledPostId, home.scheduledPostId].sort());
        } finally { clock.mockRestore(); await host.dispose(); }
    });
    it('lists Calendar cards in the same network and local day as the requested schedule', async () => {
        const fixture = harness();
        const host = await fixture.actionHost();
        const now = Date.parse('2026-12-20T12:00:00Z');
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        const inside = Date.parse('2026-12-22T02:00:00Z');
        const outside = Date.parse('2026-12-21T02:00:00Z');
        try {
            const { scheduledPostId } = await host.invokeAction(SOCIAL_ACTIONS.schedule, {
                account, project, scheduledAt: outside, parts: [{ text: 'Will move into the range' }],
            }, fixture.context(now)) as { scheduledPostId: string };
            await host.invokeAction(SOCIAL_ACTIONS.scheduledUpdate, { account, scheduledPostId, scheduledAt: inside }, fixture.context(now));
            for (const [id, service, publishedAt] of [
                ['x-inside', account.service, inside],
                ['x-outside', account.service, outside],
                ['mastodon-inside', { ...account.service, localId: 'mastodon' }, inside],
            ] as const) {
                await fixture.store.put({ id, account: { ...account, service }, scheduledAt: outside, automationId: null,
                    parts: [{ text: id }], outcome: { status: 'published', publishedAt, posts: [{ id, url: 'https://social.example/1' }] },
                }, { expectedRevision: 'absent' });
            }
            await fixture.store.put({ id: 'inactive', account, scheduledAt: inside, automationId: null, parts: [{ text: 'Unscheduled' }], outcome: null },
                { expectedRevision: 'absent' });

            const ids: string[] = [];
            const calendar = { fromDay: '2026-12-21', throughDay: '2026-12-21', timeZone: 'America/New_York',
                includeScheduled: true, networks: ['x'] };
            let cursor: string | null = null;
            do {
                const page = await host.invokeAction(SOCIAL_ACTIONS.scheduledList, { calendar, ...(cursor ? { cursor } : {}) },
                    fixture.context(now)) as { items: { id: string }[]; nextCursor: string | null };
                ids.push(...page.items.map(row => row.id));
                cursor = page.nextCursor;
            } while (cursor);
            expect(ids.sort()).toEqual([scheduledPostId, 'x-inside'].sort());
        } finally { clock.mockRestore(); await host.dispose(); }
    });
    it('keeps a Cloud schedule and its row intact while a send is active', async () => {
        const fixture = harness();
        const { scheduledPostId, automationId } = await social.actions['post-schedule'].run({ account, project,
            siteId: 'site-1', cloudCredential,
            parts: [{ text: 'Private draft' }], scheduledAt: 2000,
        }, fixture.context(1000));
        fixture.markCloudRunActive();
        await expect(social.actions[SOCIAL_ACTIONS.scheduledCancel].run({ scheduledPostId }, fixture.context(1000)))
            .rejects.toMatchObject({ code: 'scheduled_post_active', message: 'Sending has already started. This post can’t be cancelled.' });
        expect(fixture.automations.get(automationId)?.enabled).toBe(true);
        expect(fixture.cloudPosts.get(scheduledPostId)?.value.outcome).toBeNull();
    });
    it('schedules a Cloud post by site while retaining the same saved row', async () => {
        const fixture = harness();
        const { scheduledPostId } = await social.actions['post-schedule'].run({
            account, project, siteId: 'site-1', cloudCredential, parts: [{ text: 'Ready to ship' }], scheduledAt: 2000,
        }, fixture.context(1000));
        expect(fixture.trigger).toHaveBeenCalledWith('workflow.trigger.add', expect.objectContaining({
            // A person asked about this trigger reads the post, not what kind of record it is.
            display: expect.objectContaining({ description: 'Ready to ship' }),
            inputs: { scheduledPostId, account },
            cloudGrowth: { siteId: 'site-1', teamId: null, jobKind: 'social_publish', scheduledPostId, mediaHandoffs: [] },
        }), expect.anything());
        expect(fixture.cloudPosts.get(scheduledPostId)?.value).toMatchObject({ id: scheduledPostId,
            automationId: 'automation-1', siteId: 'site-1', outcome: null });
    });
    it.each(['now', 'rest'] as const)('sends Cloud Post %s through the admitted Automation Run without writing a worker receipt', async mode => {
        const fixture = harness();
        const { scheduledPostId, automationId } = await social.actions['post-schedule'].run({
            account, project, siteId: 'site-1', cloudCredential,
            parts: [{ text: 'Ready to ship' }, { text: 'Follow-up' }], scheduledAt: 2000,
        }, fixture.context(1000));
        if (mode === 'rest') {
            const current = fixture.cloudPosts.get(scheduledPostId)!;
            fixture.cloudPosts.set(scheduledPostId, { ...current, value: { ...current.value,
                outcome: { status: 'partial', posts: [{ id: 'published-1', url: 'https://x.com/alice/status/published-1' }],
                    failedIndex: 1, cause: { code: 'provider_rejected' } },
            } });
        }
        fixture.markCloudRunActive();
        await expect(social.actions['post-publish'].run({ account, scheduledPostId,
            ...(mode === 'rest' ? { startIndex: 1, parts: [{ text: 'Follow-up' }] }
                : { parts: [{ text: 'Ready to ship' }, { text: 'Follow-up' }] }) }, fixture.context(1500)))
            .resolves.toMatchObject({ runId: 'manual-run' });
        expect(fixture.trigger).toHaveBeenCalledWith('workflow.trigger.run_now',
            expect.objectContaining({ automationId, scheduledSocialPostId: scheduledPostId, scheduledSocialDraftRevision: 0 }), expect.anything());
        expect(fixture.cloudPosts.get(scheduledPostId)?.value.outcome).toEqual(mode === 'now' ? null :
            expect.objectContaining({ status: 'partial' }));
        expect(fixture.calls).toHaveLength(0);
    });
    it('retains the selected Team scope on a Cloud scheduled post', async () => {
        const fixture = harness();
        const selected = { teamId: 'team-1', selection: { source: 'team_resource' as const,
            resourceId: 'social-account', deliveryMode: 'direct' as const, disclosedMember: account } };
        const { scheduledPostId } = await social.actions['post-schedule'].run({ account: selected, project,
            siteId: 'site-1', cloudCredential, parts: [{ text: 'Ready to ship' }], scheduledAt: 2000,
        }, fixture.context(1000));
        expect(fixture.cloudPosts.get(scheduledPostId)?.value).toMatchObject({ teamId: 'team-1' });
        expect(fixture.trigger).toHaveBeenCalledWith('workflow.trigger.add', expect.objectContaining({
            cloudGrowth: { siteId: 'site-1', teamId: 'team-1', jobKind: 'social_publish', scheduledPostId, mediaHandoffs: [] },
        }), expect.anything());
        await expect(social.actions[SOCIAL_ACTIONS.scheduledUpdate].run({ account, scheduledPostId,
            parts: [{ text: 'Wrong scope' }],
        }, fixture.context(1000))).rejects.toMatchObject({ code: 'connected_account_not_authorized' });
    });
    it('reopens a composer Team row for its author to move, edit, continue and reconcile', async () => {
        const fixture = harness();
        const host = await fixture.actionHost();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
        const teamId = 'team-1';
        const firstPost = { id: 'first', url: 'https://x.com/alice/status/first' };
        const first = { text: 'First post' };
        const second = { text: 'Second post' };
        try {
            const scheduled = await host.invokeAction(SOCIAL_ACTIONS.schedule, {
                project, siteId: 'site-1', teamId, scheduledAt: 2000,
                targets: [{ account, cloudCredential, parts: [first, second] }],
            }, fixture.context(1000)) as { targets: { outcome: { scheduledPostId: string; automationId: string } }[] };
            const { scheduledPostId, automationId } = scheduled.targets[0]!.outcome;
            const reopen = async () => {
                const { items } = await host.invokeAction(SOCIAL_ACTIONS.scheduledList, { cursor: 'cloud:' }, fixture.context(1500)) as {
                    items: (HistoryRow & { revision: number })[];
                };
                const row = items.find(row => row.id === scheduledPostId)!;
                expect(row.teamId).toBe(teamId);
                return { row, input: { ...scheduledRowOperand(row), scheduledPostId: row.id } };
            };

            clock.mockReturnValue(1500);
            const { row: original, input } = await reopen();
            const move = { ...input, expectedRevision: original.revision, scheduledAt: 3000 };
            await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledUpdate, move, fixture.context(1500)))
                .resolves.toMatchObject({ scheduledPostId, scheduledAt: 3000 });
            const { row: moved } = await reopen();
            const edited = { text: 'Edited second post' };
            const edit = { ...input, expectedRevision: moved.revision, parts: [first, edited] };
            await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledUpdate, { ...edit, teamId: 'other-team' }, fixture.context(1500)))
                .rejects.toMatchObject({ code: 'connected_account_not_authorized' });
            await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledUpdate, {
                ...edit, account: { teamId: 'other-team', selection: {
                    source: 'team_resource', resourceId: 'other-resource', deliveryMode: 'direct', disclosedMember: account,
                } },
            }, fixture.context(1500))).rejects.toMatchObject({ code: 'connected_account_not_authorized' });
            await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledUpdate, edit, fixture.context(1500)))
                .resolves.toMatchObject({ scheduledPostId, scheduledAt: 3000 });
            const { row: revised } = await reopen();
            expect(revised.parts).toEqual(edit.parts);

            // Model the Home worker's partial and uncertain results at its storage boundary.
            const saved = fixture.cloudPosts.get(scheduledPostId)!;
            const partial = { status: 'partial', posts: [firstPost], failedIndex: 1, cause: { code: 'provider_rejected' } };
            fixture.cloudPosts.set(scheduledPostId, { ...saved, value: { ...saved.value, outcome: partial } });
            const { input: continuation } = await reopen();
            await expect(host.invokeAction(SOCIAL_ACTIONS.publish, {
                ...continuation, parts: [edited], startIndex: 1, contentHash: revised.contentHash!,
            }, fixture.context(1500))).resolves.toMatchObject({ runId: 'manual-run' });
            expect(fixture.trigger).toHaveBeenCalledWith('workflow.trigger.run_now', expect.objectContaining({
                automationId, scheduledSocialPostId: scheduledPostId,
                scheduledSocialDraftRevision: saved.value.activeDraftRevision,
            }), expect.anything());

            const unknown = { status: 'outcome_unknown', posts: [firstPost], failedIndex: 1 };
            const drafts = saved.value.approvedDrafts!.map(draft =>
                draft.triggerRevision === saved.value.activeDraftRevision ? { ...draft, outcome: unknown } : draft);
            fixture.cloudPosts.set(scheduledPostId, { ...saved, value: { ...saved.value, approvedDrafts: drafts } });
            const { input: reconciliation } = await reopen();
            await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledReconcile, {
                ...reconciliation, resolution: { status: 'failed' },
            }, fixture.context(1500))).resolves.toMatchObject({ status: 'failed', code: 'verified_unsent', posts: [firstPost] });
            fixture.changePerson();
            await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledUpdate, {
                ...input, scheduledAt: 4000,
            }, fixture.context(1500))).rejects.toMatchObject({ code: 'scheduled_post_not_found' });
            expect(fixture.calls).toHaveLength(0);
        } finally { clock.mockRestore(); await host.dispose(); }
    });

    it('refuses Cloud scheduling when a workspace attachment has no pinned Artifact', async () => {
        const fixture = harness();
        await expect(social.actions['post-schedule'].run({ account, project, siteId: 'site-1', cloudCredential,
            parts: [{ text: 'Photo', media: [photo] }], scheduledAt: 2000,
        }, fixture.context(1000))).rejects.toMatchObject({ code: 'artifact_source_unavailable' });
        expect(fixture.automations.size).toBe(0);
    });
    it('passes a sealed Artifact key handoff for a pinned Cloud attachment', async () => {
        const fixture = harness();
        fixture.enableArtifact();
        const { scheduledPostId } = await social.actions['post-schedule'].run({ account, project, siteId: 'site-1', cloudCredential,
            parts: [{ text: 'Photo', media: [photo] }], scheduledAt: 2000,
        }, fixture.context(1000));
        expect(fixture.trigger).toHaveBeenCalledWith('workflow.trigger.add', expect.objectContaining({
            cloudGrowth: expect.objectContaining({ scheduledPostId, mediaHandoffs: [expect.objectContaining({ keyEnvelope: 'sealed-key' })] }),
        }), expect.anything());
        expect(fixture.trigger).toHaveBeenCalledWith('artifact.get', expect.objectContaining({ artifactId: 'artifact-1', revision: { headerVersion: 1, bodyVersion: 1 } }),
            expect.objectContaining({ artifactBinaryTransfer: { scheduledMediaHandoff: expect.objectContaining({
                request: expect.objectContaining({ requesterAccountId: 'owner', teamId: null, scheduledPostId, scheduledAt: 2000,
                    provider: 'x', artifactId: 'artifact-1', revision: { headerVersion: 1, bodyVersion: 1 } }),
            }) } }));
    });
    it('refuses Cloud scheduling for a provider without a Cloud adapter', async () => {
        const fixture = harness();
        const mastodon = { ...account, service: { ...account.service, localId: 'mastodon' } };
        fixture.getBinding.mockResolvedValue({ purpose: 'social', service: mastodon.service, account: mastodon,
            target: { kind: 'account', displayName: 'Mastodon' } });
        await expect(social.actions['post-schedule'].run({ account: mastodon, project, siteId: 'site-1', cloudCredential,
            parts: [{ text: 'Ready to ship' }], scheduledAt: 2000,
        }, fixture.context(1000))).rejects.toMatchObject({ code: 'unsupported_by_provider' });
        expect(fixture.automations.size).toBe(0);
    });
    it('refuses a Cloud edit that would replace pinned media with a workspace-only path', async () => {
        const fixture = harness();
        const { scheduledPostId } = await social.actions['post-schedule'].run({ account, project, siteId: 'site-1', cloudCredential,
            parts: [{ text: 'Ready to ship' }], scheduledAt: 2000,
        }, fixture.context(1000));
        await expect(social.actions[SOCIAL_ACTIONS.scheduledUpdate].run({ account, scheduledPostId,
            parts: [{ text: 'Photo', media: [photo] }],
        }, fixture.context(1000))).rejects.toMatchObject({ code: 'artifact_source_unavailable' });
        expect(fixture.cloudPosts.get(scheduledPostId)?.value.parts).toEqual([{ text: 'Ready to ship' }]);
    });
    it('replaces the frozen Cloud handoff when a pinned post is rescheduled', async () => {
        const fixture = harness();
        fixture.enableArtifact();
        const { scheduledPostId, automationId } = await social.actions['post-schedule'].run({ account, project, siteId: 'site-1', cloudCredential,
            parts: [{ text: 'Photo', media: [photo] }], scheduledAt: 2000,
        }, fixture.context(1000));
        await social.actions[SOCIAL_ACTIONS.scheduledUpdate].run({ account, scheduledPostId, scheduledAt: 3000 }, fixture.context(1500));
        expect(fixture.trigger).toHaveBeenCalledWith('workflow.trigger.update', expect.objectContaining({
            automationId, patch: expect.objectContaining({ cloudGrowth: expect.objectContaining({
                siteId: 'site-1', teamId: null, scheduledPostId,
                mediaHandoffs: [expect.objectContaining({ binding: expect.objectContaining({ scheduledPostId, scheduledAt: 3000 }) })],
            }) }),
        }), expect.anything());
    });
    it('edits Cloud copy and schedule from an Automation without Machine assignments', async () => {
        const fixture = harness();
        const { scheduledPostId, automationId } = await social.actions['post-schedule'].run({ account, project,
            siteId: 'site-1', cloudCredential,
            parts: [{ text: 'Original' }], scheduledAt: 2000,
        }, fixture.context(1000));
        const stored = fixture.automations.get(automationId);
        expect(stored).not.toHaveProperty('project');
        expect(stored?.context.display).toMatchObject({ description: 'Original' });
        fixture.trigger.mockClear();
        await social.actions[SOCIAL_ACTIONS.scheduledUpdate].run({ account, scheduledPostId,
            parts: [{ text: 'Edited' }], scheduledAt: 3000,
        }, fixture.context(1500));
        expect(fixture.cloudPosts.get(scheduledPostId)?.value).toMatchObject({ parts: [{ text: 'Edited' }], scheduledAt: 3000 });
        const updates = fixture.trigger.mock.calls.filter(([actionId]) => actionId === 'workflow.trigger.update');
        expect(updates).toHaveLength(1);
        expect(updates[0]?.[1]).toMatchObject({ automationId, patch: { enabled: true,
            trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: 3000 } },
            display: { name: 'Publish scheduled social post', description: 'Edited' },
            cloudGrowth: { jobKind: 'social_publish', scheduledPostId },
        } });
        expect(fixture.automations.get(automationId)?.context).toEqual({ ...stored?.context,
            display: { name: 'Publish scheduled social post', description: 'Edited' },
        });
    });
    it('publishes an admitted manual Cloud occurrence before the scheduled time', async () => {
        const fixture = harness();
        const { scheduledPostId, automationId } = await social.actions['post-schedule'].run({
            account, project, siteId: 'site-1', cloudCredential,
            parts: [{ text: 'Ready to ship' }], scheduledAt: 2000,
        }, fixture.context(1000));
        const signal = new AbortController().signal;
        const execution = {
            signal, invokedAtMs: 1500,
            store: {
                read: async (id: string) => {
                    const row = fixture.cloudPosts.get(id);
                    return row ? { rowId: id, ...row } : null;
                },
                put: async (value: ReturnType<typeof scheduledPosts.schema.parse>, revision: number) => {
                    const current = fixture.cloudPosts.get(value.id);
                    if (!current || current.revision !== revision) throw new PluginError({ code: 'plugin_collection_conflict' });
                    fixture.cloudPosts.set(value.id, { value, revision: revision + 1 });
                    return { revision: revision + 1 };
                },
            },
            prepareParts: async (parts: readonly { text: string }[]) => parts.map(part => ({ text: part.text })),
            acquireProvider: (selected: typeof account) => provider(fixture.context(1500, true), selected),
        };
        await expect(executeHostedScheduledPost({ scheduledPostId, automationId, siteId: 'site-1',
            scheduledFor: 2000, occurrenceKey: 'manual-1', teamId: null, manual: true }, execution))
            .resolves.toMatchObject({ status: 'published' });
        expect(fixture.cloudPosts.get(scheduledPostId)?.value.outcome).toMatchObject({ status: 'published' });
        expect(fixture.calls).toHaveLength(1);
    });

    it('reschedules the rest of a Cloud group after one account has published', async () => {
        const fixture = harness();
        const other = { ...account, accountId: 'bob' };
        const scheduled = await social.actions['post-schedule'].run({ project, scheduledAt: 2000, siteId: 'site-1', targets: [
            { account: other, parts: [{ text: 'Bob' }], cloudCredential },
            { account, parts: [{ text: 'Alice' }], cloudCredential },
        ] }, fixture.context(1000)) as { targets: { outcome: { scheduledPostId: string } }[] };
        const [bob, alice] = scheduled.targets.map(target => target.outcome);
        const [{ automationId }] = [...fixture.automations.values()] as [{ automationId: string }];
        const execution = (invokedAtMs: number) => ({
            signal: new AbortController().signal, invokedAtMs,
            store: {
                read: async (id: string) => {
                    const row = fixture.cloudPosts.get(id);
                    return row ? { rowId: id, ...row } : null;
                },
                put: async (value: ReturnType<typeof scheduledPosts.schema.parse>, revision: number) => {
                    fixture.cloudPosts.set(value.id, { value, revision: revision + 1 });
                    return { revision: revision + 1 };
                },
            },
            prepareParts: async (parts: readonly { text: string }[]) => parts.map(part => ({ text: part.text })),
            acquireProvider: (selected: typeof account) => provider(fixture.context(1500, true), selected),
        });
        await expect(executeHostedScheduledPost({ scheduledPostId: bob!.scheduledPostId, automationId, siteId: 'site-1',
            scheduledFor: 2000, occurrenceKey: 'manual-1', teamId: null, manual: true }, execution(1500)))
            .resolves.toMatchObject({ status: 'published' });

        await social.actions[SOCIAL_ACTIONS.scheduledUpdate].run({ account, scheduledPostId: alice!.scheduledPostId,
            scheduledAt: 3000 }, fixture.context(1600));
        const triggerRevision = fixture.automations.get(automationId)!.triggers[0]!.revision;
        const fire = (scheduledPostId: string) => executeHostedScheduledPost({ scheduledPostId, automationId, siteId: 'site-1',
            scheduledFor: 3000, occurrenceKey: 'due-1', teamId: null, triggerRevision, readSettledOutcome: true }, execution(3000));
        const published = fixture.cloudPosts.get(bob!.scheduledPostId)?.value.outcome;
        await expect(fire(bob!.scheduledPostId)).resolves.toMatchObject({ status: 'published' });
        await expect(fire(alice!.scheduledPostId)).resolves.toMatchObject({ status: 'published' });
        expect(fixture.cloudPosts.get(bob!.scheduledPostId)?.value.outcome).toEqual(published);
        expect(fixture.calls).toHaveLength(2);
    });

    it('skips a Cloud occurrence after the post is cancelled even when its schedule is still enabled', async () => {
        const fixture = harness();
        const { scheduledPostId, automationId } = await social.actions['post-schedule'].run({ account, project, siteId: 'site-1', cloudCredential,
            parts: [{ text: 'Ready to ship' }], scheduledAt: 2000,
        }, fixture.context(1000));
        const signal = new AbortController().signal;
        const store = {
            read: async (id: string) => {
                const row = fixture.cloudPosts.get(id);
                return row ? { rowId: id, ...row } : null;
            },
            put: async (value: Parameters<typeof fixture.store.put>[0], revision: number) => {
                const current = fixture.cloudPosts.get(value.id);
                if (!current || current.revision !== revision) throw new PluginError({ code: 'plugin_collection_conflict' });
                fixture.cloudPosts.set(value.id, { value, revision: revision + 1 });
                return { revision: revision + 1 };
            },
        };
        const execution = {
            store, signal, invokedAtMs: 2000,
            prepareParts: async (parts: readonly { text: string }[]) => parts.map(part => ({ text: part.text })),
            acquireProvider: (selected: typeof account) => provider(fixture.context(2000, true), selected),
        };
        await expect(executeHostedScheduledPost({ scheduledPostId, automationId, siteId: 'other-site', scheduledFor: 2000,
            occurrenceKey: scheduledCause.occurrenceKey, teamId: null }, execution))
            .rejects.toMatchObject({ code: 'scheduled_occurrence_mismatch' });
        await expect(executeHostedScheduledPost({ scheduledPostId, automationId, siteId: 'site-1', scheduledFor: 2000,
            occurrenceKey: scheduledCause.occurrenceKey, teamId: 'other-team' }, execution))
            .rejects.toMatchObject({ code: 'connected_account_not_authorized' });
        const execute = fixture.trigger.getMockImplementation()!;
        fixture.trigger.mockImplementation((id, input, options) => {
            if (id === 'workflow.trigger.update') throw new PluginError({ code: 'approval_rejected' });
            return execute(id, input, options);
        });
        await expect(social.actions[SOCIAL_ACTIONS.scheduledCancel].run({ scheduledPostId }, fixture.context(1999)))
            .resolves.toMatchObject({ cancelled: true, automationError: { code: 'approval_rejected' } });
        expect(fixture.automations.get(automationId)?.enabled).toBe(true);
        const cancelled = fixture.cloudPosts.get(scheduledPostId)!;
        expect(cancelled.value.outcome).toEqual({ status: 'cancelled' });
        await expect(executeHostedScheduledPost({ scheduledPostId, automationId, siteId: 'site-1', scheduledFor: 2000,
            occurrenceKey: scheduledCause.occurrenceKey, teamId: null, triggerRevision: 0 }, execution))
            .resolves.toEqual({ status: 'cancelled' });
        expect(fixture.cloudPosts.get(scheduledPostId)).toEqual(cancelled);
        expect(fixture.calls).toHaveLength(0);

        fixture.trigger.mockImplementation(execute);
        await expect(social.actions[SOCIAL_ACTIONS.scheduledCancel].run({ scheduledPostId }, fixture.context(1999)))
            .resolves.toEqual({ scheduledPostId, cancelled: true });
        expect(fixture.automations.get(automationId)?.enabled).toBe(false);
        expect(fixture.cloudPosts.get(scheduledPostId)).toEqual(cancelled);
    });
    it('keeps an older hosted draft and its missing credential independent of a newer published receipt', async () => {
        const fixture = harness();
        const { scheduledPostId, automationId } = await social.actions['post-schedule'].run({ account, project,
            siteId: 'site-1', cloudCredential,
            parts: [{ text: 'Approved A' }], scheduledAt: 2000,
        }, fixture.context(1000));
        const saved = fixture.cloudPosts.get(scheduledPostId)!;
        fixture.cloudPosts.set(scheduledPostId, { revision: saved.revision + 1, value: {
            ...saved.value, parts: [{ text: 'Approved B' }], activeDraftRevision: 1,
            approvedDrafts: [
                { triggerRevision: 0, parts: saved.value.parts, scheduledAt: 2000 },
                { triggerRevision: 1, parts: [{ text: 'Approved B' }], scheduledAt: 2000,
                    outcome: { status: 'published' } },
            ], outcome: { status: 'published' },
        } });
        const execution = {
            store: {
                read: async (id: string) => {
                    const row = fixture.cloudPosts.get(id);
                    return row ? { rowId: id, ...row } : null;
                },
                put: async (value: Parameters<typeof fixture.store.put>[0], revision: number) => {
                    const row = fixture.cloudPosts.get(value.id);
                    if (!row || row.revision !== revision) throw new PluginError({ code: 'plugin_collection_conflict' });
                    fixture.cloudPosts.set(value.id, { value, revision: revision + 1 });
                    return { revision: revision + 1 };
                },
            }, signal: new AbortController().signal, invokedAtMs: 2000,
            prepareParts: async (parts: readonly { text: string }[]) => parts.map(part => ({ text: part.text })),
            acquireProvider: (selected: typeof account, _signal: AbortSignal, row: Parameters<typeof fixture.store.put>[0]) => {
                expect(row.cloudCredential).toBeUndefined();
                return provider(fixture.context(2000, true), selected);
            },
        };
        await expect(executeHostedScheduledPost({ scheduledPostId, automationId, siteId: 'site-1',
            scheduledFor: 2000, occurrenceKey: scheduledCause.occurrenceKey, teamId: null, triggerRevision: 0 }, execution))
            .resolves.toMatchObject({ status: 'published' });
        expect(JSON.parse(String(fixture.calls.find(call => call.url.endsWith('/tweets'))?.body))).toMatchObject({ text: 'Approved A' });
        expect(fixture.cloudPosts.get(scheduledPostId)?.value.outcome).toMatchObject({ status: 'published' });
    });
    it('settles a checkpointed Facebook video only from definitive provider evidence', async () => {
      for (const observed of [
        { published: true, status: { video_status: 'ready' }, permalink_url: 'https://www.facebook.com/watch/?v=video-1' },
        { published: false, status: { video_status: 'error' } },
        { published: false, status: { video_status: 'processing' } },
      ]) {
        const selected = { ...account, service: { ...account.service, localId: 'facebook-pages' } };
        const { collection } = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: social.manifest.id });
        const scheduledPostId = 'facebook-video-post';
        await collection.put({ id: scheduledPostId, account: selected, parts: [{ text: 'First' }, { text: 'Clip' }], scheduledAt: 2000,
            automationId: 'automation-1', siteId: 'site-1',
            outcome: { status: 'partial', posts: [{ id: 'first', url: 'https://facebook.com/first' }],
                failedIndex: 1, publishedAt: 1000, cause: { code: 'rate_limited' } } }, { expectedRevision: 'absent' });
        let recovering = false;
        const calls: HttpRequest[] = [];
        const http = { async request(request: HttpRequest) {
            calls.push(request);
            if (request.method === 'POST') return { status: 200, headers: {}, finalUrl: request.url,
                body: Buffer.from(JSON.stringify({ id: 'video-1' })) };
            if (!recovering) throw new Error('status response lost');
            return { status: 200, headers: {}, finalUrl: request.url, body: Buffer.from(JSON.stringify(observed)) };
        } };
        const signal = new AbortController().signal;
        const execution = { signal, invokedAtMs: 2000,
            store: { read: (id: string) => collection.get(id),
                put: (value: ReturnType<typeof scheduledPosts.schema.parse>, revision: number) =>
                    collection.put(value, { expectedRevision: revision }) },
            prepareParts: async () => [{ text: 'Clip', media: [{ type: 'video/mp4' as const, name: 'clip.mp4', size: 3,
                deliveryUrl: 'https://example.com/clip.mp4', read: async () => Uint8Array.of(1, 2, 3) }] }],
            acquireProvider: async () => openNativeProvider('facebook-pages', JSON.stringify({ token: 'access',
                identity: { id: 'alice', handle: 'alice', displayName: 'Alice', profileUrl: 'https://www.facebook.com/alice' } }),
                { http, signal }),
        };
        const due = { scheduledPostId, automationId: 'automation-1', siteId: 'site-1', teamId: null,
            scheduledFor: 2000, occurrenceKey: scheduledCause.occurrenceKey };
        await expect(executeHostedScheduledPost({ ...due, manual: true }, execution))
            .resolves.toMatchObject({ status: 'outcome_unknown', posts: [{ id: 'first' }] });
        recovering = true;
        const recovery = { ...execution, invokedAtMs: 3000 };
        if (observed.published === true) {
            await expect(executeHostedScheduledPost(due, recovery)).resolves.toMatchObject({ status: 'published',
                posts: [{ id: 'first' }, { id: 'video-1' }] });
        } else if (observed.status.video_status === 'error') {
            await expect(executeHostedScheduledPost(due, recovery)).rejects.toMatchObject({ code: 'verified_unsent' });
        } else {
            await expect(executeHostedScheduledPost(due, recovery)).resolves.toMatchObject({ status: 'outcome_unknown' });
        }
        expect(calls.filter(call => call.method === 'POST')).toHaveLength(1);
        expect((await collection.get(scheduledPostId))?.value.outcome).toMatchObject({ publishedAt: 1000,
            status: observed.published ? 'published'
            : observed.status.video_status === 'error' ? 'failed' : 'outcome_unknown',
            ...(observed.status.video_status === 'processing' ? { container: { id: 'video-1' } } : {}) });
      }
    });
    it('retains the reconnect cue when Facebook refuses to check an uploaded video', async () => {
        const selected = { ...account, service: { ...account.service, localId: 'facebook-pages' } };
        const { collection } = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: social.manifest.id });
        const scheduledPostId = 'facebook-video-post';
        await collection.put({ id: scheduledPostId, account: selected, parts: [{ text: 'Clip' }], scheduledAt: 2000,
            automationId: 'automation-1', siteId: 'site-1', outcome: null }, { expectedRevision: 'absent' });
        const calls: HttpRequest[] = [];
        let signedIn = false;
        const http = { async request(request: HttpRequest) {
            calls.push(request);
            if (request.method === 'POST') return { status: 200, headers: {}, finalUrl: request.url,
                body: Buffer.from(JSON.stringify({ id: 'video-1' })) };
            return { status: signedIn ? 200 : 400, headers: {}, finalUrl: request.url, body: Buffer.from(JSON.stringify(signedIn
                ? { published: true, status: { video_status: 'ready' }, permalink_url: 'https://www.facebook.com/watch/?v=video-1' }
                : { error: { code: 190 } })) };
        } };
        const signal = new AbortController().signal;
        const execution = { signal, invokedAtMs: 2000,
            store: { read: (id: string) => collection.get(id),
                put: (value: ReturnType<typeof scheduledPosts.schema.parse>, revision: number) =>
                    collection.put(value, { expectedRevision: revision }) },
            prepareParts: async () => [{ text: 'Clip', media: [{ type: 'video/mp4' as const, name: 'clip.mp4', size: 3,
                deliveryUrl: 'https://example.com/clip.mp4', read: async () => Uint8Array.of(1, 2, 3) }] }],
            acquireProvider: async () => openNativeProvider('facebook-pages', JSON.stringify({ token: signedIn ? 'current-sign-in' : 'expired-sign-in',
                identity: { id: 'alice', handle: 'alice', displayName: 'Alice', profileUrl: 'https://www.facebook.com/alice' } }),
                { http, signal }),
        };
        const due = { scheduledPostId, automationId: 'automation-1', siteId: 'site-1', teamId: null,
            scheduledFor: 2000, occurrenceKey: scheduledCause.occurrenceKey };
        const first = await executeHostedScheduledPost(due, execution);
        const firstReceipt = (await collection.get(scheduledPostId))?.value.outcome;
        const second = await executeHostedScheduledPost(due, execution);
        const secondReceipt = (await collection.get(scheduledPostId))?.value.outcome;
        signedIn = true;
        await expect(executeHostedScheduledPost(due, execution)).resolves.toMatchObject({
            status: 'published', posts: [{ id: 'video-1' }],
        });
        expect(calls.filter(call => call.method === 'POST')).toHaveLength(1);
        for (const result of [first, firstReceipt, second, secondReceipt]) {
            expect(result).toMatchObject({ status: 'outcome_unknown', code: 'reconnect_required',
                profileUrl: 'https://www.facebook.com/alice', container: { id: 'video-1', finalizing: true } });
        }
    });
    it('retains the video and reconnect cue when a retry cannot acquire its login', async () => {
        const selected = { ...account, service: { ...account.service, localId: 'facebook-pages' } };
        const { collection } = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: social.manifest.id });
        const scheduledPostId = 'facebook-video-post';
        await collection.put({ id: scheduledPostId, account: selected, parts: [{ text: 'Clip' }], scheduledAt: 2000,
            automationId: 'automation-1', siteId: 'site-1', outcome: null }, { expectedRevision: 'absent' });
        const calls: HttpRequest[] = [];
        let signedIn = false;
        const http = { async request(request: HttpRequest) {
            calls.push(request);
            if (request.method === 'POST') return { status: 200, headers: {}, finalUrl: request.url,
                body: Buffer.from(JSON.stringify({ id: 'video-1' })) };
            return { status: signedIn ? 200 : 400, headers: {}, finalUrl: request.url, body: Buffer.from(JSON.stringify(signedIn
                ? { published: true, status: { video_status: 'ready' }, permalink_url: 'https://www.facebook.com/watch/?v=video-1' }
                : { error: { code: 190 } })) };
        } };
        const signal = new AbortController().signal;
        let canAcquire = true;
        const execution = { signal, invokedAtMs: 2000,
            store: { read: (id: string) => collection.get(id),
                put: (value: ReturnType<typeof scheduledPosts.schema.parse>, revision: number) =>
                    collection.put(value, { expectedRevision: revision }) },
            prepareParts: async () => [{ text: 'Clip', media: [{ type: 'video/mp4' as const, name: 'clip.mp4', size: 3,
                deliveryUrl: 'https://example.com/clip.mp4', read: async () => Uint8Array.of(1, 2, 3) }] }],
            acquireProvider: async () => {
                if (!canAcquire) throw new PluginError({ code: 'reconnect_required' });
                return openNativeProvider('facebook-pages', JSON.stringify({ token: signedIn ? 'current-sign-in' : 'expired-sign-in',
                identity: { id: 'alice', handle: 'alice', displayName: 'Alice', profileUrl: 'https://www.facebook.com/alice' } }),
                { http, signal });
            },
        };
        const due = { scheduledPostId, automationId: 'automation-1', siteId: 'site-1', teamId: null,
            scheduledFor: 2000, occurrenceKey: scheduledCause.occurrenceKey };
        await expect(executeHostedScheduledPost(due, execution)).resolves.toMatchObject({
            status: 'outcome_unknown', code: 'reconnect_required',
        });
        canAcquire = false;
        await expect(executeHostedScheduledPost(due, execution)).rejects.toMatchObject({ code: 'reconnect_required' });
        const receipt = (await collection.get(scheduledPostId))?.value.outcome;
        expect(receipt).not.toHaveProperty('publishedAt');
        expect(receipt).toMatchObject({ status: 'outcome_unknown', code: 'reconnect_required',
            profileUrl: 'https://www.facebook.com/alice', container: { id: 'video-1', finalizing: true } });
        canAcquire = true;
        signedIn = true;
        await expect(executeHostedScheduledPost(due, execution)).resolves.toMatchObject({
            status: 'published', posts: [{ id: 'video-1' }],
        });
        expect(calls.filter(call => call.method === 'POST')).toHaveLength(1);
    });
    it('finalizes a ready retained Threads container after takeover without recreating it', async () => {
        const selected = { ...account, service: { ...account.service, localId: 'threads' } };
        const { collection } = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: social.manifest.id });
        const scheduledPostId = 'ready-threads-post';
        await collection.put({ id: scheduledPostId, account: selected, parts: [{ text: 'Ready' }], scheduledAt: 2000,
            automationId: 'automation-1', siteId: 'site-1', outcome: { status: 'outcome_unknown',
                code: 'publish_in_progress', container: { id: 'container-1', createdAt: 1000, expiresAt: Date.now() + 60_000 } } },
        { expectedRevision: 'absent' });
        const calls: HttpRequest[] = [];
        const signal = new AbortController().signal;
        const http = { async request(request: HttpRequest) {
            calls.push(request);
            const body = request.url.endsWith('/threads_publish') ? { id: 'post-1' }
                : request.url.includes('fields=permalink') ? { permalink: 'https://threads.net/@alice/post/1' }
                : { status: 'FINISHED' };
            return { status: 200, headers: {}, finalUrl: request.url, body: Buffer.from(JSON.stringify(body)) };
        } };
        const execution = { signal, invokedAtMs: 3000,
            store: { read: (id: string) => collection.get(id),
                put: (value: ReturnType<typeof scheduledPosts.schema.parse>, revision: number) =>
                    collection.put(value, { expectedRevision: revision }) },
            prepareParts: async () => [{ text: 'Ready' }],
            acquireProvider: async () => openNativeProvider('threads', JSON.stringify({ token: 'access',
                identity: { id: 'alice', handle: 'alice', displayName: 'Alice', profileUrl: 'https://threads.net/@alice' } }),
            { http, signal }),
        };
        await expect(executeHostedScheduledPost({ scheduledPostId, automationId: 'automation-1', siteId: 'site-1',
            teamId: null, scheduledFor: 2000, occurrenceKey: scheduledCause.occurrenceKey, recoveryOnly: true }, execution))
            .resolves.toMatchObject({ status: 'published', posts: [{ id: 'post-1' }] });
        expect(calls.filter(call => call.method === 'POST')).toHaveLength(1);
        expect((await collection.get(scheduledPostId))?.value.outcome).toMatchObject({ status: 'published' });
    });
    it('keeps a retained container lookup-only after finalize begins', async () => {
        const selected = { ...account, service: { ...account.service, localId: 'threads' } };
        const { collection } = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: social.manifest.id });
        const scheduledPostId = 'uncertain-threads-post';
        const firstPost = { id: 'first', url: 'https://threads.net/@alice/post/first' };
        await collection.put({ id: scheduledPostId, account: selected, parts: [{ text: 'First' }, { text: 'Ready' }], scheduledAt: 2000,
            automationId: 'automation-1', siteId: 'site-1', outcome: { status: 'outcome_unknown',
                code: 'publish_in_progress', posts: [firstPost], failedIndex: 1, publishedAt: 2000, container: { id: 'container-1', createdAt: 1000, expiresAt: Date.now() + 60_000 } } },
        { expectedRevision: 'absent' });
        const calls: HttpRequest[] = [];
        const signal = new AbortController().signal;
        const http = { async request(request: HttpRequest) {
            calls.push(request);
            return { status: request.method === 'POST' ? 503 : 200, headers: {}, finalUrl: request.url,
                body: Buffer.from(JSON.stringify({ status: 'FINISHED' })) };
        } };
        const execution = { signal, invokedAtMs: 3000,
            store: { read: (id: string) => collection.get(id),
                async put(value: ReturnType<typeof scheduledPosts.schema.parse>, revision: number) {
                    const written = await collection.put(value, { expectedRevision: revision });
                    expect.soft((await collection.get(scheduledPostId))?.value.outcome)
                        .toMatchObject({ posts: [firstPost], publishedAt: 2000 });
                    return written;
                } },
            prepareParts: async () => [{ text: 'Ready' }],
            acquireProvider: async () => openNativeProvider('threads', JSON.stringify({ token: 'access',
                identity: { id: 'alice', handle: 'alice', displayName: 'Alice', profileUrl: 'https://threads.net/@alice' } }),
            { http, signal }),
        };
        const due = { scheduledPostId, automationId: 'automation-1', siteId: 'site-1', teamId: null,
            scheduledFor: 2000, occurrenceKey: scheduledCause.occurrenceKey, recoveryOnly: true as const };
        await expect(executeHostedScheduledPost(due, execution)).resolves.toMatchObject({ status: 'outcome_unknown' });
        expect((await collection.get(scheduledPostId))?.value.outcome).toMatchObject({
            container: { id: 'container-1', finalizing: true },
        });
        await expect(executeHostedScheduledPost(due, { ...execution, invokedAtMs: 4000 }))
            .resolves.toMatchObject({ status: 'outcome_unknown' });
        expect(calls.filter(call => call.method === 'POST')).toHaveLength(1);
        expect((await collection.get(scheduledPostId))?.value.outcome).toMatchObject({
            container: { id: 'container-1', finalizing: true },
        });
    });
    it('schedules resolved network copy and publishes the explicit account edit', async () => {
        const fixture = harness();
        const host = await fixture.actionHost();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
        try {
            const original = [{ text: 'Original' }];
            const perNetwork = { overridesByNetwork: { x: [{ text: 'Tailored' }] } };
            const draft = { account, scheduledAt: 2000, parts: resolveDraft(original, perNetwork, account) };
            await expect(host.invokeAction(SOCIAL_ACTIONS.schedule, draft, fixture.context(1000)))
                .rejects.toBeInstanceOf(PluginError);
            const { scheduledPostId } = await host.invokeAction(SOCIAL_ACTIONS.schedule, { ...draft, project },
                fixture.context(1000)) as { scheduledPostId: string };
            expect((await fixture.store.get(scheduledPostId))?.value.parts).toEqual([{ text: 'Tailored' }]);
            const edited = await host.invokeAction(SOCIAL_ACTIONS.scheduledUpdate, {
                account, scheduledPostId, parts: resolveDraft(original, { ...perNetwork, overridesByAccount: { alice: [{ text: 'Edited' }] } }, account),
            }, fixture.context(1000));
            expect(edited).toMatchObject({ scheduledPostId });
            expect((await fixture.store.get(scheduledPostId))?.value.parts).toEqual([{ text: 'Edited' }]);
            clock.mockReturnValue(2000);
            await host.invokeAction(SOCIAL_ACTIONS.scheduledPublish, { account, scheduledPostId }, fixture.context(2000, true, 1));
            expect(JSON.parse(String(fixture.calls[0]?.body))).toMatchObject({ text: 'Edited' });
        } finally { clock.mockRestore(); await host.dispose(); }
    });

    it('prepares a byte-verified media operand and detects a later workspace change', async () => {
        const fixture = harness();
        const host = await fixture.actionHost();
        const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
        const context = fixture.context(1000);
        vi.spyOn(context.services.fs, 'stat').mockResolvedValue({ kind: 'file', size: png.length } as never);
        const read = vi.spyOn(context.services.fs, 'readFile').mockResolvedValue(png);
        try {
            const attachment = await host.invokeAction('media/prepare', { path: photo.path }, context);
            expect(attachment).toMatchObject({ path: photo.path, size: png.length, mimeType: 'image/png', sha256: expect.stringMatching(/^[a-f0-9]{64}$/u) });
            read.mockResolvedValue(Uint8Array.from(png, value => value ^ 1));
            await expect(host.invokeAction(SOCIAL_ACTIONS.publish, { account, parts: [{ text: 'Photo', media: [attachment] }] }, context))
                .rejects.toMatchObject({ code: 'media_changed' });
            expect(fixture.calls).toHaveLength(0);
        } finally { await host.dispose(); }
    });

    it('schedules a prepared Artifact and publishes its pinned bytes without a workspace file', async () => {
        const fixture = harness();
        const host = await fixture.actionHost();
        const artifactId = 'photo-artifact';
        const revision = { bodyVersion: 3, headerVersion: 2 };
        const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
        const execute = fixture.trigger.getMockImplementation()!;
        fixture.removeFile();
        fixture.trigger.mockImplementation(async (id, raw, options) => {
            if (id !== 'artifact.get') return execute(id, raw, options);
            const input = getActionSpec('artifact.get').inputSchema.parse(raw);
            expect(input.artifactId).toBe(artifactId);
            if (input.revision) expect(input.revision).toEqual(revision);
            options?.artifactBinaryTransfer?.opened?.(artifactId, png);
            return { artifact: { artifactId, revision } };
        });
        try {
            const attachment = await host.invokeAction('media/prepare', { artifactId }, fixture.context(1000));
            expect(attachment).toMatchObject({ artifactId, artifactRevision: revision, size: png.length, mimeType: 'image/png' });
            const { scheduledPostId } = await social.actions['post-schedule'].run({ account, project, scheduledAt: 2000,
                parts: [part.parse({ text: 'Portable photo', media: [attachment] })],
            }, fixture.context(1000));
            await expect(social.actions['post-scheduled-publish'].run({ scheduledPostId, account }, fixture.context(2000, true)))
                .resolves.toMatchObject({ status: 'published' });
        } finally { await host.dispose(); }
    });

    it('attaches a captured Artifact by its recorded body without reading its bytes, and refuses a claim the body contradicts', async () => {
        const fixture = harness();
        const host = await fixture.actionHost();
        const artifactId = 'design-capture';
        const artifactRevision = { bodyVersion: 4, headerVersion: 1 };
        const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
        const sha256 = '4c4b6a3be1314ab86138bef4314dde022e600960d8689a2c8f8631802d20dab6';
        const execute = fixture.trigger.getMockImplementation()!;
        let binaryReads = 0;
        let bytes = png;
        fixture.removeFile();
        fixture.trigger.mockImplementation(async (id, raw, options) => {
            if (id !== 'artifact.get') return execute(id, raw, options);
            if (options?.artifactBinaryTransfer?.opened) {
                binaryReads++;
                options.artifactBinaryTransfer.opened(artifactId, bytes);
            }
            return { artifact: { artifactId, revision: artifactRevision,
                body: { blobId: '00000000-0000-4000-8000-000000000001', mime: 'image/png', sizeBytes: png.length, sha256 } } };
        });
        try {
            const captured = { artifactId, artifactRevision, sha256, mimeType: 'image/png', size: png.length, altText: 'Launch card' };
            const attachment = await host.invokeAction('media/prepare', captured, fixture.context(1000));
            expect(attachment).toEqual({ path: 'attachment.png', ...captured });
            expect(binaryReads).toBe(0);
            for (const claim of [{ sha256: 'f'.repeat(64) }, { mimeType: 'image/jpeg' }, { size: png.length + 1 }]) {
                await expect(host.invokeAction('media/prepare', { ...captured, ...claim }, fixture.context(1000)))
                    .rejects.toMatchObject({ code: 'media_changed' });
            }
            expect(binaryReads).toBe(0);

            const { scheduledPostId } = await social.actions['post-schedule'].run({ account, project, scheduledAt: 2000,
                parts: [part.parse({ text: 'Launch', media: [attachment] })] }, fixture.context(1000));
            expect(binaryReads).toBeGreaterThan(0);
            await expect(social.actions['post-scheduled-publish'].run({ scheduledPostId, account }, fixture.context(2000, true)))
                .resolves.toMatchObject({ status: 'published' });

            // The bytes themselves are still checked when the post is scheduled.
            bytes = Uint8Array.of(...png, 1);
            await expect(social.actions['post-schedule'].run({ account, project, scheduledAt: 2000,
                parts: [part.parse({ text: 'Launch', media: [attachment] })] }, fixture.context(1000))).rejects.toMatchObject({ code: 'media_changed' });
        } finally { await host.dispose(); }
    });

    it('keeps replies available for an older publication without tracked Site attribution', async () => {
        const fixture = harness(() => ({ data: [{ id: '2', author_id: 'reader', text: 'Nice post' }] }));
        const host = await fixture.actionHost();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(3000);
        try {
            await fixture.store.put({ id: 'release', account, scheduledAt: 2000, parts: [{ text: 'Release' }],
                automationId: null, publicToken: 'post-token',
                outcome: { status: 'published', publishedAt: 2000, posts: [{ id: '1', url: 'https://social.example/1' }] },
            }, { expectedRevision: 'absent' });
            const metricInput = { account, postId: '1', scheduledPostId: 'release' };
            await expect(host.invokeAction(SOCIAL_ACTIONS.metrics, metricInput, fixture.context(3000)))
                .resolves.toMatchObject({ siteVisits: { status: 'unavailable' } });
            expect(fixture.trigger).not.toHaveBeenCalled();
            await expect(host.invokeAction('replies/inbox', { account }, fixture.context(3000)))
                .resolves.toMatchObject({ items: [{ scheduledPostId: 'release', postId: '1', replies: [{ id: '2', text: 'Nice post' }] }] });
            const execute = fixture.trigger.getMockImplementation()!;
            fixture.trigger.mockImplementation((id, raw, options) => typeof id !== 'string' && id.localId === SOCIAL_ACTIONS.repliesList
                ? host.invokeAction(id.localId, raw, fixture.context(3000)) : execute(id, raw, options));
            await expect(host.invokeAction('replies/inbox', {}, fixture.context(3000)))
                .resolves.toMatchObject({ items: [{ scheduledPostId: 'release', account, postId: '1', status: 'available' }] });
        } finally { clock.mockRestore(); await host.dispose(); }
    });

    it('shows replies to a post that was published from the Home', async () => {
        const fixture = harness(() => ({ data: [{ id: '2', author_id: 'reader', text: 'Nice post' }] }));
        const { scheduledPostId } = await social.actions['post-schedule'].run({ account, project,
            siteId: 'site-1', cloudCredential,
            parts: [{ text: 'Release' }], scheduledAt: 2000,
        }, fixture.context(1000));
        const saved = fixture.cloudPosts.get(scheduledPostId)!;
        fixture.cloudPosts.set(scheduledPostId, { ...saved, value: { ...saved.value,
            outcome: { status: 'published', publishedAt: 2000, posts: [{ id: '1', url: 'https://social.example/1' }] } } });
        const host = await fixture.actionHost();
        try {
            await expect(host.invokeAction(SOCIAL_ACTIONS.repliesInbox, { account }, fixture.context(3000)))
                .resolves.toMatchObject({ items: [{ scheduledPostId, postId: '1', status: 'available',
                    replies: [{ id: '2', text: 'Nice post' }] }], publications: [{ id: scheduledPostId }], nextCursor: null });
        } finally { await host.dispose(); }
    });

    it('returns the exact thread publication context with the Replies inbox page', async () => {
        const fixture = harness(() => ({ data: [{ id: '2', author_id: 'reader', text: 'Nice post' }] }));
        const host = await fixture.actionHost();
        try {
            await fixture.store.put({ id: 'release', account, scheduledAt: 1500, parts: [{ text: 'Release' }, { text: 'Follow-up' }],
                automationId: null,
                outcome: { status: 'published', publishedAt: 2000, posts: [
                    { id: '1', url: 'https://social.example/1' }, { id: '3', url: 'https://social.example/3' },
                ] },
            }, { expectedRevision: 'absent' });
            await expect(host.invokeAction('replies/inbox', { account }, fixture.context(3000)))
                .resolves.toMatchObject({ items: [
                    { scheduledPostId: 'release', postId: '1', replies: [{ id: '2', text: 'Nice post' }] },
                    { scheduledPostId: 'release', postId: '3', replies: [{ id: '2', text: 'Nice post' }] },
                ], publications: [{ id: 'release', account, parts: [{ text: 'Release' }, { text: 'Follow-up' }],
                    outcome: { publishedAt: 2000, posts: [{ id: '1' }, { id: '3' }] } }] });
            const execute = fixture.trigger.getMockImplementation()!;
            fixture.trigger.mockImplementation((id, raw, options) => typeof id !== 'string' && id.localId === SOCIAL_ACTIONS.repliesList
                ? host.invokeAction(id.localId, raw, fixture.context(3000)) : execute(id, raw, options));
            await expect(host.invokeAction('replies/inbox', {}, fixture.context(3000)))
                .resolves.toMatchObject({ items: [
                    { scheduledPostId: 'release', account, postId: '1', status: 'available' },
                    { scheduledPostId: 'release', account, postId: '3', status: 'available' },
                ] });
        } finally { await host.dispose(); }
    });

    it('does not count the same tracked-link click twice across two campaign publications', async () => {
        let post = 0;
        const fixture = harness(() => ({ data: { id: String(++post) } }));
        const host = await fixture.actionHost();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
        const site = { id: 'release-site', baseUrl: 'https://site.example/launch', serverId: 'approved-home',
            environmentId: 'approved-environment' };
        const publicToken = 'release.link';
        const campaign = 'release';
        const execute = fixture.trigger.getMockImplementation()!;
        fixture.trigger.mockImplementation((id, raw, options) => {
            if (id === 'deployments.environments.get') return Promise.resolve({ ok: true, environment: { telemetryPlacement: 'hosted' } });
            if (id === 'deployments.environments.analytics.query') {
                const { since, until } = (raw as { input: { since: number; until: number } }).input;
                const count = since <= 1500 && 1500 < until ? 1 : 0;
                return Promise.resolve({ ok: true, result: { rows: [], attribution: { since, until, observedEntries: 2,
                    lastEntryAt: 2500, posts: [{ postKey: publicToken, siteClicks: count, cohortLandings: count, goals: [] }] },
                } });
            }
            if (typeof id !== 'string' && id.pluginId === 'happier.seo' && id.localId === 'sites/list') {
                return Promise.resolve({ items: [site] });
            }
            return execute(id, raw, options);
        });
        try {
            for (const [at, text] of [[1000, 'Announcing'], [2000, 'Following up']] as const) {
                clock.mockReturnValue(at);
                const preview = await host.invokeAction(SOCIAL_ACTIONS.preview, { siteId: site.id, campaign,
                    targets: [{ account, parts: [{ text: text + ' ' + site.baseUrl }], publicToken }] }, fixture.context(at));
                await expect(host.invokeAction(SOCIAL_ACTIONS.publish, preview, fixture.context(at)))
                    .resolves.toMatchObject({ targets: [{ outcome: { status: 'published' } }] });
            }
            clock.mockReturnValue(3000);
            const result = await host.invokeAction(SOCIAL_ACTIONS.scheduledList, { campaign }, fixture.context(3000)) as {
                items: { id: string; publicToken: string; outcome: { publishedAt: number } }[];
            };
            expect(result.items.map(item => item.publicToken)).toEqual([publicToken, publicToken]);
            expect(result.items.map(item => item.outcome.publishedAt).sort()).toEqual([1000, 2000]);
            const visits = await host.invokeAction(SOCIAL_ACTIONS.siteVisits, {
                scheduledPostIds: result.items.map(item => item.id),
            }, fixture.context(3000)) as { items: { siteVisits: { status: 'available'; count: number } | { status: 'unavailable' } }[] };
            const total = visits.items.reduce((sum, { siteVisits }) => sum + (siteVisits.status === 'available' ? siteVisits.count : 0), 0);
            expect(total).toBe(1);
        } finally { clock.mockRestore(); await host.dispose(); }
    });

    it.each(['immediate', 'scheduled'] as const)('measures the %s publication from its bound Site and chosen goal', async mode => {
        const fixture = harness(request => request.method === 'POST'
            ? { data: { id: 'public-1' } }
            : { data: { id: 'public-1', public_metrics: { like_count: 7 } } });
        const host = await fixture.actionHost();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
        const postKey = 'post.6a450e21.0cc7.4d32.90d7.5bb06292239c';
        const chosen = { id: 'chosen-site', baseUrl: 'https://site.example/launch', serverId: 'approved-home',
            environmentId: 'approved-environment', conversionGoalEvent: 'signup' };
        const other = { ...chosen, id: 'other-site', environmentId: 'other-environment', conversionGoalEvent: 'purchase' };
        const unset = { ...chosen, id: 'without-goal-site', environmentId: 'no-goal-environment', conversionGoalEvent: undefined };
        const sites = [other, chosen, unset];
        const publishedAt = mode === 'immediate' ? 1000 : 2000;
        const measurements = {
            since: publishedAt, until: 3001, observedEntries: 3,
            posts: [{ postKey, siteClicks: 0, cohortLandings: 0, goals: [{ event: 'signup', count: 0 }] }],
        };
        const withoutGoal = { ...measurements, since: 2000, posts: [{ postKey, siteClicks: 7, cohortLandings: 7, goals: [] }] };
        const grouped = vi.fn(async (raw: unknown) => ({
            ok: true, result: { rows: [], attribution: (raw as { input: { environmentId: string } }).input.environmentId === unset.environmentId
                ? withoutGoal : measurements },
        }));
        const collector = vi.fn(async (_input: unknown, _options: unknown) => ({ rows: [], attribution: {
            ...measurements, posts: [{ postKey, siteClicks: 7, cohortLandings: 7, goals: [{ event: 'signup', count: 2 }] }],
        } }));
        let telemetryMachineId: string | undefined;
        let collectorOnline = true;
        const execute = fixture.trigger.getMockImplementation()!;
        fixture.trigger.mockImplementation((id, raw, options) => {
            if (id === 'deployments.environments.get') return Promise.resolve({ ok: true, environment: {
                telemetryPlacement: telemetryMachineId ? 'machine' : 'hosted', telemetryMachineId,
            } });
            if (typeof id !== 'string' && id.pluginId === seoCollectorAnalyticsReadRef.pluginId
                && id.localId === seoCollectorAnalyticsReadRef.localId) {
                expect(options?.machineId).toBeUndefined();
                const { machineId, query } = raw as { machineId: string; query: { operation: string; input: JsonValue } };
                expect(query.operation).toBe('referralChannels');
                return fixture.trigger(productAnalyticsCollectorActions.referralChannels, query.input, { machineId, machineAvailability: 'current' });
            }
            if (typeof id !== 'string' && id.pluginId === 'happier.telemetry' && id.localId === 'events/referral-channels') {
                if ((options?.machineId ?? project.machineId) !== telemetryMachineId) {
                    return Promise.reject(new PluginError({ code: 'machine_unavailable' }));
                }
                if (!collectorOnline) return Promise.reject(new PluginError({ code: 'machine_offline' }));
                return collector(raw, options);
            }
            if (id === 'deployments.environments.analytics.query') return grouped(raw);
            if (typeof id !== 'string' && id.pluginId === 'happier.seo' && id.localId === 'sites/list') {
                const { siteId } = raw as { siteId: string };
                return Promise.resolve({ items: sites.filter(site => site.id === siteId) });
            }
            return execute(id, raw, options);
        });
        try {
            const parts = [{ text: chosen.baseUrl }];
            const target = { account, parts, publicToken: postKey };
            const previewRequest = host.invokeAction(SOCIAL_ACTIONS.preview,
                { siteId: chosen.id, campaign: 'attribution-regression', targets: [target] }, fixture.context(1000));
            await expect(previewRequest).resolves.toMatchObject({ attributionSiteId: chosen.id });
            const preview = await previewRequest;
            if (mode === 'immediate') {
                await expect(host.invokeAction(SOCIAL_ACTIONS.publish, preview, fixture.context(1000)))
                    .resolves.toMatchObject({ targets: [{ outcome: { status: 'published' } }] });
            } else {
                await expect(host.invokeAction(SOCIAL_ACTIONS.schedule,
                    { ...preview as object, scheduledAt: 2000, project }, fixture.context(1000)))
                    .resolves.toMatchObject({ targets: [{ outcome: { status: 'scheduled' } }] });
                const [automation] = [...fixture.automations.values()];
                clock.mockReturnValue(2000);
                await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledPublish,
                    automation?.inputs, fixture.context(2000, true, 0, 2000)))
                    .resolves.toMatchObject({ targets: [{ outcome: { status: 'published' } }] });
            }
            clock.mockReturnValue(3000);
            const result = await host.invokeAction(SOCIAL_ACTIONS.scheduledList,
                { campaign: 'attribution-regression' }, fixture.context(3000)) as { items: { id: string }[] };
            expect(result.items).toMatchObject([{ attributionSiteId: chosen.id, publicToken: postKey,
                outcome: { status: 'published', posts: [{ id: 'public-1' }] } }]);

            const input = { account, postId: 'public-1', scheduledPostId: result.items[0]!.id,
                telemetry: { serverId: other.serverId, environmentId: other.environmentId } };
            await expect(host.invokeAction(SOCIAL_ACTIONS.metrics, input, fixture.context(3000))).resolves.toMatchObject({
                siteVisits: { status: 'available', count: 0, asOf: 3000, observedEntries: 3, goals: [{ event: 'signup', count: 0 }] },
            });
            expect(grouped).toHaveBeenCalledOnce();
            expect(grouped).toHaveBeenCalledWith({ operation: 'referralChannels', input: {
                serverId: chosen.serverId, environmentId: chosen.environmentId, since: publishedAt, until: 3001,
                attribution: { postKeys: [postKey], goalEvents: ['signup'] },
            } });
            grouped.mockResolvedValueOnce({ ok: true, result: { rows: [], attribution: { ...measurements, observedEntries: 0 } } });
            await expect(host.invokeAction(SOCIAL_ACTIONS.metrics, input, fixture.context(3000)))
                .resolves.toMatchObject({ siteVisits: { status: 'unavailable' } });

            fixture.materialize.mockClear();
            await expect(host.invokeAction(SOCIAL_ACTIONS.metrics, { account, postId: 'public-1' }, fixture.context(3000)))
                .resolves.toMatchObject({ status: 'unsupported', siteVisits: { status: 'unavailable' } });
            expect(fixture.materialize).not.toHaveBeenCalled();
            grouped.mockClear();

            await fixture.store.put({ id: 'without-goal', account, scheduledAt: 2000,
                parts: [{ text: unset.baseUrl + '?happier_post=' + postKey }], automationId: null,
                publicToken: postKey, attributionSiteId: unset.id,
                outcome: { status: 'published', publishedAt: 2000, posts: [{ id: 'public-1', url: 'https://social.example/1' }] },
            }, { expectedRevision: 'absent' });
            const goalFreeInput = { ...input, scheduledPostId: 'without-goal' };
            const goalFreeQuery = { operation: 'referralChannels', input: {
                serverId: unset.serverId, environmentId: unset.environmentId, since: 2000, until: 3001,
                attribution: { postKeys: [postKey], goalEvents: [] },
            } };
            const goalFreeVisits = { status: 'available', count: 7, asOf: 3000, observedEntries: 3, goals: [] };
            await expect(host.invokeAction(SOCIAL_ACTIONS.metrics, goalFreeInput, fixture.context(3000)))
                .resolves.toMatchObject({ status: 'unsupported', siteVisits: goalFreeVisits });
            expect(fixture.materialize).not.toHaveBeenCalled();
            expect(grouped).toHaveBeenCalledExactlyOnceWith(goalFreeQuery);
            grouped.mockResolvedValueOnce({ ok: true, result: { rows: [], attribution: { ...withoutGoal, observedEntries: 0,
                posts: [{ postKey, siteClicks: 0, cohortLandings: 0, goals: [] }] } } });
            await expect(host.invokeAction(SOCIAL_ACTIONS.metrics, goalFreeInput, fixture.context(3000)))
                .resolves.toMatchObject({ siteVisits: { status: 'unavailable' } });
            grouped.mockClear();

            const secondKey = 'post.7b561f32.1dd8.4e43.a1e8.6cc17303340d';
            await fixture.store.put({ id: 'second', account, scheduledAt: 2500,
                parts: [{ text: chosen.baseUrl + '?happier_post=' + secondKey }], automationId: null,
                publicToken: secondKey, attributionSiteId: chosen.id,
                outcome: { status: 'published', publishedAt: 2500, posts: [{ id: 'public-2', url: 'https://social.example/2' }] },
            }, { expectedRevision: 'absent' });
            expect(grouped).not.toHaveBeenCalled();
            grouped.mockResolvedValueOnce({ ok: true, result: { rows: [], attribution: { ...measurements, posts: [
                ...measurements.posts, { postKey: secondKey, siteClicks: 12, cohortLandings: 12, goals: [{ event: 'signup', count: 4 }] },
            ] } } });
            await expect(host.invokeAction(SOCIAL_ACTIONS.siteVisits,
                { scheduledPostIds: [input.scheduledPostId, 'second', 'without-goal', 'gone'] }, fixture.context(3000)))
                .resolves.toEqual({ items: [
                    { scheduledPostId: input.scheduledPostId, siteVisits: { status: 'available', count: 0, asOf: 3000,
                        observedEntries: 3, goals: [{ event: 'signup', count: 0 }] } },
                    { scheduledPostId: 'second', siteVisits: { status: 'available', count: 12, asOf: 3000,
                        goals: [{ event: 'signup', count: 4 }] } },
                    { scheduledPostId: 'without-goal', siteVisits: goalFreeVisits },
                    { scheduledPostId: 'gone', siteVisits: { status: 'unavailable', code: 'scheduled_post_not_found' } },
                ] });
            expect(grouped).toHaveBeenCalledTimes(2);
            expect(grouped).toHaveBeenCalledWith(goalFreeQuery);
            expect(grouped).toHaveBeenCalledWith({ operation: 'referralChannels', input: {
                serverId: chosen.serverId, environmentId: chosen.environmentId, since: publishedAt, until: 3001,
                attribution: { postWindows: [{ postKey, since: publishedAt }, { postKey: secondKey, since: 2500 }], goalEvents: ['signup'] },
            } });
            telemetryMachineId = project.machineId;
            await expect(host.invokeAction(SOCIAL_ACTIONS.metrics, input, fixture.context(3000))).resolves.toMatchObject({
                siteVisits: { status: 'available', count: 7, goals: [{ event: 'signup', count: 2 }] },
            });
            expect(collector).toHaveBeenCalledWith(expect.objectContaining({ environmentId: chosen.environmentId }),
                expect.not.objectContaining({ machineId: expect.anything() }));
            collector.mockRejectedValueOnce(new PluginError({ code: 'collector_unavailable' }));
            await expect(host.invokeAction(SOCIAL_ACTIONS.metrics, input, fixture.context(3000))).resolves.toMatchObject({
                siteVisits: { status: 'unavailable', code: 'collector_unavailable' },
            });
            telemetryMachineId = 'different-computer';
            await expect(host.invokeAction(SOCIAL_ACTIONS.metrics, input, fixture.context(3000))).resolves.toMatchObject({
                siteVisits: { status: 'available', count: 7, goals: [{ event: 'signup', count: 2 }] },
            });
            collectorOnline = false;
            await expect(host.invokeAction(SOCIAL_ACTIONS.metrics, input, fixture.context(3000))).resolves.toMatchObject({
                siteVisits: { status: 'unavailable', code: 'machine_offline' },
            });
            expect(grouped).toHaveBeenCalledTimes(2);
        } finally { clock.mockRestore(); await host.dispose(); }
    });

    it('never retries a send marked failed after an indeterminate provider response', async () => {
        const fixture = harness(() => { throw new Error('Connection lost after dispatch'); });
        const { scheduledPostId } = await schedulePost(fixture);
        const input = { scheduledPostId, account };
        await expect(social.actions['post-scheduled-publish'].run(input, fixture.context(2000, true)))
            .resolves.toMatchObject({ status: 'outcome_unknown' });
        await social.actions['scheduled-reconcile'].run({ ...input, resolution: { status: 'failed' } }, fixture.context(3000));
        await expect(social.actions['post-publish'].run({ ...input, parts: [{ text: 'Ready to ship' }] }, fixture.context(3001)))
            .rejects.toMatchObject({ code: 'already_settled' });
        expect(fixture.calls).toHaveLength(1);
    });

    it('declares that a mounted Cancel press covers its workflow change', () => {
        const cancel = social.manifest.contributes.actions.find(action => action.id === SOCIAL_ACTIONS.scheduledCancel);
        const publish = social.manifest.contributes.actions.find(action => action.id === SOCIAL_ACTIONS.scheduledPublish);
        expect(publish?.confirmationWhen).toBeDefined();
        expect(cancel?.confirmationWhen).toEqual({ presentUserUi: false, default: publish?.confirmationWhen });
    });

    it('refuses to cancel or reconcile a send whose provider request is in flight', async () => {
        const started = Promise.withResolvers<void>();
        const response = Promise.withResolvers<unknown>();
        const fixture = harness(() => { started.resolve(); return response.promise; });
        const { scheduledPostId } = await schedulePost(fixture);
        const input = { scheduledPostId, account };
        const fire = social.actions['post-scheduled-publish'].run(input, fixture.context(2000, true));
        await started.promise;
        try {
            await expect(social.actions['scheduled-cancel'].run(input, fixture.context(2001)))
                .rejects.toMatchObject({ code: 'publish_in_progress', message: 'Sending has already started. This post can’t be cancelled.' });
            await expect(social.actions['scheduled-reconcile'].run({ ...input, resolution: { status: 'failed' } }, fixture.context(2001)))
                .rejects.toMatchObject({ code: 'publish_in_progress' });
        } finally { response.resolve({ data: { id: '1' } }); await fire; }
        expect(fixture.calls).toHaveLength(1);
        expect((await fixture.store.get(scheduledPostId))?.value.outcome).toMatchObject({ status: 'published' });
    });

    it('skips an occurrence that reaches Social while disabling a cancelled timer', async () => {
        const fixture = harness();
        const { scheduledPostId, automationId } = await schedulePost(fixture);
        const fireInput = fixture.automations.get(automationId)!.inputs;
        const execute = fixture.trigger.getMockImplementation()!;
        const host = await fixture.actionHost();
        fixture.trigger.mockImplementation(async (...args) => {
            if (args[0] === 'workflow.trigger.update') {
                const due = await host.invokeAction(SOCIAL_ACTIONS.scheduledPublish, fireInput, fixture.context(2000, true));
                expect(due).toEqual({ status: 'cancelled' });
            }
            return execute(...args);
        });
        try {
            await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledCancel, { scheduledPostId }, fixture.context(1999)))
                .resolves.toEqual({ scheduledPostId, cancelled: true });
            expect(fixture.automations.get(automationId)?.enabled).toBe(false);
            expect((await fixture.store.get(scheduledPostId))?.value.outcome).toEqual({ status: 'cancelled' });
            expect(fixture.calls).toHaveLength(0);
        } finally {
            await host.dispose();
        }
    });

    it('updates the same pending row and preserves the draft of an already admitted old occurrence', async () => {
        const fixture = harness();
        const { scheduledPostId, automationId } = await schedulePost(fixture);
        const host = await fixture.actionHost();
        const scheduledAt = Date.now() + 60_000;
        try {
            expect(fixture.automations.get(automationId)?.context.display).toMatchObject({ description: 'Ready to ship' });
            await host.invokeAction('scheduled-update', { scheduledPostId, account, parts: [{ text: 'Edited' }], scheduledAt }, fixture.context(3000));
            expect((await fixture.store.get(scheduledPostId))?.value).toMatchObject({ scheduledAt, automationId, parts: [{ text: 'Edited' }] });
            expect(fixture.trigger).toHaveBeenLastCalledWith('workflow.trigger.update', expect.objectContaining({
                automationId, triggerId: 'schedule-trigger', patch: expect.objectContaining({
                    enabled: true, trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt }, advanceRevision: true },
                }),
            }), expect.anything());
            await social.actions['post-scheduled-publish'].run({ scheduledPostId, account }, fixture.context(scheduledAt + 1, true));
            expect(JSON.parse(String(fixture.calls[0]?.body))).toMatchObject({ text: 'Ready to ship' });
            expect((await fixture.store.get(scheduledPostId))?.value.outcome).toBeNull();
            await social.actions['post-scheduled-publish'].run({ scheduledPostId, account },
                fixture.context(scheduledAt + 1, true, 1, scheduledAt));
            expect(JSON.parse(String(fixture.calls[1]?.body))).toMatchObject({ text: 'Edited' });
            expect((await fixture.store.get(scheduledPostId))?.value.outcome).toMatchObject({ status: 'published' });
            expect(fixture.automations.get(automationId)?.context.display).toMatchObject({ description: 'Edited' });
        } finally { await host.dispose(); }
    });

    it.each(['final row write', 'trigger activation'] as const)(
        'keeps the active copy on reopen and time-only edit after failed %s', async failure => {
            const fixture = harness();
            const { scheduledPostId, automationId } = await schedulePost(fixture);
            const host = await fixture.actionHost();
            const newTime = Date.now() + 60_000;
            const updateTime = newTime + 60_000;
            const expected = failure === 'final row write' ? 'Approved edit' : 'Ready to ship';
            try {
                if (failure === 'final row write') {
                    fixture.collection.put.mockImplementationOnce(fixture.store.put)
                        .mockRejectedValueOnce(new PluginError({ code: 'plugin_collection_conflict' }));
                } else {
                    const execute = fixture.trigger.getMockImplementation()!;
                    fixture.trigger.mockImplementation(async (...args) => {
                        if (args[0] === 'workflow.trigger.update') {
                            fixture.trigger.mockImplementation(execute);
                            throw new PluginError({ code: 'automation_revision_conflict' });
                        }
                        return execute(...args);
                    });
                }
                await expect(host.invokeAction('scheduled-update', {
                    scheduledPostId, account, parts: [{ text: 'Approved edit' }], scheduledAt: newTime,
                }, fixture.context(3000))).rejects.toMatchObject({
                    code: failure === 'final row write' ? 'plugin_collection_conflict' : 'automation_revision_conflict',
                });
                expect(fixture.automations.get(automationId)?.triggers[0]?.revision).toBe(failure === 'final row write' ? 1 : 0);
                const reopened = await host.invokeAction('scheduled-list', {}, fixture.context(3001));
                expect.soft(reopened).toMatchObject({ items: [{ parts: [{ text: expected }],
                    scheduledAt: failure === 'final row write' ? newTime : 2000 }] });
                await host.invokeAction('scheduled-update', {
                    scheduledPostId, account, scheduledAt: updateTime,
                }, fixture.context(3002));
                const revision = fixture.automations.get(automationId)!.triggers[0]!.revision;
                await social.actions['post-scheduled-publish'].run({ scheduledPostId, account },
                    fixture.context(updateTime + 1, true, revision, updateTime));
                expect(fixture.calls).toHaveLength(1);
                expect(JSON.parse(String(fixture.calls[0]?.body))).toMatchObject({ text: expected });
            } finally { await host.dispose(); }
        });

    it.each([false, true])('preserves the published target when the later target fails: %s', async rejectBob => {
        const fixture = harness(() => ({ data: { id: String(fixture.calls.length) } }),
            request => rejectBob && String(request.body).includes('Bob copy') ? 400 : 201);
        const other = { service: { ...account.service }, accountId: 'bob' };
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
        try {
            await social.actions[SOCIAL_ACTIONS.schedule].run({ project, scheduledAt: 2000, targets: [
                { account, parts: [{ text: 'Alice copy' }] }, { account: other, parts: [{ text: 'Bob copy' }] },
            ] }, fixture.context(1000));
            const [automation] = [...fixture.automations.values()];
            const { targets: [alice] } = automation!.inputs as { targets: { scheduledPostId: string }[] };
            const move = (scheduledAt: number) => social.actions[SOCIAL_ACTIONS.scheduledUpdate].run(
                { scheduledPostId: alice!.scheduledPostId, account, scheduledAt }, fixture.context(1500));
            await move(3000);
            const written = { alice: 0 };
            fixture.collection.put.mockImplementation(async (value, options) => {
                if (value.id === alice!.scheduledPostId && ++written.alice === 2) throw new PluginError({ code: 'plugin_collection_unavailable' });
                return fixture.store.put(value, options);
            });
            await expect(move(4000)).rejects.toMatchObject({ code: 'plugin_collection_unavailable' });
            const texts = () => fixture.calls.map(request => JSON.parse(Buffer.from(request.body!).toString()).text);

            await social.actions[SOCIAL_ACTIONS.publish].run({ scheduledPostId: alice!.scheduledPostId, account,
                parts: [{ text: 'Alice copy' }] }, fixture.context(1600));
            expect(texts()).toEqual(['Alice copy']);
            clock.mockReturnValue(4000);
            const result = await social.actions[SOCIAL_ACTIONS.scheduledPublish].run(automation!.inputs,
                fixture.context(4000, true, 2, 4000));
            expect.soft(result).toMatchObject({ targets: [
                { account, outcome: { status: 'published', posts: [expect.objectContaining({ url: expect.any(String) })] } },
                { account: other, outcome: { status: rejectBob ? 'failed' : 'published' } },
            ] });
            expect(texts()).toEqual(['Alice copy', 'Bob copy']);
            const history = await social.actions[SOCIAL_ACTIONS.scheduledList].run({}, fixture.context(4001));
            expect.soft(history).toMatchObject({ items: expect.arrayContaining([
                expect.objectContaining({ account, outcome: expect.objectContaining({ status: 'published' }) }),
                expect.objectContaining({ account: other, outcome: expect.objectContaining({ status: rejectBob ? 'failed' : 'published' }) }),
            ]) });
            expect((await fixture.store.get(alice!.scheduledPostId))?.value)
                .toMatchObject({ scheduledAt: 4000, activeDraftRevision: 2, outcome: { status: 'published' } });
        } finally { clock.mockRestore(); }
    });

    it.each(['posts the rest', 'confirms it'] as const)('shows one result after the schedule sent part of an edited thread and the person %s', async repair => {
        let refuse = true;
        const fixture = harness(() => ({ data: { id: String(fixture.calls.length) } }),
            request => refuse && String(request.body).includes('Second') ? 400 : 201);
        const { scheduledPostId } = await schedulePost(fixture);
        const draft = [{ text: 'First' }, { text: 'Second' }];
        await social.actions[SOCIAL_ACTIONS.scheduledUpdate].run({ account, scheduledPostId, parts: draft, scheduledAt: 3000 }, fixture.context(1500));
        await social.actions[SOCIAL_ACTIONS.scheduledPublish].run({ scheduledPostId, account }, fixture.context(3000, true, 1, 3000));
        const read = async () => (await social.actions[SOCIAL_ACTIONS.scheduledList].run({}, fixture.context(3001)) as
            { items: { outcome: { status: string; posts: { id: string; url: string }[] } }[] }).items[0]!.outcome;
        const partial = await read();
        expect(partial).toMatchObject({ status: 'partial' });
        refuse = false;
        if (repair === 'posts the rest') {
            await social.actions[SOCIAL_ACTIONS.publish].run({ scheduledPostId, account, startIndex: 1, parts: [draft[1]!] }, fixture.context(3002));
        } else {
            const saved = (await fixture.store.get(scheduledPostId))!;
            const unknown = { ...partial, status: 'outcome_unknown' };
            await fixture.store.put({ ...saved.value, outcome: unknown, approvedDrafts: saved.value.approvedDrafts!.map(item =>
                item.triggerRevision === 1 ? { ...item, outcome: unknown } : item) }, { expectedRevision: saved.revision });
            await social.actions[SOCIAL_ACTIONS.scheduledReconcile].run({ scheduledPostId, account, resolution: { status: 'published',
                posts: [...partial.posts, { id: 'second', url: 'https://x.com/alice/status/second' }] } }, fixture.context(3002));
        }
        expect(await read()).toMatchObject({ status: 'published' });
        expect((await fixture.store.get(scheduledPostId))?.value.outcome).toEqual(await read());
    });

    it('preserves the first publication time when a scheduled thread continues or reconciles', async () => {
        for (const mode of ['continue', 'reconcile'] as const) {
            const fixture = harness();
            const { scheduledPostId } = await schedulePost(fixture, [{ text: 'First' }, { text: 'Second' }]);
            const saved = (await fixture.store.get(scheduledPostId))!;
            const first = { id: 'first', url: 'https://x.com/alice/status/first' };
            const outcome = mode === 'continue'
                ? { status: 'partial' as const, publishedAt: 2000, posts: [first], failedIndex: 1, cause: { code: 'rate_limited' } }
                : { status: 'outcome_unknown' as const, publishedAt: 2000, posts: [first], failedIndex: 1, profileUrl: 'https://x.com/alice' };
            await fixture.store.put({ ...saved.value, outcome }, { expectedRevision: saved.revision });
            if (mode === 'continue') {
                await social.actions[SOCIAL_ACTIONS.publish].run({ scheduledPostId, account, startIndex: 1,
                    parts: [{ text: 'Second' }] }, fixture.context(3000));
            } else {
                await social.actions[SOCIAL_ACTIONS.scheduledReconcile].run({ scheduledPostId, account,
                    resolution: { status: 'published', posts: [first, { id: 'second', url: 'https://x.com/alice/status/second' }] } }, fixture.context(3000));
            }
            expect((await fixture.store.get(scheduledPostId))?.value.outcome).toMatchObject({ status: 'published', publishedAt: 2000 });
        }
    });

    it.each(['failed', 'outcome_unknown'] as const)('keeps the first publication time when a person reconciles a partial send as %s', async status => {
        let calls = 0;
        const fixture = harness(() => {
            if (++calls === 2) throw new PluginError({ code: 'outcome_unknown' });
            return { data: { id: 'first' } };
        });
        const { scheduledPostId } = await schedulePost(fixture, [{ text: 'First' }, { text: 'Second' }]);
        await expect(social.actions[SOCIAL_ACTIONS.scheduledPublish].run({ scheduledPostId, account },
            fixture.context(2000, true))).resolves.toMatchObject({ status: 'outcome_unknown', posts: [{ id: 'first' }] });
        await social.actions[SOCIAL_ACTIONS.scheduledReconcile].run({ scheduledPostId, account, resolution: { status } },
            fixture.context(4000));
        await expect(social.actions[SOCIAL_ACTIONS.scheduledList].run({}, fixture.context(4001)))
            .resolves.toMatchObject({ items: [{ id: scheduledPostId, outcome: { status, publishedAt: 2000, posts: [{ id: 'first' }] } }] });
        expect(calls).toBe(2);
    });

    it('acknowledges the exact inverse of a mounted copy edit and refuses a stale Undo', async () => {
        const fixture = harness();
        const { scheduledPostId } = await schedulePost(fixture);
        const host = await fixture.actionHost();
        const basis = (await fixture.store.get(scheduledPostId))!;
        const input = { scheduledPostId, account, expectedRevision: basis.revision, parts: [{ text: 'Mounted edit' }] };
        try {
            const result = await host.invokeAction('scheduled-update', input, fixture.context(3000));
            const edited = (await fixture.store.get(scheduledPostId))!;
            expect(result).toMatchObject({ scheduledPostId, revision: edited.revision, inverseParts: basis.value.parts });
            await host.invokeAction('scheduled-update', { ...input, expectedRevision: edited.revision, parts: basis.value.parts }, fixture.context(3001));
            expect((await fixture.store.get(scheduledPostId))?.value.parts).toEqual(basis.value.parts);
            await expect(host.invokeAction('scheduled-update', input, fixture.context(3002)))
                .rejects.toMatchObject({ code: 'scheduled_post_revision_conflict' });
        } finally { await host.dispose(); }
    });

    it.each([
        [{ status: 'outcome_unknown' }, { status: 'outcome_unknown', profileUrl: 'https://x.com/alice' }],
        [{ status: 'published', posts: [{ id: 'existing', url: 'https://x.com/alice/status/existing' }] }, { status: 'published', posts: [{ id: 'existing' }] }],
        [{ status: 'failed' }, { status: 'failed', code: 'verified_unsent' }],
    ])('reconciles an interrupted send to $status without posting', async (resolution, outcome) => {
        const fixture = harness();
        const { scheduledPostId } = await schedulePost(fixture);
        fixture.materialize.mockRejectedValueOnce(new Error('Daemon exited'));
        const host = await fixture.actionHost();
        try {
            await expect(social.actions['post-scheduled-publish'].run({ scheduledPostId, account },
                fixture.context(2000, true))).rejects.toThrow('Daemon exited');
            if (resolution.status === 'failed') {
                await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledList, { summary: true }, fixture.context(3000)))
                    .resolves.toEqual({ needYou: 1 });
            }
            await host.invokeAction('scheduled-reconcile', { scheduledPostId, account, resolution }, fixture.context(3000));
            expect((await fixture.store.get(scheduledPostId))?.value.outcome).toMatchObject(outcome);
            if (resolution.status === 'failed') {
                await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledList, { summary: true }, fixture.context(3000)))
                    .resolves.toEqual({ needYou: 0 });
            }
            expect(fixture.calls).toHaveLength(0);
        } finally { await host.dispose(); }
    });

    it.each(['approve', 'decline', 'unknown'] as const)(
        'shows the right Posts list and attention count after a timer decision: %s',
        async decision => {
            const fixture = harness();
            const entered = Promise.withResolvers<void>();
            const release = Promise.withResolvers<void>();
            const add = fixture.trigger.getMockImplementation()!;
            const unknown = new PluginError({ code: 'outcome_unknown' });
            const declined = new PluginError({ code: 'approval_rejected' });
            fixture.trigger.mockImplementationOnce(async (...args) => {
                entered.resolve();
                await release.promise;
                if (decision === 'decline') throw declined;
                if (decision === 'unknown') {
                    await add(...args);
                    throw unknown;
                }
                return add(...args);
            });
            const schedule = social.actions[SOCIAL_ACTIONS.schedule].run({
                account, project, parts: [{ text: 'Ready to ship' }], scheduledAt: 2000,
            }, fixture.context(1000));
            const settled = schedule.then(value => ({ value }), error => ({ error }));
            const list = () => social.actions[SOCIAL_ACTIONS.scheduledList].run({}, fixture.context(1100));
            const summary = () => social.actions[SOCIAL_ACTIONS.scheduledList].run({ summary: true }, fixture.context(1100));
            await entered.promise;
            const stagedId = fixture.collection.put.mock.calls[0]![0].id;
            try {
                expect((await fixture.store.get(stagedId))?.value).toMatchObject({ automationId: null, outcome: null });
                await expect(list()).resolves.toMatchObject({ items: [] });
                await expect(summary()).resolves.toEqual({ needYou: 0 });
                expect(fixture.automations.size).toBe(0);
            } finally { release.resolve(); }

            if (decision === 'approve') {
                await expect(settled).resolves.toMatchObject({ value: { scheduledPostId: stagedId, automationId: 'automation-1' } });
                await expect(list()).resolves.toMatchObject({ items: [{ id: stagedId, outcome: null,
                    automationId: 'automation-1', automation: { enabled: true } }] });
            } else if (decision === 'decline') {
                await expect(settled).resolves.toEqual({ error: declined });
                expect(await fixture.store.get(stagedId)).toBeNull();
                await expect(list()).resolves.toMatchObject({ items: [] });
                expect(fixture.automations.size).toBe(0);
            } else {
                await expect(settled).resolves.toEqual({ error: unknown });
                const outcome = { status: 'outcome_unknown' };
                expect((await fixture.store.get(stagedId))?.value.outcome).toEqual(outcome);
                await expect(list()).resolves.toMatchObject({ items: [{ id: stagedId, automationId: null, outcome }] });
            }
            await expect(summary()).resolves.toEqual({ needYou: decision === 'unknown' ? 1 : 0 });
        },
    );

    it.each(['Computer', 'Home'] as const)('leaves an aborted %s draft inert across Social', async placement => {
        const fixture = harness();
        const abort = new AbortController();
        const cancelled = new PluginError({ code: 'approval_canceled' });
        const add = fixture.trigger.getMockImplementation()!;
        fixture.trigger.mockImplementation(async (id, input, options) => {
            if (id !== 'workflow.trigger.add') return add(id, input, options);
            abort.abort(cancelled);
            throw cancelled;
        });
        const now = Date.parse('2026-03-07T12:00:00Z');
        const scheduledAt = Date.parse('2026-03-07T14:00:00Z');
        const campaign = 'launch';
        const actions = social.actions;
        const home = placement === 'Home';
        const context = fixture.context(now);
        const draft = { account, project, campaign, parts: [{ text: 'Cancelled' }], scheduledAt };
        await expect(actions[SOCIAL_ACTIONS.schedule].run({
            ...draft, ...(home ? { siteId: 'site-1', cloudCredential } : {}),
        }, { ...context, signal: abort.signal })).rejects.toBe(cancelled);
        const stagedId = home ? [...fixture.cloudPosts.keys()][0]! : fixture.collection.put.mock.calls[0]![0].id;
        const readStaged = async (id: string) => {
            if (!home) return fixture.store.get(id);
            const row = fixture.cloudPosts.get(id);
            return row ? { rowId: id, ...row } : null;
        };
        expect(await readStaged(stagedId)).toMatchObject({ value: {
            automationId: null, outcome: null, scheduledAt, campaign,
        } });
        expect(fixture.automations.size).toBe(0);

        fixture.trigger.mockImplementation(add);
        const controlTime = Date.parse('2026-03-07T15:00:00Z');
        const control = await actions[SOCIAL_ACTIONS.schedule].run({
            ...draft, parts: [{ text: 'Armed' }], scheduledAt: controlTime,
        }, context);
        const list = actions[SOCIAL_ACTIONS.scheduledList];
        const calendar = { fromDay: '2026-03-07', throughDay: '2026-03-07', timeZone: 'America/New_York' };
        const { items } = await list.run({ campaign }, context) as { items: HistoryRow[] };
        expect(items.map(row => row.id)).toEqual([control.scheduledPostId]);
        await expect(list.run({ calendar }, context)).resolves.toMatchObject({ items: [{ id: control.scheduledPostId }] });
        await expect(list.run({ summary: true, campaign }, context)).resolves.toEqual({ needYou: 0 });
        const queue = projectSocialQueue({ accounts: [], now, timeZone: calendar.timeZone, posts: items.map(row => ({
            ...row, accountId: row.account.accountId, service: row.account.service,
            machineName: '', automationEnabled: row.automation?.enabled ?? false,
        })) });
        expect(queue.map(row => row.id)).toEqual([control.scheduledPostId]);
        expect(countSocialNeedsYou(queue)).toBe(0);
        const published = projectSocialPublished({ posts: items, accounts: [] });
        expect(projectSocialCampaigns({ queue, published, now })).toMatchObject([{
            tag: campaign, first: controlTime, last: controlTime,
            scheduled: [{ id: control.scheduledPostId }], published: [],
        }]);
        await expect(actions[SOCIAL_ACTIONS.nextSlot].run({
            targets: [{ account }], timeZone: calendar.timeZone, preferredTimes: ['09:00'],
        }, context)).resolves.toEqual({ scheduledAt });

        const due = fixture.context(scheduledAt, true, 0, scheduledAt);
        const fire = home
            ? executeHostedScheduledPost({ scheduledPostId: stagedId, automationId: control.automationId, siteId: 'site-1',
                scheduledFor: scheduledAt, occurrenceKey: 'orphan', teamId: null }, {
                invokedAtMs: scheduledAt, signal: due.signal, store: { read: readStaged, put: fixture.store.put },
                prepareParts: async parts => parts.map(({ text }) => ({ text })),
                acquireProvider: selected => provider(due, selected),
            })
            : actions[SOCIAL_ACTIONS.scheduledPublish].run({ scheduledPostId: stagedId, account }, due);
        await expect(fire).rejects.toMatchObject({ code: 'scheduled_automation_required' });
        expect(fixture.calls).toHaveLength(0);
        expect(await readStaged(stagedId)).toMatchObject({ value: { outcome: null, automationId: null } });
    });

    it('cancels the row left by an indeterminate trigger creation and refuses its orphan fire', async () => {
        const fixture = harness();
        const add = fixture.trigger.getMockImplementation()!;
        const abort = new AbortController();
        fixture.trigger.mockImplementationOnce(async (...args) => {
            await add(...args);
            abort.abort();
            throw new PluginError({ code: 'outcome_unknown' });
        });
        await expect(social.actions[SOCIAL_ACTIONS.schedule].run({
            account, project, parts: [{ text: 'Ready to ship' }], scheduledAt: 2000,
        }, { ...fixture.context(1000), signal: abort.signal })).rejects.toMatchObject({ code: 'outcome_unknown' });
        await expect(social.actions['scheduled-list'].run({}, fixture.context(1001)))
            .resolves.toMatchObject({ items: [] });
        await expect(social.actions['scheduled-list'].run({ summary: true }, fixture.context(1001)))
            .resolves.toEqual({ needYou: 0 });
        const scheduledPostId = fixture.collection.put.mock.calls[0]![0].id;
        expect((await fixture.store.get(scheduledPostId))?.value.outcome).toBeNull();
        await expect(social.actions['scheduled-cancel'].run({ scheduledPostId }, fixture.context(1002)))
            .resolves.toMatchObject({ cancelled: true });
        expect(await fixture.store.get(scheduledPostId)).toBeNull();
        await expect(social.actions['post-scheduled-publish'].run({ scheduledPostId, account }, fixture.context(2000, true)))
            .rejects.toMatchObject({ code: 'scheduled_post_not_found' });
        expect(fixture.calls).toHaveLength(0);
    });

    it('posts now into the original row and disables its pending one-shot', async () => {
        const fixture = harness();
        const { scheduledPostId } = await schedulePost(fixture);
        const host = await fixture.actionHost();
        try {
            await host.invokeAction('post-publish', { account, scheduledPostId, parts: [{ text: 'Ready to ship' }] }, fixture.context(2001));
            await expect(social.actions['scheduled-list'].run({}, fixture.context(2002))).resolves.toMatchObject({
                items: [{ id: scheduledPostId, outcome: { status: 'published' } }],
            });
            expect(fixture.automations.get('automation-1')?.enabled).toBe(false);
            expect(fixture.calls).toHaveLength(1);
        } finally { await host.dispose(); }
    });

    it('publishes an interrupted Machine edit only once when Run now and its due run overlap', async () => {
        const fixture = harness();
        const { scheduledPostId, automationId } = await schedulePost(fixture);
        fixture.collection.put.mockImplementationOnce(fixture.store.put)
            .mockRejectedValueOnce(new PluginError({ code: 'outcome_unknown' }));
        const parts = [{ text: 'Approved edit' }];
        await expect(social.actions[SOCIAL_ACTIONS.scheduledUpdate].run({
            account, scheduledPostId, scheduledAt: 3000, parts,
        }, fixture.context(1500))).rejects.toMatchObject({ code: 'outcome_unknown' });
        await expect(social.actions[SOCIAL_ACTIONS.scheduledList].run({}, fixture.context(2500)))
            .resolves.toMatchObject({ items: [{ id: scheduledPostId, scheduledAt: 3000, parts }] });
        const revision = fixture.automations.get(automationId)?.triggers[0]?.revision;
        expect(revision).toBe(1);

        const starts = await Promise.allSettled([
            social.actions[SOCIAL_ACTIONS.publish].run({ account, scheduledPostId, parts }, fixture.context(3001)),
            social.actions['post-scheduled-publish'].run({ account, scheduledPostId }, fixture.context(3001, true, revision, 3000)),
        ]);
        expect(starts.filter(result => result.status === 'fulfilled')).toHaveLength(1);
        const sent = fixture.calls.filter(request => request.url.endsWith('/tweets'));
        expect(sent.map(request => JSON.parse(Buffer.from(request.body!).toString()).text)).toEqual(['Approved edit']);
        await expect(social.actions[SOCIAL_ACTIONS.scheduledList].run({}, fixture.context(3002)))
            .resolves.toMatchObject({ items: [{ id: scheduledPostId, outcome: { status: 'published' } }] });
    });

    it('publishes the admitted hashless legacy copy and the edited copy from their own revisions', async () => {
        const fixture = harness(() => ({ data: { id: String(fixture.calls.length) } }));
        const { scheduledPostId, automationId } = await schedulePost(fixture);
        const saved = (await fixture.store.get(scheduledPostId))!;
        const { contentHash, ...legacy } = saved.value;
        expect(contentHash).toBeDefined();
        await fixture.store.put(legacy, { expectedRevision: saved.revision });
        const admittedRun = fixture.context(2000, true);
        await social.actions[SOCIAL_ACTIONS.scheduledUpdate].run({ account, scheduledPostId,
            parts: [{ text: 'Edited after admission' }],
        }, fixture.context(1500));
        const activeRevision = (await fixture.store.get(scheduledPostId))!.value.activeDraftRevision;
        expect(activeRevision).toBe(fixture.automations.get(automationId)?.triggers[0]?.revision);
        expect(activeRevision).toBe(1);
        await social.actions['post-scheduled-publish'].run({ scheduledPostId, account }, admittedRun);
        await social.actions['post-scheduled-publish'].run({ scheduledPostId, account },
            fixture.context(2001, true, activeRevision));
        const sent = fixture.calls.filter(request => request.url.endsWith('/tweets'));
        expect(sent.map(request => JSON.parse(Buffer.from(request.body!).toString()).text))
            .toEqual(['Ready to ship', 'Edited after admission']);
    });

    it('keeps an older admitted draft independent when the newer draft publishes first', async () => {
        const fixture = harness(() => ({ data: { id: String(fixture.calls.length) } }));
        const { scheduledPostId } = await schedulePost(fixture);
        await social.actions[SOCIAL_ACTIONS.scheduledUpdate].run({ account, scheduledPostId,
            parts: [{ text: 'New approved copy' }],
        }, fixture.context(1500));

        await social.actions['post-scheduled-publish'].run({ scheduledPostId, account },
            fixture.context(2000, true, 1, 2000));
        await social.actions['post-scheduled-publish'].run({ scheduledPostId, account },
            fixture.context(2001, true, 0, 2000));

        const sent = fixture.calls.filter(request => request.url.endsWith('/tweets'));
        expect(sent.map(request => JSON.parse(Buffer.from(request.body!).toString()).text))
            .toEqual(['New approved copy', 'Ready to ship']);
        const row = (await fixture.store.get(scheduledPostId))!.value;
        expect(row.approvedDrafts?.map(draft => ({ revision: draft.triggerRevision,
            status: (draft.outcome as { status?: string } | undefined)?.status })))
            .toEqual([{ revision: 0, status: 'published' }, { revision: 1, status: 'published' }]);
    });

    it('posts only the remainder as replies to the original thread and merges the receipts', async () => {
        let next = 0;
        const fixture = harness(() => ({ data: { id: String(++next) } }));
        const draft = [{ text: 'First' }, { text: 'Second' }, { text: 'Third' }];
        const { scheduledPostId } = await schedulePost(fixture, draft);
        const row = (await fixture.store.get(scheduledPostId))!;
        await fixture.store.put({ ...row.value, outcome: { status: 'partial', posts: [{ id: 'original', url: 'https://x.com/alice/status/original' }],
            failedIndex: 1, cause: { code: 'rate_limited' } } }, { expectedRevision: row.revision });
        const host = await fixture.actionHost();
        try {
            await host.invokeAction('post-publish', { account, scheduledPostId, startIndex: 1, parts: draft.slice(1) }, fixture.context(2001));
            expect((await fixture.store.get(scheduledPostId))?.value.outcome).toMatchObject({
                status: 'published', posts: [{ id: 'original' }, { id: '1' }, { id: '2' }],
            });
            expect(fixture.calls.map(request => JSON.parse(Buffer.from(request.body!).toString()))).toEqual([
                { text: 'Second', reply: { in_reply_to_tweet_id: 'original' } },
                { text: 'Third', reply: { in_reply_to_tweet_id: '1' } },
            ]);
        } finally { await host.dispose(); }
    });

    it('refuses changed scheduled media before provider mutations and records the typed failure', async () => {
        const fixture = harness();
        const parts = [{ text: 'Photo', media: [{ ...photo, altText: 'A photo' }] }];
        const { scheduledPostId } = await social.actions['post-schedule'].run({ account, project, parts, scheduledAt: 2000 }, fixture.context(1000));
        fixture.mutateFile();
        await expect(social.actions['post-scheduled-publish'].run({ scheduledPostId, account }, fixture.context(2000, true)))
            .rejects.toMatchObject({ code: 'media_changed' });
        expect((await fixture.store.get(scheduledPostId))?.value).toMatchObject({
            contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
            parts: [{ media: [{ sha256: '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81' }] }],
            outcome: { status: 'failed', code: 'media_changed', mediaPath: 'media/photo.png' },
        });
        expect(fixture.calls).toHaveLength(0);
    });

    it.each(['publish', 'reply', 'schedule'] as const)('binds %s media to an approval digest before side effects', async operation => {
        const fixture = harness();
        const host = await fixture.actionHost();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
        const input = (part: { text: string; media: { path: string; sha256?: string }[] }) => ({
            account, ...(operation === 'reply' ? { part, postId: 'original' } : { parts: [part] }),
            ...(operation === 'schedule' ? { project, scheduledAt: 2000 } : {}),
        });
        const invoke = (media: { path: string; sha256?: string }) =>
            host.invokeAction(`post-${operation}`, input({ text: 'Photo', media: [media] }), fixture.context(1000));
        try {
            await expect(invoke({ path: photo.path })).rejects.toMatchObject({
                code: 'media_digest_required', details: { path: photo.path },
            });
            fixture.mutateFile();
            await expect(invoke(photo)).rejects.toMatchObject({ code: 'media_changed', details: { path: photo.path } });
            expect(fixture.calls).toEqual([]);
            expect(fixture.trigger).not.toHaveBeenCalled();
            fixture.restorePhoto();
            await expect(invoke(photo)).resolves.toMatchObject(operation === 'schedule' ? { scheduledPostId: expect.any(String) }
                : operation === 'reply' ? { id: '1' } : { status: 'published' });
        } finally { clock.mockRestore(); await host.dispose(); }
    });

    it('refuses immediate publishing when content does not match the approval digest', async () => {
        const fixture = harness();
        const host = await fixture.actionHost();
        try {
            const parts = [{ text: 'Photo', media: [{ path: 'media/photo.png', altText: 'A photo' }] }];
            const contentHash = '527c29d170a248bc90931fd40f75768f941b1f4c7be3fa46e7ec552fcdfc980f';
            fixture.mutateFile();
            await expect(host.invokeAction('post-publish', { account, parts, contentHash }, fixture.context(1001)))
                .rejects.toMatchObject({ code: 'content_hash_mismatch' });
            expect(fixture.calls).toHaveLength(0);
        } finally { await host.dispose(); }
    });

    it('retries only unsent parts of an approved thread with media in its published prefix', async () => {
        let sends = 0;
        const fixture = harness(request => {
            if (request.url.endsWith('/tweets') && ++sends === 2) throw new PluginError({ code: 'provider_rejected' });
            return { data: { id: String(sends) } };
        });
        const parts = [{ text: 'Photo', media: [{ path: 'media/photo.png' }] }, { text: 'Follow-up' }];
        const { contentHash } = await social.actions['post-content-hash'].run({ parts }, fixture.context(1000));
        await expect(social.actions['post-publish'].run({ account, parts, contentHash }, fixture.context(1001)))
            .resolves.toMatchObject({ status: 'partial' });
        const { items } = await social.actions['scheduled-list'].run({}, fixture.context(1002)) as { items: { id: string }[] };
        await expect(social.actions['post-publish'].run({ account, scheduledPostId: items[0]!.id,
            parts: parts.slice(1), contentHash, startIndex: 1 }, fixture.context(1003))).resolves.toMatchObject({ status: 'published' });
        expect(fixture.calls.filter(request => request.url.endsWith('/tweets')).map(request => JSON.parse(Buffer.from(request.body!).toString())))
            .toMatchObject([{ text: 'Photo' }, { text: 'Follow-up' }, { text: 'Follow-up' }]);
    });

    it('refuses a reply when its attachment changes after its content digest is prepared', async () => {
        const fixture = harness();
        const host = await fixture.actionHost();
        try {
            const part = { text: 'A photo', media: [{ path: 'media/photo.png' }] };
            const { contentHash } = await social.actions['post-content-hash'].run({ parts: [part] }, fixture.context(1000));
            fixture.mutateFile();
            await expect(host.invokeAction('post-reply', { account, postId: 'original', part, contentHash }, fixture.context(1001)))
                .rejects.toMatchObject({ code: 'content_hash_mismatch' });
            expect(fixture.calls).toHaveLength(0);
        } finally { await host.dispose(); }
    });

    it('refuses changed workspace media before creating an Artifact when the caller has no workspace root', async () => {
        const fixture = harness();
        const context = fixture.context(1000);
        const stat = vi.spyOn(context.services.fs, 'stat').mockRejectedValue(new PluginError({ code: 'plugin_fs_root_unavailable' }));
        const artifactId = 'project-photo';
        const revision = { headerVersion: 1, bodyVersion: 1 };
        let source = Uint8Array.of(3, 2, 1);
        let sourceDigest = 'b11546c0ad0e7659284b3e575dcaf1bca271a87afe8a5a6fbdf9e398a8af1edf';
        const creations: string[] = [];
        const execute = fixture.trigger.getMockImplementation()!;
        fixture.trigger.mockImplementation(async (id, raw, options) => {
            if (id === 'artifact.publish_from_file') {
                const input = getActionSpec(id).inputSchema.parse(raw);
                expect(input).toMatchObject({ path: photo.path, mime: 'image/png',
                    workspace: { machineId: project.machineId, rootPath: project.directory } });
                if (input.expectedSha256 !== undefined && input.expectedSha256 !== sourceDigest) {
                    throw new PluginError({ code: 'artifact_source_digest_mismatch' });
                }
                creations.push(sourceDigest);
                return { artifactId, revision };
            }
            if (id === 'artifact.get') {
                expect(raw).toEqual({ artifactId, revision });
                options?.artifactBinaryTransfer?.opened?.(artifactId, source);
                return { artifact: { revision, body: { sha256: sourceDigest } } };
            }
            return execute(id, raw, options);
        });
        const schedule = () => social.actions['post-schedule'].run({ account, project,
            parts: [{ text: 'Photo', media: [photo] }], scheduledAt: 2000,
        }, context);
        try {
            await expect(schedule()).rejects.toMatchObject({ code: 'media_changed', details: { path: photo.path } });
            expect(creations).toEqual([]);
            expect(fixture.automations.size).toBe(0);
            source = Uint8Array.of(1, 2, 3);
            sourceDigest = photo.sha256;
            const { scheduledPostId } = await schedule();
            expect(creations).toEqual([photo.sha256]);
            expect((await fixture.store.get(scheduledPostId))?.value.parts).toMatchObject([
                { media: [{ artifactId, artifactRevision: revision, sha256: photo.sha256 }] },
            ]);
        } finally { stat.mockRestore(); }
    });

    it('sends the snapshotted Artifact bytes when the workspace file is gone', async () => {
        const fixture = harness();
        const original = Uint8Array.of(1, 2, 3);
        const artifactId = 'photo-artifact';
        const revision = { bodyVersion: 1, headerVersion: 1 };
        const artifact = { artifactId, body: { sha256: '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81' } };
        const execute = fixture.trigger.getMockImplementation()!;
        fixture.trigger.mockImplementation(async (id, raw, options) => {
            if (id === 'artifact.create') {
            getActionSpec(id).inputSchema.parse(raw);
            return { artifactId: 'learning-artifact' };
        }
        if (id === 'artifact.publish_from_file') {
                expect(raw).toMatchObject({ path: 'media/photo.png', mime: 'image/png', expectedSha256: artifact.body.sha256,
                    workspace: { machineId: project.machineId, rootPath: project.directory } });
                return { artifactId, revision };
            }
            if (id === 'artifact.get') {
                expect(raw).toEqual({ artifactId, revision });
                options?.artifactBinaryTransfer?.opened?.(artifactId, original);
                return { artifact };
            }
            return execute(id, raw, options);
        });
        const parts = [{ text: 'Photo', media: [photo] }];
        const { scheduledPostId } = await social.actions['post-schedule'].run({ account, project, parts, scheduledAt: 2000 }, fixture.context(1000));
        expect((await fixture.store.get(scheduledPostId))?.value.parts).toMatchObject([{ media: [{ artifactId, sha256: artifact.body.sha256 }] }]);
        expect(fixture.trigger.mock.calls.filter(([id]) => id === 'artifact.publish_from_file')).toHaveLength(1);
        expect(fixture.trigger.mock.calls.filter(([id]) => id === 'artifact.get')).toHaveLength(0);
        fixture.removeFile();
        await expect(social.actions['post-scheduled-publish'].run({ scheduledPostId, account }, fixture.context(2000, true)))
            .resolves.toMatchObject({ status: 'published' });
        const upload = fixture.calls.find(request => request.url.endsWith('/media/upload'));
        expect(JSON.parse(Buffer.from(upload!.body!).toString())).toMatchObject({ media: 'AQID' });
    });

    it('schedules the exact account through the workflow, refuses early fire, then publishes once', async () => {
        const fixture = harness();
        const { 'post-schedule': schedule, 'post-scheduled-publish': fire } = social.actions;
        const output = await schedule.run({ account, project, parts: [{ text: 'Ready to ship' }], scheduledAt: 2000 }, fixture.context(1000));
        expect(output).toHaveProperty('scheduledPostId');
        if (!('scheduledPostId' in output)) throw new Error('Missing scheduled post ID');
        const scheduledPostId = output.scheduledPostId;
        expect(fixture.trigger).toHaveBeenCalledWith('workflow.trigger.add', expect.objectContaining({
            target: { kind: 'inline', definition: social.manifest.contributes.workflows[0]?.definition },
            inputs: { scheduledPostId, account },
            trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: 2000 } },
        }), expect.anything());
        expect(fixture.calls).toHaveLength(0);
        const input = { scheduledPostId, account };
        await expect(fire.run(input, fixture.context(2000))).rejects.toMatchObject({ code: 'scheduled_automation_required' });
        const due = fixture.context(2000, true);
        const caller = { kind: 'automationRun', automationId: 'other-automation', runId: 'run-1',
            cause: scheduledCause } as const;
        await expect(fire.run(input, { ...due, caller })).rejects.toMatchObject({ code: 'scheduled_automation_required' });
        await expect(fire.run(input, { ...due, caller: { ...caller, automationId: 'automation-1',
            cause: { kind: 'manual', invokedAt: 2000 } } })).rejects.toMatchObject({ code: 'scheduled_automation_required' });
        await expect(fire.run(input, fixture.context(1999, true))).rejects.toMatchObject({ code: 'not_due' });
        await expect(fire.run(input, fixture.context(2000, true))).resolves.toMatchObject({ status: 'published' });
        await expect(fire.run(input, fixture.context(2001, true))).rejects.toMatchObject({ code: 'already_settled' });
        expect(fixture.calls.filter(request => request.url.endsWith('/tweets'))).toHaveLength(1);
        expect((await fixture.collection.get(scheduledPostId))?.value.outcome).toMatchObject({ status: 'published' });
    });

    it('sends only once when two due fires read the same scheduled row revision', async () => {
        const fixture = harness();
        const { 'post-schedule': schedule, 'post-scheduled-publish': fire } = social.actions;
        const output = await schedule.run({ account, project, parts: [{ text: 'Ready to ship' }], scheduledAt: 2000 }, fixture.context(1000));
        const { scheduledPostId } = output;
        fixture.materialize.mockClear();
        const results = await Promise.allSettled([
            fire.run({ scheduledPostId, account }, fixture.context(2000, true)),
            fire.run({ scheduledPostId, account }, fixture.context(2000, true)),
        ]);
        expect(fixture.calls.filter(request => request.url.endsWith('/tweets'))).toHaveLength(1);
        expect(fixture.materialize).toHaveBeenCalledTimes(1);
        expect(results).toEqual(expect.arrayContaining([
            expect.objectContaining({ status: 'fulfilled', value: expect.objectContaining({ status: 'published' }) }),
            expect.objectContaining({ status: 'rejected', reason: expect.objectContaining({ code: 'already_settled' }) }),
        ]));
        expect((await fixture.collection.get(scheduledPostId))?.value.outcome).toMatchObject({ status: 'published' });
    });

    it('records a typed provider refusal in scheduled history and does not retry it', async () => {
        const fixture = harness();
        const { 'post-schedule': schedule, 'post-scheduled-publish': fire, 'scheduled-list': list } = social.actions;
        const { scheduledPostId } = await schedule.run({ account, project, parts: [{ text: 'Ready' }], scheduledAt: 2000 }, fixture.context(1000));
        fixture.materialize.mockRejectedValueOnce(new PluginError({ code: 'reconnect_required' }));
        await expect(fire.run({ scheduledPostId, account }, fixture.context(2000, true))).rejects.toMatchObject({ code: 'reconnect_required' });
        await expect(list.run({}, fixture.context(2001))).resolves.toMatchObject({
            items: [{ id: scheduledPostId, outcome: { status: 'failed', code: 'reconnect_required' } }],
        });
        await expect(fire.run({ scheduledPostId, account }, fixture.context(2001, true))).rejects.toMatchObject({ code: 'already_settled' });
        expect(fixture.calls).toHaveLength(0);
    });

    it('keeps the original provider refusal and the claim when writing failure history fails', async () => {
        const fixture = harness();
        const { 'post-schedule': schedule, 'post-scheduled-publish': fire } = social.actions;
        const { scheduledPostId } = await schedule.run({ account, project, parts: [{ text: 'Ready' }], scheduledAt: 2000 }, fixture.context(1000));
        fixture.materialize.mockImplementationOnce(async () => {
            fixture.collection.put.mockRejectedValueOnce(new PluginError({ code: 'collection_unavailable' }));
            throw new PluginError({ code: 'rate_limited', details: { resetAt: 3000 } });
        });
        await expect(fire.run({ scheduledPostId, account }, fixture.context(2000, true))).rejects.toMatchObject({
            code: 'rate_limited', details: { resetAt: 3000 },
            diagnostics: [{ code: 'social_history_write_failed', details: { code: 'collection_unavailable' } }],
        });
        expect((await fixture.collection.get(scheduledPostId))?.value.outcome).toEqual({ status: 'outcome_unknown', code: 'publish_in_progress' });
        await expect(fire.run({ scheduledPostId, account }, fixture.context(3000, true))).rejects.toMatchObject({ code: 'already_settled' });
        expect(fixture.calls).toHaveLength(0);
    });

    it('reads and reversibly disables an Automation through its owner', async () => {
        const fixture = harness();
        const { 'post-schedule': schedule, 'scheduled-list': list, 'scheduled-cancel': cancel } = social.actions;
        const output = await schedule.run({ account, project, parts: [{ text: 'Ready to ship' }], scheduledAt: 2000 }, fixture.context(1000));
        if (!('scheduledPostId' in output)) throw new Error('Missing scheduled post ID');
        const { scheduledPostId } = output;
        await expect(list.run({}, fixture.context(1001))).resolves.toMatchObject({
            items: [{ id: scheduledPostId, automation: { automationId: 'automation-1', enabled: true } }],
        });
        await expect(cancel.run({ scheduledPostId }, fixture.context(1001))).resolves.toEqual({ scheduledPostId, cancelled: true });
        await expect(list.run({}, fixture.context(1002))).resolves.toMatchObject({
            items: [{ id: scheduledPostId, automation: { automationId: 'automation-1', enabled: false } }],
        });
        expect((await fixture.collection.get(scheduledPostId))?.value).toMatchObject({ outcome: { status: 'cancelled' } });
        expect(fixture.calls).toHaveLength(0);
    });

    it('keeps independently scheduled posts and their frozen inputs separate', async () => {
        const fixture = harness();
        const schedule = social.actions['post-schedule'];
        const first = await schedule.run({ account, project, parts: [{ text: 'First' }], scheduledAt: 2000 }, fixture.context(1000));
        const second = await schedule.run({ account, project, parts: [{ text: 'Second' }], scheduledAt: 3000 }, fixture.context(1000));
        if (!('scheduledPostId' in first) || !('scheduledPostId' in second)) throw new Error('Missing scheduled post ID');
        expect(first.automationId).not.toBe(second.automationId);
        expect(fixture.automations.get(first.automationId)?.inputs).toEqual({ scheduledPostId: first.scheduledPostId, account });
        expect(fixture.automations.get(second.automationId)?.inputs).toEqual({ scheduledPostId: second.scheduledPostId, account });
        fixture.trigger.mockClear();
        await expect(social.actions['scheduled-list'].run({}, fixture.context(1001))).resolves.toMatchObject({
            items: [
                { id: second.scheduledPostId, automation: { automationId: second.automationId } },
                { id: first.scheduledPostId, automation: { automationId: first.automationId } },
            ],
        });
        expect(fixture.trigger.mock.calls.map(([id, input]) => [id, input])).toEqual([['workflow.trigger.list', {
            scope: 'account_inline', automationIds: [second.automationId, first.automationId],
        }]]);
    });

    it('surfaces disappeared scheduled files before provider mutations', async () => {
        const fixture = harness();
        const { 'post-schedule': schedule, 'post-scheduled-publish': fire } = social.actions;
        const output = await schedule.run({
            account, project, parts: [{ text: 'Video', media: [{ ...photo, path: 'media/video.mp4' }] }], scheduledAt: 2000,
        }, fixture.context(1000));
        if (!('scheduledPostId' in output)) throw new Error('Missing scheduled post ID');
        const { scheduledPostId } = output;
        fixture.removeFile();
        await expect(fire.run({ scheduledPostId, account }, fixture.context(2000, true))).rejects.toMatchObject({ code: 'media_file_missing' });
        await expect(social.actions['scheduled-list'].run({}, fixture.context(2001))).resolves.toMatchObject({
            items: [{ id: scheduledPostId, outcome: { status: 'failed', code: 'media_file_missing', mediaPath: 'media/video.mp4' } }],
        });
        await expect(fire.run({ scheduledPostId, account }, fixture.context(2001, true))).rejects.toMatchObject({ code: 'already_settled' });
        expect(fixture.calls).toHaveLength(0);
    });

    it('keeps a missing file in attention when its replacement has only been staged', async () => {
        const fixture = harness();
        const { 'post-schedule': schedule, 'post-scheduled-publish': fire } = social.actions;
        const created = await schedule.run({
            account, project, parts: [{ text: 'Video', media: [{ ...photo, path: 'media/video.mp4' }] }], scheduledAt: 2000,
        }, fixture.context(1000));
        if (!('scheduledPostId' in created)) throw new Error('Missing scheduled post ID');
        const { scheduledPostId } = created;
        fixture.removeFile();
        await expect(fire.run({ scheduledPostId, account }, fixture.context(2000, true)))
            .rejects.toMatchObject({ code: 'media_file_missing' });
        const controller = new AbortController();
        const trigger = fixture.trigger.getMockImplementation()!;
        fixture.trigger.mockImplementation(async (id, input, options) => {
            if (id !== 'workflow.trigger.update') return trigger(id, input, options);
            controller.abort();
            throw controller.signal.reason;
        });
        await expect(social.actions[SOCIAL_ACTIONS.scheduledUpdate].run({
            scheduledPostId, account, scheduledAt: 4000, parts: [{ text: 'Without the file' }],
        }, { ...fixture.context(2100), signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
        await expect(social.actions[SOCIAL_ACTIONS.scheduledList].run({}, fixture.context(2200))).resolves.toMatchObject({
            items: [{ id: scheduledPostId, outcome: { status: 'failed', code: 'media_file_missing' } }],
        });
        await expect(social.actions[SOCIAL_ACTIONS.scheduledList].run({ summary: true }, fixture.context(2200)))
            .resolves.toEqual({ needYou: 1 });
        expect(fixture.calls).toHaveLength(0);
    });

    it('deletes the unpublished draft when the trigger owner refuses creation', async () => {
        const fixture = harness();
        const refusal = new PluginError({ code: 'permission_revoked' });
        fixture.trigger.mockRejectedValueOnce(refusal);
        await expect(social.actions['post-schedule'].run({
            account, project, parts: [{ text: 'Not scheduled' }], scheduledAt: 2000,
        }, fixture.context(1000))).rejects.toBe(refusal);
        await expect(social.actions['scheduled-list'].run({}, fixture.context(1001))).resolves.toMatchObject({ items: [] });
    });

    it('keeps the staged row out of Posts when the trigger call returns a pending approval', async () => {
        const fixture = harness();
        fixture.trigger.mockResolvedValueOnce({
            kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'workflow.trigger.add',
        });
        await expect(social.actions['post-schedule'].run({
            account, project, parts: [{ text: 'Needs approval' }], scheduledAt: 2000,
        }, fixture.context(1000))).rejects.toMatchObject({ code: 'approval_required' });
        const stagedId = fixture.collection.put.mock.calls[0]![0].id;
        expect((await fixture.store.get(stagedId))?.value).toMatchObject({ automationId: null, outcome: null });
        await expect(social.actions['scheduled-list'].run({}, fixture.context(1001))).resolves.toMatchObject({ items: [] });
        await expect(social.actions['scheduled-list'].run({ summary: true }, fixture.context(1001)))
            .resolves.toEqual({ needYou: 0 });
    });

    it('disables the created Automation when linking it to the draft fails', async () => {
        const fixture = harness();
        const failure = new PluginError({ code: 'collection_unavailable' });
        fixture.collection.put.mockImplementationOnce(fixture.store.put).mockRejectedValueOnce(failure);
        await expect(social.actions['post-schedule'].run({
            account, project, parts: [{ text: 'Cannot link' }], scheduledAt: 2000,
        }, fixture.context(1000))).rejects.toBe(failure);
        expect(fixture.automations.get('automation-1')).toMatchObject({ enabled: false });
    });

    it('preserves the link error when disabling the orphan Automation requires approval', async () => {
        const fixture = harness();
        fixture.collection.put.mockImplementationOnce(fixture.store.put)
            .mockRejectedValueOnce(new PluginError({ code: 'collection_unavailable' }));
        const createTrigger = fixture.trigger.getMockImplementation()!;
        fixture.trigger.mockImplementationOnce(createTrigger).mockResolvedValueOnce({
            kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'workflow.trigger.update',
        });
        await expect(social.actions['post-schedule'].run({
            account, project, parts: [{ text: 'Cannot link' }], scheduledAt: 2000,
        }, fixture.context(1000))).rejects.toMatchObject({
            code: 'collection_unavailable',
            diagnostics: [{ code: 'social_automation_cleanup_failed', details: { code: 'approval_required' } }],
        });
    });

    it('lists immediate and scheduled receipts through the same Action', async () => {
        let id = 0;
        const fixture = harness(() => ({ data: { id: String(++id) } }));
        const host = await fixture.actionHost();
        try {
            await host.invokeAction('post-publish', { account, parts: [{ text: 'Immediate' }] }, fixture.context(1000));
            const scheduled = await social.actions['post-schedule'].run({
                account, project, parts: [{ text: 'Scheduled' }], scheduledAt: 2000,
            }, fixture.context(1000));
            if (!('scheduledPostId' in scheduled)) throw new Error('Missing scheduled post ID');
            await social.actions['post-scheduled-publish'].run({ scheduledPostId: scheduled.scheduledPostId, account }, fixture.context(2010, true));
            await expect(social.actions['scheduled-list'].run({}, fixture.context(2011))).resolves.toMatchObject({
                items: [
                    { account, id: scheduled.scheduledPostId, parts: [{ text: 'Scheduled' }],
                        outcome: { status: 'published', publishedAt: 2010, posts: [{ id: '2' }] } },
                    { account, automation: null, parts: [{ text: 'Immediate' }],
                        outcome: { status: 'published', publishedAt: expect.any(Number), posts: [{ id: '1' }] } },
                ],
            });
        } finally { await host.dispose(); }
    });

    it('settles both accounts from one compose Action when the second provider request is refused', async () => {
        const secondAccount = { ...account, accountId: 'bob' };
        const requestPost = (request: HttpRequest): { text: string } => JSON.parse(Buffer.from(request.body!).toString());
        const fixture = harness(
            request => requestPost(request).text === 'First account' ? { data: { id: 'published-1' } } : { title: 'Bad Request' },
            request => requestPost(request).text === 'First account' ? 201 : 400,
        );
        const host = await fixture.actionHost();
        try {
            await expect(host.invokeAction(SOCIAL_ACTIONS.publish, { targets: [
                { account, parts: [{ text: 'First account' }] },
                { account: secondAccount, parts: [{ text: 'Second account' }] },
            ] }, fixture.context(1000))).resolves.toMatchObject({ targets: [
                { account, outcome: { status: 'published', posts: [{ id: 'published-1' }] } },
                { account: secondAccount, outcome: { status: 'failed', cause: { code: 'provider_rejected' } } },
            ] });
            await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledList, {}, fixture.context(1001))).resolves.toMatchObject({
                items: [{ account, outcome: { status: 'published', posts: [{ id: 'published-1' }] } }],
            });
        } finally { await host.dispose(); }
        expect(fixture.calls.map(requestPost).sort((a, b) => a.text.localeCompare(b.text))).toEqual([
            { text: 'First account' }, { text: 'Second account' },
        ]);
    });

    it('sends and retains the distinct approved target keys without replacing user campaign values', async () => {
        const secondAccount = { ...account, accountId: 'bob' };
        let sends = 0;
        const fixture = harness(() => ({ data: { id: String(++sends) } }));
        const host = await fixture.actionHost();
        const context = fixture.context(1000);
        const site = { id: 'launch-site', baseUrl: 'https://example.com/launch', serverId: 'server',
            environmentId: 'site-production', conversionGoalEvent: 'signup' };
        const execute = fixture.trigger.getMockImplementation()!;
        fixture.trigger.mockImplementation((id, input, options) => {
            if (typeof id !== 'string' && id.pluginId === 'happier.seo' && id.localId === 'sites/list') {
                return Promise.resolve({ items: [site] });
            }
            return execute(id, input, options);
        });
        try {
            const parts = [{ text: 'https://example.com/launch?utm_campaign=launch&keep=1#guide' }];
            const keys = ['launch.first.post', 'launch.second.post'] as const;
            const authorized = { campaign: 'launch', siteId: site.id,
                targets: [{ account, parts, publicToken: keys[0] }, { account: secondAccount, parts, publicToken: keys[1] }] };
            await expect(host.invokeAction(SOCIAL_ACTIONS.preview, { ...authorized, siteId: 'unavailable-site' }, context))
                .rejects.toMatchObject({ code: 'site_unavailable' });
            type Preview = { attributionSiteId: string; targets: typeof authorized.targets };
            const supplied = await host.invokeAction(SOCIAL_ACTIONS.preview, authorized, context) as Preview;
            expect(supplied.attributionSiteId).toBe(site.id);
            expect(supplied.targets.map(target => target.publicToken)).toEqual(keys);
            const newDraft = { ...authorized, targets: [{ account, parts }, { account: secondAccount, parts }] };
            const preview = await host.invokeAction(SOCIAL_ACTIONS.preview, newDraft, context) as Preview;
            const issued = preview.targets.map(target => target.publicToken);
            expect(issued.every(key => typeof key === 'string' && key.length > 0)).toBe(true);
            expect(new Set(issued).size).toBe(2);
            const again = await host.invokeAction(SOCIAL_ACTIONS.preview, { ...newDraft,
                targets: newDraft.targets.map((target, index) => ({ ...target, publicToken: issued[index] })),
            }, context);
            expect(again).toEqual(preview);
            expect(fixture.calls).toHaveLength(0);
            expect(fixture.collection.put).not.toHaveBeenCalled();
            expect(preview.targets.map(target => new URL(target.parts[0]!.text).searchParams.get('happier_post'))).toEqual(issued);
            await expect(host.invokeAction(SOCIAL_ACTIONS.publish, preview, context))
                .resolves.toMatchObject({ targets: [{ outcome: { status: 'published' } }, { outcome: { status: 'published' } }] });
            expect(fixture.calls).toHaveLength(2);
            const sentLinks = fixture.calls.map(request => new URL(JSON.parse(Buffer.from(request.body!).toString()).text));
            expect(sentLinks.map(url => url.searchParams.get('happier_post'))).toEqual(issued);
            expect(sentLinks.map(url => [url.searchParams.get('utm_campaign'), url.searchParams.get('keep'), url.hash]))
                .toEqual([['launch', '1', '#guide'], ['launch', '1', '#guide']]);
            await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledList, { campaign: 'launch' }, context))
                .resolves.toMatchObject({ items: expect.arrayContaining([0, 1].map(index => ({
                    account: authorized.targets[index]!.account,
                    publicToken: issued[index], attributionSiteId: site.id,
                })).map(item => expect.objectContaining(item))) });
        } finally { await host.dispose(); }
    });

    it('returns the provider receipt if saving immediate history fails', async () => {
        const fixture = harness();
        fixture.collection.put.mockRejectedValueOnce(new PluginError({ code: 'collection_unavailable' }));
        await expect(social.actions['post-publish'].run({ account, parts: [{ text: 'Sent' }] }, fixture.context(1000)))
            .resolves.toMatchObject({ status: 'published', posts: [{ id: '1' }], historyError: { code: 'collection_unavailable' } });
        expect(fixture.calls).toHaveLength(1);
    });

    it('propagates the credential host refusal for an agent acting for another person', async () => {
        const fixture = harness();
        fixture.changePerson();
        const host = await fixture.actionHost();
        try {
            await expect(host.invokeAction('post-publish', { account, parts: [{ text: 'No' }] }, fixture.context(1000)))
                .rejects.toMatchObject({ code: 'connected_account_not_authorized' });
        } finally { await host.dispose(); }
        expect(fixture.calls).toHaveLength(0);
        expect(fixture.materialize).not.toHaveBeenCalled();
    });

    it('acquires the selected credential once and sends the whole thread in order', async () => {
        const fixture = harness();
        const host = await fixture.actionHost();
        try {
            await expect(host.invokeAction('post-publish', {
                account, parts: [{ text: 'First' }, { text: 'Second' }],
            }, fixture.context(1000))).resolves.toMatchObject({ status: 'published' });
        } finally { await host.dispose(); }
        // The Account reads routing metadata and the Computer opens its chosen credential once.
        expect(fixture.getBinding).toHaveBeenCalledTimes(2);
        expect(fixture.materialize).toHaveBeenCalledTimes(1);
        expect(fixture.materialize).toHaveBeenCalledWith('social',
            { kind: 'environment', keys: ['HAPPIER_SOCIAL_GRANT'] }, expect.objectContaining({ expectedAccount: account }));
        expect(fixture.calls.map(request => JSON.parse(Buffer.from(request.body!).toString()))).toEqual([
            { text: 'First' }, { text: 'Second', reply: { in_reply_to_tweet_id: '1' } },
        ]);
    });

    it('passes a reply cursor through the registered read and publishes the selected reply once', async () => {
        const fixture = harness(request => request.method === 'POST'
            ? { data: { id: '3' } }
            : { data: [{ id: '2', author_id: 'reader', text: 'Does this support video?' }], meta: { next_token: 'more' } });
        const host = await fixture.actionHost();
        try {
            await expect(host.invokeAction('post-replies-list', { account, postId: '1', cursor: 'page-1' }, fixture.context(1000)))
                .resolves.toMatchObject({ items: [{ id: '2', author: 'reader', text: 'Does this support video?' }], nextCursor: 'more' });
            await expect(host.invokeAction('post-reply', { account, postId: '2', part: { text: 'Yes, MP4.' } }, fixture.context(1000)))
                .resolves.toMatchObject({ id: '3' });
        } finally { await host.dispose(); }
        const [read, reply] = fixture.calls;
        expect(fixture.calls).toHaveLength(2);
        expect(new URL(read!.url).searchParams.get('next_token')).toBe('page-1');
        expect(JSON.parse(Buffer.from(reply!.body!).toString())).toEqual({
            text: 'Yes, MP4.', reply: { in_reply_to_tweet_id: '2' },
        });
    });
});

describe('Social v2 Actions', () => {
    it('schedules and fires a qualified external provider through real contribution admission', async () => {
        const operations = socialProviderProtocol.operations;
        const service = { pluginId: 'test.publisher', localId: 'news' };
        const target = { service, accountId: 'contributed' };
        const container = { id: 'staged-post', createdAt: 2000 };
        const send = vi.fn(async (_input: unknown) => ({ status: 'outcome_unknown' as const, container }));
        const inspect = vi.fn(async (_input: unknown) => ({ status: 'ready' as const }));
        const finalize = vi.fn(async (_input: unknown) => ({ status: 'completed' as const, post: { id: 'public', url: 'https://publisher.example/public' } }));
        const contributor = definePlugin({
            id: 'test.publisher', version: '1.0.0',
            contributesTo: { 'happier.social': { providers: {
                news: socialProviderProtocol.contribute({
                    descriptor: { id: 'news', displayName: 'News', cloudEligible: false, supportsThreads: false,
                        supportsReplies: false, supportsVideo: false, supportsMetrics: false, maxLength: 100, lengthUnit: 'chars' },
                    operations: {
                        accountInfo: operations.accountInfo.bind('account-info'), createPublication: operations.createPublication.bind('send'),
                        inspectPublication: operations.inspectPublication.bind('inspect'), finalizePublication: operations.finalizePublication.bind('finalize'),
                    },
                }),
            } } },
            actions: {
                'account-info': {
                    title: 'Read account', surfaces: ['plugin'], dangerLevel: 'safe',
                    inputSchema: operations.accountInfo.declaration.input.kind === 'protocolDefined' ? operations.accountInfo.declaration.input.schema : undefined,
                    resultSchema: operations.accountInfo.declaration.resultSchema,
                    async run({ account: selected }) {
                        if (selected.accountId !== target.accountId) throw new PluginError({ code: 'connected_account_not_authorized' });
                        return { id: selected.accountId, handle: 'person', displayName: 'Person', profileUrl: 'https://publisher.example/person',
                            constraints: { maxLength: 100, lengthUnit: 'chars' as const, threadSupported: false, replyReadSupported: false,
                                maxImages: 0, maxImageSizeBytes: null, maxVideoSizeBytes: 0 } };
                    },
                },
                send: {
                    title: 'Send post', surfaces: ['plugin'], dangerLevel: 'externalSideEffect',
                    confirmation: { title: 'Send post?' },
                    inputSchema: operations.createPublication.declaration.input.kind === 'protocolDefined' ? operations.createPublication.declaration.input.schema : undefined,
                    resultSchema: operations.createPublication.declaration.resultSchema, run: send,
                },
                inspect: {
                    title: 'Inspect post', surfaces: ['plugin'], dangerLevel: 'safe',
                    inputSchema: operations.inspectPublication.declaration.input.kind === 'protocolDefined' ? operations.inspectPublication.declaration.input.schema : undefined,
                    resultSchema: operations.inspectPublication.declaration.resultSchema, run: inspect,
                },
                finalize: {
                    title: 'Finalize post', surfaces: ['plugin'], dangerLevel: 'externalSideEffect',
                    confirmation: { title: 'Finalize post?' },
                    inputSchema: operations.finalizePublication.declaration.input.kind === 'protocolDefined' ? operations.finalizePublication.declaration.input.schema : undefined,
                    resultSchema: operations.finalizePublication.declaration.resultSchema, run: finalize,
                },
            },
        });
        const extension = await createPluginTestkit({ manifest: contributor.manifest, module: contributor });
        const fixture = harness();
        const host = await fixture.actionHost([extension]);
        // The SDK test host issues real opaque operation handles but its structural
        // fixture omits descriptors. Supply the catalog's public descriptor projection.
        const descriptor = contributor.manifest.contributes.targetedPluginContributions![0]!.descriptor;
        const targetedContributions: TargetedContributionsService = {
            observeForSelf<T>(point: Parameters<TargetedContributionsService['observeForSelf']>[0]) {
                return {
                    async readCurrent() {
                        const snapshot = host.readTargetedContributionFixture(point);
                        return { ...snapshot, contributions: snapshot.contributions.map(entry =>
                            ({ ...entry, descriptor }) as T) };
                    },
                    dispose() {},
                };
            },
        };
        const options = { ...fixture.context(1000), surface: 'plugin' as const, services: { targetedContributions } };
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
        try {
            await expect(host.invokeAction(SOCIAL_ACTIONS.providersList, {}, options)).resolves.toMatchObject({
                providers: expect.arrayContaining([expect.objectContaining({ service })]),
            });
            await expect(host.invokeAction(SOCIAL_ACTIONS.publishOnComputer, {
                contributedAccount: { ...target, accountId: 'other' }, parts: [{ text: 'Do not send' }],
            }, options)).rejects.toMatchObject({ code: 'connected_account_not_authorized' });
            const context = fixture.context(1000);
            const execute = context.services.actions.execute;
            const scheduled = await social.actions[SOCIAL_ACTIONS.schedule].run({
                contributedAccount: target, parts: [{ text: 'Approved copy' }], project, scheduledAt: 2000, campaign: 'launch',
            }, {
                ...context, services: { ...context.services, actions: {
                    ...context.services.actions,
                    execute: ((action: unknown, input: unknown, executionOptions?: { signal?: AbortSignal }) => {
                        if (typeof action === 'object' && action !== null && 'localId' in action && action.localId === SOCIAL_ACTIONS.scheduleOnComputer) {
                            return host.invokeAction(action.localId, input as JsonValue, { ...options, signal: executionOptions?.signal });
                        }
                        return (execute as (...args: unknown[]) => Promise<unknown>)(action, input, executionOptions);
                    }) as typeof execute,
                } },
            });
            expect(send).not.toHaveBeenCalled();
            const fire = { contributedAccount: target, scheduledPostId: scheduled.scheduledPostId };
            clock.mockReturnValue(2000);
            const due = { ...fixture.context(2000, true), services: { targetedContributions } };
            await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledPublish, fire, due))
                .resolves.toMatchObject({ status: 'published', posts: [{ id: 'public' }] });
            await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledPublish, fire, due))
                .rejects.toMatchObject({ code: 'already_settled' });
            expect(send).toHaveBeenCalledOnce();
            expect(inspect).toHaveBeenCalledExactlyOnceWith({ account: target, container }, expect.anything());
            expect(finalize).toHaveBeenCalledExactlyOnceWith({ account: target, container }, expect.anything());
            expect(send.mock.calls[0]?.[0]).toMatchObject({ account: target, part: { text: 'Approved copy' } });
            expect(fixture.materialize).not.toHaveBeenCalled();
        } finally { clock.mockRestore(); await host.dispose(); await extension.dispose(); }
    });

    it('groups saved campaigns and schedules the approved CTA through the existing reply Action', async () => {
        const fixture = harness();
        const host = await fixture.actionHost();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
        try {
            const first = await host.invokeAction(SOCIAL_ACTIONS.schedule, {
                account, parts: [{ text: 'Post' }], project, scheduledAt: 2000, campaign: 'launch', keywordListIds: ['audience'],
            }, fixture.context(1000)) as { scheduledPostId: string };
            await schedulePost(fixture);
            clock.mockReturnValue(2000);
            await host.invokeAction(SOCIAL_ACTIONS.scheduledPublish, { account, scheduledPostId: first.scheduledPostId }, fixture.context(2000, true));
            await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledList, { campaign: 'launch' }, fixture.context(2001)))
                .resolves.toMatchObject({ items: [{ id: first.scheduledPostId, campaign: 'launch', keywordListIds: ['audience'] }] });
            const part = { text: 'See the guide https://growth.example' };
            await expect(host.invokeAction(SOCIAL_ACTIONS.autoPlug, { scheduledPostId: first.scheduledPostId, part }, fixture.context(2001)))
                .rejects.toBeInstanceOf(PluginError);
            await expect(host.invokeAction(SOCIAL_ACTIONS.autoPlug, { scheduledPostId: first.scheduledPostId, part, project }, fixture.context(2001)))
                .resolves.toMatchObject({ scheduledAt: 1_802_000 });
            expect(fixture.trigger).toHaveBeenLastCalledWith('workflow.trigger.add', expect.objectContaining({
                display: { name: 'Reply to the published post', description: 'See the guide growth.example' },
                inputs: { account, postId: '1', part },
                target: { kind: 'inline', definition: expect.objectContaining({
                    blocks: [expect.objectContaining({ actionId: 'happier.social/actions/post-reply' })],
                }) },
                trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: 1_802_000 } },
            }), expect.anything());
            // The chosen moment has just passed: the reply goes out now.
            clock.mockReturnValue(1_900_000);
            await expect(host.invokeAction(SOCIAL_ACTIONS.autoPlug, { scheduledPostId: first.scheduledPostId, part, project },
                fixture.context(1_900_000))).resolves.toMatchObject({ scheduledAt: 1_900_000 });
            expect(fixture.calls).toHaveLength(1);
        } finally { clock.mockRestore(); await host.dispose(); }
    });

    it('writes one editable learning Artifact across Machine and Cloud publications and excludes immature posts', async () => {
        const fixture = harness();
        const host = await fixture.actionHost();
        const day = 86_400_000;
        const now = day * 90;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        try {
            for (const [id, age] of [['old', 31], ['eligible', 5], ['feedback', 2.5], ['recent', 1]] as const) {
                await fixture.store.put({ id, account, scheduledAt: now - day * age, parts: [{ text: id }],
                    automationId: null, outcome: { status: 'published', publishedAt: now - day * age,
                        posts: [{ id, url: 'https://social.example/' + id }] },
                }, { expectedRevision: 'absent' });
            }
            fixture.cloudPosts.set('cloud-post', { revision: 1, value: scheduledPosts.schema.parse({
                id: 'cloud-post', siteId: 'site-1', account, scheduledAt: now - 7 * day,
                parts: [{ text: 'Approved Cloud post' }], automationId: null,
                outcome: { status: 'published', publishedAt: now - 7 * day,
                    posts: [{ id: 'cloud-post', url: 'https://social.example/cloud-post' }] },
            }) });
            await fixture.store.put({ id: 'tracked', account, scheduledAt: now - 6 * day, parts: [{ text: 'https://site.example/?happier_post=post.tracked' }],
                automationId: null, publicToken: 'post.tracked', attributionSiteId: 'site-1',
                outcome: { status: 'published', publishedAt: now - 6 * day, posts: [{ id: 'tracked', url: 'https://social.example/tracked' }] },
            }, { expectedRevision: 'absent' });
            const execute = fixture.trigger.getMockImplementation()!;
            fixture.trigger.mockImplementation(async (id, raw, options) => {
                if (id === 'deployments.environments.get' as string) return { ok: true, environment: { telemetryPlacement: 'hosted' } };
                if (id === 'deployments.environments.analytics.query' as string) return { ok: true, result: { rows: [], attribution: {
                    since: now - 6 * day, until: now + 1, observedEntries: 40,
                    posts: [{ postKey: 'post.tracked', siteClicks: 6, cohortLandings: 6, goals: [] }] } } };
                if (typeof id !== 'string' && id.localId === 'sites/list') return { items: [{ id: 'site-1', baseUrl: 'https://site.example',
                    serverId: 'home', environmentId: 'production' }] };
                return execute(id, raw, options);
            });
            await expect(host.invokeAction(SOCIAL_ACTIONS.weeklyLearning, {}, fixture.context(now)))
                .resolves.toEqual({ artifactId: 'learning-artifact', posts: 4 });
            const [, write] = fixture.trigger.mock.calls.find(([id]) => id === 'artifact.create')!;
            const artifact = getActionSpec('artifact.create').inputSchema.parse(write);
            expect(artifact.header.kind).toBe('markdown');
            expect('body' in artifact && artifact.body).toContain('https://social.example/eligible');
            expect('body' in artifact && artifact.body).toContain('https://social.example/cloud-post');
            expect('body' in artifact && artifact.body).toContain('likes 0');
            expect('body' in artifact && artifact.body).toContain('https://social.example/tracked · likes 0, as of ' + new Date(now).toJSON() + ' · 6 site clicks');
            expect('body' in artifact && artifact.body).toContain('Site visits were measured for 1 of 4 eligible publications.');
            expect('body' in artifact && artifact.body).not.toMatch(/social\.example\/(old|recent)/u);
            expect(fixture.trigger.mock.calls.filter(([id]) => typeof id === 'object' && id.localId === SOCIAL_ACTIONS.metrics)
                .map(([, input]) => (input as { postId: string }).postId).sort()).toEqual(['cloud-post', 'eligible', 'feedback', 'tracked']);
            expect(fixture.calls).toHaveLength(0);
        } finally { clock.mockRestore(); await host.dispose(); }
    });

    it('reports site visits once per saved target after a cross-network thread and a remainder retry', async () => {
        let sends = 0;
        const fixture = harness(request => {
            if (request.url.endsWith('/statuses')) return { id: 'm1', url: 'https://mastodon.example/@alice/m1' };
            if (++sends === 2) throw new PluginError({ code: 'provider_rejected' });
            return { data: { id: String(sends) } };
        });
        const mastodon = { ...account, service: { ...account.service, localId: 'mastodon' } };
        fixture.materialize.mockResolvedValue({
            kind: 'environment', env: { HAPPIER_SOCIAL_GRANT: JSON.stringify({
                token: 'test-token', origin: 'https://mastodon.example', scopes: [],
                identity: { id: 'alice', handle: 'alice', displayName: 'Alice', profileUrl: 'https://mastodon.example/@alice' },
            }) },
        });
        const day = 86_400_000;
        const publishedAt = 90 * day;
        const now = publishedAt + 2.5 * day;
        const site = { id: 'site-1', baseUrl: 'https://site.example', serverId: 'home',
            environmentId: 'production', conversionGoalEvent: 'signup' };
        const measures = [
            { postKey: 'post.plain', siteClicks: 0, cohortLandings: 0, goals: [] },
            { postKey: 'post.thread', siteClicks: 6, cohortLandings: 6, goals: [{ event: 'signup', count: 2 }] },
            { postKey: 'post.mastodon', siteClicks: 3, cohortLandings: 3, goals: [{ event: 'signup', count: 1 }] },
        ];
        const execute = fixture.trigger.getMockImplementation()!;
        fixture.trigger.mockImplementation(async (id, raw, options) => {
            if (id === 'deployments.environments.get' as string) return { ok: true, environment: { telemetryPlacement: 'hosted' } };
            if (id === 'deployments.environments.analytics.query' as string) {
                const { input: { since } } = getActionSpec('deployments.environments.analytics.query').inputSchema.parse(raw) as { input: { since: number } };
                const visitAt = publishedAt + day / 2;
                return { ok: true, result: { rows: [], attribution: {
                    since, until: now + 1, lastEntryAt: now, observedEntries: 40,
                    posts: since <= visitAt ? measures : measures.filter(measure => measure.postKey !== 'post.thread'),
                } } };
            }
            if (typeof id !== 'string' && id.localId === 'sites/list') return { items: [site] };
            return execute(id, raw, options);
        });
        const host = await fixture.actionHost();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(publishedAt);
        try {
            const parts = [{ text: 'See https://site.example first' }, { text: 'Read https://site.example' }];
            const preview = await host.invokeAction(SOCIAL_ACTIONS.preview, { siteId: site.id, targets: [
                { account, parts, publicToken: 'post.thread' },
                { account: mastodon, parts: parts.slice(1), publicToken: 'post.mastodon' },
            ] }, fixture.context(publishedAt)) as { targets: { parts: typeof parts }[] };
            const { targets: [thread, second] } = await host.invokeAction(SOCIAL_ACTIONS.publish, preview,
                fixture.context(publishedAt)) as { targets: { outcome: unknown }[] };
            expect(thread?.outcome).toMatchObject({ status: 'partial', posts: [{ id: '1' }], failedIndex: 1 });
            expect(second?.outcome).toMatchObject({ status: 'published', posts: [{ id: 'm1' }] });
            const { items } = await host.invokeAction(SOCIAL_ACTIONS.scheduledList, {},
                fixture.context(publishedAt)) as { items: { id: string; account: typeof account }[] };
            const savedThread = items.find(item => item.account.service.localId === account.service.localId)!;
            await fixture.store.put({ id: 'plain', account, scheduledAt: publishedAt, parts: [{ text: 'No links' }],
                publicToken: 'post.plain', attributionSiteId: site.id, automationId: null,
                outcome: { status: 'published', publishedAt, posts: [{ id: 'plain', url: 'https://social.example/plain' }] },
            }, { expectedRevision: 'absent' });
            await expect(host.invokeAction(SOCIAL_ACTIONS.siteVisits, { scheduledPostIds: [savedThread.id] },
                fixture.context(publishedAt + day)))
                .resolves.toMatchObject({ items: [{ siteVisits: { status: 'available', count: 6 } }] });
            await expect(host.invokeAction(SOCIAL_ACTIONS.siteVisits, { scheduledPostIds: ['plain'] }, fixture.context(now)))
                .resolves.toEqual({ items: [{ scheduledPostId: 'plain', siteVisits: { status: 'unavailable' } }] });
            await expect(host.invokeAction(SOCIAL_ACTIONS.publish, {
                account, scheduledPostId: savedThread.id, startIndex: 1, parts: preview.targets[0]!.parts.slice(1),
            }, fixture.context(publishedAt + day))).resolves.toMatchObject({ status: 'published', posts: [{ id: '1' }, { id: '3' }] });

            await expect(host.invokeAction(SOCIAL_ACTIONS.siteVisits, { scheduledPostIds: [savedThread.id] }, fixture.context(now)))
                .resolves.toMatchObject({ items: [{ siteVisits: { status: 'available', count: 6 } }] });
            const plain = (await fixture.store.get('plain'))!;
            await fixture.store.put({ ...plain.value, outcome: { status: 'cancelled' } }, { expectedRevision: plain.revision });
            clock.mockReturnValue(now);
            await expect(host.invokeAction(SOCIAL_ACTIONS.weeklyLearning, {}, fixture.context(now)))
                .resolves.toEqual({ artifactId: 'learning-artifact', posts: 3 });
            const [, write] = fixture.trigger.mock.calls.find(([id]) => id === 'artifact.create')!;
            const artifact = getActionSpec('artifact.create').inputSchema.parse(write);
            const markdown = 'body' in artifact ? artifact.body : '';
            expect(markdown).toContain('Provider metrics were available for 3 of 3 eligible publications.');
            expect(markdown).toContain(new Date(now).toISOString());
            expect(markdown).toContain('Site visits were measured for 2 of 2 eligible publications.');
            expect(markdown.match(/6 site clicks, signup 2/gu)).toHaveLength(1);
            expect(markdown.match(/3 site clicks, signup 1/gu)).toHaveLength(1);
        } finally { clock.mockRestore(); await host.dispose(); }
    });

    it('carries the saved media digest and Artifact revision through Evergreen approval and replay', async () => {
        const fixture = harness();
        const host = await fixture.actionHost();
        const { artifactId, artifactRevision, ...attachment } = {
            ...photo, artifactId: 'photo-artifact', artifactRevision: { bodyVersion: 4, headerVersion: 2 },
        };
        const parts = [{ text: 'Approved photo', media: [{ ...attachment, artifactId, artifactRevision }] }];
        const execute = fixture.trigger.getMockImplementation()!;
        fixture.trigger.mockImplementation(async (id, raw, options) => {
            if (id !== 'artifact.get') return execute(id, raw, options);
            expect(raw).toEqual({ artifactId, revision: artifactRevision });
            options?.artifactBinaryTransfer?.opened?.(artifactId, Uint8Array.of(1, 2, 3));
            return { artifact: { artifactId } };
        });
        try {
            await fixture.store.put({ id: 'evergreen-media', account, scheduledAt: 1000, parts,
                automationId: null, outcome: { status: 'published' } }, { expectedRevision: 'absent' });
            await expect(host.invokeAction(SOCIAL_ACTIONS.evergreen, { scheduledPostId: 'evergreen-media' }, fixture.context(2000)))
                .resolves.toMatchObject({ kind: 'approval_request_created' });
            const [, queued] = fixture.trigger.mock.calls.at(-1)!;
            expect(queued).toMatchObject({ parts });
            fixture.removeFile();
            await expect(host.invokeAction(SOCIAL_ACTIONS.publish, queued, fixture.context(2001)))
                .resolves.toMatchObject({ status: 'published' });
            const upload = fixture.calls.find(request => request.url.endsWith('/media/upload'));
            expect(JSON.parse(Buffer.from(upload!.body!).toString())).toMatchObject({ media: 'AQID' });
        } finally { await host.dispose(); }
    });

    it('rotates published receipts through the registered Evergreen workflow and ordinary Publish review', async () => {
        const fixture = harness();
        const host = await fixture.actionHost();
        const workflow = social.manifest.contributes.workflows?.find(candidate => candidate.id === 'social-evergreen');
        const choice = workflow?.definition.blocks[0];
        const step = choice?.kind === 'if' ? choice.then[0] : undefined;
        const action = step?.kind === 'action' ? parseQualifiedPluginActionId(step.actionId) : undefined;
        if (!action) throw new Error('Registered Evergreen Action is missing');
        const ordered = ['first', 'missing', 'cancelled', 'second'];
        for (const id of ['first', 'cancelled', 'second']) {
            await fixture.store.put({ id, account, scheduledAt: 2000, parts: [{ text: id }], automationId: null,
                outcome: id === 'cancelled' ? { status: 'cancelled' }
                    : { status: 'published', publishedAt: 2000, posts: [{ id, url: `https://social.example/${id}` }] } },
            { expectedRevision: 'absent' });
        }
        const run = (at: number, ids: string[], automationId = 'rotation') => host.invokeAction(action.localId,
            { scheduledPostIds: ids }, {
                ...fixture.context(at, true, 0, at),
                caller: { kind: 'automationRun', automationId, runId: `run-${at}`,
                    cause: { ...scheduledCause, occurrenceKey: String(at).padEnd(43, 'A'), occurredAt: at, evidence: { scheduledFor: at } } },
            });
        const reviews = () => fixture.trigger.mock.calls.filter(([id]) =>
            typeof id !== 'string' && id.localId === SOCIAL_ACTIONS.publish).map(([, request]) => request);
        try {
            await expect(run(3000, ordered)).resolves.toMatchObject({ kind: 'approval_request_created' });
            expect(fixture.collection.get).toHaveBeenCalledTimes(1);
            await expect(run(4000, ordered)).resolves.toMatchObject({ kind: 'approval_request_created' });
            expect(fixture.collection.get.mock.calls.map(([id]) => id)).toEqual(['first', 'missing', 'cancelled', 'second']);
            expect(fixture.trigger.mock.calls.filter(([id]) => id === 'growth.social.post.get')).toHaveLength(1);
            await expect(run(5000, ordered)).resolves.toMatchObject({ kind: 'approval_request_created' });
            expect(fixture.collection.get).toHaveBeenCalledTimes(5);
            await expect(run(6000, [])).resolves.toMatchObject({ status: 'skipped' });
            expect(fixture.collection.get).toHaveBeenCalledTimes(5);
            expect(fixture.kv.get).toHaveBeenCalledTimes(3);
            expect(fixture.kv.set).toHaveBeenCalledTimes(3);
            expect(reviews()).toEqual(['first', 'second', 'first'].map(text => ({ account, parts: [{ text }] })));
            expect(fixture.calls).toHaveLength(0);
            await expect(host.invokeAction(SOCIAL_ACTIONS.publish, reviews()[1], fixture.context(6001)))
                .resolves.toMatchObject({ status: 'published' });
            expect(fixture.calls).toHaveLength(1);

            const cursorReaders = Promise.withResolvers<void>();
            fixture.kv.get.mockImplementation(async () => {
                await cursorReaders.promise;
                return null;
            });
            const overlapping = [run(7000, ordered, 'overlap'), run(8000, ordered, 'overlap')];
            const settled = Promise.allSettled(overlapping);
            await new Promise<void>(resolve => setImmediate(resolve));
            cursorReaders.resolve();
            const results = await settled;
            expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
            expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'plugin_kv_conflict' } });
            expect(reviews()).toHaveLength(4);
        } finally { await host.dispose(); }
    });

    it.each([false, true])('sends revised evergreen copy through the normal publish approval with tracking %s', async tracked => {
        const fixture = harness();
        const host = await fixture.actionHost();
        const site = { id: 'release-site', baseUrl: 'https://lumen.example', serverId: 'home' };
        const priorKey = 'post.exact.previous';
        const execute = fixture.trigger.getMockImplementation()!;
        fixture.trigger.mockImplementation((id, input, options) => {
            if (typeof id !== 'string' && id.pluginId === 'happier.seo' && id.localId === 'sites/list') {
                expect(input).toEqual({ siteId: site.id });
                return Promise.resolve({ items: [site] });
            }
            return execute(id, input, options);
        });
        try {
            await fixture.store.put({ id: 'evergreen', account, scheduledAt: 2000, parts: [{ text: 'Original' }],
                automationId: null, campaign: 'launch', outcome: { status: 'published', publishedAt: 2000 },
                ...(tracked ? { attributionSiteId: site.id, publicToken: priorKey } : {}) },
            { expectedRevision: 'absent' });
            const revisedParts = [{ text: tracked ? `https://lumen.example/launch?utm_campaign=launch&happier_post=${priorKey}` : 'Approved again?' }];
            await expect(host.invokeAction(SOCIAL_ACTIONS.evergreen, {
                scheduledPostId: 'evergreen', parts: revisedParts,
            }, fixture.context(3000))).resolves.toMatchObject({ kind: 'approval_request_created', artifactId: 'approved-draft' });
            const [action, proposed] = fixture.trigger.mock.calls.at(-1)!;
            expect(action).toEqual({ pluginId: 'happier.social', localId: SOCIAL_ACTIONS.publish });
            if (tracked) {
                expect(proposed).toMatchObject({ attributionSiteId: site.id, campaign: 'launch', targets: [
                    { account, publicToken: expect.any(String), parts: [{ text: expect.any(String) }] },
                ] });
                const { targets: [target] } = proposed as { targets: { publicToken: string; parts: { text: string }[] }[] };
                const link = new URL(target!.parts[0]!.text);
                expect(target!.publicToken).not.toBe(priorKey);
                expect(link.searchParams.get('happier_post')).toBe(target!.publicToken);
                expect(link.searchParams.get('utm_campaign')).toBe('launch');
                expect(fixture.trigger.mock.calls).toHaveLength(2);
            } else {
                expect(proposed).toEqual({ account, campaign: 'launch', parts: revisedParts });
                expect(fixture.trigger.mock.calls).toHaveLength(1);
            }
            expect(fixture.calls).toHaveLength(0);
        } finally { await host.dispose(); }
    });
});
