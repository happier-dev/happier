import { expect, it, onTestFinished, vi } from 'vitest';
import { createInMemoryAccountCollection, PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/plugin-sdk/collections';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { SOCIAL_SCHEDULED_POST_ACTION_V1, type ActionExecutionOptions } from '@happier-dev/plugin-sdk/actions';
import type { ProtocolJsonValue as JsonValue } from '@happier-dev/plugin-sdk/protocol';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { evaluateWorkflowCondition, materializeWorkflowStepInput } from '../../../../apps/cli/src/daemon/workflows/input.js';
import { normalizePluginWorkflowContributionV1 } from '@happier-dev/protocol/workflows/workflowPluginSourceV1';
import { SOCIAL_ACTIONS } from './actionIds.js';
import { socialDrafts } from './drafts.js';
import * as social from './manifest.js';
import { scheduledPosts } from './postRecords.js';
import { SOCIAL_WEEKLY_PROPOSALS } from './proposals.js';

const day = 86_400_000;
const now = Date.now();
const alice = { service: { pluginId: social.manifest.id, localId: 'bluesky' }, accountId: 'alice' };
const bob = { service: { pluginId: social.manifest.id, localId: 'x' }, accountId: 'bob' };

async function fixture(seoInstalled = true, learning?: { placement: 'machine' | 'cloud'; body?: string; otherBody?: string }) {
    const posts = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: social.manifest.id }).collection;
    const drafts = createInMemoryAccountCollection({ definition: socialDrafts, pluginId: social.manifest.id }).collection;
    const effects: unknown[] = [];
    const execute = vi.fn(async (action: string | { pluginId: string; localId: string }, input: unknown, options?: ActionExecutionOptions) => {
        if (action === 'workflow.trigger.list') {
            expect(input).toEqual({ workflow: 'plugin:happier.social/social-weekly-learning' });
            return { sets: learning ? [{ automationId: 'learning-schedule' },
                ...(learning.otherBody ? [{ automationId: 'other-schedule' }, { automationId: 'no-runs' }] : [])] : [] };
        }
        if (action === 'workflow.run.list') {
            expect(input).toMatchObject({ origin: 'automation', states: ['succeeded'], limit: 1 });
            const { automationId, order } = input as { automationId: string; order?: string };
            if (automationId === 'no-runs') return { runs: [] };
            const id = order === 'finished_at' ? automationId : 'earlier-finished-run';
            return { runs: [{ id, machineId: (learning?.placement === 'cloud') === (automationId === 'learning-schedule') ? null : 'learning-machine' }] };
        }
        if (action === 'workflow.run.get') {
            const { runId } = input as { runId: string };
            if (runId === 'earlier-finished-run') return { result: { artifactId: 'earlier-takeaways', posts: 1 } };
            return { result: { artifactId: runId === 'other-schedule' ? 'other-artifact' : 'learning-artifact', posts: 1 } };
        }
        if (action === 'artifact.create' && learning) {
            learning.body = (input as { body: string }).body;
            return { artifactId: 'learning-artifact' };
        }
        if (action === 'artifact.get') {
            const { artifactId } = input as { artifactId: string };
            if (artifactId === 'earlier-takeaways') return { artifact: { body: 'Earlier takeaways' } };
            return { artifact: { body: artifactId === 'other-artifact' ? learning?.otherBody : learning?.body } };
        }
        if (action === SOCIAL_SCHEDULED_POST_ACTION_V1.list) { options?.cloudSocialPost?.openedPage?.({ rows: [] }); return { count: 0 }; }
        if (typeof action !== 'string' && action.localId === SOCIAL_ACTIONS.metrics) return { status: 'available', counts: { likes: 7 } };
        if (typeof action !== 'string' && action.pluginId === 'happier.seo') {
            if (!seoInstalled) throw new PluginError({ code: 'action_not_found' });
            return { items: [{ id: 'phrases', name: 'Phrases', terms: [{ id: 'term', keyword: 'local first notes' }] },
                { id: 'other', name: 'Other', terms: [{ id: 'term', keyword: 'unrelated' }] }], nextCursor: null };
        }
        effects.push(action);
        return {};
    });
    const host = await createPluginTestkit({ manifest: social.manifest, module: social.plugin, services: {
        storage: { account: { collection: ({ id }: { id: string }) => id === 'drafts' ? drafts : posts } }, actions: { execute },
    } as never });
    onTestFinished(() => host.dispose());
    const publish = (id: string, age: number, text: string, account: typeof alice, campaign?: string) => posts.put({
        id, account, scheduledAt: now - age * day, parts: [{ text }], automationId: null,
        ...(campaign ? { campaign, keywordListIds: ['phrases'] } : {}),
        outcome: { status: 'published', publishedAt: now - age * day, posts: [{ id, url: `https://social.example/${id}` }] },
    }, { expectedRevision: 'absent' });
    const run = (id: string, input: JsonValue) => host.invokeAction(id, input);
    const saved = async () => (await drafts.query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc' })).rows.map(row => row.value);
    return { publish, run, saved, drafts, posts, effects };
}
type Context = { posts: number; targets: JsonValue; campaigns: JsonValue; takeaways: string; drafts: JsonValue };

it('stores next week’s proposals as drafts marked Proposed, and schedules, publishes and writes nothing else', async () => {
    const account = await fixture();
    await account.publish('launch', 5, 'Lumen 1.43 ships today.', alice, 'lumen');
    await account.publish('launch-x', 5, 'Lumen 1.43 is out.', bob, 'lumen');
    await account.publish('tip', 2.5, 'Tip: press N.', alice);
    await account.publish('old', 40, 'Too old to learn from.', bob);
    await account.drafts.put({ id: 'mine', text: 'My own idea', accounts: [] }, { expectedRevision: 'absent' });

    const context = await account.run(SOCIAL_ACTIONS.proposalsRead, {}) as Context;
    expect(context).toMatchObject({ posts: 3, drafts: ['My own idea'], takeaways: expect.stringContaining('likes 7') });
    expect(context.campaigns).toEqual(expect.arrayContaining([
        { campaign: 'lumen', networks: expect.arrayContaining(['bluesky', 'x']), keywords: ['local first notes'],
            posts: expect.arrayContaining(['Lumen 1.43 ships today.', 'Lumen 1.43 is out.']) },
        { campaign: '', networks: ['bluesky'], keywords: [], posts: ['Tip: press N.'] },
    ]));
    expect(JSON.stringify(context)).not.toContain('Too old');

    await account.run(SOCIAL_ACTIONS.proposalsSave, { targets: context.targets, proposals: [
        { campaign: 'lumen', text: 'What changed in Lumen 1.43' }, { campaign: '', text: 'Tip: press K.' },
        { campaign: 'never-used', text: '\n For no known account ' }, { campaign: 'lumen', text: ' \n' }, { campaign: '', text: '' },
    ] });
    const proposed = (await account.saved()).filter(draft => draft.id !== 'mine');
    expect(proposed).toEqual(expect.arrayContaining([
        { id: expect.any(String), text: 'What changed in Lumen 1.43', proposed: true, campaign: 'lumen', keywordListIds: ['phrases'],
            accounts: expect.arrayContaining([alice, bob]) },
        { id: expect.any(String), text: 'Tip: press K.', proposed: true, accounts: [alice] },
        { id: expect.any(String), text: 'For no known account', proposed: true, accounts: [] },
    ]));
    expect(proposed).toHaveLength(3);
    expect(account.effects).toEqual([]);
});

it('builds proposal history from confirmed parts and their destinations', async () => {
    const account = await fixture();
    const publishedAt = now - 5 * day;
    await account.posts.put({
        id: 'partial', account: alice, campaign: 'release', scheduledAt: publishedAt, automationId: null,
        parts: [{ text: 'Confirmed opening' }, { text: 'Unsent thread tail' }],
        outcome: { status: 'partial', publishedAt, posts: [{ id: 'first', url: 'https://social.example/first' }], failedIndex: 1 },
    }, { expectedRevision: 'absent' });
    await account.posts.put({
        id: 'failed', account: bob, campaign: 'unconfirmed', scheduledAt: publishedAt, automationId: null,
        parts: [{ text: 'Unconfirmed post' }], outcome: { status: 'failed', publishedAt, posts: [] },
    }, { expectedRevision: 'absent' });

    const context = await account.run(SOCIAL_ACTIONS.proposalsRead, {}) as Context;
    expect(context).toMatchObject({
        posts: 1,
        campaigns: [{ campaign: 'release', networks: ['bluesky'], keywords: [], posts: ['Confirmed opening'] }],
        targets: [{ campaign: 'release', accounts: [alice], keywordListIds: [] }],
    });
});

it.each(['machine', 'cloud'] as const)('uses the current revision of the Artifacts from multiple learning schedules, starting with a %s run', async placement => {
    const learning: { placement: 'machine' | 'cloud'; body?: string; otherBody: string } = { placement,
        otherBody: 'An editor added: show a concrete example.' };
    const account = await fixture(true, learning);
    await account.publish('launch', 2.5, 'Lumen 1.43 is out.', alice, 'lumen');
    if (placement === 'machine') {
        await expect(account.run(SOCIAL_ACTIONS.weeklyLearning, { campaign: 'lumen' })).resolves.toMatchObject({ artifactId: 'learning-artifact' });
    } else {
        learning.body = '# Weekly Social takeaways: lumen';
    }
    learning.body += '\nThe readers asked for a short migration walkthrough.';
    const { definition } = normalizePluginWorkflowContributionV1(
        social.manifest.contributes.workflows?.find(({ id }) => id === SOCIAL_WEEKLY_PROPOSALS), social.manifest.id);
    const [context, propose] = definition.blocks;
    if (context?.kind !== 'action' || propose?.kind !== 'if') throw new Error('Unexpected weekly proposal Workflow');
    const [write] = propose.then;
    if (write?.kind !== 'step') throw new Error('Missing proposal Agent step');

    const input = await account.run(SOCIAL_ACTIONS.proposalsRead, {});
    expect(input).toMatchObject({ posts: 1, campaigns: [{ campaign: 'lumen' }] });
    const runtime = {
        inputs: {},
        resolveResult: async ({ blockId }: { blockId: string }) => {
            if (blockId !== context.id) throw new Error('Unexpected proposal input producer');
            return input as JsonValue;
        },
        resolveWorkspace: async () => { throw new Error('Proposal inputs do not need a workspace'); },
    };
    await expect(evaluateWorkflowCondition(propose.when, runtime)).resolves.toBe(true);
    const prompt = await materializeWorkflowStepInput({ document: write.document, references: write.input, runtime });
    const { takeaways } = input as { takeaways: string };
    expect(takeaways).toContain(learning.body);
    expect(takeaways).toContain('# Weekly Social takeaways: lumen\n');
    expect(takeaways).toContain(learning.otherBody);
    expect(prompt.values).toContain(takeaways);
    // Today's numbers stay beside the saved text.
    expect(takeaways.split('# Weekly Social takeaways')).toHaveLength(3);
});

it('reads its context without the SEO plugin', async () => {
    const account = await fixture(false);
    await account.publish('launch', 5, 'Lumen 1.43 ships today.', alice, 'lumen');
    await expect(account.run(SOCIAL_ACTIONS.proposalsRead, {})).resolves.toMatchObject({ campaigns: [{ campaign: 'lumen', keywords: [] }] });
});

it('is a bundled Workflow that asks an Agent only when there is something to learn from, and never schedules or publishes', () => {
    const { definition } = normalizePluginWorkflowContributionV1(
        social.manifest.contributes.workflows?.find(({ id }) => id === SOCIAL_WEEKLY_PROPOSALS), social.manifest.id);
    const [read, propose] = definition.blocks;
    expect(read).toMatchObject({ kind: 'action', actionId: 'happier.social/actions/proposals/read' });
    expect(propose).toMatchObject({ kind: 'if', then: [
        { kind: 'step', execution: { permissionMode: 'read-only' }, result: { kind: 'json' } },
        { kind: 'action', actionId: 'happier.social/actions/proposals/save' },
    ] });
    expect(definition.blocks).toHaveLength(2);
});
