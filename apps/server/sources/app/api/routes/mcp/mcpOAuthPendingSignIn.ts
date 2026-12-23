import { createHash, randomBytes } from "node:crypto";

import type { ApiTokenGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import type { PrivateLabelStoredV1 } from "@happier-dev/protocol/crypto/privateLabelV1";
import { decodeBase64, encodeBase64 } from "privacy-kit";

import { decryptString, encryptString } from "@/modules/encrypt";
import type { Tx } from "@/storage/inTx";
import { deleteRepeatKeyExact, fetchRepeatKey, saveRepeatKey } from "@/storage/queue/repeatKey";

const MCP_OAUTH_PENDING_TTL_MS = 5 * 60 * 1000;

interface McpOAuthRequestFacts {
    readonly accountId: string;
    readonly clientId: string;
    readonly clientName: string;
    readonly redirectUri: string;
    readonly codeChallenge: string;
    readonly scope: string;
    readonly resource: string;
}

/** The consent request a signed-in person has open. */
export interface PendingMcpOAuthConsent extends McpOAuthRequestFacts {
    readonly state?: string;
}

/** What the person approved, waiting for the app to exchange its one-time code. */
export interface PendingMcpOAuthCode extends McpOAuthRequestFacts {
    readonly signedCredential: Readonly<{
        tokenEpoch?: number;
        signInId?: string;
        legacySignIn?: true;
    }>;
    readonly grant: ApiTokenGrantV1;
    readonly encryptedContent?: "via_home";
    /** The person's proof for that consent, bound to `tokenId`, which the exchange then uses. */
    readonly encryptedContentProof?: string;
    readonly tokenId?: string;
    readonly label?: PrivateLabelStoredV1;
}

type PendingRecords = { consent: PendingMcpOAuthConsent; code: PendingMcpOAuthCode };
type PendingKind = keyof PendingRecords;

/** One live row as it was read. Taking it deletes exactly these bytes. */
export type StoredMcpOAuthPending<K extends PendingKind> = Readonly<{ key: string; value: string; record: PendingRecords[K] }>;

/** Any replica can continue the sign-in, so the row is addressed by the bearer's digest; the bearer itself is never stored. */
function pendingKey(kind: PendingKind, bearer: string): string {
    return `mcp_oauth_${kind}_${createHash("sha256").update(bearer, "utf8").digest("base64url")}`;
}

export async function issueMcpOAuthPendingInTx<K extends PendingKind>(
    tx: Tx, kind: K, record: PendingRecords[K], nowMs: number,
): Promise<Readonly<{ bearer: string; expiresAtMs: number }>> {
    const bearer = randomBytes(32).toString("base64url");
    const key = pendingKey(kind, bearer);
    const expiresAtMs = nowMs + MCP_OAUTH_PENDING_TTL_MS;
    // Sealed at rest: it names the app, which an encrypted Account's finished token keeps in its sealed label.
    await saveRepeatKey(tx, key, encodeBase64(encryptString([key], JSON.stringify(record))), expiresAtMs);
    return { bearer, expiresAtMs };
}

export async function readMcpOAuthPending<K extends PendingKind>(
    tx: Tx, kind: K, bearer: string, nowMs: number,
): Promise<StoredMcpOAuthPending<K> | null> {
    const key = pendingKey(kind, bearer);
    const value = await fetchRepeatKey(tx, key, new Date(nowMs));
    if (value === null) return null;
    return { key, value, record: JSON.parse(decryptString([key], decodeBase64(value))) as PendingRecords[K] };
}

/** One use: of any number of replicas taking the same row, exactly one gets true. */
export function takeMcpOAuthPendingInTx(
    tx: Tx, pending: Readonly<{ key: string; value: string }>, nowMs: number,
): Promise<boolean> {
    return deleteRepeatKeyExact(tx, pending.key, pending.value, new Date(nowMs));
}
