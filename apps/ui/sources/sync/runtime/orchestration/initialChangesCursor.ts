import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { fetchCurrentChangesCursor } from '@/sync/api/session/apiChanges';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { canonicalizeServerUrl } from '@/sync/domains/server/url/serverUrlCanonical';
import type { ServerFetch } from '@/sync/http/client';

/** The initial snapshot cut survives a same-authority runtime rebuild, not logout or a scope change. */
export class InitialChangesCursor {
    private acquisition: {
        scopeKey: string;
        cursor: string | null;
        pending: Promise<string | null> | null;
        owner: object | null;
    } | null = null;

    reset(): void {
        this.acquisition = null;
    }

    retireOwner(owner: object): void {
        if (this.acquisition?.owner === owner) {
            this.acquisition = null;
        }
    }

    async waitForPendingCapture(): Promise<void> {
        await this.acquisition?.pending;
    }

    /** The cut this start already read or is reading; null when there is none. */
    async readCapture(): Promise<string | null> {
        return this.acquisition?.cursor ?? await this.acquisition?.pending ?? null;
    }

    async capture(params: Readonly<{
        serverId: string;
        serverUrl: string;
        accountId: string;
        sessionId?: string;
        credentials: AuthCredentials;
        currentCursor: string | null;
        request: ServerFetch;
        isCurrent: () => boolean;
        owner?: object;
    }>): Promise<string | null> {
        if (!params.isCurrent()) return null;
        // A durable checkpoint/current replay is stronger than the initial cut; avoid scope-key
        // canonicalization work on reconnects when no prior initial acquisition is held.
        if (typeof params.currentCursor === 'string' && this.acquisition === null) return params.currentCursor;
        const scopeKey = JSON.stringify([
            resolveServerProfileScopeIdForIdentifier(params.serverId), canonicalizeServerUrl(params.serverUrl),
            params.accountId, resolveAuthCredentialsScopeKey(params.credentials), params.sessionId ?? null,
        ]);
        if (this.acquisition?.scopeKey !== scopeKey) {
            this.acquisition = { scopeKey, cursor: null, pending: null, owner: null };
        }
        const acquisition = this.acquisition;
        if (params.currentCursor !== null) return params.currentCursor;
        if (acquisition.cursor !== null) return acquisition.cursor;
        if (acquisition.pending) return acquisition.pending;
        acquisition.owner = params.owner ?? null;
        const pending = fetchCurrentChangesCursor(params).then(result => {
            if (this.acquisition !== acquisition || !params.isCurrent() || result.status !== 'ok') return null;
            acquisition.cursor = result.cursor;
            return result.cursor;
        }).finally(() => {
            if (acquisition.pending === pending) acquisition.pending = null;
        });
        acquisition.pending = pending;
        return pending;
    }
}
