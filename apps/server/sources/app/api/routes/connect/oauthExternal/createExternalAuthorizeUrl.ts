import { randomBytes } from "node:crypto";

import { auth } from "@/app/auth/auth";
import { isOAuthStateUnavailableError } from "@/app/auth/oauthStateErrors";
import { generatePkceVerifier, pkceChallengeS256 } from "@/app/oauth/pkce";
import type { OAuthFlowProvider } from "@/app/oauth/providers/registry";
import { db } from "@/storage/db";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";
import { oauthStateAttemptKey } from "../connectRoutes.oauthStateAttempt";
import { resolveOauthStateAttemptTtlMsFromEnv } from "./oauthExternalConfig";

type ExternalAuthorizeFlowParams =
    | Readonly<{
          flow: "auth";
          providerId: string;
          provider: OAuthFlowProvider;
          env: NodeJS.ProcessEnv;
          publicKeyHex: string | null;
          proofHash: string | null;
          webAppOAuthReturnUrl?: string | null;
      }>
    | Readonly<{
          flow: "connect";
          providerId: string;
          provider: OAuthFlowProvider;
          env: NodeJS.ProcessEnv;
          userId: string;
          webAppOAuthReturnUrl?: string | null;
      }>
    | Readonly<{
          flow: "supporter";
          returnUrl?: string;
          providerId: "github";
          provider: OAuthFlowProvider;
          env: NodeJS.ProcessEnv;
          supporter: { accountId: string | null; code: string | null; publishGitHubLogin: boolean };
      }>
    | Readonly<{
          flow: "supporter";
          returnUrl?: string;
          providerId: "discord";
          provider: Pick<OAuthFlowProvider, "resolveAuthorizeUrl">;
          env: NodeJS.ProcessEnv;
          scope: string;
          supporterDiscord: { id: string | null; accountId: string | null; codeDigest: string | null } | null;
      }>;

export async function createExternalAuthorizeUrl(params: ExternalAuthorizeFlowParams): Promise<string | null> {
    const ttlMs = resolveOauthStateAttemptTtlMsFromEnv(params.env);
    const pkceCodeVerifier = generatePkceVerifier(64);
    const codeChallenge = pkceChallengeS256(pkceCodeVerifier);
    const nonce = randomBytes(32).toString("base64url");
    const attemptBinding = params.flow === "supporter"
        ? params.providerId === "discord" ? { supporterDiscord: params.supporterDiscord } : { supporter: params.supporter }
        : params.webAppOAuthReturnUrl ? { webAppOAuthReturnUrl: params.webAppOAuthReturnUrl } : {};

    let sid = "";
    for (let i = 0; i < 3; i++) {
        sid = randomKeyNaked(24);
        try {
            await db.repeatKey.create({
                data: {
                    key: oauthStateAttemptKey(sid),
                    value: JSON.stringify({
                        provider: params.providerId,
                        pkceCodeVerifier,
                        nonce,
                        ...attemptBinding,
                    }),
                    expiresAt: new Date(Date.now() + ttlMs),
                },
            });
            break;
        } catch {
            sid = "";
        }
    }
    if (!sid) return null;
    const repeatKeyId = oauthStateAttemptKey(sid);

    let state: string;
    try {
        state = params.flow === "auth"
            ? await auth.createOauthStateToken({
                  flow: "auth",
                  provider: params.providerId,
                  sid,
                  publicKey: params.publicKeyHex,
                  proofHash: params.proofHash,
              })
            : await auth.createOauthStateToken({
                  flow: params.flow,
                  ...(params.flow === "supporter" ? { returnUrl: params.returnUrl } : {}),
                  provider: params.providerId,
                  sid,
                  userId: params.flow === "connect" ? params.userId
                      : params.providerId === "discord" ? params.supporterDiscord?.accountId : params.supporter.accountId,
              });
    } catch (error) {
        if (isOAuthStateUnavailableError(error)) {
            await db.repeatKey.delete({ where: { key: repeatKeyId } }).catch(() => undefined);
            return null;
        }
        throw error;
    }

    const scope = params.flow === "supporter"
        ? params.providerId === "discord" ? params.scope : "read:user"
        : params.provider.resolveScope({ env: params.env, flow: params.flow });
    return await params.provider.resolveAuthorizeUrl({
        env: params.env,
        state,
        scope,
        codeChallenge,
        codeChallengeMethod: "S256",
        nonce,
    });
}
