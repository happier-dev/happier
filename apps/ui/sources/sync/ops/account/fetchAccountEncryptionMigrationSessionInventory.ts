import { StoredSessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readSessionReadBatchFailureCodeV1 } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { SessionDisplayProjectionV1Schema } from '@happier-dev/protocol/sessions';

import {
    fetchSessionListPageCompat,
} from '@/sync/engine/sessions/sessionHttpCompat';
import type {
    AccountEncryptionMigrationSessionRow,
} from './buildAccountEncryptionMigrationStorageDirectives';
import { readSessionMetadataLayoutVersion } from '@/sync/engine/sessions/parsePlainSessionPayload';
import { normalizeSessionAccessProjection } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { homeDomainReadError, withHomeDomainReadRefusal } from '@/sync/api/home/homeDomainHttpFailure';
import { readSessionParts, SessionPartsInvalidResponseError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionBatchForAuthority';
import {
    assertAccountEncryptionMigrationScopeCurrent,
    type AccountEncryptionMigrationScope,
} from '@/sync/domains/settings/scope/accountSettingsScope';

type SessionInventoryRequest = (
    path: string,
    init: RequestInit,
) => Promise<Response>;

const SESSION_INVENTORY_PATHS = [
    '/v2/sessions?includePinned=false',
    '/v2/sessions/archived',
] as const;

type SessionInventoryScan = Readonly<{
    token: string;
    /** Must be the request captured for the mounted Home/Account scope. */
    request: SessionInventoryRequest;
    scope: AccountEncryptionMigrationScope;
}>;

export async function scanAccountEncryptionSessionInventory(
    params: SessionInventoryScan,
    onSession: (row: Awaited<ReturnType<typeof fetchSessionListPageCompat>>['sessions'][number],
        encryptionMode: 'plain' | 'e2ee') => void,
): Promise<void> {
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    const seenSessionIds = new Set<string>();

    for (const sessionListPath of SESSION_INVENTORY_PATHS) {
        let cursor: string | null = null;
        const seenCursors = new Set<string>();
        while (true) {
            const page = await fetchSessionListPageCompat({
                request: params.request,
                token: params.token,
                sessionListPath,
                cursor,
                limit: 200,
                allowLegacyV1Fallback: false,
            });
            assertAccountEncryptionMigrationScopeCurrent(params.scope);
            for (const row of page.sessions) {
                if (seenSessionIds.has(row.id)) {
                    throw new Error(
                        `Duplicate Session migration inventory row (${row.id})`,
                    );
                }
                seenSessionIds.add(row.id);
                if (row.encryptionMode !== 'plain' && row.encryptionMode !== 'e2ee') {
                    throw new Error(`Session encryption mode is unavailable (${row.id})`);
                }
                onSession(row, row.encryptionMode);
            }
            if (!page.hasNext) break;
            if (!page.nextCursor) {
                throw new Error(
                    `Session migration inventory pagination is incomplete (${sessionListPath})`,
                );
            }
            if (seenCursors.has(page.nextCursor)) {
                throw new Error(
                    `Session migration inventory returned a repeated cursor (${sessionListPath})`,
                );
            }
            seenCursors.add(page.nextCursor);
            cursor = page.nextCursor;
        }
    }
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
}

export async function fetchAccountEncryptionMigrationSessionInventory(
    params: SessionInventoryScan & Readonly<{
        /** Every visible Session, including layout-0 and recipients, before migration filtering. */
        onSession?: (session: Readonly<{ sessionId: string; encryptionMode: 'plain' | 'e2ee' }>) => void;
    }>,
): Promise<readonly AccountEncryptionMigrationSessionRow[]> {
    const assertCurrent = () => assertAccountEncryptionMigrationScopeCurrent(params.scope);
    const request = withHomeDomainReadRefusal((path, init) => params.request(path, {
        ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), Authorization: `Bearer ${params.token}` },
    }), 'Session migration snapshot is unavailable', { assertCurrent });
    const rows: AccountEncryptionMigrationSessionRow[] = [];
    const ownedSessions = new Map<string, 'plain' | 'e2ee'>();
    await scanAccountEncryptionSessionInventory(params, (row, encryptionMode) => {
        params.onSession?.({ sessionId: row.id, encryptionMode });
        const metadataLayoutVersion = readSessionMetadataLayoutVersion(row.metadataLayoutVersion);
        if (metadataLayoutVersion === 0) return;
        if (metadataLayoutVersion !== 1) {
            throw new Error(
                `Unsupported Session metadata layout (${row.id})`,
            );
        }
        const access = normalizeSessionAccessProjection(row, { allowLegacy: true });
        if (!access) {
            throw new Error(
                `Session ownership is unavailable (${row.id})`,
            );
        }
        if (access.role !== 'owner') return;
        ownedSessions.set(row.id, encryptionMode);
    });
    if (!ownedSessions.size) return rows;
    const parts = await readSessionParts({
        request,
        sessionIds: [...ownedSessions.keys()], includeSnapshot: true, includeTurns: false, includeMessages: false,
        assertCurrent,
    });
    for (const [sessionId, encryptionMode] of ownedSessions) {
        const part = parts.get(sessionId);
        const detail = part?.detail;
        if (!detail) throw new SessionPartsInvalidResponseError();
        if (detail.status !== 200) {
            throw homeDomainReadError(detail.status, detail.body, part?.requestId, 'Session migration snapshot is unavailable',
                undefined, readSessionReadBatchFailureCodeV1(detail.body));
        }
        const row = detail.body.session;
        const access = normalizeSessionAccessProjection(row, { allowLegacy: true });
        if (row.id !== sessionId || row.encryptionMode !== encryptionMode
            || readSessionMetadataLayoutVersion(row.metadataLayoutVersion) !== 1 || access?.role !== 'owner') {
            throw new SessionPartsInvalidResponseError();
        }
        const ownerMetadata = StoredSessionOwnerMetadataEnvelopeV1Schema.safeParse(row.ownerMetadata);
        if (!ownerMetadata.success || !Number.isSafeInteger(row.metadataVersion) || !Number.isSafeInteger(row.agentStateVersion)) {
            throw new Error(`Session migration snapshot is incomplete (${row.id})`);
        }
        const display = SessionDisplayProjectionV1Schema.safeParse(row.displayProjectionV1);
        rows.push({ id: row.id, metadataLayoutVersion: 1, metadataVersion: row.metadataVersion,
            agentStateVersion: row.agentStateVersion!, ownerMetadata: ownerMetadata.data, encryptionMode,
            ...(row.runtimePlacement ? { runtimePlacement: row.runtimePlacement } : {}),
            ...(row.origin?.kind === 'run_step' ? { origin: row.origin, dataEncryptionKey: row.dataEncryptionKey } : {}),
            displayProjectionV1: display.success ? display.data : null });
    }
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    return rows;
}
