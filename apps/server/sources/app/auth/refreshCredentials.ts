import { createHash, randomBytes } from 'node:crypto';
import { decryptBytes, encryptBytes } from '@/modules/encrypt';
import type { Tx } from '@/storage/inTx';
import { revokeAccountSignInInTx } from './accountSignIns';
import { AuthTokenProvenanceSchema, AuthTokenProvenanceV2Schema, type AuthTokenProvenanceAny } from '@happier-dev/protocol/auth/authToken';
import { ACCOUNT_REFRESH_CREDENTIAL_V1_SOURCE } from '@happier-dev/protocol/auth/refreshCredential';

const refreshCredentialPattern = new RegExp(`^${ACCOUNT_REFRESH_CREDENTIAL_V1_SOURCE}$`, 'u');

export function digestRefreshCredential(credential: string): string {
    return createHash('sha256').update(credential).digest('hex');
}

export function createRefreshCredential(signInId: string): string {
    if (!/^[A-Za-z0-9_-]{1,191}$/u.test(signInId)) throw new Error('Invalid sign-in ID');
    return `hpr1.${signInId}.${randomBytes(32).toString('base64url')}`;
}

export function parseRefreshCredential(credential: string): Readonly<{ signInId: string; digest: string }> | null {
    const match = refreshCredentialPattern.exec(credential);
    return match ? { signInId: match[1]!, digest: digestRefreshCredential(credential) } : null;
}

export type RefreshCredentialState = Readonly<{
    currentDigest: string;
    retiredDigests: readonly string[];
    generation: number;
    swappedAt: Date | null;
    lastSeenAt: Date | null;
    createdAt: Date;
}>;

function isIdleForRefresh(lastSeenAt: Date | null, createdAt: Date, now: Date): boolean {
    const idleCutoff = new Date(now);
    idleCutoff.setUTCFullYear(idleCutoff.getUTCFullYear() - 1);
    return (lastSeenAt ?? createdAt) < idleCutoff;
}

export function decideRefreshCredential(
    state: RefreshCredentialState,
    presentedDigest: string,
    now: Date,
): Readonly<{ status: 'rotate' | 'grace' | 'revoke' | 'invalid' | 'expired' }> {
    const current = presentedDigest === state.currentDigest;
    const retiredIndex = state.retiredDigests.indexOf(presentedDigest);
    if (!current && retiredIndex < 0) return { status: 'invalid' };

    if (isIdleForRefresh(state.lastSeenAt, state.createdAt, now)) return { status: 'expired' };

    if (current) return { status: 'rotate' };
    if (retiredIndex === 0 && state.swappedAt
        && now.getTime() - state.swappedAt.getTime() <= 60_000) return { status: 'grace' };
    return { status: 'revoke' };
}

export function nextRefreshCredentialState(
    state: Pick<RefreshCredentialState, 'currentDigest' | 'retiredDigests' | 'generation'>,
    nextDigest: string,
) {
    return {
        currentDigest: nextDigest,
        retiredDigests: [state.currentDigest, ...state.retiredDigests],
        generation: state.generation + 1,
    };
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function gracePath(signInId: string): string[] {
    return ['auth', 'refresh-credential', signInId, 'grace'];
}

function readRetiredDigests(value: unknown): string[] | null {
    if (value === null) return [];
    return Array.isArray(value) && value.every(item => typeof item === 'string' && /^[a-f0-9]{64}$/u.test(item))
        ? value : null;
}

/** Issuance shares the sign-in transaction, so the plaintext never persists. */
export type RefreshCredentialMintContext = Readonly<{ provenance: AuthTokenProvenanceAny; extras: unknown }>;

export class RefreshCredentialBootstrapRefusedError extends Error {
    constructor() { super('Refresh credential bootstrap refused for this sign-in'); }
}

function parseMintContext(serialized: string | null, kind: string): RefreshCredentialMintContext | null {
    if (!serialized) return null;
    try {
        const value: unknown = JSON.parse(serialized);
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
        const fields = value as Record<string, unknown>;
        const provenance = AuthTokenProvenanceV2Schema.safeParse(fields.provenance);
        const legacyProvenance = provenance.success ? null : AuthTokenProvenanceSchema.safeParse(fields.provenance);
        const parsed = provenance.success ? provenance.data : legacyProvenance?.success ? legacyProvenance.data : null;
        if (!parsed || parsed.kind !== kind) return null;
        if (!fields.extras || typeof fields.extras !== 'object' || Array.isArray(fields.extras)) return null;
        return { provenance: parsed, extras: fields.extras };
    } catch {
        return null;
    }
}

export async function issueRefreshCredentialInTx(tx: Tx, signInId: string, context: RefreshCredentialMintContext): Promise<string> {
    const serializedContext = JSON.stringify(context);
    const attemptIssue = async (): Promise<string | null> => {
        const row = await tx.accountSignIn.findUnique({
            where: { id: signInId },
            select: { refreshCredentialDigest: true, refreshCredentialGeneration: true, refreshCredentialContext: true,
                createdAt: true, lastSeenAt: true,
                refreshCredentialSwappedAt: true, refreshCredentialGraceSealed: true },
        });
        if (!row) throw new Error('Sign-in unavailable during refresh credential issuance');
        if (isIdleForRefresh(row.lastSeenAt, row.createdAt, new Date())) throw new RefreshCredentialBootstrapRefusedError();
        if (row.refreshCredentialDigest) {
            // Only the first answer is repeated here; a renewal repeats its own to the credential it was asked with.
            if (row.refreshCredentialGeneration !== 0 || row.refreshCredentialContext !== serializedContext || !row.refreshCredentialSwappedAt
                || !row.refreshCredentialGraceSealed || Date.now() - row.refreshCredentialSwappedAt.getTime() > 60_000) {
                throw new RefreshCredentialBootstrapRefusedError();
            }
            return decoder.decode(decryptBytes(gracePath(signInId), row.refreshCredentialGraceSealed));
        }
        const credential = createRefreshCredential(signInId);
        const issuedAt = new Date();
        const updated = await tx.accountSignIn.updateMany({
            where: { id: signInId, refreshCredentialDigest: null },
            data: {
                refreshCredentialDigest: digestRefreshCredential(credential),
                refreshCredentialGeneration: 0,
                refreshCredentialHistory: [],
                refreshCredentialSwappedAt: issuedAt,
                refreshCredentialGraceSealed: encryptBytes(gracePath(signInId), encoder.encode(credential)),
                refreshCredentialContext: serializedContext,
            },
        });
        if (updated.count === 1) return credential;
        return null;
    };
    const first = await attemptIssue();
    if (first !== null) return first;
    const second = await attemptIssue();
    if (second !== null) return second;
    throw new Error('Concurrent refresh credential issuance did not settle');
}

/** A bearer minted again for this sign-in replaces what its renewals repeat. */
export async function updateRefreshCredentialContextInTx(tx: Tx, accountId: string, signInId: string,
    context: RefreshCredentialMintContext): Promise<void> {
    await tx.accountSignIn.updateMany({
        where: { id: signInId, accountId, kind: context.provenance.kind, refreshCredentialDigest: { not: null } },
        data: { refreshCredentialContext: JSON.stringify(context) },
    });
}

export type RefreshCredentialResult = Readonly<
    | { status: 'rotated' | 'grace'; accountId: string; signInId: string; credential: string; context: RefreshCredentialMintContext; rotatedSignIn?: Readonly<{ id: string; accountId: string; kind: string }> }
    | { status: 'revoked'; accountId: string; signInId: string }
    | { status: 'invalid' | 'expired' }
>;

/** The AccountSignIn row is the only renewal authority. A digest CAS settles concurrent refreshes. */
export async function renewRefreshCredentialInTx(tx: Tx, presented: string, now: Date): Promise<RefreshCredentialResult> {
    const parsed = parseRefreshCredential(presented);
    if (!parsed) return { status: 'invalid' };
    const attemptRenew = async (): Promise<RefreshCredentialResult | null> => {
        const row = await tx.accountSignIn.findUnique({
            where: { id: parsed.signInId },
            select: {
                id: true, accountId: true, kind: true, createdAt: true, lastSeenAt: true,
                refreshCredentialDigest: true, refreshCredentialGeneration: true,
                refreshCredentialHistory: true, refreshCredentialSwappedAt: true,
                refreshCredentialGraceSealed: true,
                refreshCredentialContext: true,
            },
        });
        if (!row || !row.refreshCredentialDigest) return { status: 'invalid' };
        const context = parseMintContext(row.refreshCredentialContext, row.kind);
        if (!context) return { status: 'invalid' };
        const retiredDigests = readRetiredDigests(row.refreshCredentialHistory);
        if (!retiredDigests) return { status: 'invalid' };
        const state = {
            currentDigest: row.refreshCredentialDigest,
            retiredDigests,
            generation: row.refreshCredentialGeneration,
            swappedAt: row.refreshCredentialSwappedAt,
            lastSeenAt: row.lastSeenAt,
            createdAt: row.createdAt,
        };
        const decision = decideRefreshCredential(state, parsed.digest, now).status;
        const graceExpired = row.refreshCredentialSwappedAt
            && now.getTime() - row.refreshCredentialSwappedAt.getTime() > 60_000;
        if (decision !== 'rotate' && graceExpired && row.refreshCredentialGraceSealed) {
            await tx.accountSignIn.updateMany({
                where: { id: row.id, refreshCredentialGeneration: row.refreshCredentialGeneration },
                data: { refreshCredentialGraceSealed: null },
            });
        }
        if (decision === 'invalid' || decision === 'expired') return { status: decision };
        if (decision === 'revoke') {
            await revokeAccountSignInInTx(tx, row.accountId, row.id);
            return { status: 'revoked', accountId: row.accountId, signInId: row.id };
        }
        if (decision === 'grace') {
            if (!row.refreshCredentialGraceSealed) return { status: 'invalid' };
            return { status: 'grace', accountId: row.accountId, signInId: row.id,
                credential: decoder.decode(decryptBytes(gracePath(row.id), row.refreshCredentialGraceSealed)), context };
        }
        const credential = createRefreshCredential(row.id);
        const next = nextRefreshCredentialState(state, digestRefreshCredential(credential));
        const updated = await tx.accountSignIn.updateMany({
            where: { id: row.id, refreshCredentialDigest: row.refreshCredentialDigest,
                refreshCredentialGeneration: row.refreshCredentialGeneration },
            data: {
                refreshCredentialDigest: next.currentDigest,
                refreshCredentialGeneration: next.generation,
                refreshCredentialHistory: [...next.retiredDigests],
                refreshCredentialSwappedAt: now,
                refreshCredentialGraceSealed: encryptBytes(gracePath(row.id), encoder.encode(credential)),
                lastSeenAt: now,
            },
        });
        if (updated.count === 1) return { status: 'rotated', accountId: row.accountId, signInId: row.id, credential, context,
            rotatedSignIn: { id: row.id, accountId: row.accountId, kind: row.kind } };
        return null;
    };
    const first = await attemptRenew();
    if (first !== null) return first;
    return (await attemptRenew()) ?? { status: 'invalid' };
}
