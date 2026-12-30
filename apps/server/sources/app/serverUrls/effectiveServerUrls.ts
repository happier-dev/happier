import { isHappierCloudHomeOrigin, isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { buildConfigureServerLinks } from '@happier-dev/cli-common/links';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { readServerConfig, type ServerConfigEnv } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { HAPPIER_HOSTED_WEBAPP_URL_V1 } from '@happier-dev/protocol/server/urls/hostedWebappUrl';

import { readFixedHomeSignInAddress, readHomeConfigValueSource } from "@/app/home/settings/homeConfigProvenance";

import { resolveUiConfig } from "../api/uiConfig";

/** Last resort when neither `HAPPIER_WEBAPP_URL` nor a bundled UI at the public address applies. */
export const DEFAULT_WEBAPP_URL = HAPPIER_HOSTED_WEBAPP_URL_V1;

export function normalizeHttpUrl(raw: string): string | null {
    const value = String(raw ?? "").trim();
    if (!value) return null;
    let parsed: URL;
    try {
        parsed = new URL(value);
    } catch {
        return null;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) {
        parsed.username = "";
        parsed.password = "";
    }
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString().replace(/\/+$/, "");
}

/** Resolves a Home route under the public deployment path, including a reverse proxy mount. */
export function buildPublicHomeUrl(publicServerUrl: string, routePath: string): URL {
    const url = new URL(publicServerUrl);
    const suffix = routePath.startsWith("/") ? routePath : `/${routePath}`;
    url.pathname = `${url.pathname.replace(/\/+$/u, "")}${suffix}`;
    url.search = "";
    url.hash = "";
    return url;
}

/** Deployment identity also governs Cloud classification. */
export function resolveDeploymentCanonicalServerUrl(env: ServerConfigEnv): string | undefined {
    if (readHomeConfigValueSource(env, SERVER_CONFIG.HAPPIER_CANONICAL_SERVER_URL.key) === "deployment") {
        const configured = normalizeHttpUrl(readServerConfig(env, SERVER_CONFIG.HAPPIER_CANONICAL_SERVER_URL) ?? "");
        if (configured) return configured;
    }

    // Bounded 0.3 transition for deployments that historically used one address for sign-in and ingress.
    if (readHomeConfigValueSource(env, SERVER_CONFIG.HAPPIER_PUBLIC_SERVER_URL.key) === "deployment") {
        return resolveConfiguredPublicServerUrl(env);
    }
    return undefined;
}

export function resolveConfiguredCanonicalServerUrl(env: ServerConfigEnv): string | undefined {
    return resolveDeploymentCanonicalServerUrl(env) ?? readFixedHomeSignInAddress(env);
}

export function isHappierCloudCredentialDeployment(env: ServerConfigEnv = process.env): boolean {
    return isHappierCloudHomeOrigin(resolveDeploymentCanonicalServerUrl(env) ?? '');
}

export function isHappierCloudDeployment(env: NodeJS.ProcessEnv): boolean {
    return isHappierCloudServerUrl(resolveDeploymentCanonicalServerUrl(env) ?? '');
}

export function resolveConfiguredPublicServerUrl(env: ServerConfigEnv): string | undefined {
    return normalizeHttpUrl(readServerConfig(env, SERVER_CONFIG.HAPPIER_PUBLIC_SERVER_URL) ?? "") ?? undefined;
}

export function resolveExplicitWebappUrl(env: NodeJS.ProcessEnv): string | undefined {
    return normalizeHttpUrl(readServerConfig(env, SERVER_CONFIG.HAPPIER_WEBAPP_URL) ?? "") ?? undefined;
}

export function resolveDerivedLocalUiWebappUrl(env: NodeJS.ProcessEnv): string | undefined {
    const publicServerUrl = resolveConfiguredPublicServerUrl(env);
    if (!publicServerUrl) return undefined;
    const uiConfig = resolveUiConfig(env);
    if (!uiConfig.dir) return undefined;
    const prefix = uiConfig.prefix.trim();
    return buildPublicHomeUrl(publicServerUrl, prefix).href.replace(/\/+$/u, "");
}

export function resolveEffectiveWebappUrl(env: NodeJS.ProcessEnv): string | undefined {
    return resolveExplicitWebappUrl(env) ?? resolveDerivedLocalUiWebappUrl(env);
}

export function resolveEffectiveWebappBaseUrl(env: NodeJS.ProcessEnv): string {
    return resolveEffectiveWebappUrl(env) ?? DEFAULT_WEBAPP_URL;
}

/** The web app's address for a link other people open: it names this Home, because their app may know another one. */
export function resolveWebappBaseUrlForHome(env: NodeJS.ProcessEnv): string {
    return buildConfigureServerLinks({
        webappUrl: resolveEffectiveWebappBaseUrl(env),
        serverUrl: resolveConfiguredPublicServerUrl(env) ?? "",
    }).webUrl;
}
