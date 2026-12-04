import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { SOCIAL_GRANT_KEY, type SocialGrant } from './accounts.js';
import { SOCIAL_PLUGIN_ID, SOCIAL_PURPOSE } from './actionIds.js';
import { collection, parts as partsSchema, recordPublication } from './postRecords.js';
import { blueskyAdapter, linkedinAdapter, publishThread, validateParts, xAdapter } from './providers.js';
import { refusal, type Adapter, type Media } from './providers/contract.js';

type DraftPart = { text: string; media?: readonly { path: string; altText?: string }[] };

export async function selectedAccount(context: PluginInvocationContext) {
    const binding = await context.services.connectedAccounts.getBinding(SOCIAL_PURPOSE, { signal: context.signal });
    if (!binding || binding.account.service.pluginId !== SOCIAL_PLUGIN_ID) throw refusal('reconnect_required');
    return binding.account;
}

export async function provider(context: PluginInvocationContext, account: Awaited<ReturnType<typeof selectedAccount>>): Promise<Adapter> {
    const { connectedAccounts, http } = context.services;
    const { signal } = context;
    const material = await connectedAccounts.materialize(SOCIAL_PURPOSE, { kind: 'environment', keys: [SOCIAL_GRANT_KEY] }, {
        signal, expectedAccount: account,
    });
    if (material.kind !== 'environment' || !material.env[SOCIAL_GRANT_KEY]) throw refusal('reconnect_required');
    // Material is produced by this plugin's Connected Account runtime.
    const grant = JSON.parse(material.env[SOCIAL_GRANT_KEY]) as SocialGrant;
    const io = { http, signal };
    switch (account.service.localId) {
        case 'x': if ('token' in grant) return xAdapter(io, grant); break;
        case 'linkedin': if ('token' in grant) return linkedinAdapter(io, grant,
            grant.scopes.some(scope => scope === 'r_member_social' || scope === 'r_organization_social')); break;
        case 'bluesky': if ('session' in grant) return blueskyAdapter(io, grant.serviceUrl, grant.session); break;
    }
    throw refusal('reconnect_required');
}

const mediaTypes = new Map<string, Media['type']>([
    ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.mp4', 'video/mp4'],
]);

export async function localParts(drafts: readonly DraftPart[], context: PluginInvocationContext, scheduled = false) {
    const { fs } = context.services;
    const { signal } = context;
    return Promise.all(drafts.map(async part => ({
        text: part.text,
        media: await Promise.all((part.media ?? []).map(async attachment => {
            const missing = () => refusal(scheduled ? 'media_file_missing' : 'media_invalid', { path: attachment.path });
            const read = async <T>(access: () => Promise<T>): Promise<T> => {
                try { return await access(); }
                catch (error) {
                    if (isPluginError(error) && error.code === 'plugin_fs_not_found') throw missing();
                    throw error;
                }
            };
            const relativePath = attachment.path.replaceAll('\\', '/');
            const type = mediaTypes.get(posix.extname(relativePath).toLowerCase());
            if (!type) throw refusal('media_invalid');
            const file = { root: 'workspace' as const, relativePath };
            const stat = await read(() => fs.stat(file, { signal }));
            if (stat.kind !== 'file') throw missing();
            let bytes: Promise<Uint8Array> | undefined;
            const size = stat.size;
            return {
                name: posix.basename(relativePath), type, size, altText: attachment.altText,
                async read(start: number, end: number) {
                    bytes ??= read(() => fs.readFile(file, { signal, maxBytes: size }));
                    const data = await bytes;
                    if (data.byteLength !== size) throw refusal('media_invalid');
                    return data.subarray(start, end);
                },
            } satisfies Media;
        })),
    })));
}

export async function accountInfo(_input: unknown, context: PluginInvocationContext) {
    const adapter = await provider(context, await selectedAccount(context));
    const { provider: name, handle, displayName, profileUrl, constraints } = adapter.info;
    return { provider: name, handle, displayName, profileUrl, constraints };
}

export async function publish({ parts }: { parts: ReturnType<typeof partsSchema.parse> }, context: PluginInvocationContext) {
    const account = await selectedAccount(context);
    const store = collection(context);
    const { invokedAtMs, signal } = context;
    const outcome = await publishThread(() => provider(context, account), await localParts(parts, context));
    return recordPublication(outcome, invokedAtMs, receipt => store.put({
        id: randomUUID(), account, parts, scheduledAt: invokedAtMs, automationId: null, outcome: receipt,
    }, { expectedRevision: 'absent', signal }));
}

export async function replies({ postId, cursor }: { postId: string; cursor?: string }, context: PluginInvocationContext) {
    const adapter = await provider(context, await selectedAccount(context));
    return adapter.listReplies(postId, cursor);
}

export async function reply({ postId, part }: { postId: string; part: DraftPart }, context: PluginInvocationContext) {
    const adapter = await provider(context, await selectedAccount(context));
    const [prepared] = await localParts([part], context);
    validateParts(adapter, [prepared!]);
    return adapter.reply(postId, prepared!);
}
