import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type { QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { SOCIAL_GRANT_KEY } from './accounts.js';
import { SOCIAL_PLUGIN_ID, SOCIAL_PURPOSE } from './actionIds.js';
import { findUnboundMedia } from './postDraft.js';
import { collection, hashBytes, hashContent, parts as partsSchema, recordPublication, type StoredAttachment, type StoredPart } from './postRecords.js';
import { publishThread, validateParts } from './providers.js';
import { openNativeProvider, nativeProviders } from './providerRegistry.js';
import { contributedDescriptors, openContributedProvider } from './contributedProviders.js';
import { refusal, type Adapter, type Media } from './providers/contract.js';

type DraftPart = ReturnType<typeof partsSchema.parse>[number];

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

const mediaTypes = new Map<string, Media['type']>([
    ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.mp4', 'video/mp4'],
]);

async function artifactBytes(attachment: StoredAttachment, context: PluginInvocationContext) {
    const { artifactId, artifactRevision, path } = attachment;
    if (!artifactId) throw refusal('media_file_missing', { path });
    let bytes: Uint8Array | undefined;
    const result = await context.services.actions.execute('artifact.get', { artifactId, revision: artifactRevision }, {
        signal: context.signal,
        artifactBinaryTransfer: { opened: (id, data) => { if (id === artifactId) bytes = data; } },
    });
    if (isPluginActionApprovalRequestCreated(result)) throw refusal('approval_required');
    if (!result.artifact || !bytes) throw refusal('media_file_missing', { path });
    return bytes;
}

type MediaProject = { machineId: string; directory: string };

async function publishArtifact(path: string, type: Media['type'], project: MediaProject, context: PluginInvocationContext) {
    return context.services.actions.execute('artifact.publish_from_file', {
        path: path.replaceAll('\\', '/'), mime: type,
        workspace: { machineId: project.machineId, rootPath: project.directory },
    }, { signal: context.signal });
}

export async function localParts(drafts: readonly StoredPart[], context: PluginInvocationContext, scheduled = false, project?: MediaProject) {
    const { fs } = context.services;
    const { signal } = context;
    return Promise.all(drafts.map(async part => ({
        text: part.text,
        article: part.article,
        media: await Promise.all((part.media ?? []).map(async attachment => {
            const { path, sha256: expectedHash } = attachment;
            const relativePath = path.replaceAll('\\', '/');
            const type = mediaTypes.get(posix.extname(relativePath).toLowerCase());
            if (!type) throw refusal('media_invalid');
            const file = { root: 'workspace' as const, relativePath };
            const missing = () => refusal(scheduled ? 'media_file_missing' : 'media_invalid', { path });
            let snapshot: Pick<StoredAttachment, 'artifactId' | 'artifactRevision'> | undefined;
            const fallback = async (error: unknown) => {
                if (isPluginError(error) && (error.code === 'plugin_fs_not_found' || error.code === 'plugin_fs_root_unavailable')) {
                    if (attachment.artifactId) return artifactBytes(attachment, context);
                    // App Pages can publish a file through the saved Automation's admitted workspace.
                    if (project && error.code === 'plugin_fs_root_unavailable') {
                        const saved = await publishArtifact(path, type, project, context);
                        if (isPluginActionApprovalRequestCreated(saved)) throw refusal('approval_required');
                        snapshot = { artifactId: saved.artifactId, artifactRevision: saved.revision };
                        return artifactBytes({ ...attachment, ...snapshot }, context);
                    }
                    throw missing();
                }
                throw error;
            };
            const stat = attachment.artifactId && attachment.artifactRevision
                ? await artifactBytes(attachment, context)
                : await fs.stat(file, { signal }).catch(fallback);
            if (!(stat instanceof Uint8Array) && stat.kind !== 'file') throw missing();
            const size = stat instanceof Uint8Array ? stat.byteLength : stat.size;
            let bytes = stat instanceof Uint8Array ? Promise.resolve(stat) : undefined;
            return {
                name: posix.basename(relativePath), type, size, altText: attachment.altText, snapshot,
                ...(attachment.artifactId && attachment.artifactRevision ? { artifact: {
                    artifactId: attachment.artifactId, revision: attachment.artifactRevision,
                } } : {}),
                async read(start: number, end: number) {
                    bytes ??= fs.readFile(file, { signal, maxBytes: size }).catch(error => {
                        if (expectedHash && isPluginError(error) && error.code === 'plugin_fs_too_large') {
                            throw refusal('media_changed', { path });
                        }
                        return fallback(error);
                    });
                    const data = await bytes;
                    if (data.byteLength !== size) throw expectedHash ? refusal('media_changed', { path }) : missing();
                    return data.subarray(start, end);
                },
            } satisfies Media & { snapshot?: typeof snapshot };
        })),
    })));
}

export async function hashParts(drafts: readonly StoredPart[], prepared: Awaited<ReturnType<typeof localParts>>) {
    return Promise.all(drafts.map(async (part, index) => part.media?.length ? ({
        ...part,
        media: await Promise.all(part.media.map(async (attachment, mediaIndex) => {
            const media = prepared[index]!.media[mediaIndex]!;
            const sha256 = hashBytes(await media.read(0, media.size));
            if (attachment.sha256 && attachment.sha256 !== sha256) throw refusal('media_changed', { path: attachment.path });
            return { ...attachment, sha256 };
        })),
    }) : part));
}

export function requireMediaDigest(drafts: readonly StoredPart[], contentHash?: string) {
    if (contentHash !== undefined) return;
    const unbound = findUnboundMedia(drafts);
    if (unbound) throw refusal('media_digest_required', { path: unbound.path });
}

export async function prepareContentHash({ parts }: { parts: readonly DraftPart[] }, context: PluginInvocationContext) {
    return { contentHash: hashContent(await hashParts(parts, await localParts(parts, context))) };
}

function artifactUnavailable(error: unknown) {
    return isPluginError(error) && (error.code === 'action_unavailable' || error.code === 'plugin_action_unavailable' ||
        error.code === 'unsupported_action' || error.code === 'artifact_source_unavailable');
}

export async function snapshotParts(
    draft: readonly StoredPart[], prepared: Awaited<ReturnType<typeof localParts>>,
    project: MediaProject, context: PluginInvocationContext,
) {
    const { actions } = context.services;
    const { signal } = context;
    return Promise.all(draft.map(async (part, index) => ({
        ...part,
        ...(part.media ? { media: await Promise.all(part.media.map(async (attachment, mediaIndex) => {
            const { path } = attachment;
            const media = prepared[index]!.media[mediaIndex]!;
            if (media.snapshot) return { ...attachment, ...media.snapshot };
            if (attachment.artifactId) return attachment;
            try {
                const saved = await publishArtifact(path, media.type, project, context);
                if (isPluginActionApprovalRequestCreated(saved)) return attachment;
                const opened = await actions.execute('artifact.get', { artifactId: saved.artifactId, revision: saved.revision }, { signal });
                if (isPluginActionApprovalRequestCreated(opened) || !opened.artifact) return attachment;
                const body = opened.artifact.body;
                if (!body || typeof body !== 'object' || body.sha256 !== attachment.sha256) throw refusal('media_changed', { path });
                return { ...attachment, artifactId: saved.artifactId, artifactRevision: saved.revision };
            } catch (error) {
                if (artifactUnavailable(error)) return attachment;
                throw error;
            }
        })) } : {}),
    })));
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

export async function publish(input: ProviderOperand & {
    parts: readonly DraftPart[]; contentHash?: string; campaign?: string; keywordListIds?: readonly string[];
}, context: PluginInvocationContext) {
    const { parts, contentHash, campaign, keywordListIds } = input;
    const account = await selectedAccount(context, input);
    requireMediaDigest(parts, contentHash);
    const id = randomUUID();
    const store = collection(context);
    const { invokedAtMs, signal } = context;
    const draft = await localParts(parts, context);
    const storedParts = await hashParts(parts, draft);
    if (contentHash !== undefined && hashContent(storedParts) !== contentHash) {
        throw refusal('content_hash_mismatch');
    }
    const outcome = await publishThread(() => provider(context, account), draft, [], { key: context.invocationId ?? id });
    return recordPublication(outcome, invokedAtMs, receipt => store.put({
        id, account, parts: storedParts, scheduledAt: invokedAtMs, automationId: null, outcome: receipt,
        ...(campaign === undefined ? {} : { campaign }), ...(keywordListIds === undefined ? {} : { keywordListIds }),
        ...(contentHash === undefined ? {} : { contentHash }),
    }, { expectedRevision: 'absent', signal }));
}

export async function replies(input: ProviderOperand & { postId: string; cursor?: string }, context: PluginInvocationContext) {
    const adapter = await provider(context, await selectedAccount(context, input));
    if (!adapter.listReplies || !adapter.info.constraints.replyReadSupported) throw refusal('unsupported_by_provider');
    return adapter.listReplies(input.postId, input.cursor);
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

export async function publishedMetrics(input: ProviderOperand & { postId: string }, context: PluginInvocationContext) {
    const adapter = await provider(context, await selectedAccount(context, input));
    if (!adapter.readPostMetrics) return { status: 'unsupported' as const };
    return { status: 'available' as const, ...await adapter.readPostMetrics(input.postId) };
}
