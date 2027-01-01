import { expect, it, vi } from 'vitest';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { type ActionExecutionOptions, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { actions } from './manifest.js';
import { hashBytes } from './postHash.js';
import { activateAccount } from './socialAccountRuntime.js';
import { selectedScheduledDraft, type SavedPostValue, scheduledPosts } from './postRecords.js';
import { SOCIAL_ACTIONS } from './actionIds.js';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { describeBrokerSocialPart } from './brokerSchedule.js';
import { publishBrokerScheduledGroup } from './brokerScheduledPublication.js';

const account = { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'alice' };
const project = { machineId: 'machine-1', directory: '/repo' };

function stopAction() {
    let cancel: ((input: { scheduledPostId: string }, context: unknown) => unknown) | undefined;
    activateAccount({ actions: { register(id: string, handler: typeof cancel) {
        if (id === SOCIAL_ACTIONS.scheduledCancel) cancel = handler;
    } } } as Parameters<typeof activateAccount>[0], { artifactId: 'social-account', exportName: 'activateAccount' });
    expect(cancel, 'The Account artifact must register cancellation').toBeTypeOf('function');
    return cancel!;
}

function harness(location: 'broker' | 'local' = 'broker') {
    let binding = account;
    const cloudPosts = new Map<string, { value: SavedPostValue; revision: number }>();
    const materialize = vi.fn(async () => { throw new PluginError({ code: 'connected_account_not_authorized' }); });
    let enabled = false;
    let scheduledAt = 2000;
    let triggerRevision = 0;
    let revision = 1;
    let inputs: unknown;
    let cloudGrowth: unknown;
    const execute = vi.fn(async (id: string, value: Record<string, unknown>, options: ActionExecutionOptions) => {
        if (id === 'workflow.trigger.add') {
            await options.cloudSocialPost?.prepareSchedule?.({
                automationId: 'automation-1', triggerId: 'schedule-trigger', triggerRevision: 0, scheduledAt: 2000,
            });
            inputs = value.inputs;
            cloudGrowth = value.cloudGrowth;
            enabled = true;
            return { set: { automationId: 'automation-1', revision, enabled } };
        }
        if (id === 'workflow.trigger.list') return { sets: [{
            automationId: 'automation-1', enabled, revision, project, context: { inputs }, triggers: [{
                id: 'schedule-trigger', kind: 'schedule', revision: triggerRevision, schedule: { kind: 'once', scheduledAt },
            }],
        }] };
        if (id === 'workflow.trigger.run_now') {
            if (!(await options.cloudSocialPost?.pressSchedule?.())) {
                throw new PluginError({ code: 'cloud_credential_missing' });
            }
            return { run: { id: 'existing-cloud-run' } };
        }
        if (id === 'workflow.trigger.update') {
            const patch = value.patch as { enabled: boolean; trigger?: { schedule: { scheduledAt: number } }; cloudGrowth?: unknown };
            enabled = patch.enabled;
            if (patch.trigger) {
                cloudGrowth = patch.cloudGrowth;
                ++triggerRevision;
                scheduledAt = patch.trigger.schedule.scheduledAt;
            }
            return { triggerRevision, set: { automationId: 'automation-1', revision: ++revision, enabled } };
        }
        if (id === 'growth.social.post.list') {
            options.cloudSocialPost?.openedPage?.({ rows: [...cloudPosts.values()] });
            return { items: [] };
        }
        if (id === 'growth.social.post.get') {
            const row = cloudPosts.get(String(value.scheduledPostId));
            options.cloudSocialPost?.opened?.(row ?? null);
            return { found: !!row };
        }
        if (id === 'growth.social.post.create' || id === 'growth.social.post.put') {
            const post = scheduledPosts.schema.parse(options.cloudSocialPost?.value);
            const previous = cloudPosts.get(post.id);
            expect(previous?.revision).toBe(value.expectedRevision);
            const revision = (previous?.revision ?? 0) + 1;
            cloudPosts.set(post.id, { value: post, revision });
            return { scheduledPostId: post.id, revision };
        }
        throw new PluginError({ code: 'action_unavailable' });
    });
    function context(at: number) {
        return {
            services: { actions: { execute }, storage: { account: { collection: () => ({ get: async () => null }) } }, connectedAccounts: { materialize, getBinding: async (_purpose: string, options?: { expectedAccount?: typeof account }) => ({
                account: options?.expectedAccount ?? binding, secretLocation: options?.expectedAccount?.accountId !== 'ordinary' && location === 'broker' ? location : undefined,
            }) } },
            surface: 'ui', chosenMachine: { machineId: project.machineId, installationId: 'installation' }, requesterAccount: { accountId: 'owner' }, invokedAtMs: at,
            signal: new AbortController().signal,
        } as unknown as PluginInvocationContext;
    }
    return { cloudPosts, materialize, context, execute, select: (account: typeof binding) => { binding = account; }, isEnabled: () => enabled, active: () => ({ triggerRevision, scheduledAt, cloudGrowth }) };
}

it('saves a Broker-reviewed Cloud draft through the existing schedule Action without requesting the provider grant', async () => {
    const fixture = harness();
    const context = fixture.context(1000);
    const permission = { permissionId: 'permission-1', permissionDigest: 'digest-1' };
    const stop = { t: 'encrypted' as const, c: 'protected-stop-content' };
    const review = vi.fn(async () => ({
        brokerId: 'broker-1', permission, stop, entryDigests: ['entry-1'],
    }));
    const services = { ...context.services,
        actions: { ...context.services.actions, cloudSocialSchedule: { review, withdraw: async () => {} } },
    };
    const scheduled = await actions[SOCIAL_ACTIONS.schedule].run({
        account, project, siteId: 'site-1', parts: [{ text: 'Ready to ship' }], scheduledAt: 2000,
    }, { ...context, services });
    expect(review).toHaveBeenCalledWith({
        automationId: scheduled.automationId, triggerId: 'schedule-trigger', triggerRevision: 0, scheduledAt: 2000,
        targets: [{ account, parts: [{ text: 'Ready to ship' }] }],
    });
    expect(fixture.cloudPosts.get(scheduled.scheduledPostId)?.value).toMatchObject({
        automationId: scheduled.automationId,
        brokerPublication: { brokerId: 'broker-1', entryDigest: 'entry-1', permission, stop },
    });
    expect(fixture.materialize).not.toHaveBeenCalled();
    expect(fixture.isEnabled()).toBe(true);
});


it('replaces the approval on a time-only edit and stops only after the current signed receipt verifies', async () => {
    const fixture = harness();
    const context = fixture.context(1000);
    const original = { permissionId: 'permission-1', permissionDigest: 'digest-1' };
    const replacement = { permissionId: 'permission-2', permissionDigest: 'digest-2' };
    const stop = { t: 'encrypted' as const, c: 'protected-stop-content' };
    const review = vi.fn()
        .mockResolvedValueOnce({ brokerId: 'broker-1', permission: original, stop, entryDigests: ['entry-1'] })
        .mockResolvedValueOnce({ brokerId: 'broker-1', permission: replacement, stop, entryDigests: ['entry-1'] });
    const withdraw = vi.fn().mockRejectedValueOnce(new PluginError({ code: 'broker_operation_unavailable' })).mockResolvedValueOnce(undefined);
    const press = { ...context, services: { ...context.services,
        actions: { ...context.services.actions, cloudSocialSchedule: { review, withdraw } },
    } };
    const { scheduledPostId } = await actions[SOCIAL_ACTIONS.schedule].run({
        account, project, siteId: 'site-1', parts: [{ text: 'Ready to ship' }], scheduledAt: 2000,
    }, press);
    withdraw.mockReset().mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new PluginError({ code: 'broker_operation_unavailable' })).mockResolvedValueOnce(undefined);
    await actions[SOCIAL_ACTIONS.scheduledUpdate].run({ scheduledPostId, account, scheduledAt: 3000 }, press);
    expect(review).toHaveBeenLastCalledWith({
        automationId: 'automation-1', triggerId: 'schedule-trigger', triggerRevision: 1, scheduledAt: 3000,
        targets: [{ account, parts: [{ text: 'Ready to ship' }] }], replaces: original, predecessorStop: stop,
    });
    expect(fixture.cloudPosts.get(scheduledPostId)?.value.brokerPublication?.permission).toEqual(replacement);
    const cancel = stopAction();
    await expect(cancel({ scheduledPostId }, press)).rejects.toMatchObject({ code: 'broker_operation_unavailable' });
    expect(fixture.cloudPosts.get(scheduledPostId)?.value.outcome).toBeNull();
    expect(fixture.isEnabled()).toBe(true);
    await cancel({ scheduledPostId }, press);
    expect(withdraw).toHaveBeenLastCalledWith({ brokerId: 'broker-1', permission: replacement, stop });
    expect(fixture.cloudPosts.get(scheduledPostId)?.value.outcome).toEqual({ status: 'cancelled' });
    expect(fixture.isEnabled()).toBe(false);
});

it.each(['broker_credential_replaced', 'broker_credential_withdrawn'] as const)(
    'schedules a failed post with the current profile after %s',
    async code => {
        const fixture = harness();
        const context = fixture.context(1000);
        const original = { permissionId: 'original-permission', permissionDigest: 'original-digest' };
        const replacement = { permissionId: 'current-permission', permissionDigest: 'current-digest' };
        const stop = { t: 'plain' as const, v: null };
        let currentProfile = 'original-profile';
        const review = vi.fn(async () => ({
            brokerId: 'broker-1', permission: currentProfile === 'original-profile' ? original : replacement,
            stop, entryDigests: [currentProfile],
        }));
        const press = { ...context, services: { ...context.services,
            actions: { ...context.services.actions, cloudSocialSchedule: { review, withdraw: vi.fn() } },
        } };
        const { scheduledPostId } = await actions[SOCIAL_ACTIONS.schedule].run({
            account, project, siteId: 'site-1', parts: [{ text: 'Approved copy' }], scheduledAt: 2000,
        }, press);
        const saved = fixture.cloudPosts.get(scheduledPostId)!;
        fixture.cloudPosts.set(scheduledPostId, { ...saved, value: { ...saved.value, outcome: { status: 'failed', code } } });
        currentProfile = 'current-profile';
        review.mockClear();

        await expect(actions[SOCIAL_ACTIONS.scheduledUpdate].run({
            scheduledPostId, account, scheduledAt: 3000,
        }, press)).resolves.toMatchObject({ scheduledAt: 3000 });
        expect(review).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            replaces: original, targets: [{ account, parts: [{ text: 'Approved copy' }] }],
        }));
        expect(selectedScheduledDraft(fixture.cloudPosts.get(scheduledPostId)!.value, 1)).toMatchObject({
            brokerPublication: { entryDigest: 'current-profile', permission: replacement },
        });
        expect(fixture.cloudPosts.get(scheduledPostId)?.value.outcome).toBeNull();
    },
);

it.each(['plugin_collection_conflict', 'outcome_unknown'] as const)(
    'ends the predecessor only once the Home has accepted the edit (%s)',
    async code => {
        const fixture = harness();
        const context = fixture.context(1000);
        const original = { permissionId: 'original', permissionDigest: 'original-digest' };
        const successor = { permissionId: 'successor', permissionDigest: 'successor-digest' };
        const stop = { t: 'plain' as const, v: null };
        const review = vi.fn()
            .mockResolvedValueOnce({ brokerId: 'broker-1', entryDigests: ['entry-1'], permission: original, stop })
            .mockResolvedValueOnce({ brokerId: 'broker-1', entryDigests: ['entry-1'], permission: successor, stop });
        const withdraw = vi.fn(async () => {
            expect(fixture.active().triggerRevision).toBe(1);
            if (code === 'outcome_unknown') throw new PluginError({ code: 'outcome_unknown' });
        });
        const execute = vi.fn(async (id: string, value: Record<string, unknown>, options: ActionExecutionOptions) => {
            if (id !== 'workflow.trigger.update') return fixture.execute(id, value, options);
            expect(review).toHaveBeenCalledTimes(2);
            expect(withdraw).not.toHaveBeenCalled();
            if (code === 'outcome_unknown') await fixture.execute(id, value, options);
            throw new PluginError({ code });
        });
        const press = { ...context, services: { ...context.services,
            actions: { execute, cloudSocialSchedule: { review, withdraw } },
        } } as unknown as PluginAccountActionContext;
        const { scheduledPostId } = await actions[SOCIAL_ACTIONS.schedule].run({
            account, project, siteId: 'site-1', parts: [{ text: 'Ready to ship' }], scheduledAt: 2000,
        }, press);
        const edit = actions[SOCIAL_ACTIONS.scheduledUpdate].run({ scheduledPostId, scheduledAt: 3000 }, press);
        if (code === 'plugin_collection_conflict') {
            await expect(edit).rejects.toMatchObject({ code });
            expect(fixture.active().triggerRevision).toBe(0);
            expect(withdraw).not.toHaveBeenCalled();
        } else {
            await expect(edit).resolves.toMatchObject({ scheduledAt: 3000, permissionWithdrawalPending: true });
            expect(withdraw).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ brokerId: 'broker-1', permission: original, stop }));
        }
    },
);

it.each([
    { title: 'saves a different time after definite refusal', code: 'plugin_collection_conflict', retryAt: 4000 },
    { title: 'saves the same time after definite refusal', code: 'plugin_collection_conflict', retryAt: 3000 },
    { title: 'keeps the exact proposal after an unclear answer', code: 'outcome_unknown', retryAt: 3000 },
    { title: 'keeps the approved draft while trigger update awaits approval', code: 'approval_required', retryAt: 3000 },
    { title: 'fires the original schedule if the person leaves after definite refusal', code: 'plugin_collection_conflict', retryAt: null },
] as const)('$title', async ({ code, retryAt }) => {
    const fixture = harness();
    const context = fixture.context(1000);
    const original = { permissionId: 'original', permissionDigest: 'original-digest' };
    const stop = { t: 'plain' as const, v: null };
    const reviewed = (permission: typeof original) => ({ brokerId: 'broker-1', permission, stop, entryDigests: ['entry-1'] });
    const review = vi.fn()
        .mockResolvedValueOnce(reviewed(original))
        .mockResolvedValueOnce(reviewed({ permissionId: 'proposal', permissionDigest: 'proposal-digest' }))
        .mockResolvedValueOnce(reviewed({ permissionId: 'retry', permissionDigest: 'retry-digest' }));
    const withdraw = vi.fn(async () => {});
    let refuseUpdate = true;
    const execute = async (id: string, value: Record<string, unknown>, options: ActionExecutionOptions) => {
        if (id === 'workflow.trigger.update' && refuseUpdate) {
            refuseUpdate = false;
            if (code === 'approval_required') {
                return { kind: 'approval_request_created', artifactId: 'approval-1', actionId: id };
            }
            throw new PluginError({ code });
        }
        return fixture.execute(id, value, options);
    };
    const press = { ...context, services: { ...context.services,
        actions: { execute, cloudSocialSchedule: { review, withdraw } },
    } } as unknown as PluginAccountActionContext;
    const parts = [{ text: 'Ready to ship' }];
    const { scheduledPostId } = await actions[SOCIAL_ACTIONS.schedule].run({
        account, project, siteId: 'site-1', parts, scheduledAt: 2000,
    }, press);
    const move = (scheduledAt: number) => actions[SOCIAL_ACTIONS.scheduledUpdate].run({ scheduledPostId, scheduledAt }, press);
    await expect(move(3000)).rejects.toMatchObject({ code });
    expect(fixture.active()).toMatchObject({ triggerRevision: 0, scheduledAt: 2000 });
    expect(withdraw).not.toHaveBeenCalled();

    if (retryAt === null) {
        const { triggerRevision, scheduledAt } = fixture.active();
        const saved = fixture.cloudPosts.get(scheduledPostId)!;
        const due = selectedScheduledDraft(saved.value, triggerRevision);
        expect(due).toMatchObject({ scheduledAt, parts, brokerPublication: { permission: original } });
        const request = vi.fn(async ({ url }: HttpRequest) => ({
            status: 201, headers: {}, finalUrl: url, body: Buffer.from(JSON.stringify({ data: { id: 'published-original' } })),
        }));
        const { entryDigest } = due!.brokerPublication!;
        await expect(publishBrokerScheduledGroup({
            credentials: [{ entryDigest, ref: account, grant: JSON.stringify({ token: 'access',
                identity: { id: 'alice', handle: 'alice', displayName: 'Alice', profileUrl: 'https://x.com/alice' } }) }],
            input: { targets: [{ entryDigest, destination: account, parts: due!.parts.map(describeBrokerSocialPart) }] },
            http: { request }, signal: context.signal, operationId: 'due-operation', publishProgress: async () => {},
        })).resolves.toMatchObject({ targets: [{ outcome: { status: 'published', posts: [{ id: 'published-original' }] } }] });
        expect(request).toHaveBeenCalledTimes(1);
        return;
    }
    if (code === 'outcome_unknown' || code === 'approval_required') {
        await expect(move(4000)).rejects.toMatchObject({ code: 'scheduled_post_revision_conflict' });
        expect(fixture.active()).toMatchObject({ triggerRevision: 0, scheduledAt: 2000 });
    }
    await expect(move(retryAt)).resolves.toMatchObject({ scheduledPostId, scheduledAt: retryAt });
    expect(fixture.active()).toMatchObject({ triggerRevision: 1, scheduledAt: retryAt });
    expect(withdraw).toHaveBeenCalledExactlyOnceWith({ brokerId: 'broker-1', permission: original, stop });
    if (code === 'outcome_unknown' || code === 'approval_required') {
        expect(review).toHaveBeenCalledTimes(2);
        expect(fixture.cloudPosts.get(scheduledPostId)?.value.brokerPublication?.permission)
            .toEqual({ permissionId: 'proposal', permissionDigest: 'proposal-digest' });
    }
});

it('publishes the pinned bytes of a prepared immediate attachment and records the post', async () => {
    const context = harness().context(1000);
    const bytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 1);
    const sha256 = hashBytes(bytes);
    const revision = { headerVersion: 1, bodyVersion: 2 };
    const execute = vi.fn(async (_id: string, _args: unknown, options: ActionExecutionOptions) => {
        options.artifactBinaryTransfer?.opened?.('card', bytes);
        return { artifact: { body: { sha256, mime: 'image/png', sizeBytes: bytes.length }, revision } };
    });
    const publish = vi.fn<NonNullable<CloudSocialScheduleBroker['publish']>>(async args => ({
        operationId: args.operationId, targets: [{ entryDigest: 'entry-1', reviewedPartsDigest: 'reviewed',
            outcome: { status: 'published', publishedAt: 1000, posts: [{ id: 'one', url: 'https://x.com/alice/status/one' }] } }],
    }));
    const put = vi.fn();
    const services = { ...context.services, actions: { execute, cloudSocialSchedule: { publish } },
        storage: { account: { collection: () => ({ put }) } } } as unknown as PluginAccountActionContext['services'];
    const media = { path: 'card.png', artifactId: 'card', artifactRevision: revision, sha256, mimeType: 'image/png' as const, size: bytes.length };
    await expect(actions[SOCIAL_ACTIONS.publish].run({ targets: [{ account, parts: [{ text: 'With an image', media: [media] }] }] },
        { ...context, services })).resolves.toMatchObject({ targets: [{ outcome: { status: 'published' } }] });
    expect(execute).toHaveBeenCalledWith('artifact.get', { artifactId: 'card', revision }, expect.anything());
    expect(publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        mediaBodies: [bytes], targets: [{ account, parts: [{ text: 'With an image', media: [{ sha256, size: bytes.length, type: 'image/png', name: 'card.png' }] }] }],
    }));
    expect(put).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: { status: 'published', publishedAt: 1000,
        posts: [{ id: 'one', url: 'https://x.com/alice/status/one' }] } }), expect.anything());
});

it('carries a person’s signed press through the existing Publish now Action', async () => {
    const fixture = harness();
    const context = fixture.context(1000);
    const permission = { permissionId: 'permission-1', permissionDigest: 'digest-1' };
    const preparePress = vi.fn(async () => ({ request: { operationId: 'new-press' }, signature: 'proof' }));
    const services = { ...context.services,
        actions: { ...context.services.actions, cloudSocialSchedule: {
            preparePress, withdraw: async () => {},
            review: async () => ({ brokerId: 'broker-1', entryDigests: ['entry-1'], permission, stop: { t: 'plain', v: null } }),
        } },
    };
    const parts = [{ text: 'Ready to ship' }];
    const press = { ...context, services };
    const { scheduledPostId } = await actions[SOCIAL_ACTIONS.schedule].run({
        account, project, siteId: 'site-1', parts, scheduledAt: 2000,
    }, press);
    await expect(actions[SOCIAL_ACTIONS.publish].run({ scheduledPostId, account, parts }, press))
        .resolves.toEqual({ scheduledPostId, runId: 'existing-cloud-run' });
    expect(preparePress).toHaveBeenCalledWith({ account, brokerId: 'broker-1', entryDigest: 'entry-1', permission, parts });
    expect(fixture.materialize).not.toHaveBeenCalled();
});

it('disables the ordinary timer and removes its draft when the second mixed timer is declined', async () => {
    const fixture = harness();
    const context = fixture.context(1000);
    const ordinary = { ...account, accountId: 'ordinary' };
    const parts = [{ text: 'Ready to ship' }];
    const timerOwners: string[] = [];
    let ordinaryRowId: string | undefined;
    const native = async (owner: 'account' | 'computer', id: string, value: Record<string, unknown>, options: ActionExecutionOptions) => {
        if (id === 'workflow.trigger.add') {
            timerOwners.push(owner);
            if (options.cloudSocialPost?.prepareSchedule) {
                expect(fixture.isEnabled()).toBe(true);
                expect([...fixture.cloudPosts.values()].map(({ value }) => value)).toEqual([
                    expect.objectContaining({ account: ordinary, automationId: 'automation-1' }),
                ]);
                throw new PluginError({ code: 'approval_rejected' });
            }
            const [staged] = fixture.cloudPosts.values();
            ordinaryRowId = staged?.value.id;
        }
        if (id === 'growth.social.post.delete') {
            expect(value).toEqual({ scheduledPostId: ordinaryRowId, expectedRevision: 2 });
            expect(fixture.cloudPosts.delete(String(value.scheduledPostId))).toBe(true);
            return { ok: true };
        }
        return fixture.execute(id, value, options);
    };
    const execute = async (id: string | { localId: string }, value: Record<string, unknown>, options: ActionExecutionOptions): Promise<unknown> => {
        if (typeof id === 'string') return native('account', id, value, options);
        expect(id.localId).toBe(SOCIAL_ACTIONS.scheduleOnComputer);
        const child = actions[SOCIAL_ACTIONS.scheduleOnComputer];
        return child.run(child.inputSchema.parse(value), {
            ...context, surface: 'plugin',
            services: {
                ...context.services,
                connectedAccounts: {
                    ...context.services.connectedAccounts,
                    async materialize() {
                        return { kind: 'environment', env: { HAPPIER_SOCIAL_GRANT: JSON.stringify({
                            token: 'test-token', scopes: [], identity: { id: ordinary.accountId, handle: 'ordinary', displayName: 'Ordinary' },
                        }) } };
                    },
                },
                actions: { execute: (action: string, input: Record<string, unknown>, options: ActionExecutionOptions) =>
                    native('computer', action, input, options) },
            },
        } as unknown as PluginInvocationContext);
    };
    const press = { ...context, services: { ...context.services, actions: {
        execute, cloudSocialSchedule: { review: vi.fn(), withdraw: vi.fn() },
    } } } as unknown as PluginAccountActionContext;
    await expect(actions[SOCIAL_ACTIONS.schedule].run({
        project, siteId: 'site-1', scheduledAt: 2000, targets: [
            { account, parts }, { account: ordinary, parts, cloudCredential: { resourceId: 'resource-1', revision: 1 } },
        ],
    }, press)).rejects.toMatchObject({ code: 'approval_rejected' });
    expect(timerOwners).toEqual(['account', 'account']);
    expect(ordinaryRowId).toBeDefined();
    expect(fixture.isEnabled()).toBe(false);
    expect(fixture.cloudPosts.size).toBe(0);
});

it('stages a group without its stopped member and reuses the replacement when a withdrawal response is lost', async () => {
    const fixture = harness();
    const context = fixture.context(1000);
    const original = { permissionId: 'permission-1', permissionDigest: 'digest-1' };
    const replacement = { permissionId: 'permission-2', permissionDigest: 'digest-2' };
    const stop = { t: 'plain' as const, v: null };
    const accounts = [account, { ...account, accountId: 'bob' }, { ...account, accountId: 'carol' }];
    const parts = [{ text: 'Ready to ship' }];
    const review = vi.fn()
        .mockResolvedValueOnce({ brokerId: 'broker-1', permission: original, stop, entryDigests: ['entry-1', 'entry-2', 'entry-3'] })
        .mockResolvedValueOnce({ brokerId: 'broker-1', permission: replacement, stop, entryDigests: ['entry-2', 'entry-3'] })
        .mockResolvedValueOnce({ brokerId: 'broker-1', permission: { permissionId: 'permission-3', permissionDigest: 'digest-3' },
            stop, entryDigests: ['entry-2', 'entry-3'] });
    const withdraw = vi.fn().mockRejectedValueOnce(new PluginError({ code: 'broker_operation_unavailable' })).mockResolvedValueOnce(undefined);
    const press = { ...context, services: { ...context.services,
        actions: { ...context.services.actions, cloudSocialSchedule: { review, withdraw } },
    } };
    const result = await actions[SOCIAL_ACTIONS.schedule].run({
        project, siteId: 'site-1', targets: accounts.map(account => ({ account, parts })), scheduledAt: 2000,
    }, press);
    if (!('targets' in result)) throw new Error('Expected the group schedule');
    const [stopped, second, third] = result.targets.map(target => target.outcome.scheduledPostId);
    const cancel = stopAction();
    await expect(cancel({ scheduledPostId: stopped! }, press)).rejects.toMatchObject({ code: 'broker_operation_unavailable' });
    expect(withdraw).toHaveBeenCalledWith({ brokerId: 'broker-1', permission: original, stop });
    expect(fixture.cloudPosts.get(stopped!)?.value.outcome).toBeNull();
    expect(fixture.active().triggerRevision).toBe(0);
    await expect(cancel({ scheduledPostId: stopped! }, press)).resolves.toMatchObject({ cancelled: true });
    expect(review.mock.calls).toEqual([
        [expect.objectContaining({ targets: accounts.map(account => ({ account, parts })) })],
        [{ automationId: 'automation-1', triggerId: 'schedule-trigger', triggerRevision: 1, scheduledAt: 2000,
            replaces: original, predecessorStop: stop, targets: accounts.slice(1).map(account => ({ account, parts })) }],
    ]);
    expect(fixture.active()).toMatchObject({
        triggerRevision: 1, cloudGrowth: { scheduledPostId: second, additionalScheduledPostIds: [third] },
    });
    expect(fixture.cloudPosts.get(stopped!)?.value.outcome).toEqual({ status: 'cancelled' });
    for (const id of [second!, third!]) {
        expect(selectedScheduledDraft(fixture.cloudPosts.get(id)!.value, 1)?.brokerPublication?.permission).toEqual(replacement);
    }
    fixture.select(accounts[1]!);
    await actions[SOCIAL_ACTIONS.scheduledUpdate].run({ scheduledPostId: second!, scheduledAt: 3000 }, press);
    expect(review).toHaveBeenLastCalledWith({
        automationId: 'automation-1', triggerId: 'schedule-trigger', triggerRevision: 2, scheduledAt: 3000,
        replaces: replacement, predecessorStop: stop, targets: accounts.slice(1).map(account => ({ account, parts })),
    });
    expect(fixture.active()).toMatchObject({
        triggerRevision: 2, cloudGrowth: { scheduledPostId: second, additionalScheduledPostIds: [third] },
    });
});

it.each([false, true])('finishes staging the same approved group after an interrupted edit (reverse: %s)', async reverse => {
    const fixture = harness();
    const context = fixture.context(1000);
    const bob = { ...account, accountId: 'bob' };
    const accounts = reverse ? [bob, account] : [account, bob];
    let enrollments = 0;
    const review = vi.fn(async () => {
        enrollments += 1;
        return { brokerId: 'broker-1',
            permission: { permissionId: 'permission-' + enrollments, permissionDigest: 'digest-' + enrollments },
            stop: { t: 'plain' as const, v: null }, entryDigests: accounts.map(member => member.accountId) };
    });
    const withdraw = vi.fn(async () => {});
    let stopSecondWrite = false;
    const execute = vi.fn(async (...args: Parameters<typeof fixture.execute>) => {
        const [id, , options] = args;
        const row = options?.cloudSocialPost?.value as SavedPostValue | undefined;
        if (stopSecondWrite && id === 'growth.social.post.put' && row?.account.accountId === 'bob') {
            stopSecondWrite = false;
            throw new PluginError({ code: 'outcome_unknown' });
        }
        return fixture.execute(...args);
    });
    const press = { ...context, services: { ...context.services,
        actions: { execute, cloudSocialSchedule: { review, withdraw } },
    } };
    const scheduled = await actions[SOCIAL_ACTIONS.schedule].run({
        project, siteId: 'site-1', scheduledAt: 2000,
        targets: accounts.map(account => ({ account, parts: [{ text: 'Original' }] })),
    }, press);
    if (!('targets' in scheduled)) throw new Error('Expected the group schedule');
    const scheduledPostId = scheduled.targets[reverse ? 1 : 0]!.outcome.scheduledPostId!;
    const edit = { scheduledPostId, scheduledAt: 3000, parts: [{ text: 'Approved edit' }] };
    stopSecondWrite = true;
    await expect(actions[SOCIAL_ACTIONS.scheduledUpdate].run(edit, press)).rejects.toMatchObject({ code: 'outcome_unknown' });
    expect(fixture.active().triggerRevision).toBe(0);
    expect(withdraw).not.toHaveBeenCalled();
    await expect(actions[SOCIAL_ACTIONS.scheduledUpdate].run({ ...edit, parts: [{ text: 'Different copy' }] }, press))
        .rejects.toMatchObject({ code: 'scheduled_post_revision_conflict' });
    expect(review).toHaveBeenCalledTimes(2);
    expect(fixture.active().triggerRevision).toBe(0);
    await expect(actions[SOCIAL_ACTIONS.scheduledUpdate].run(edit, press)).resolves.toMatchObject({ scheduledAt: 3000 });
    expect(fixture.active().triggerRevision).toBe(1);
    const drafts = scheduled.targets.map(target =>
        selectedScheduledDraft(fixture.cloudPosts.get(target.outcome.scheduledPostId!)!.value, 1));
    expect(drafts.map(draft => draft?.parts[0]?.text)).toEqual(reverse ? ['Original', 'Approved edit'] : ['Approved edit', 'Original']);
    expect(drafts[0]?.brokerPublication?.permission).toEqual(drafts[1]?.brokerPublication?.permission);
    expect(withdraw).toHaveBeenCalledTimes(1);
});

it.each([SOCIAL_ACTIONS.schedule, SOCIAL_ACTIONS.scheduledUpdate, SOCIAL_ACTIONS.publish])(
    '%s is registered in the Account artifact, so dispatch can reach it without a Computer',
    (actionId) => {
        const registered = new Map<string, unknown>();
        activateAccount({
            actions: { register: (id: string, handler: unknown) => registered.set(id, handler) },
        } as Parameters<typeof activateAccount>[0], { artifactId: 'social-account', exportName: 'activateAccount' });
        expect(registered.get(actionId)).toBeTypeOf('function');
    },
);

it.each(['ui', 'cli'] as const)('targets the Project computer from %s and preserves a child Project mismatch', async surface => {
    const fixture = harness('local');
    const context = fixture.context(1000);
    const wrongComputer = { ...context, chosenMachine: { machineId: 'other-machine', installationId: 'installation' } };
    const execute = vi.fn(async (_child, input: Parameters<typeof actions[typeof SOCIAL_ACTIONS.scheduleOnComputer]['run']>[0],
        options?: ActionExecutionOptions) => {
        if (options?.machineId !== project.machineId) throw new PluginError({ code: 'plugin_action_machine_required' });
        return actions[SOCIAL_ACTIONS.scheduleOnComputer].run(input, wrongComputer);
    });
    const requester = {
        ...context, surface, ...(surface === 'ui' ? { ui: {} } : { chosenMachine: undefined }),
        services: { ...context.services, actions: { execute } },
    } as unknown as PluginAccountActionContext;
    const input = { account, project, parts: [{ text: 'Ready to ship' }], scheduledAt: 2000 };
    await expect(actions[SOCIAL_ACTIONS.schedule].run(input, requester)).rejects.toMatchObject({ code: 'scheduled_project_mismatch' });
    expect(execute).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ localId: SOCIAL_ACTIONS.scheduleOnComputer }), input,
        expect.objectContaining({ machineId: project.machineId }),
    );
    expect(fixture.cloudPosts.size).toBe(0);
    expect(fixture.materialize).not.toHaveBeenCalled();
});

it.each(['cli', 'mcp', 'agent'] as const)('refuses %s edit and Publish now without Home or Broker effects', async surface => {
    const fixture = harness();
    const context = fixture.context(1000);
    const parts = [{ text: 'Ready to ship' }];
    const permission = { permissionId: 'permission-1', permissionDigest: 'digest-1' };
    const review = vi.fn(async () => ({
        brokerId: 'broker-1', entryDigests: ['entry-1'], permission, stop: { t: 'plain' as const, v: null },
    }));
    const services = { ...context.services, actions: { ...context.services.actions,
        cloudSocialSchedule: { review, withdraw: async () => {} },
    } };
    const { scheduledPostId } = await actions[SOCIAL_ACTIONS.schedule].run({
        account, project, siteId: 'site-1', parts, scheduledAt: 2000,
    }, { ...context, services });
    const retained = fixture.cloudPosts.get(scheduledPostId);
    const headless = { ...context, surface };
    await expect(actions[SOCIAL_ACTIONS.scheduledUpdate].run({ scheduledPostId, account, scheduledAt: 3000 }, headless))
        .rejects.toMatchObject({ code: 'broker_signer_unavailable' });
    await expect(actions[SOCIAL_ACTIONS.publish].run({ scheduledPostId, account, parts }, headless))
        .rejects.toMatchObject({ code: 'broker_signer_unavailable' });
    expect(fixture.cloudPosts.get(scheduledPostId)).toEqual(retained);
    expect(fixture.active().triggerRevision).toBe(0);
    expect(fixture.execute.mock.calls.filter(([id]) => id === 'workflow.trigger.update' || id === 'workflow.trigger.run_now')).toHaveLength(0);
    expect(fixture.materialize).not.toHaveBeenCalled();
    expect(review).toHaveBeenCalledTimes(1);
});

it('refuses a Broker target without a Home before sending it to the ordinary Computer Action', async () => {
    const fixture = harness();
    const context = fixture.context(1000);
    const execute = vi.fn(context.services.actions.execute);
    const review = vi.fn();
    const services = { ...context.services,
        actions: { execute, cloudSocialSchedule: { review, withdraw: async () => {} } },
    };
    await expect(actions[SOCIAL_ACTIONS.schedule].run({
        account, project, parts: [{ text: 'Ready to ship' }], scheduledAt: 2000,
    }, { ...context, services })).rejects.toMatchObject({ code: 'cloud_credential_missing' });
    expect(execute).not.toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
});

it('publishes the Broker targets together and returns each result in the reviewed order', async () => {
    const { context: createContext } = harness();
    const context = createContext(1000);
    const second = { ...account, accountId: 'bob' };
    const parts = [{ text: 'Ready to ship' }];
    const records: unknown[] = [];
    const publish = vi.fn(async ({ operationId }: { operationId: string }) => ({
        operationId, targets: [
            { entryDigest: 'a', reviewedPartsDigest: 'a-text', outcome: { status: 'published', posts: [{ id: 'alice-post', url: 'https://example.test/a' }], publishedAt: 1000 } },
            { entryDigest: 'b', reviewedPartsDigest: 'b-text', outcome: { status: 'failed', code: 'rate_limited' } },
        ],
    }));
    const services = {
        ...context.services,
        storage: { account: { collection: () => ({ put: async (value: unknown) => { records.push(value); } }) } },
        actions: { ...context.services.actions, cloudSocialSchedule: { publish, review: vi.fn(), withdraw: vi.fn() } },
    } as unknown as PluginAccountActionContext['services'];
    await expect(actions[SOCIAL_ACTIONS.publish].run({ targets: [
        { account, parts }, { account: second, parts },
    ] }, { ...context, services })).resolves.toMatchObject({ targets: [
        { account, outcome: { status: 'published', posts: [{ id: 'alice-post' }] } },
        { account: second, outcome: { status: 'failed', cause: { code: 'rate_limited' } } },
    ] });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(records).toHaveLength(2);
});

it('reports the Broker result when the Computer refuses its half of a mixed publish', async () => {
    const context = harness().context(1000);
    const ordinary = { ...account, accountId: 'ordinary' };
    const parts = [{ text: 'Ready to ship' }];
    const execute = vi.fn(async () => { throw new PluginError({ code: 'machine_unavailable' }); });
    const publish = vi.fn(async ({ operationId }: { operationId: string }) => ({
        operationId, targets: [{ entryDigest: 'a', reviewedPartsDigest: 'a-text',
            outcome: { status: 'published', posts: [{ id: 'alice-post', url: 'https://example.test/a' }] } }],
    }));
    const services = {
        ...context.services,
        storage: { account: { collection: () => ({ put: async () => {} }) } },
        actions: { execute, cloudSocialSchedule: { publish, review: vi.fn(), withdraw: vi.fn() } },
    } as unknown as PluginAccountActionContext['services'];
    await expect(actions[SOCIAL_ACTIONS.publish].run({ targets: [
        { account: ordinary, parts }, { account, parts },
    ] }, { ...context, services })).resolves.toMatchObject({ targets: [
        { account: ordinary, outcome: { status: 'failed', cause: { code: 'machine_unavailable' } } },
        { account, outcome: { status: 'published', posts: [{ id: 'alice-post' }] } },
    ] });
    expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ localId: SOCIAL_ACTIONS.publishOnComputer }),
        { targets: [{ account: ordinary, parts }] }, expect.anything());
    expect(publish).toHaveBeenCalledTimes(1);
});

it.each([SOCIAL_ACTIONS.publish, SOCIAL_ACTIONS.schedule] as const)(
    'refuses a Broker account without an App signer before %s reaches a Computer',
    async actionId => {
        const fixture = harness();
        const context = fixture.context(1000);
        const execute = vi.fn(async () => { throw new Error('Unexpected Computer action'); });
        const services = {
            ...context.services,
            actions: { execute },
            connectedAccounts: { ...context.services.connectedAccounts,
                getBinding: async () => ({ account, secretLocation: 'broker' as const }) },
        } as unknown as PluginInvocationContext['services'];
        const parts = [{ text: 'Ready to ship' }];
        const result = actionId === SOCIAL_ACTIONS.publish
            ? actions[actionId].run({ account, parts }, { ...context, services })
            : actions[actionId].run({ account, project, siteId: 'site-1', parts, scheduledAt: 2000 }, { ...context, services });
        await expect(result).rejects.toMatchObject({ code: 'broker_signer_unavailable' });
        expect(execute).not.toHaveBeenCalled();
        expect(fixture.materialize).not.toHaveBeenCalled();
        expect(fixture.cloudPosts.size).toBe(0);
    },
);
