import { createHash } from 'node:crypto';
import { discriminatedUnion as zDiscriminatedUnion, int as zInt, lazy as zLazy, literal as zLiteral, minLength as zMinLength, nonnegative as zNonnegative, nullable as zNullable, number as zNumber, object as zObject, string as zString, trim as zTrim, type infer as ZodInfer } from 'zod/mini';

const connectedServiceProfileIdSchema = zLazy(() => zString().check(zMinLength(1)));
const connectedServiceAuthGroupIdSchema = zLazy(() => zString().check(zTrim(), zMinLength(1)));

/**
 * Daemon access-token bridge schema for the OpenCode Claude broker plugin. Sibling of the Codex
 * bridge schemas (`@happier-dev/plugins-codex/.../openai/cloud/refreshBridge`).
 * The broker (running in OpenCode's Bun runtime) POSTs here to obtain a fresh Anthropic ACCESS token;
 * the daemon remains the SOLE refresher and only the access token (never the refresh token) leaves the
 * daemon.
 */
export const ClaudeSubscriptionAuthTokensRefreshSelectionSchema = zLazy(() => zDiscriminatedUnion('kind', [
  zObject({
    kind: zLiteral('profile'),
    serviceId: zLiteral('claude-subscription'),
    profileId: connectedServiceProfileIdSchema,
  }),
  zObject({
    kind: zLiteral('group'),
    serviceId: zLiteral('claude-subscription'),
    groupId: connectedServiceAuthGroupIdSchema,
    activeProfileId: connectedServiceProfileIdSchema,
    fallbackProfileId: connectedServiceProfileIdSchema,
    generation: zNumber().check(zInt(), zNonnegative()),
  }),
]));

export type ClaudeSubscriptionAuthTokensRefreshSelection =
  ZodInfer<typeof ClaudeSubscriptionAuthTokensRefreshSelectionSchema>;

export const ClaudeSubscriptionAuthTokensRefreshResponseSchema = zLazy(() => zObject({
  accessToken: zString().check(zMinLength(1)),
  anthropicAccountId: zNullable(zString()),
  expiresAt: zNullable(zNumber()),
}));

export type ClaudeSubscriptionAuthTokensRefreshResponse =
  ZodInfer<typeof ClaudeSubscriptionAuthTokensRefreshResponseSchema>;

export function resolveClaudeSubscriptionAuthTokensRefreshProfileId(
  selection: ClaudeSubscriptionAuthTokensRefreshSelection,
): string {
  return selection.kind === 'group' ? selection.activeProfileId : selection.profileId;
}

export function computeClaudeSubscriptionAccessTokenFingerprint(accessToken: string | null | undefined): string | null {
  const trimmed = typeof accessToken === 'string' ? accessToken.trim() : '';
  if (!trimmed) return null;
  return createHash('sha256').update(trimmed, 'utf8').digest('base64url').slice(0, 32);
}
