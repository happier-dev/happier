import { createHash, randomUUID } from 'node:crypto';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { sanitizeAnalyticsCampaignLabel } from '@happier-dev/analytics/attribution';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { deploymentProductAnalyticsReader, TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type { ProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import { seoCollectorAnalyticsReadRef } from '@happier-dev/seo-protocol/v1';
import { SOCIAL_GRANT_KEY } from './accounts.js';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID, SOCIAL_PURPOSE } from './actionIds.js';
import { draftInput } from './postDraft.js';
import { hashParts, localParts, requireMediaDigest } from './media.js';
import { hashContent } from './postHash.js';
import { brokerTextPublicationOutcome, collection, readScheduledPostHistoryPage, recordedPosts, recordedPublicationTime, recordPublication, savedPost, type SavedPostValue, type StoredPart } from './postRecords.js';
import { openNativeProvider, publishThread, validateParts } from './providers.js';
import { nativeProvider, nativeProviders } from './providerRegistry.js';
import { postingAccountProfile, replyPage } from './providerProtocol.js';
import { contributedDescriptors, openContributedProvider, readContributedPostMetrics } from './contributedProviders.js';
import { asObject, refusal, type Adapter, type Replies, type Transport } from './providers/contract.js';
import { composeAccount, exactComposeAccount, type previewPublicationInput, type PublishComposeInput } from './composePublication.js';
import { readAuthorizedSite } from './siteSelection.js';
import { hasPublicationLink, tagGrowthLinks } from './utm.js';
import { readBlueskyPostMetrics } from './providers/bluesky.js';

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

export async function prepareContentHash({ parts }: { parts: readonly DraftPart[] }, context: PluginInvocationContext) {
    return { contentHash: hashContent(await hashParts(parts, await localParts(parts, context))) };
}

export async function previewPublication(
    input: ReturnType<typeof previewPublicationInput.parse>, context: PluginInvocationContext,
): Promise<ProtocolJsonValue> {
    if ('parts' in input) {
        const { parts, tracking } = input;
        return { parts: tracking ? parts.map(part => ({ ...part, text: tagGrowthLinks(part.text, tracking) })) : parts };
    }
    const { targets, siteId, ...metadata } = input;
    const site = await readAuthorizedSite(siteId, context);
    return { ...metadata, attributionSiteId: site.id, targets: targets.map(target => {
        const account = exactComposeAccount(target);
        const publicToken = target.publicToken ?? `post.${randomUUID().replaceAll('-', '.')}`;
        if (sanitizeAnalyticsCampaignLabel(publicToken) !== publicToken) throw refusal('invalid_input');
        const parts = target.parts.map(part => ({
            ...part,
            text: tagGrowthLinks(part.text, { site: site.baseUrl, network: account.service.localId, publicToken }),
        }));
        return { ...target, parts, publicToken,
            ...(target.contentHash === undefined ? {} : { contentHash: hashContent(parts) }),
        };
    }) };
}

type ImmediatePublication = {
    parts: readonly DraftPart[]; contentHash?: string; campaign?: string; keywordListIds?: readonly string[]; publicToken?: string;
    attributionSiteId?: string;
};

export async function publish(input: ProviderOperand & ImmediatePublication, context: PluginInvocationContext) {
    return publishToAccount(input, await selectedAccount(context, input), context, context.invocationId);
}

function brokerPublicationId(key: string) {
    const bytes = createHash('sha256').update('happier.social/broker-publication/v1\0').update(key).digest();
    bytes[6] = (bytes[6]! & 0x0f) | 0x80;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = bytes.subarray(0, 16).toString('hex');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

async function publishToAccount(
    input: ImmediatePublication, account: QualifiedConnectedAccountRef, context: PluginInvocationContext, key?: string,
) {
    const { parts, contentHash, campaign, keywordListIds, publicToken, attributionSiteId } = input;
    requireMediaDigest(parts, contentHash);
    const id = randomUUID();
    const store = collection(context);
    const { invokedAtMs, signal } = context;
    const draft = await localParts(parts, context);
    const storedParts = await hashParts(parts, draft);
    if (contentHash !== undefined && hashContent(storedParts) !== contentHash) {
        throw refusal('content_hash_mismatch');
    }
    const service = context.services.connectedAccounts;
    const broker = account.service.pluginId === SOCIAL_PLUGIN_ID ? await service.runBrokerOperation?.({
        purpose: SOCIAL_PURPOSE, account, operationId: key ? brokerPublicationId(key) : id,
        ...(draft.some(part => part.article || part.media?.length) ? {} : { input: { parts: draft.map(({ text }) => ({ text })) } }),
    }, { signal }) : undefined;
    const brokerOutcome = broker?.kind === 'broker' ? brokerTextPublicationOutcome.parse(broker.result) : null;
    const outcome = brokerOutcome ? { ...brokerOutcome, posts: [...brokerOutcome.posts] }
        : await publishThread(() => provider(context, account), draft, [], { key: key ?? id, signal });
    const retainedParts = draftInput(storedParts);
    return recordPublication(outcome, invokedAtMs, receipt => store.put({
        id, account, parts: retainedParts, scheduledAt: invokedAtMs, automationId: null,
        outcome: receipt,
        ...(attributionSiteId === undefined ? {} : { attributionSiteId }),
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
            ...(target.publicToken === undefined ? {} : { publicToken: target.publicToken }),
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
    const tasks: InboxTarget[] = [];
    const publications = [];
    let nextCursor: string | null = input.cursor ?? null;
    // Machine history comes before Home history, so continue until a page holds a published post.
    do {
        const page = await readScheduledPostHistoryPage(nextCursor ?? undefined, context);
        if (isPluginActionApprovalRequestCreated(page)) throw refusal('approval_required');
        nextCursor = page.nextCursor;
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
    } while (tasks.length === 0 && nextCursor !== null);
    if (tasks.length === 0) return { items: [], publications, nextCursor };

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
    return { items, publications, nextCursor };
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

export type SiteVisits = { status: 'available'; count: number; asOf: number; observedEntries?: number;
    goals: readonly { event: string; count: number }[] }
    | { status: 'goal_required' }
    | { status: 'unavailable'; code?: string };
type PublishedMetrics = { siteVisits: SiteVisits } & (
    | { status: 'unsupported' }
    | { status: 'failed'; code: string }
    | { status: 'available'; asOf: number; counts: Record<string, number> }
);
const unavailableVisits = { status: 'unavailable' } as const;

type AttributedPost = { siteId: string; publicToken: string; publishedAt: number };

/** The saved link attribution of a published post, or null when its visits cannot be told apart. */
function attributedPost(row: SavedPostValue, before: number): AttributedPost | null {
    const publishedAt = recordedPublicationTime(row.outcome);
    const { publicToken, attributionSiteId } = row;
    if (!publicToken || !attributionSiteId || publishedAt === undefined || publishedAt > before) return null;
    // Without its own link in a part that went out, a post's visits are unknown, not zero.
    return row.parts.slice(0, recordedPosts(asObject(row.outcome)).length).some(part => hasPublicationLink(part.text, publicToken))
        ? { siteId: attributionSiteId, publicToken, publishedAt } : null;
}

type SiteAttribution = NonNullable<ReturnType<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1.referralChannels.input.parse>['attribution']>;
type SitePostWindow = Required<NonNullable<SiteAttribution['postWindows']>[number]>;
type SiteVisitSelection = Pick<SiteAttribution, 'postKeys'> & { postWindows?: SitePostWindow[] };

type SiteVisitReader = Readonly<{
    signal: AbortSignal;
    invokedAtMs: number;
    readSiteAnalytics(siteId: string, window: { since: number; until: number }, selection: SiteVisitSelection): Promise<unknown>;
}>;

function machineSiteVisitReader(context: PluginInvocationContext): SiteVisitReader {
    const { services, signal, invokedAtMs } = context;
    return { signal, invokedAtMs, async readSiteAnalytics(siteId, window, selection) {
        const site = await readAuthorizedSite(siteId, context);
        if (!site.environmentId) return null;
        const address = { serverId: site.serverId, environmentId: site.environmentId };
        const read = deploymentProductAnalyticsReader(services.actions, address, signal, {
            localMachineId: context.chosenMachine?.machineId, accountAction: seoCollectorAnalyticsReadRef,
        });
        return read({ operation: 'referralChannels', input: { ...address, ...window,
            attribution: { ...selection, goalEvents: site.conversionGoalEvent ? [site.conversionGoalEvent] : [] } } });
    } };
}

/** Visits by link key for posts of one Site, from one Analytics read. */
async function readSiteVisits(siteId: string, posts: readonly AttributedPost[], reader: SiteVisitReader) {
    const { signal, invokedAtMs } = reader;
    const every = (visits: SiteVisits) => () => visits;
    try {
        // A shared link has one measurable window, starting at its first publication.
        const firstPublications = new Map<string, AttributedPost>();
        for (const post of posts) {
            const first = firstPublications.get(post.publicToken);
            if (!first || post.publishedAt < first.publishedAt) firstPublications.set(post.publicToken, post);
        }
        const windows = [...firstPublications.values()].map(({ publicToken, publishedAt }) =>
            ({ postKey: publicToken, since: publishedAt }));
        const since = Math.min(...windows.map(window => window.since));
        const result = await reader.readSiteAnalytics(siteId, { since, until: invokedAtMs + 1 },
            windows.every(window => window.since === since)
                ? { postKeys: [...firstPublications.keys()] }
                : { postWindows: windows });
        if (result === null) return every(unavailableVisits);
        const parsed = TELEMETRY_ANALYTICS_SCHEMAS_V1.referralChannels.result.safeParse(result);
        if (!parsed.success) return every({ ...unavailableVisits, code: 'analytics_result_unavailable' });
        const attribution = parsed.data.attribution;
        if (!attribution) return every(unavailableVisits);
        const { since: measuredSince, lastEntryAt, observedEntries } = attribution;
        const byToken = new Map(attribution.posts.map(post => [post.postKey, post]));
        return (post: AttributedPost): SiteVisits => {
            const { publicToken, publishedAt } = post;
            if (firstPublications.get(publicToken) !== post) return unavailableVisits;
            const measured = byToken.get(publicToken);
            const sameWindow = publishedAt === measuredSince;
            // Older Analytics responses only establish coverage for the whole window.
            const covered = lastEntryAt === undefined ? sameWindow && observedEntries > 0 : lastEntryAt >= publishedAt;
            if (!measured || (measured.siteClicks === 0 && !covered)) return unavailableVisits;
            return { status: 'available', count: measured.siteClicks, asOf: invokedAtMs,
                ...(sameWindow ? { observedEntries } : {}), goals: measured.goals };
        };
    } catch (error) {
        signal.throwIfAborted();
        if (!isPluginError(error)) throw error;
        return every({ ...unavailableVisits, code: error.code });
    }
}

async function siteVisits(
    { scheduledPostId, postId }: { postId: string; scheduledPostId?: string },
    context: PluginInvocationContext, account: QualifiedConnectedAccountRef,
): Promise<SiteVisits> {
    if (!scheduledPostId) return unavailableVisits;
    try {
        const { value: row } = await savedPost(scheduledPostId, context);
        const post = attributedPost(row, context.invokedAtMs);
        if (!post || !sameQualifiedConnectedAccountRef(account, row.account)
            || !recordedPosts(asObject(row.outcome)).some(({ id }) => id === postId)) return unavailableVisits;
        return (await readSiteVisits(post.siteId, [post], machineSiteVisitReader(context)))(post);
    } catch (error) {
        context.signal.throwIfAborted();
        if (!isPluginError(error)) throw error;
        return { ...unavailableVisits, code: error.code };
    }
}

/** Site visits of several saved posts, with one Analytics read for each Site they link to. */
export async function readPostSiteVisits(rows: readonly SavedPostValue[], reader: SiteVisitReader) {
    const posts = rows.map(row => ({ id: row.id, post: attributedPost(row, reader.invokedAtMs) }));
    const bySite = new Map<string, NonNullable<(typeof posts)[number]['post']>[]>();
    for (const { post } of posts) {
        if (!post) continue;
        const group = bySite.get(post.siteId);
        if (group) group.push(post);
        else bySite.set(post.siteId, [post]);
    }
    const visits = new Map(await Promise.all([...bySite].map(async ([siteId, group]) =>
        [siteId, await readSiteVisits(siteId, group, reader)] as const)));
    return new Map<string, SiteVisits>(posts.map(({ id, post }) =>
        [id, post ? visits.get(post.siteId)!(post) : unavailableVisits]));
}

export function readMachinePostSiteVisits(rows: readonly SavedPostValue[], context: PluginInvocationContext) {
    return readPostSiteVisits(rows, machineSiteVisitReader(context));
}

export async function publishedSiteVisits({ scheduledPostIds }: { scheduledPostIds: readonly string[] }, context: PluginInvocationContext) {
    const failed = new Map<string, SiteVisits>();
    const rows = (await Promise.all(scheduledPostIds.map(async scheduledPostId => {
        try {
            return [(await savedPost(scheduledPostId, context)).value];
        } catch (error) {
            context.signal.throwIfAborted();
            if (!isPluginError(error)) throw error;
            failed.set(scheduledPostId, { ...unavailableVisits, code: error.code });
            return [];
        }
    }))).flat();
    const visits = await readMachinePostSiteVisits(rows, context);
    return { items: scheduledPostIds.map(scheduledPostId => ({ scheduledPostId,
        siteVisits: visits.get(scheduledPostId) ?? failed.get(scheduledPostId) ?? unavailableVisits })) };
}

/** The caller carries an admitted Social account. A public read uses no publication credential. */
export async function readAdmittedPublicPostMetrics(account: QualifiedConnectedAccountRef, postId: string, transport: Transport) {
    if (account.service.pluginId !== SOCIAL_PLUGIN_ID || account.service.localId !== 'bluesky') return { status: 'unsupported' } as const;
    return { status: 'available', ...await readBlueskyPostMetrics(postId, account.accountId, transport) } as const;
}

export async function publishedMetrics(
    input: ProviderOperand & { postId: string; scheduledPostId?: string }, context: PluginInvocationContext,
): Promise<PublishedMetrics> {
    const account = await selectedAccount(context, input);
    const readProviderMetrics = async () => {
        if (account.service.pluginId !== SOCIAL_PLUGIN_ID) return readContributedPostMetrics(context, account, input.postId);
        if (!nativeProvider(account.service.localId)?.supportsMetrics) return { status: 'unsupported' } as const;
        const result = await readAdmittedPublicPostMetrics(account, input.postId, { http: context.services.http, signal: context.signal });
        if (result.status === 'available') return result;
        const adapter = await provider(context, account);
        return adapter.readPostMetrics
            ? { status: 'available' as const, ...await adapter.readPostMetrics(input.postId) }
            : result;
    };
    const [metrics, visits] = await Promise.allSettled([readProviderMetrics(), siteVisits(input, context, account)]);
    if (visits.status === 'rejected') throw visits.reason;
    if (metrics.status === 'fulfilled') return { ...metrics.value, siteVisits: visits.value };
    context.signal.throwIfAborted();
    // The visits our own Analytics counted do not depend on the network.
    if (!isPluginError(metrics.reason) || visits.value.status !== 'available') throw metrics.reason;
    return { status: 'failed', code: metrics.reason.code, siteVisits: visits.value };
}
