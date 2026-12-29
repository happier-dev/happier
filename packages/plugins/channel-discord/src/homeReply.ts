import { encodeBase64, decodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import type {
    PluginWebhookDiscordInstallationScopeV1, PluginWebhookEndpointDiscordRequestInputV1, PluginWebhookEndpointDiscordRequestResultV1,
} from '@happier-dev/plugin-sdk/webhooks';

import { createDiscordTokenTransport, readDiscordGuildJoinedAtMs, type DiscordTransport } from './discordApi.js';
import { readDiscordNativeAttachments } from './discordMessage.js';

type Answer = Exclude<Awaited<ReturnType<DiscordTransport['send']>>, null>;
type Result = PluginWebhookEndpointDiscordRequestResultV1;
type TargetRequest = Extract<PluginWebhookEndpointDiscordRequestInputV1, { sourceInstanceId: string }>['request'];

const NOT_INSTALLED = { kind: 'unavailable', code: 'discord_target_not_installed' } as const satisfies Result;
const answered = (answer: Answer | null): Result => answer === null ? { kind: 'unanswered' }
    : { kind: 'answered', status: answer.status, body: answer.body };
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const isOk = ({ status }: Answer) => status >= 200 && status < 300;
const pick = (body: unknown, keys: readonly string[]) => isRecord(body)
    ? Object.fromEntries(keys.filter(key => body[key] !== undefined).map(key => [key, body[key]])) : null;

/** The approved channel, a thread Discord places in it, or the approver's own direct messages. */
function coversChannel(scope: PluginWebhookDiscordInstallationScopeV1, channel: unknown): boolean {
    if (!isRecord(channel)) return false;
    if (scope.kind === 'directMessage') {
        return channel.type === 1 && Array.isArray(channel.recipients) && channel.recipients.length === 1
            && isRecord(channel.recipients[0]) && channel.recipients[0].id === scope.userId;
    }
    return channel.id === scope.channelId
        || ((channel.type === 10 || channel.type === 11 || channel.type === 12) && channel.parent_id === scope.channelId);
}

let botUser: Readonly<{ token: string; id: string }> | null = null;

/** The bot's own user never changes for a token. */
async function readBotUserId(token: string, discord: DiscordTransport): Promise<string | Result> {
    if (botUser?.token === token) return botUser.id;
    const answer = await discord.send({ name: 'readBot' });
    if (!answer || !isOk(answer)) return answered(answer);
    if (!isRecord(answer.body) || typeof answer.body.id !== 'string') return { kind: 'unanswered' };
    botUser = { token, id: answer.body.id };
    return botUser.id;
}

export async function answerInstalledDiscordRequestV1(params: Readonly<{
    configuration: Readonly<{ token: string }>;
    input: PluginWebhookEndpointDiscordRequestInputV1;
    http: Parameters<typeof createDiscordTokenTransport>[0]['http'];
    signal?: AbortSignal;
}>): Promise<Result> {
    const { configuration, input, http, signal } = params;
    const transport = createDiscordTokenTransport({ token: configuration.token, http });
    const discord: DiscordTransport = signal ? {
        send: request => transport.send(request, { signal }),
        readAttachment: request => transport.readAttachment(request, { signal }),
    } : transport;
    if (!('sourceInstanceId' in input)) return await sendBotRequest(discord, input.request);
    const { request, scope } = input;
    return await readTargetRefusal(configuration.token, discord, scope, request)
        ?? await send(discord, scope, request);
}

async function readTargetRefusal(token: string, discord: DiscordTransport,
    scope: PluginWebhookDiscordInstallationScopeV1, request: TargetRequest): Promise<Result | null> {
    if ('guildId' in request && (scope.kind !== 'guildChannel' || request.guildId !== scope.guildId)) return NOT_INSTALLED;
    if (scope.kind === 'guildChannel') {
        // A bot that left the server and came back was added by someone else's approval.
        const botUserId = await readBotUserId(token, discord);
        if (typeof botUserId !== 'string') return botUserId;
        const membership = await discord.send({ name: 'readGuildMember', guildId: scope.guildId, userId: botUserId });
        if (membership?.status === 403 || membership?.status === 404) return NOT_INSTALLED;
        if (!membership || !isOk(membership)) return answered(membership);
        if (!isRecord(membership.body) || readDiscordGuildJoinedAtMs(membership.body.joined_at) !== scope.guildJoinedAtMs) return NOT_INSTALLED;
        if ('channelId' in request && request.channelId === scope.channelId) return null;
    }
    // `readChannel` answers with the same read below.
    if (!('channelId' in request) || request.name === 'readChannel') return null;
    const channel = await discord.send({ name: 'readChannel', channelId: request.channelId });
    if (channel?.status === 403 || channel?.status === 404) return NOT_INSTALLED;
    if (!channel || !isOk(channel)) return answered(channel);
    return coversChannel(scope, channel.body) ? null : NOT_INSTALLED;
}

/** Who the bot is, without what Discord tells only its operator. */
async function sendBotRequest(discord: DiscordTransport,
    request: Exclude<PluginWebhookEndpointDiscordRequestInputV1, { sourceInstanceId: string }>['request']): Promise<Result> {
    const answer = await discord.send(request);
    return answer && isOk(answer) ? { kind: 'answered', status: answer.status, body: pick(answer.body,
        request.name === 'readBot' ? ['id', 'username', 'global_name', 'bot'] : ['id', 'flags', 'flags_new']) } : answered(answer);
}

async function send(discord: DiscordTransport,
    scope: PluginWebhookDiscordInstallationScopeV1, request: TargetRequest): Promise<Result> {
    switch (request.name) {
        case 'listGuilds': return { kind: 'answered', status: 200, body: scope.kind === 'guildChannel' ? [{ id: scope.guildId }] : [] };
        case 'readAttachment': {
            const { channelId, messageId, attachmentId } = request;
            const message = await discord.send({ name: 'readMessage', channelId, messageId });
            if (!message || !isOk(message)) return answered(message);
            const files = isRecord(message.body) && message.body.id === messageId && message.body.channel_id === channelId
                ? readDiscordNativeAttachments(message.body.attachments) : null;
            const attachment = files?.find(({ id }) => id === attachmentId);
            const file = attachment ? await discord.readAttachment({ channelId, messageId, attachment }) : 'mismatch';
            if (file === null) return { kind: 'unanswered' };
            if (file === 'mismatch') return { kind: 'answered', status: 404, body: null };
            return isOk({ ...file, body: null }) ? { kind: 'attachment', base64: encodeBase64(file.bytes) }
                : { kind: 'answered', status: file.status, body: null };
        }
        case 'sendMessage': return answered(await discord.send({ name: 'sendMessage', channelId: request.channelId, message: request.message,
            ...(request.attachments ? { attachments: request.attachments.map(({ filename, mime, base64 }) =>
                ({ filename, mime, bytes: decodeBase64(base64) })) } : {}) }));
    }
    const answer = await discord.send(request);
    if (!answer || !isOk(answer)) {
        return request.name === 'readChannel' && (answer?.status === 403 || answer?.status === 404) ? NOT_INSTALLED : answered(answer);
    }
    const { body } = answer;
    switch (request.name) {
        case 'readChannel': return coversChannel(scope, body) ? answered(answer) : NOT_INSTALLED;
        case 'readGuildChannels': return { kind: 'answered', status: answer.status,
            body: Array.isArray(body) ? body.filter(channel => coversChannel(scope, channel)) : null };
        case 'readGuildThreads': return { kind: 'answered', status: answer.status, body: isRecord(body) && Array.isArray(body.threads)
            ? { threads: body.threads.filter(thread => coversChannel(scope, thread)) } : null };
        default: return answered(answer);
    }
}
