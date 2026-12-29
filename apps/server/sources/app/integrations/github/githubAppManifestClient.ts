import { z } from "zod/mini";

import type { OutboundIdentityFetch } from "@/app/net/outboundIdentityFetch";

import { CHANNELS_REPOSITORY_PERMISSIONS, GITHUB_REQUEST_HEADERS, githubApiBaseUrl } from "./githubAppInstallationClient";

const GitHubManifestConversionSchema = z.looseObject({
    id: z.number().check(z.int(), z.positive(), z.int()),
    slug: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
    client_id: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
    client_secret: z.string().check(z.trim(), z.minLength(1)),
    // GitHub always sends this field and sends null when the manifest has no
    // webhook, as Happier's never does.
    webhook_secret: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1)))),
    pem: z.string().check(z.trim(), z.minLength(1)),
    owner: z.looseObject({
        id: z.number().check(z.int(), z.positive(), z.int()),
        login: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
    }),
});

export async function exchangeGitHubAppManifest(input: Readonly<{
    code: string;
    githubHost?: string;
    fetch: OutboundIdentityFetch['fetch'];
    signal?: AbortSignal;
}>) {
    const githubHost = input.githubHost ?? "https://github.com";
    let raw: unknown;
    try {
        const response = await input.fetch(
            new URL(`${githubApiBaseUrl(githubHost)}/app-manifests/${encodeURIComponent(input.code)}/conversions`),
            { method: "POST", headers: GITHUB_REQUEST_HEADERS, signal: input.signal },
        );
        if (!response.ok) return null;
        raw = await response.json();
    } catch {
        return null;
    }
    const converted = GitHubManifestConversionSchema.safeParse(raw);
    if (!converted.success) return null;
    return {
        githubHost,
        githubAppId: BigInt(converted.data.id),
        githubClientId: converted.data.client_id,
        githubAppSlug: converted.data.slug,
        githubOwnerId: BigInt(converted.data.owner.id),
        githubOwnerLogin: converted.data.owner.login,
        secrets: {
            v: 1 as const,
            clientSecret: converted.data.client_secret,
            privateKey: converted.data.pem,
            ...(converted.data.webhook_secret ? { webhookSecret: converted.data.webhook_secret } : {}),
        },
    };
}

export function createGitHubAppManifest(input: Readonly<{
    appName: string;
    publicServerUrl: string;
    callbackUrl: string;
    userAuthorizationCallbackUrl: string;
    setupUrl?: string;
    enableChannels?: boolean;
}>): string {
    return JSON.stringify({
        name: input.appName,
        url: input.publicServerUrl,
        redirect_url: input.callbackUrl,
        callback_urls: [input.userAuthorizationCallbackUrl],
        ...(input.setupUrl ? { setup_url: input.setupUrl, setup_on_update: false } : {}),
        public: false,
        default_permissions: {
            metadata: "read",
            members: "read",
            ...(input.enableChannels ? CHANNELS_REPOSITORY_PERMISSIONS : {}),
        },
        default_events: [],
    });
}
