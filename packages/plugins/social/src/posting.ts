import { randomUUID } from 'node:crypto';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, parseQualifiedPluginActionId } from '@happier-dev/plugin-sdk/actions';
import { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/plugin-sdk/collections';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1, TELEMETRY_EVENTS_TREND_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/database';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { SOCIAL_GRANT_KEY } from './accounts.js';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID, SOCIAL_PURPOSE } from './actionIds.js';
import { draftInput, resolveDraft, type DraftOverrides } from './postDraft.js';
import { hashParts, localParts, requireMediaDigest } from './media.js';
import { hashContent } from './postHash.js';
import { collection, recordedPosts, recordPublication, type StoredPart } from './postRecords.js';
import { openNativeProvider, publishThread, validateParts } from './providers.js';
import { nativeProviders } from './providerRegistry.js';
import { postingAccountProfile, replyPage } from './providerProtocol.js';
import { contributedDescriptors, openContributedProvider } from './contributedProviders.js';
import { asObject, refusal, type Adapter, type Replies, type Transport } from './providers/contract.js';
import { readBlueskyPostMetrics } from './providers/bluesky.js';
import { composeAccount, exactComposeAccount, type PublishComposeInput } from './composePublication.js';

type DraftPart = StoredPart;

export type ProviderOperand = { contributedAccount?: QualifiedConnectedAccountRef; account?: unknown };
export async function selectedAccount(context: PluginInvocationContext, input: ProviderOperand = {}): Promise<QualifiedConnectedAccountRef> {
    if (input.contributedAccount) {
        if (input.account !== undefined || input.contributedAccount.service.pluginId === SOCIAL_PLUGIN_ID) throw refusal('invalid_input');
        return input.contributedAccount;
    }
    const binding = await context.services.connectedAccounts.getBinding(SOCIAL_PURPOSE, { signal: context.signal });
    if (!binding || binding.account.service.pluginId !== SOCIAL_PLUGIN_ID) throw refusal('reconnect_required');
    return binding.account;
}

export async function provider(context: PluginInvocationContext, account: Awaited<ReturnType<typeof selectedAccount>>): Promise<Adapter> {
    if (account.service.pluginId !== SOCIAL_PLUGIN_ID) return openContributedProvider(context, account);
    const { connectedAccounts, http } = context.services;
    const { signal } = context;
    const material = await connectedAccounts.materialize(SOCIAL_PURPOSE, { kind: 'environment', keys: [SOCIAL_GRANT_KEY] }, {
        signal, expectedAccount: account,
    });
    if (material.kind !== 'environment' || !material.env[SOCIAL_GRANT_KEY]) throw refusal('reconnect_required');
    return openNativeProvider(account.service.localId, material.env[SOCIAL_GRANT_KEY], { http, signal });
}

export async function listProviders(_input: unknown, context: PluginInvocationContext) {
    return { providers: [
        ...nativeProviders.map(descriptor => ({ ...descriptor, service: { pluginId: SOCIAL_PLUGIN_ID, localId: descriptor.id } })),
        ...await contributedDescriptors(context),
    ] };
}

export async function accountInfo(input: ProviderOperand, context: PluginInvocationContext) {
    const adapter = await provider(context, await selectedAccount(context, input));
    const { provider: name, handle, displayName, profileUrl, constraints } = adapter.info;
    return { provider: name, handle, displayName, profileUrl, constraints };
}

export async function accountInfoList(input: Readonly<{ targets: readonly ReturnType<typeof composeAccount.parse>[] }>, context: PluginInvocationContext) {
    const { services, signal } = context;
    // Each exact account keeps its own admission and refusal. One refused account cannot hide the others.
    const profiles = await Promise.allSettled(input.targets.map(async target => ({
        account: exactComposeAccount(target),
        info: postingAccountProfile.parse(await services.actions.execute({ pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.accountInfo }, target, { signal })),
    })));
    signal.throwIfAborted();
    return { accounts: profiles.flatMap(profile => profile.status === 'fulfilled' ? [profile.value] : []) };
}

export async function prepareContentHash(input: ProviderOperand & DraftOverrides & { parts: readonly DraftPart[] }, context: PluginInvocationContext) {
    const parts = input.overridesByAccount || input.overridesByNetwork
        ? resolveDraft(input.parts, input, await selectedAccount(context, input)) : input.parts;
    return { contentHash: hashContent(await hashParts(parts, await localParts(parts, context))) };
}

type ImmediatePublication = DraftOverrides & {
    parts: readonly DraftPart[]; contentHash?: string; campaign?: string; keywordListIds?: readonly string[]; publicToken?: string;
};

export async function publish(input: ProviderOperand & ImmediatePublication, context: PluginInvocationContext) {
    return publishToAccount(input, await selectedAccount(context, input), context, context.invocationId);
}

async function publishToAccount(
    input: ImmediatePublication, account: QualifiedConnectedAccountRef, context: PluginInvocationContext, key?: string,
) {
    const { contentHash, campaign, keywordListIds, publicToken } = input;
    const parts = resolveDraft(input.parts, input, account);
    requireMediaDigest(parts, contentHash);
    const id = randomUUID();
    const store = collection(context);
    const { invokedAtMs, signal } = context;
    const draft = await localParts(parts, context);
    const storedParts = await hashParts(parts, draft);
    if (contentHash !== undefined && hashContent(storedParts) !== contentHash) {
        throw refusal('content_hash_mismatch');
    }
    const outcome = await publishThread(() => provider(context, account), draft, [], { key: key ?? id, signal });
    const retainedParts = draftInput(storedParts);
    return recordPublication(outcome, invokedAtMs, receipt => store.put({
        id, account, parts: retainedParts, scheduledAt: invokedAtMs, automationId: null, outcome: receipt,
        ...(campaign === undefined ? {} : { campaign }), ...(keywordListIds === undefined ? {} : { keywordListIds }),
        ...(publicToken === undefined ? {} : { publicToken }),
        ...(contentHash === undefined ? {} : { contentHash: hashContent(retainedParts) }),
    }, { expectedRevision: 'absent', signal }));
}

export async function publishCompose(input: PublishComposeInput, context: PluginInvocationContext) {
    context.signal.throwIfAborted();
    const { targets: requested, ...metadata } = input;
    // Each target owns an independent account, receipt row, and `${invocationId}:${index}` idempotency key.
    const settled = await Promise.allSettled(requested.map(async (target, index) => {
        context.signal.throwIfAborted();
        const account = 'account' in target ? target.account : target.contributedAccount;
        const key = context.invocationId === undefined ? undefined : `${context.invocationId}:${index}`;
        const outcome = await publishToAccount({ ...metadata, parts: target.parts,
            ...(target.contentHash === undefined ? {} : { contentHash: target.contentHash }) }, exactComposeAccount(target), context, key);
        return { account, outcome };
    }));
    context.signal.throwIfAborted();
    const targets = settled.map((result, index) => {
        if (result.status === 'fulfilled') return result.value;
        const target = requested[index]!;
        const account = 'account' in target ? target.account : target.contributedAccount;
        const error = result.reason;
        const cause = isPluginError(error) ? { code: error.code,
            ...(error.details === undefined ? {} : { details: error.details }) } : { code: 'action_failed' };
        return { account, outcome: { status: 'failed' as const, cause } };
    });
    return { targets };
}

export async function replies(input: ProviderOperand & { postId: string; cursor?: string }, context: PluginInvocationContext) {
    const adapter = await provider(context, await selectedAccount(context, input));
    return readReplies(adapter, input.postId, input.cursor);
}

function readReplies(adapter: Adapter, postId: string, cursor?: string) {
    if (!adapter.listReplies || !adapter.info.constraints.replyReadSupported) throw refusal('unsupported_by_provider');
    return adapter.listReplies(postId, cursor);
}

type InboxTarget = { scheduledPostId: string; account: QualifiedConnectedAccountRef; postId: string; postUrl: string };
type InboxItem = InboxTarget & (
    | { status: 'available'; replies: Replies['items']; nextCursor: Replies['nextCursor'] }
    | { status: 'unavailable'; code: string }
);

const MAX_REPLIES_INBOX_CONCURRENCY = 6;

export async function repliesInbox(input: ProviderOperand & { cursor?: string }, context: PluginInvocationContext) {
    const { services, signal } = context;
    const account = input.account !== undefined || input.contributedAccount ? await selectedAccount(context, input) : undefined;
    const page = await collection(context).query({
        index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc', cursor: input.cursor,
    }, { signal });
    const tasks: InboxTarget[] = [];
    const publications = [];
    for (const { value } of page.rows) {
        if (account && !sameQualifiedConnectedAccountRef(account, value.account)) continue;
        const receipt = asObject(value.outcome);
        const posts = recordedPosts(receipt);
        if (posts.length === 0) continue;
        const { id, scheduledAt, automationId } = value;
        publications.push({
            id, account: value.account, scheduledAt, automationId,
            parts: value.parts.slice(0, posts.length).map(({ text }) => ({ text })),
            outcome: { status: 'published' as const, publishedAt: typeof receipt.publishedAt === 'number' ? receipt.publishedAt : scheduledAt, posts },
        });
        for (const post of posts) {
            tasks.push({ scheduledPostId: value.id, account: value.account, postId: post.id, postUrl: post.url });
        }
    }
    if (tasks.length === 0) return { items: [], publications, nextCursor: page.nextCursor ?? null };

    let adapter: Promise<Adapter> | undefined;
    const items = new Array<InboxItem>(tasks.length);
    const concurrency = Math.min(MAX_REPLIES_INBOX_CONCURRENCY, tasks.length);
    let nextIndex = 0;
    let fatalError: unknown = undefined;
    let hasFatalError = false;

    async function worker() {
        while (!hasFatalError) {
            signal.throwIfAborted();
            const index = nextIndex++;
            if (index >= tasks.length) return;
            const source = tasks[index]!;
            try {
                let result: Replies;
                if (account) {
                    adapter ??= provider(context, account);
                    result = await readReplies(await adapter, source.postId);
                } else {
                    const operand = source.account.service.pluginId === SOCIAL_PLUGIN_ID ? 'account' : 'contributedAccount';
                    const read = await services.actions.execute({ pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.repliesList },
                        { [operand]: source.account, postId: source.postId }, { signal });
                    if (isPluginActionApprovalRequestCreated(read)) throw refusal('approval_required');
                    result = replyPage.parse(read);
                }
                items[index] = { ...source, status: 'available' as const, replies: result.items, nextCursor: result.nextCursor };
            } catch (error) {
                signal.throwIfAborted();
                if (!isPluginError(error)) {
                    if (!hasFatalError) {
                        hasFatalError = true;
                        fatalError = error;
                    }
                    throw error;
                }
                items[index] = { ...source, status: 'unavailable' as const, code: error.code };
            }
        }
    }

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    if (hasFatalError) throw fatalError;
    return { items, publications, nextCursor: page.nextCursor ?? null };
}

export async function reply(input: ProviderOperand & {
    postId: string; parentCommentId?: string; part: DraftPart; contentHash?: string;
}, context: PluginInvocationContext) {
    const { postId, parentCommentId, part, contentHash } = input;
    const account = await selectedAccount(context, input);
    requireMediaDigest([part], contentHash);
    const adapter = await provider(context, account);
    if (!adapter.reply || adapter.info.constraints.replyWriteSupported === false) throw refusal('unsupported_by_provider');
    const draft = await localParts([part], context);
    const hashed = await hashParts([part], draft);
    if (contentHash !== undefined && contentHash !== hashContent(hashed)) throw refusal('content_hash_mismatch');
    const [prepared] = draft;
    validateParts(adapter, [prepared!]);
    return adapter.reply(parentCommentId ?? postId, prepared!, parentCommentId === undefined ? undefined : postId, context.invocationId);
}

type TelemetrySource = { serverId: string; environmentId: string };
type SiteVisits = { status: 'available'; count: number } | { status: 'unavailable'; code?: string };
type PublishedMetrics = { siteVisits: SiteVisits } & (
    | { status: 'unsupported' }
    | { status: 'available'; asOf: number; counts: Record<string, number> }
);
const trendAction = parseQualifiedPluginActionId(TELEMETRY_EVENTS_TREND_ACTION_ID_V1)!;
const unavailableVisits = { status: 'unavailable' } as const;

async function siteVisits(
    input: { postId: string; scheduledPostId?: string; telemetry?: TelemetrySource },
    context: PluginInvocationContext, account: QualifiedConnectedAccountRef,
): Promise<SiteVisits> {
    const { scheduledPostId, telemetry, postId } = input;
    const { services, signal, invokedAtMs } = context;
    if (!scheduledPostId || !telemetry || !services.actions?.execute) return unavailableVisits;
    const row = (await collection(context).get(scheduledPostId, { signal }))?.value;
    if (!row?.publicToken || !sameQualifiedConnectedAccountRef(account, row.account)) return unavailableVisits;
    const receipt = asObject(row.outcome);
    const { publishedAt } = receipt;
    if (typeof publishedAt !== 'number' || publishedAt > invokedAtMs ||
        !recordedPosts(receipt).some(post => post.id === postId)) return unavailableVisits;
    const until = invokedAtMs + 1;
    try {
        // Referral channels groups every pageview in the environment. The trend
        // Action accepts the campaign filter needed to attribute this post.
        const read = await services.actions.execute(trendAction, {
            ...telemetry, since: publishedAt, until, bucketMs: until - publishedAt,
            event: '$pageview', filters: [{ kind: 'utm_campaign', operator: 'is', value: row.publicToken }],
        }, { signal });
        const parsed = TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.result.safeParse(read);
        return parsed.success ? { status: 'available' as const, count: parsed.data.totalEvents } : unavailableVisits;
    } catch (error) {
        signal.throwIfAborted();
        if (!isPluginError(error)) throw error;
        return { ...unavailableVisits, code: error.code };
    }
}

/** The caller carries an admitted Social account. A public read uses no publication credential. */
export async function readAdmittedPublicPostMetrics(account: QualifiedConnectedAccountRef, postId: string, transport: Transport) {
    if (account.service.pluginId !== SOCIAL_PLUGIN_ID || account.service.localId !== 'bluesky') return { status: 'unsupported' } as const;
    return { status: 'available', ...await readBlueskyPostMetrics(postId, account.accountId, transport) } as const;
}

export async function publishedMetrics(
    input: ProviderOperand & { postId: string; scheduledPostId?: string; telemetry?: TelemetrySource }, context: PluginInvocationContext,
): Promise<PublishedMetrics> {
    const account = await selectedAccount(context, input);
    const readProviderMetrics = async () => {
        const result = await readAdmittedPublicPostMetrics(account, input.postId, { http: context.services.http, signal: context.signal });
        if (result.status === 'available') return result;
        const adapter = await provider(context, account);
        return adapter.readPostMetrics
            ? { status: 'available' as const, ...await adapter.readPostMetrics(input.postId) }
            : result;
    };
    const [metrics, visits] = await Promise.all([readProviderMetrics(), siteVisits(input, context, account)]);
    return { ...metrics, siteVisits: visits };
}
