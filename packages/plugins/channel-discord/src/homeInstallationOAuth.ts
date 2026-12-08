import type { PluginWebhookEndpointBindingV1ProtocolSchema } from '@happier-dev/plugin-sdk/webhooks';

import { DISCORD_API_BASE_URL, DISCORD_API_ORIGIN, DISCORD_HTTP_USER_AGENT, type DiscordBotApi } from './discordApi.js';
import { DISCORD_ADMINISTRATOR_PERMISSION } from './discordSetup.js';

export type DiscordHomeInstallationScope = Extract<ReturnType<typeof PluginWebhookEndpointBindingV1ProtocolSchema.parse>,
  { kind: 'discordSharedInstallationV1' }>['scope'];
type GuildChannel = Omit<Extract<DiscordHomeInstallationScope, { kind: 'guildChannel' }>, 'guildJoinedAtMs'>;
type InstallationTarget = Readonly<{ kind: 'directMessage' }> | GuildChannel;

function readObject(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>> : null;
}

export function createDiscordHomeAuthorizeUrl(input: Readonly<{
  applicationId: string;
  redirectUri: string;
  state: string;
  target: InstallationTarget;
}>): string {
  const guildChannel = input.target.kind === 'guildChannel' ? input.target : null;
  const url = new URL('/oauth2/authorize', DISCORD_API_ORIGIN);
  url.search = new URLSearchParams({
    client_id: input.applicationId, redirect_uri: input.redirectUri, response_type: 'code', state: input.state,
    scope: guildChannel ? 'bot guilds identify' : 'identify',
    ...(guildChannel ? { guild_id: guildChannel.guildId, disable_guild_select: 'true' } : {}),
  }).toString();
  return url.href;
}

/** Prove the installing Discord user's exact scope with their one-shot OAuth grant. */
export async function verifyDiscordHomeInstallation(input: Readonly<{
  applicationId: string;
  clientSecret: string;
  redirectUri: string;
  code: string;
  target: InstallationTarget;
  bot: Pick<DiscordBotApi, 'getIdentity' | 'getChannel' | 'getGuildMember'>;
  request(url: string, init: RequestInit): Promise<Response>;
  signal: AbortSignal;
}>): Promise<Readonly<{ scope: DiscordHomeInstallationScope; installerUserId?: string }> | null> {
  const bot = await input.bot.getIdentity({ signal: input.signal });
  if ('kind' in bot || bot.applicationId !== input.applicationId) return null;

  const request = async (path: string, init: RequestInit) => {
    const response = await input.request(`${DISCORD_API_BASE_URL}${path}`, {
      ...init, signal: input.signal, redirect: 'error',
      headers: { 'user-agent': DISCORD_HTTP_USER_AGENT, ...init.headers },
    });
    return response.ok ? await response.json() as unknown : null;
  };
  const token = readObject(await request('/oauth2/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: input.applicationId, client_secret: input.clientSecret, grant_type: 'authorization_code',
      code: input.code, redirect_uri: input.redirectUri,
    }),
  }));
  if (!token || typeof token.access_token !== 'string' || typeof token.token_type !== 'string'
    || token.token_type.toLowerCase() !== 'bearer') return null;
  const headers = { authorization: `Bearer ${token.access_token}` };
  const readInstallerId = async () => {
    const user = readObject(await request('/users/@me', { headers }));
    return typeof user?.id === 'string' && user.bot !== true ? user.id : undefined;
  };
  if (input.target.kind === 'directMessage') {
    const installerUserId = await readInstallerId();
    return installerUserId ? { scope: { kind: 'directMessage', userId: installerUserId }, installerUserId } : null;
  }
  const target = input.target;
  const guilds = await request('/users/@me/guilds', { headers });
  if (!Array.isArray(guilds)) return null;
  const guild = guilds.map(readObject).find((candidate) => candidate?.id === target.guildId);
  const admin = typeof guild?.permissions === 'string' && /^[0-9]+$/u.test(guild.permissions)
    && (BigInt(guild.permissions) & DISCORD_ADMINISTRATOR_PERMISSION) !== 0n;
  if (guild?.owner !== true && !admin) return null;
  const [channel, membership, installerUserId] = await Promise.all([
    input.bot.getChannel({ channelId: target.channelId }, { signal: input.signal }),
    input.bot.getGuildMember({ guildId: target.guildId, userId: bot.botUserId }, { signal: input.signal }),
    readInstallerId().catch(() => undefined),
  ]);
  if (!channel || channel.kind === 'notReady' || channel.kind === 'direct' || channel.kind === 'permissionParent'
    || channel.guildId !== target.guildId || channel.channelId !== target.channelId
    || !membership || 'kind' in membership || membership.guildJoinedAtMs === undefined) return null;
  return { scope: { ...target, guildJoinedAtMs: membership.guildJoinedAtMs },
    ...(installerUserId ? { installerUserId } : {}) };
}
