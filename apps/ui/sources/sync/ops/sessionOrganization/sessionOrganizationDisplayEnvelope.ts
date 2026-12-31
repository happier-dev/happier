import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import { createSessionOrganizationDisplayReaderV1, openSessionOrganizationDisplayEnvelopeV1, prepareSessionOrganizationDisplayEnvelopeForAccountModeV1, SessionOrganizationContentEnvelopeSchema, type SessionOrganizationContentEnvelope, type SessionOrganizationDisplayState as ProtocolSessionOrganizationDisplayState } from '@happier-dev/protocol/sessions/organization/content';
import type { RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import type { AccountScopedContentCryptoMaterial, AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { AccountEncryptionMigrateSessionOrganizationDirective } from '@happier-dev/protocol/account/encryptionMigrate';
import type { SessionOrganizationAccountEncryptionMigrationInventory } from '@happier-dev/protocol/sessions/organization/accountEncryptionMigrationInventory';
import type { SessionOrganizationFolder } from '@happier-dev/protocol/sessions/organization/folders';
import type { SessionOrganizationLabel } from '@happier-dev/protocol/sessions/organization/ordering';
import type { SessionOrganizationSnapshot } from '@happier-dev/protocol/sessions/organization/snapshot';
import type { SessionOrganizationTag } from '@happier-dev/protocol/sessions/organization/tags';
import type { SessionOrganizationSessionAppearance } from '@happier-dev/protocol/sessions/organization/appearances';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { AccountStorageCurrentnessUnavailableError, resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { bufferResponse } from '@/sync/http/bufferResponse';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { resolveServerScopedTransport } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport';
import type {
    SessionOrganizationDisplayState,
    UiSessionOrganizationFolder,
    UiSessionOrganizationLabel,
    UiSessionOrganizationSnapshot,
    UiSessionOrganizationTag,
    UiSessionOrganizationSessionAppearance,
} from '@/sync/domains/session/organization/types';
import { AccountEncryptionMigrationItemReadError } from '@/sync/ops/account/accountEncryptionMigrationItemReadError';

type PlainSessionOrganizationDisplayEnvelope = Extract<SessionOrganizationContentEnvelope, { t: 'plain' }>;
type SessionOrganizationDisplayScope = Readonly<{
    credentials: AuthCredentials;
    serverId?: string;
    serverUrl?: string;
    request?: (path: string, init?: RequestInit) => Promise<Response>;
}>;

function displayScopeRequest(scope: SessionOrganizationDisplayScope) {
    const { credentials, serverUrl } = scope;
    if (scope.request || !serverUrl) return scope.request;
    return async (path: string, init?: RequestInit): Promise<Response> => {
        const transport = await resolveServerScopedTransport({
            profile: (scope.serverId ? getServerProfileById(scope.serverId) : null) ?? { serverUrl },
            credentials,
        });
        try {
            return await createServerFetchAtEndpoint({ ...transport, endpointUrl: transport.canonicalServerUrl, credentials })(
                path, init, undefined, bufferResponse);
        } finally {
            await releaseCompletedServerRequest(transport);
        }
    };
}

async function captureDisplayReader(scope: SessionOrganizationDisplayScope) {
    try {
        const storage = await resolveAccountScopedStorageContext(scope.credentials, {
            usage: 'identity', allowPredecessorHome: true, request: displayScopeRequest(scope), serverId: scope.serverId, serverUrl: scope.serverUrl,
        });
        return createSessionOrganizationDisplayReaderV1(storage);
    } catch (error) {
        if (!(error instanceof AccountStorageCurrentnessUnavailableError)) throw error;
        return createSessionOrganizationDisplayReaderV1({ material: null });
    }
}

function plainEnvelope(value: unknown): PlainSessionOrganizationDisplayEnvelope {
    return SessionOrganizationContentEnvelopeSchema.parse({
        t: 'plain',
        v: value,
    }) as PlainSessionOrganizationDisplayEnvelope;
}

function mapProtocolUnavailableDisplayState(
    state: ProtocolSessionOrganizationDisplayState | undefined,
): SessionOrganizationDisplayState | null {
    return state
        ? {
            status: 'locked',
            reason: state.reason,
        }
        : null;
}

export type OpenSessionOrganizationDisplayEnvelopeResult = Readonly<{
    envelope: SessionOrganizationContentEnvelope | null;
    displayState: SessionOrganizationDisplayState;
}>;

export async function captureSessionOrganizationDisplayWriter(params: SessionOrganizationDisplayScope) {
    const storage = await resolveAccountScopedStorageContext(params.credentials, {
        usage: 'fresh-authority', allowPredecessorHome: true, request: displayScopeRequest(params), serverId: params.serverId, serverUrl: params.serverUrl,
    });
    return { mode: storage.mode, prepare: (envelope: SessionOrganizationContentEnvelope | null | undefined) =>
        prepareSessionOrganizationDisplayEnvelopeForAccountModeV1({
            envelope, accountMode: storage.mode, material: storage.material, writePolicy: storage.writePolicy, randomBytes: getRandomBytes,
        }) };
}

export async function prepareSessionOrganizationDisplayEnvelope(params: SessionOrganizationDisplayScope & Readonly<{
    value: unknown;
}>): Promise<SessionOrganizationContentEnvelope> {
    const { prepare } = await captureSessionOrganizationDisplayWriter(params);
    const envelope = prepare(plainEnvelope(params.value));
    if (!envelope) throw new Error('Session organization display is unavailable');
    return envelope;
}

export async function prepareSessionOrganizationDisplayEnvelopeForWrite(params: SessionOrganizationDisplayScope & Readonly<{
    envelope: SessionOrganizationContentEnvelope | null | undefined;
}>): Promise<SessionOrganizationContentEnvelope | null> {
    if (!params.envelope) return null;
    if (params.envelope.t === 'encrypted') return params.envelope;
    return prepareSessionOrganizationDisplayEnvelope({ ...params, value: params.envelope.v });
}

export async function openSessionOrganizationDisplayEnvelope(params: SessionOrganizationDisplayScope & Readonly<{
    envelope: SessionOrganizationContentEnvelope | null | undefined;
}>): Promise<OpenSessionOrganizationDisplayEnvelopeResult> {
    const envelope = params.envelope ?? null;
    if (envelope?.t !== 'encrypted') {
        return { envelope, displayState: openSessionOrganizationDisplayEnvelopeV1({ envelope }) };
    }
    const reader = await captureDisplayReader(params);
    try {
        return { envelope, displayState: await reader.open(envelope) };
    } finally {
        reader.dispose();
    }
}

export async function buildSessionOrganizationAccountEncryptionMigrationDirective(
    params: Readonly<{
        inventory: SessionOrganizationAccountEncryptionMigrationInventory;
        targetCredentials: AuthCredentials | null;
        toMode: 'plain' | 'e2ee';
        targetWritePolicy?: AdmittedAccountWritePolicy;
        sourceMaterial: AccountScopedContentCryptoMaterial | null;
        readPredecessorHistory?: () => Promise<RecoverySelectedResealHistory | null>;
    }>,
): Promise<AccountEncryptionMigrateSessionOrganizationDirective> {
    const rows = [
        ...params.inventory.folders.map((row) => ({
            kind: 'folder' as const,
            row,
        })),
        ...params.inventory.tags.map((row) => ({
            kind: 'tag' as const,
            row,
        })),
        ...params.inventory.labels.map((row) => ({
            kind: 'label' as const,
            row,
        })),
        ...(params.inventory.sessionAppearances ?? []).map((row) => ({
            kind: 'sessionAppearance' as const,
            row,
        })),
    ];
    if (rows.length === 0) return { action: 'assert_empty' };
    const expectedSourceEnvelopeType = params.toMode === 'plain'
        ? 'encrypted'
        : 'plain';
    if (rows.some(({ row }) =>
        row.display.t !== expectedSourceEnvelopeType)) {
        throw new Error(
            'Session Organization migration inventory does not match the source mode',
        );
    }

    const sourceMaterial = params.toMode === 'plain' ? params.sourceMaterial : null;
    if (params.toMode === 'plain' && !sourceMaterial) {
        throw new Error('Account encryption material is unavailable for Session Organization source content');
    }
    const target = params.toMode === 'e2ee' && params.targetCredentials && params.targetWritePolicy
        ? { material: resolveAccountScopedCryptoMaterialFromCredentials(params.targetCredentials, true, true), policy: params.targetWritePolicy }
        : null;
    if (params.toMode === 'e2ee' && !target) {
        throw new Error('Account encryption material is unavailable for Session Organization target content');
    }

    const source = createSessionOrganizationDisplayReaderV1({ material: sourceMaterial, readPredecessorHistory: params.readPredecessorHistory });
    const reseal = async (envelope: SessionOrganizationContentEnvelope, kind?: 'sessionFolder' | 'sessionTag'): Promise<SessionOrganizationContentEnvelope> => {
        const opened = await source.open(envelope);
        if (opened.status === 'locked') {
            const error = new Error('Session Organization source display content is unreadable');
            throw kind && opened.reason === 'content_unreadable' ? new AccountEncryptionMigrationItemReadError({ kind }, error) : error;
        }
        const plain = plainEnvelope(opened.value);
        if (!target) return plain;
        const sealed = prepareSessionOrganizationDisplayEnvelopeForAccountModeV1({
            envelope: plain, accountMode: 'e2ee', material: target.material, writePolicy: target.policy, randomBytes: getRandomBytes,
        });
        if (!sealed) throw new Error('Session Organization target display content is unavailable');
        return sealed;
    };

    try {
        const [folders, tags, labels, sessionAppearances] = await Promise.all([
            Promise.all(params.inventory.folders.map(async folder => ({ folderId: folder.folderId,
                expectedDisplay: folder.display, display: await reseal(folder.display, 'sessionFolder') }))),
            Promise.all(params.inventory.tags.map(async tag => ({ tagId: tag.tagId,
                expectedDisplay: tag.display, display: await reseal(tag.display, 'sessionTag') }))),
            Promise.all(params.inventory.labels.map(async label => ({ labelKind: label.labelKind, scopeKey: label.scopeKey,
                expectedDisplay: label.display, display: await reseal(label.display) }))),
            params.inventory.sessionAppearances && Promise.all(params.inventory.sessionAppearances.map(async appearance => ({
                sessionId: appearance.sessionId, expectedDisplay: appearance.display, display: await reseal(appearance.display),
            }))),
        ]);
        return { action: 'migrate', expectedVersion: params.inventory.version, folders, tags, labels,
            ...(sessionAppearances === undefined ? {} : { sessionAppearances }) };
    } finally {
        source.dispose();
    }
}

export async function openSessionOrganizationFolderDisplay(params: SessionOrganizationDisplayScope & Readonly<{
    folder: SessionOrganizationFolder;
}>): Promise<UiSessionOrganizationFolder> {
    const unavailableDisplayState = mapProtocolUnavailableDisplayState(params.folder.displayState);
    if (unavailableDisplayState) {
        return {
            ...params.folder,
            displayState: unavailableDisplayState,
        };
    }
    const opened = await openSessionOrganizationDisplayEnvelope({
        ...params,
        envelope: params.folder.display,
    });
    return {
        ...params.folder,
        display: opened.envelope,
        displayState: opened.displayState,
    };
}

export async function openSessionOrganizationTagDisplay(params: SessionOrganizationDisplayScope & Readonly<{
    tag: SessionOrganizationTag;
}>): Promise<UiSessionOrganizationTag> {
    const unavailableDisplayState = mapProtocolUnavailableDisplayState(params.tag.displayState);
    if (unavailableDisplayState) {
        return {
            ...params.tag,
            displayState: unavailableDisplayState,
        };
    }
    const opened = await openSessionOrganizationDisplayEnvelope({
        ...params,
        envelope: params.tag.display,
    });
    return {
        ...params.tag,
        display: opened.envelope,
        displayState: opened.displayState,
    };
}

export async function openSessionOrganizationLabelDisplay(params: SessionOrganizationDisplayScope & Readonly<{
    label: SessionOrganizationLabel;
}>): Promise<UiSessionOrganizationLabel> {
    const unavailableDisplayState = mapProtocolUnavailableDisplayState(params.label.displayState);
    if (unavailableDisplayState) {
        return {
            ...params.label,
            displayState: unavailableDisplayState,
        };
    }
    const opened = await openSessionOrganizationDisplayEnvelope({
        ...params,
        envelope: params.label.display,
    });
    return {
        ...params.label,
        display: opened.envelope,
        displayState: opened.displayState,
    };
}

export async function openSessionOrganizationSnapshotDisplayEnvelopes(params: SessionOrganizationDisplayScope & Readonly<{
    snapshot: SessionOrganizationSnapshot;
}>): Promise<UiSessionOrganizationSnapshot> {
    const { sessionAppearances, ...snapshot } = params.snapshot;
    const hasEncryptedDisplay = params.snapshot.folders.some(
        (folder) => !folder.displayState && folder.display?.t === 'encrypted',
    )
        || params.snapshot.tags.some(
            (tag) => !tag.displayState && tag.display?.t === 'encrypted',
        )
        || params.snapshot.labels.some(
            (label) => !label.displayState && label.display?.t === 'encrypted',
        )
        || (sessionAppearances ?? []).some(
            (appearance) => !appearance.displayState && appearance.display?.t === 'encrypted',
        );
    const reader = hasEncryptedDisplay ? await captureDisplayReader(params) : createSessionOrganizationDisplayReaderV1({});
    const open = async <T extends Readonly<{ display: SessionOrganizationContentEnvelope | null; displayState?: ProtocolSessionOrganizationDisplayState }>>(row: T) => ({
        ...row,
        displayState: mapProtocolUnavailableDisplayState(row.displayState) ?? await reader.open(row.display),
    });
    try {
        const [folders, tags, labels, appearances] = await Promise.all([
            Promise.all(snapshot.folders.map(open)), Promise.all(snapshot.tags.map(open)),
            Promise.all(snapshot.labels.map(open)), sessionAppearances && Promise.all(sessionAppearances.map(open)),
        ]);
        return { ...snapshot, folders, tags, labels, ...(appearances === undefined ? {} : { sessionAppearances: appearances }) };
    } finally {
        reader.dispose();
    }
}

export async function openSessionOrganizationSessionAppearanceDisplay(params: SessionOrganizationDisplayScope & Readonly<{
    appearance: SessionOrganizationSessionAppearance;
}>): Promise<UiSessionOrganizationSessionAppearance> {
    const unavailableDisplayState = mapProtocolUnavailableDisplayState(params.appearance.displayState);
    if (unavailableDisplayState) return { ...params.appearance, displayState: unavailableDisplayState };
    const opened = await openSessionOrganizationDisplayEnvelope({ ...params, envelope: params.appearance.display });
    return { ...params.appearance, displayState: opened.displayState };
}
