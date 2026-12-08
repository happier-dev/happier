import {
    computeClaudeCodeCredentialFingerprint,
    type ClaudeCodeNativeCredentialPayload,
} from './credentials.js';

export const CLAUDE_CODE_NATIVE_AUTH_PROVENANCE_FILE_NAME =
    '.happier-claude-connected-service-home.json';

export type ClaudeCodeNativeAuthProvenanceV1 = Readonly<{
    v: 1;
    serviceId: 'claude-subscription';
    credentialProfileId: string;
    credentialCreatedAt?: number | undefined;
    credentialFingerprint?: string | undefined;
    groupId?: string | undefined;
    generation?: number | undefined;
    credentialRevision?: string | undefined;
}>;

function readObject(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

function readNonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readFiniteNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readCredentialFingerprint(value: unknown): string | undefined {
    const text = readNonEmptyString(value);
    return text?.match(/^sha256:[a-f0-9]{64}$/u) ? text : undefined;
}

export function buildClaudeCodeNativeAuthProvenance(params: Readonly<{
    record: Readonly<{ profileId: string; createdAt?: number }>;
    payload: ClaudeCodeNativeCredentialPayload;
    groupId?: string;
    generation?: number;
    credentialRevision?: string;
}>): ClaudeCodeNativeAuthProvenanceV1 {
    return {
        v: 1,
        serviceId: 'claude-subscription',
        credentialProfileId: params.record.profileId,
        ...(params.record.createdAt !== undefined ? { credentialCreatedAt: params.record.createdAt } : {}),
        credentialFingerprint: computeClaudeCodeCredentialFingerprint(params.payload),
        ...(params.groupId ? { groupId: params.groupId } : {}),
        ...(params.generation !== undefined ? { generation: params.generation } : {}),
        ...(params.credentialRevision ? { credentialRevision: params.credentialRevision } : {}),
    };
}

export function parseClaudeCodeNativeAuthProvenance(value: unknown): ClaudeCodeNativeAuthProvenanceV1 | null {
    const root = readObject(value);
    if (!root || root.v !== 1 || root.serviceId !== 'claude-subscription') return null;
    const credentialProfileId = readNonEmptyString(root.credentialProfileId);
    const credentialCreatedAt = readFiniteNumber(root.credentialCreatedAt);
    const credentialFingerprint = readCredentialFingerprint(root.credentialFingerprint);
    const groupId = readNonEmptyString(root.groupId);
    if (!credentialProfileId || (credentialCreatedAt === null
        && (root.credentialCreatedAt !== undefined || groupId || !credentialFingerprint))) return null;
    const generation = readFiniteNumber(root.generation);
    const credentialRevision = readNonEmptyString(root.credentialRevision);
    return {
        v: 1,
        serviceId: 'claude-subscription',
        credentialProfileId,
        ...(credentialCreatedAt !== null ? { credentialCreatedAt } : {}),
        ...(credentialFingerprint ? { credentialFingerprint } : {}),
        ...(groupId ? { groupId } : {}),
        ...(generation !== null && Number.isInteger(generation) && generation >= 0 ? { generation } : {}),
        ...(credentialRevision ? { credentialRevision } : {}),
    };
}
