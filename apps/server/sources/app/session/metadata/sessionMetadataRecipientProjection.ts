import { parseSessionOwnerMetadataEnvelopeV1, SESSION_METADATA_LAYOUT_VERSION_V1, SessionSharedMetadataV1Schema, validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { SessionMetadataRecipientProjectionV1, SessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { validateSessionDisplayProjectionV1, type SessionDisplayProjectionV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { validateSessionOwnerDisplayEnvelopeForAccountModeV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import type { Prisma } from "@prisma/client";

import {
    deriveAccountEncryptionCurrentnessFromRow,
} from "@/app/encryption/accountContentKeyAdmission";
import type { Tx } from "@/storage/inTx";
import { readSnapshotOwnerAccountCurrentness } from "@/storage/captureReadSnapshot";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { resolveCurrentSessionRecipientAccountIdsBySessionInTx } from "@/app/session/access/sessionRecipients";
import { isPublicSessionShareActive } from "@/app/share/publicSessionSharePublication";
import {
    canRetainEncryptedStepSessionOwnerMetadata,
    resolveStoredSessionOwnerMetadataMode,
    type SessionOwnerMetadataAccountMode,
    type SessionOwnerMetadataStoredOrigin,
} from "./sessionOwnerMetadataPersistence";

export const SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_CODE =
    "metadata_privacy_upgrade_required" as const;
export const SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_MESSAGE =
    "Session metadata privacy upgrade required" as const;

export class SessionMetadataPrivacyUpgradeRequiredError extends Error {
    readonly code = SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_CODE;

    constructor() {
        super(SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_MESSAGE);
        this.name = "SessionMetadataPrivacyUpgradeRequiredError";
    }
}

export type SessionMetadataRecipientProjectionInput = Readonly<{
    id?: string;
    accountId: string;
    runtimeMachineTarget?: unknown;
    metadata: string;
    metadataVersion: number;
    metadataLayoutVersion?: number | null;
    ownerMetadata?: string | SessionOwnerMetadataEnvelopeV1 | null;
    agentState: string | null;
    agentStateVersion: number;
    projectKey?: string | null;
    workspaceId?: string | null;
    botPausedAt?: bigint | number | null;
    /** Stored JSON or an already-captured current wire projection. */
    displayProjectionV1?: string | SessionDisplayProjectionV1 | null;
}> & SessionOwnerMetadataStoredOrigin;

type LegacySessionMetadataRecipientProjection = Readonly<{
    metadata: string;
    metadataVersion: number;
    metadataLayoutVersion: 0;
    agentState: string | null;
    agentStateVersion: number;
}>;

export type SessionMetadataRecipientProjection =
    | LegacySessionMetadataRecipientProjection
    | SessionMetadataRecipientProjectionV1;

export type SessionMetadataOwnerAccountMode =
    SessionOwnerMetadataAccountMode;

/** Admit the captured envelope against current Account authority, retaining its structural proof. */
export function assertSessionOwnerMetadataCurrentness(params: Readonly<{
    metadataLayoutVersion: number; ownerMetadata: string | SessionOwnerMetadataEnvelopeV1 | null;
    ownerMetadataMode: SessionMetadataOwnerAccountMode;
    session?: SessionOwnerMetadataStoredOrigin;
}>): SessionOwnerMetadataEnvelopeV1 {
    if (params.metadataLayoutVersion !== SESSION_METADATA_LAYOUT_VERSION_V1) {
        throw new SessionMetadataPrivacyUpgradeRequiredError();
    }
    const envelope = typeof params.ownerMetadata === "string"
        ? parseSessionOwnerMetadataEnvelopeV1(params.ownerMetadata)
        : params.ownerMetadata;
    if (envelope === null) throw new SessionMetadataPrivacyUpgradeRequiredError();
    // An Account transition may have carried this encrypted tuple unchanged.
    // Treating it as an opaque envelope leaves the ordinary write mode in force.
    const mode = envelope.t === 'encrypted' && params.session && canRetainEncryptedStepSessionOwnerMetadata(params.session)
        ? 'e2ee' : params.ownerMetadataMode;
    if (!validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1({ accountMode: mode, envelope }).ok) {
        throw new SessionMetadataPrivacyUpgradeRequiredError();
    }
    return envelope;
}

export const SESSION_METADATA_PRIVACY_UPGRADE_SOURCE_WHERE = {
    metadataLayoutVersion: 0, ownerMetadata: null,
} as const;

const potentiallySharedLegacyMetadata = {
    ...SESSION_METADATA_PRIVACY_UPGRADE_SOURCE_WHERE,
    OR: [{ grants: { some: {} } }, { publicShare: { isNot: null } }],
} satisfies Prisma.SessionWhereInput;

export async function hasSessionMetadataPrivacyUpgradeCandidatesInTx(tx: Tx, accountId: string): Promise<boolean> {
    return (await tx.session.findFirst({
        where: { accountId, ...potentiallySharedLegacyMetadata },
        select: { id: true },
    })) !== null;
}

/** Pending owner upgrades include archived/offscreen Sessions, but never private-only rows. */
export async function listSessionMetadataPrivacyUpgradeIdsInTx(tx: Tx, accountId: string): Promise<string[]> {
    const rows = await tx.session.findMany({
        where: { accountId, ...potentiallySharedLegacyMetadata },
        select: { id: true, publicShare: { select: { expiresAt: true } } },
        orderBy: { id: "asc" },
    });
    const recipients = await resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, {
        sessionIds: rows.map(row => row.id),
    });
    return rows.filter(row => (row.publicShare !== null && isPublicSessionShareActive(row.publicShare))
        || (recipients.get(row.id) ?? []).some(recipientId => recipientId !== accountId))
        .map(row => row.id);
}

export type SessionMetadataRecipientAuthority =
    | Readonly<{
        type: "owner";
        accountId: string;
        accountMode: SessionMetadataOwnerAccountMode;
      }>
    | Readonly<{
        type: "legacy_owner";
        accountId: string;
      }>
    | Readonly<{
        type: "shared";
        accountId: string | null;
        ownerAccountMode?: SessionMetadataOwnerAccountMode;
      }>;

/** Agent-state documents belong to the Session's owning Account. */
export function projectSessionAgentStateForAccount(
    session: Readonly<{ accountId: string; agentState: string | null }>, recipientAccountId: string | null,
): string | null {
    return session.accountId === recipientAccountId ? session.agentState : null;
}

/** A missing or invalid display leaf withdraws only display, never full content. */
export function projectSessionDisplayForRecipient(params: Readonly<{
    session: Pick<SessionMetadataRecipientProjectionInput, 'accountId' | 'encryptionMode' | 'metadataVersion' | 'metadataLayoutVersion' | 'displayProjectionV1'>;
    recipient: SessionMetadataRecipientAuthority;
}>): SessionDisplayProjectionV1 | undefined {
    const { session, recipient } = params;
    if (!session.displayProjectionV1 || session.metadataLayoutVersion !== 1) return undefined;
    let stored: unknown = session.displayProjectionV1;
    if (typeof stored === 'string') {
        try { stored = JSON.parse(stored); } catch { return undefined; }
    }
    if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return undefined;
    const context = {
        sessionMode: session.encryptionMode === 'plain' ? 'plain' as const : 'e2ee' as const,
        metadataVersion: session.metadataVersion,
        metadataLayoutVersion: session.metadataLayoutVersion,
    };
    const storedRecord = stored as Record<string, unknown>;
    let sharedProjection: Record<string, unknown>;
    if ("owner" in storedRecord) {
        sharedProjection = {};
        for (const key in storedRecord) {
            if (key !== "owner" && Object.hasOwn(storedRecord, key)) {
                sharedProjection[key] = storedRecord[key];
            }
        }
    } else {
        sharedProjection = storedRecord;
    }
    const shared = validateSessionDisplayProjectionV1({ ...context, projection: sharedProjection });
    if (!shared.ok) return undefined;
    const isOwner = recipient.type !== 'shared' && recipient.accountId === session.accountId;
    if (!isOwner || recipient.type !== 'owner') return shared.projection;
    const owner = validateSessionOwnerDisplayEnvelopeForAccountModeV1({ envelope: storedRecord.owner, accountMode: recipient.accountMode });
    return owner.ok ? { ...shared.projection, owner: owner.envelope } : shared.projection;
}

/** Full-document-free list admission shares the exact recipient authority of full detail. */
export function projectSessionMetadataDocumentDescriptorForRecipient(params: Readonly<{
    session: Pick<SessionMetadataRecipientProjectionInput, 'accountId' | 'metadataLayoutVersion' | 'metadataVersion' | 'agentStateVersion'
        | 'id' | 'encryptionMode' | 'displayProjectionV1'>;
    recipient: SessionMetadataRecipientAuthority;
}>) {
    const { session, recipient } = params;
    const isOwner = recipient.type !== 'shared' && recipient.accountId === session.accountId;
    const metadataLayoutVersion = session.metadataLayoutVersion ?? 0;
    if (metadataLayoutVersion === 0 ? !isOwner : metadataLayoutVersion !== SESSION_METADATA_LAYOUT_VERSION_V1
        || recipient.type === 'legacy_owner'
        || (recipient.type === 'owner' ? recipient.accountMode : recipient.ownerAccountMode) === undefined) {
        throw new SessionMetadataPrivacyUpgradeRequiredError();
    }
    const displayProjectionV1 = projectSessionDisplayForRecipient(params);
    return {
        ...(displayProjectionV1 ? { displayProjectionV1 } : {}),
        documents: 'omitted' as const,
        metadataAudience: isOwner ? 'owner' as const : 'shared' as const,
        agentStateDocument: isOwner ? 'omitted' as const : 'redacted' as const,
        metadataLayoutVersion,
        metadataVersion: session.metadataVersion,
        agentStateVersion: session.agentStateVersion,
    };
}

export function requiresSessionMetadataOwnerAccountMode(params: Readonly<{
    session: Readonly<{
        accountId: string;
        metadataLayoutVersion?: number | null;
    }>;
}>): boolean {
    return params.session.metadataLayoutVersion
        === SESSION_METADATA_LAYOUT_VERSION_V1;
}

/** Selects rows representable by one captured stored-content compatibility result. */
export function createSessionMetadataListRepresentabilityWhere(
    compatibility: Readonly<{ supportsCurrentProtocol: boolean }>,
): Prisma.SessionWhereInput {
    return compatibility.supportsCurrentProtocol
        ? {}
        : { metadataLayoutVersion: { not: SESSION_METADATA_LAYOUT_VERSION_V1 } };
}

type SessionMetadataOwnerAccountCurrentnessRow = Readonly<{
    id: string;
    publicKey: string | null;
    encryptionMode: string | null;
    contentPublicKey: Uint8Array | null;
    contentPublicKeySig: Uint8Array | null;
}>;

export const sessionMetadataOwnerAccountCurrentnessSelect = {
    publicKey: true,
    encryptionMode: true,
    contentPublicKey: true,
    contentPublicKeySig: true,
} as const satisfies Prisma.AccountSelect;

export function deriveSessionMetadataOwnerAccountMode(
    account: Omit<SessionMetadataOwnerAccountCurrentnessRow, "id"> | null,
): SessionMetadataOwnerAccountMode {
    const currentness = account
        ? deriveAccountEncryptionCurrentnessFromRow(account)
        : null;
    if (currentness?.status !== "ready") {
        throw new SessionMetadataPrivacyUpgradeRequiredError();
    }
    return currentness.currentness.encryptionMode;
}

/**
 * Reads the persisted owning-Account currentness required before any layout-one
 * Session metadata disclosure. Invalid or incomplete E2EE bindings remain a
 * privacy failure; callers must never infer mode from the Session envelope.
 */
export async function readSessionMetadataOwnerAccountMode(
    client: Pick<Tx, "account">,
    accountId: string,
): Promise<SessionMetadataOwnerAccountMode> {
    const account = await client.account.findUnique({
        where: { id: accountId },
        select: sessionMetadataOwnerAccountCurrentnessSelect,
    });
    return deriveSessionMetadataOwnerAccountMode(account);
}

/**
 * Reads one validated Account-currentness snapshot per distinct Session owner.
 * List routes use this batched owner query so recipient projection cannot degrade
 * into a per-row Account lookup.
 */
export async function readSessionMetadataOwnerAccountModes(
    client: Pick<Tx, "account">,
    accountIds: readonly string[],
): Promise<ReadonlyMap<string, SessionMetadataOwnerAccountMode>> {
    const distinctAccountIds = [...new Set(accountIds)];
    if (distinctAccountIds.length === 0) return new Map();

    const modes = new Map<string, SessionMetadataOwnerAccountMode>();
    const missingAccountIds: string[] = [];
    for (let i = 0; i < distinctAccountIds.length; i += 1) {
        const accountId = distinctAccountIds[i]!;
        const captured = readSnapshotOwnerAccountCurrentness(client, accountId);
        if (captured !== undefined) {
            modes.set(accountId, deriveSessionMetadataOwnerAccountMode(captured));
        } else {
            missingAccountIds.push(accountId);
        }
    }
    if (missingAccountIds.length === 0) return modes;
    if (missingAccountIds.length === 1) {
        const accountId = missingAccountIds[0]!;
        modes.set(accountId, await readSessionMetadataOwnerAccountMode(client, accountId));
        return modes;
    }

    const fetchAccountChunk = (chunk: readonly string[]) => client.account.findMany({
        where: { id: { in: [...chunk] } },
        select: { id: true, ...sessionMetadataOwnerAccountCurrentnessSelect },
    });
    const accounts: Awaited<ReturnType<typeof fetchAccountChunk>> = [];
    for (const chunk of portableQueryChunks({ values: missingAccountIds, bindingsPerValue: 1 })) {
        accounts.push(...await fetchAccountChunk(chunk));
    }
    if (accounts.length !== missingAccountIds.length) {
        throw new SessionMetadataPrivacyUpgradeRequiredError();
    }

    for (const account of accounts) {
        modes.set(account.id, deriveSessionMetadataOwnerAccountMode(account));
    }
    return modes;
}

/**
 * The single server-side owner/recipient projection boundary for persisted
 * session envelopes. Ciphertexts remain opaque; only ownership and the stored
 * split-layout marker determine which envelope can leave the server.
 */
export function projectSessionMetadataForRecipient(params: Readonly<{
    session: SessionMetadataRecipientProjectionInput & Readonly<{ metadataLayoutVersion: 1 }>;
    recipient: SessionMetadataRecipientAuthority;
    onDocumentProjection?: (descriptor: ReturnType<typeof projectSessionMetadataDocumentDescriptorForRecipient>) => void;
}>): SessionMetadataRecipientProjectionV1;
export function projectSessionMetadataForRecipient(params: Readonly<{
    session: SessionMetadataRecipientProjectionInput;
    recipient: SessionMetadataRecipientAuthority;
    onDocumentProjection?: (descriptor: ReturnType<typeof projectSessionMetadataDocumentDescriptorForRecipient>) => void;
}>): SessionMetadataRecipientProjection;
export function projectSessionMetadataForRecipient(params: Readonly<{
    session: SessionMetadataRecipientProjectionInput;
    recipient: SessionMetadataRecipientAuthority;
    onDocumentProjection?: (descriptor: ReturnType<typeof projectSessionMetadataDocumentDescriptorForRecipient>) => void;
}>): SessionMetadataRecipientProjection {
    const { session, recipient, onDocumentProjection } = params;
    const isOwner =
        recipient.type !== "shared"
        && recipient.accountId === session.accountId;
    const metadataLayoutVersion = session.metadataLayoutVersion ?? 0;

    if (metadataLayoutVersion === 0) {
        if (
            !isOwner
            || (session.ownerMetadata !== null && session.ownerMetadata !== undefined)
        ) {
            throw new SessionMetadataPrivacyUpgradeRequiredError();
        }
        if (onDocumentProjection !== undefined) {
            onDocumentProjection(projectSessionMetadataDocumentDescriptorForRecipient(params));
        }
        return {
            metadata: session.metadata,
            metadataVersion: session.metadataVersion,
            metadataLayoutVersion: 0,
            agentState: session.agentState,
            agentStateVersion: session.agentStateVersion,
        };
    }

    if (metadataLayoutVersion !== SESSION_METADATA_LAYOUT_VERSION_V1 || recipient.type === "legacy_owner") {
        throw new SessionMetadataPrivacyUpgradeRequiredError();
    }
    const ownerAccountMode = recipient.type === "owner"
        ? recipient.accountMode
        : recipient.ownerAccountMode;
    if (ownerAccountMode === undefined) {
        throw new SessionMetadataPrivacyUpgradeRequiredError();
    }
    const displayProjectionV1 = session.displayProjectionV1
        ? projectSessionDisplayForRecipient(params)
        : undefined;
    if (session.encryptionMode === "plain") {
        let sharedMetadata: unknown;
        try {
            sharedMetadata = JSON.parse(session.metadata);
        } catch {
            throw new SessionMetadataPrivacyUpgradeRequiredError();
        }
        if (!SessionSharedMetadataV1Schema.safeParse(sharedMetadata).success) {
            throw new SessionMetadataPrivacyUpgradeRequiredError();
        }
    }
    const validatedOwnerMetadata = assertSessionOwnerMetadataCurrentness({
        metadataLayoutVersion, ownerMetadata: session.ownerMetadata ?? null,
        ownerMetadataMode: resolveStoredSessionOwnerMetadataMode({ accountMode: ownerAccountMode, session }),
        session,
    });

    const botPausedAt = session.botPausedAt === undefined
        ? undefined
        : session.botPausedAt === null ? null : Number(session.botPausedAt);
    if (onDocumentProjection !== undefined) {
        onDocumentProjection({
            ...(displayProjectionV1 ? { displayProjectionV1 } : {}),
            documents: "omitted" as const,
            metadataAudience: isOwner ? "owner" as const : "shared" as const,
            agentStateDocument: isOwner ? "omitted" as const : "redacted" as const,
            metadataLayoutVersion,
            metadataVersion: session.metadataVersion,
            agentStateVersion: session.agentStateVersion,
        });
    }
    if (isOwner) {
        if (recipient.type !== "owner") {
            throw new SessionMetadataPrivacyUpgradeRequiredError();
        }
        const out: Record<string, unknown> = {
            metadata: session.metadata,
            metadataVersion: session.metadataVersion,
            metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
            ownerMetadata: validatedOwnerMetadata,
        };
        if (displayProjectionV1) out.displayProjectionV1 = displayProjectionV1;
        if (session.projectKey !== undefined) out.projectKey = session.projectKey;
        if (session.workspaceId !== undefined) out.workspaceId = session.workspaceId;
        if (botPausedAt !== undefined) out.botPausedAt = botPausedAt;
        out.agentState = session.agentState;
        out.agentStateVersion = session.agentStateVersion;
        return out as SessionMetadataRecipientProjectionV1;
    }

    const out: Record<string, unknown> = {
        metadata: session.metadata,
        metadataVersion: session.metadataVersion,
        metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
    };
    if (session.projectKey !== undefined) out.projectKey = session.projectKey;
    if (session.workspaceId !== undefined) out.workspaceId = session.workspaceId;
    if (botPausedAt !== undefined) out.botPausedAt = botPausedAt;
    out.agentState = null;
    if (displayProjectionV1) out.displayProjectionV1 = displayProjectionV1;
    out.agentStateVersion = session.agentStateVersion;
    return out as SessionMetadataRecipientProjectionV1;
}

export function isSessionMetadataPrivacyUpgradeRequiredError(
    error: unknown,
): error is SessionMetadataPrivacyUpgradeRequiredError {
    return error instanceof SessionMetadataPrivacyUpgradeRequiredError;
}

export function createSessionMetadataPrivacyUpgradeRequiredResponse() {
    return {
        error: SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_MESSAGE,
        code: SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_CODE,
    };
}
