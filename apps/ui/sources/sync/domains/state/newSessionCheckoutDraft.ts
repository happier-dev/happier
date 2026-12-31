import type { SessionAuthoringCheckoutCreationDraftV1 } from '@happier-dev/protocol/sessions/authoring/index';

export type NewSessionCheckoutCreationDraft = SessionAuthoringCheckoutCreationDraftV1;

function normalizeNullableString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function normalizeBranchMode(value: unknown): 'new' | 'existing' {
    return value === 'existing' ? 'existing' : 'new';
}

export function parseCheckoutCreationDraft(value: unknown): NewSessionCheckoutCreationDraft | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

    const kind = (value as { kind?: unknown }).kind;
    if (kind !== 'git_worktree') return null;

    const displayName = normalizeNullableString((value as { displayName?: unknown }).displayName);
    if (!displayName) return null;
    const automatic = (value as { automatic?: unknown }).automatic === true;

    return {
        kind: 'git_worktree',
        displayName,
        baseRef: normalizeNullableString((value as { baseRef?: unknown }).baseRef),
        branchMode: normalizeBranchMode((value as { branchMode?: unknown }).branchMode),
        ...(automatic ? { automatic: true as const } : {}),
    };
}

/** `null` is the folder itself, chosen by the person; `undefined` means nobody chose. */
export function readNewSessionCheckoutChoice(value: unknown): NewSessionCheckoutCreationDraft | null | undefined {
    return value === null ? null : parseCheckoutCreationDraft(value) ?? undefined;
}
