import { FeaturesResponseSchema } from '@happier-dev/protocol/features';

import { ensureQaUiUrlHasHmrDisabled, resolveQaUiUrl } from '../../../../../scripts/qa/resolveQaUiUrl.mjs';

type FixtureEnvironment = Readonly<Record<string, string | undefined>>;
type FirstOpenExternalFixture = Readonly<{ kind: 'external'; uiUrl?: string }>;

type FirstOpenFixtureTarget =
    | Readonly<{ kind: 'local' }>
    | FirstOpenExternalFixture
    | Readonly<{ kind: 'shared-expo'; uiUrl: string }>;

export function resolveFirstOpenFixtureTarget(env: FixtureEnvironment): FirstOpenFixtureTarget {
    const sharedExpoUrl = env.HAPPIER_E2E_FIRST_OPEN_SHARED_EXPO_URL;
    if (sharedExpoUrl) return { kind: 'shared-expo', uiUrl: sharedExpoUrl };
    return resolveFirstOpenExternalFixture(env) ?? { kind: 'local' };
}

export function resolveFirstOpenExternalFixture(env: FixtureEnvironment): FirstOpenExternalFixture | undefined {
    const uiUrl = env.HAPPIER_QA_FIRST_OPEN_UI_URL;
    return uiUrl || env.HAPPIER_QA_STACK_RUNTIME_JSON_PATH ? { kind: 'external', uiUrl } : undefined;
}

export function resolveFirstOpenExternalUrls(target: FirstOpenExternalFixture): { appUrl: string; homeUrl: string } {
    const appUrl = ensureQaUiUrlHasHmrDisabled(target.uiUrl ?? resolveQaUiUrl());
    const homeUrl = new URL(appUrl).searchParams.get('server');
    if (!homeUrl) throw new Error('The First Open App URL must identify its fixture Home in the server parameter');
    return { appUrl, homeUrl };
}

/** Prove reachability in the browser test worker before sending the App to the fixture Home. */
export async function prepareFirstOpenExternalFixture(target: FirstOpenExternalFixture) {
    const { appUrl, homeUrl } = resolveFirstOpenExternalUrls(target);
    const features = await requireFirstOpenFixtureHome(homeUrl);
    const canonicalHome = features.capabilities.server?.canonicalServerUrl;
    if (!canonicalHome) return { appUrl, homeUrl };
    if (new URL(canonicalHome).origin !== new URL(homeUrl).origin) {
        await requireFirstOpenFixtureHome(canonicalHome);
    }
    return { appUrl: firstOpenAppUrl(appUrl, appUrl, canonicalHome), homeUrl: canonicalHome };
}

/** Run in the browser test worker, since a controller can reach a Home the worker cannot. */
export async function requireFirstOpenFixtureHome(homeUrl: string) {
    const url = new URL('/v1/features', homeUrl);
    const response = await fetch(url, { redirect: 'error' }).catch(cause => {
        throw new Error(`First Open fixture setup: test worker cannot reach Home ${url.origin} at ${url.pathname}`, { cause });
    });
    if (!response.ok) {
        throw new Error(`First Open fixture setup: Home ${url.origin}${url.pathname} returned HTTP ${response.status} to the test worker`);
    }
    try {
        return FeaturesResponseSchema.parse(await response.json());
    } catch (cause) {
        throw new Error(`First Open fixture setup: Home ${url.origin}${url.pathname} returned an invalid features response`, { cause });
    }
}

export function firstOpenAppUrl(baseUrl: string, path: string, fixtureServerUrl?: string): string {
    const url = new URL(path, baseUrl);
    for (const [key, value] of new URL(baseUrl).searchParams) {
        if (!url.searchParams.has(key)) url.searchParams.set(key, value);
    }
    if (fixtureServerUrl) {
        url.searchParams.set('server', fixtureServerUrl);
        return ensureQaUiUrlHasHmrDisabled(url.href);
    }
    return url.href;
}
