import { computeSha256HexDigest } from '../../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import type { PluginWebhookDiscordInstallationScopeV1 } from './endpointV1.js';

export function createPluginWebhookIdentityFingerprintV1(value: unknown): string {
    return computeSha256HexDigest(createCanonicalJsonSigningInput(value));
}

export function discordProviderInstallationIdV1(applicationId: string, scope: PluginWebhookDiscordInstallationScopeV1): string {
    return createPluginWebhookIdentityFingerprintV1(scope.kind === "guildChannel"
        ? [applicationId, scope.kind, scope.guildId, scope.channelId, scope.guildJoinedAtMs]
        : [applicationId, scope.kind, scope.userId]);
}
