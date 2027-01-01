import type { Page } from '@playwright/test';

export type LocalStorageReadablePage = Pick<Page, 'evaluate'>;
export type AuthBootstrapStorageWritablePage = Pick<Page, 'addInitScript' | 'evaluate'>;
export type AuthBootstrapStorageSnapshot = Readonly<{
    localStorage: Readonly<Record<string, string>>;
    sessionStorage: Readonly<Record<string, string>>;
}>;

function applyAuthBootstrapStorageSnapshot(snapshot: AuthBootstrapStorageSnapshot): void {
    // Playwright also runs init scripts in frames. Only the test page owns this sign-in fixture.
    if (typeof window === 'undefined' || window.top !== window) return;

    const localStorageKeysToDelete: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
        const key = window.localStorage.key(index);
        if (!key) continue;
        if (key.includes('server-state-v1') || key === 'auth_credentials' || key.startsWith('auth_credentials__srv_')) {
            localStorageKeysToDelete.push(key);
        }
    }
    for (const key of localStorageKeysToDelete) {
        window.localStorage.removeItem(key);
    }

    const sessionStorageKeysToDelete: string[] = [];
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
        const key = window.sessionStorage.key(index);
        if (key === 'activeServerId') {
            sessionStorageKeysToDelete.push(key);
        }
    }
    for (const key of sessionStorageKeysToDelete) {
        window.sessionStorage.removeItem(key);
    }

    for (const [key, value] of Object.entries(snapshot.localStorage)) {
        if (!key || typeof value !== 'string') continue;
        window.localStorage.setItem(key, value);
    }
    for (const [key, value] of Object.entries(snapshot.sessionStorage)) {
        if (!key || typeof value !== 'string') continue;
        window.sessionStorage.setItem(key, value);
    }
}

export async function readLegacyAuthSecretFromLocalStorage(page: LocalStorageReadablePage): Promise<string> {
    const secret = await page.evaluate(() => {
        if (typeof window === 'undefined' || !window.localStorage) return null;

        const legacySecrets: Array<Readonly<{ key: string; secret: string }>> = [];
        let activeServerId: string | null = null;
        let activeServerIdentityId: string | null = null;

        for (let index = 0; index < window.localStorage.length; index += 1) {
            const key = window.localStorage.key(index);
            if (!key) continue;
            const raw = window.localStorage.getItem(key);
            if (!raw) continue;

            if (key.includes('server-state-v1')) {
                try {
                    const parsed = JSON.parse(raw) as {
                        activeServerId?: unknown;
                        servers?: Record<string, { serverIdentityId?: unknown } | undefined>;
                    };
                    const candidateActiveServerId =
                        typeof parsed?.activeServerId === 'string' ? parsed.activeServerId.trim() : '';
                    if (candidateActiveServerId) {
                        activeServerId = candidateActiveServerId;
                        const identityId = parsed.servers?.[candidateActiveServerId]?.serverIdentityId;
                        activeServerIdentityId = typeof identityId === 'string' && identityId.trim() ? identityId.trim() : null;
                    }
                } catch {
                    // ignore malformed server state
                }
                continue;
            }

            if (key !== 'auth_credentials' && !key.startsWith('auth_credentials__srv_')) continue;

            try {
                const parsed = JSON.parse(raw) as { secret?: unknown };
                const secret =
                    typeof parsed?.secret === 'string'
                        ? parsed.secret.trim()
                        : '';
                if (!secret) continue;
                legacySecrets.push({ key, secret });
            } catch {
                // ignore malformed credentials
            }
        }

        if (legacySecrets.length === 0) return null;
        if (!activeServerId) return legacySecrets[legacySecrets.length - 1]?.secret ?? null;

        // The App stores a sign-in under the Home's identity once it knows it, and under the profile id before that.
        const expectedKeys = [activeServerIdentityId, activeServerId]
            .flatMap((id) => (id ? [`auth_credentials__srv_${id.toLowerCase()}`] : []));
        let unscopedSecret: string | null = null;
        // Playwright serializes this callback outside the source loader's scope.
        for (let index = legacySecrets.length - 1; index >= 0; index -= 1) {
            const entry = legacySecrets[index];
            if (!entry) continue;
            if (expectedKeys.some((expected) => entry.key.toLowerCase().includes(expected))) return entry.secret;
            if (entry.key === 'auth_credentials') unscopedSecret ??= entry.secret;
        }
        return unscopedSecret;
    });

    if (typeof secret === 'string' && secret.trim()) {
        return secret.trim();
    }

    throw new Error('missing legacy auth secret in localStorage');
}

export async function captureAuthBootstrapStorageSnapshot(_page: LocalStorageReadablePage): Promise<AuthBootstrapStorageSnapshot> {
    const snapshot = await _page.evaluate(() => {
        if (typeof window === 'undefined') {
            return { localStorage: {}, sessionStorage: {} };
        }

        const localStorageEntries: Record<string, string> = {};
        for (let index = 0; index < window.localStorage.length; index += 1) {
            const key = window.localStorage.key(index);
            if (!key || !(key.includes('server-state-v1') || key === 'auth_credentials' || key.startsWith('auth_credentials__srv_'))) continue;
            const value = window.localStorage.getItem(key);
            if (typeof value !== 'string' || value.length === 0) continue;
            localStorageEntries[key] = value;
        }

        const sessionStorageEntries: Record<string, string> = {};
        if (window.sessionStorage) {
            for (let index = 0; index < window.sessionStorage.length; index += 1) {
                const key = window.sessionStorage.key(index);
                if (key !== 'activeServerId') continue;
                const value = window.sessionStorage.getItem(key);
                if (typeof value !== 'string' || value.length === 0) continue;
                sessionStorageEntries[key] = value;
            }
        }

        return { localStorage: localStorageEntries, sessionStorage: sessionStorageEntries };
    });

    const localStorageEntries = snapshot?.localStorage ?? {};
    const sessionStorageEntries = snapshot?.sessionStorage ?? {};
    const hasAuthCredentials = Object.keys(localStorageEntries).some((key) =>
        key === 'auth_credentials' || key.startsWith('auth_credentials__srv_'),
    );
    if (!hasAuthCredentials) {
        throw new Error('missing auth bootstrap credentials in localStorage');
    }

    return { localStorage: localStorageEntries, sessionStorage: sessionStorageEntries };
}

export async function installAuthBootstrapStorageSnapshot(
    page: AuthBootstrapStorageWritablePage,
    snapshot: AuthBootstrapStorageSnapshot,
): Promise<void> {
    const localStorageEntries = Object.fromEntries(
        Object.entries(snapshot.localStorage).filter(([key, value]) => key && typeof value === 'string' && value.length > 0),
    );
    const sessionStorageEntries = Object.fromEntries(
        Object.entries(snapshot.sessionStorage ?? {}).filter(([key, value]) => key && typeof value === 'string' && value.length > 0),
    );
    const normalizedSnapshot: AuthBootstrapStorageSnapshot = {
        localStorage: localStorageEntries,
        sessionStorage: sessionStorageEntries,
    };

    await page.addInitScript(applyAuthBootstrapStorageSnapshot, normalizedSnapshot);
    try {
        await page.evaluate(applyAuthBootstrapStorageSnapshot, normalizedSnapshot);
    } catch {
        // localStorage may be inaccessible on opaque origins (e.g. about:blank) before navigation.
        // The init script will still apply the snapshot once the page loads the target origin.
    }
}
