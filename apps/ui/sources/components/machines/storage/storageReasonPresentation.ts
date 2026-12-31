import type { HappierStorageCategoryIdV1, StorageItemV1, StorageReasonV1 } from '@happier-dev/protocol/storage/storageV1';
import { StorageEvidenceCodeV1Schema, StorageEvidenceV1Schema } from '@happier-dev/protocol/storage/storageV1';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { joinList } from '@/utils/text/joinList';
import type { IconName } from '@/components/ui/icons/iconRegistry.generated';
import type { StatusPillVariant } from '@/components/ui/status/StatusPill';
import { t } from '@/text';

/**
 * The one storage kind → words/marks table (plan 40 §7(g) `RS.reason` / `RS.verdict`): each category's
 * name and glyph, and how an item's verdict reads as a chip. Category, reason and evidence codes
 * receive their display labels here. Tiers are R42's: Forbidden (refused, with the reason) and Keep (stays unless a
 * person confirms what is lost) — there is no "Protected".
 */

export type StorageVerdict = StorageItemV1['verdict'];
export type StorageReasonCode = StorageReasonV1['code'];

export const STORAGE_CATEGORY_ICONS: Readonly<Record<HappierStorageCategoryIdV1, IconName>> = {
    worktrees: 'git-branch',
    caches: 'cube',
    modelPacks: 'stack',
    sessionFolders: 'chat',
    logs: 'file-text',
    agentHomes: 'sparkle',
    agentSessions: 'chat',
    temporary: 'clock',
    recordings: 'video-camera',
    trash: 'trash',
    ownData: 'hard-drives',
};

export function storageCategoryTitle(categoryId: HappierStorageCategoryIdV1): string {
    return t(`machineStorage.categories.${categoryId}.title`);
}

/** The ring legend's short name ("Caches" beside "Plugin and tool caches"). */
export function storageCategoryShortTitle(categoryId: HappierStorageCategoryIdV1): string {
    return t(`machineStorage.categories.${categoryId}.short`);
}

/** Evidence describes what was checked; native recognizer and manifest identifiers stay private. */
export function storageEvidenceLabel(code: string): string {
    const known = StorageEvidenceCodeV1Schema.safeParse(code);
    if (known.success) return t(`machineStorage.evidence.${known.data}`);
    const evidence = StorageEvidenceV1Schema.safeParse(code);
    if (evidence.success) {
        if (evidence.data.startsWith('recognizer:')) return t('machineStorage.evidence.recognizer');
        if (evidence.data.startsWith('manifest:')) return t('machineStorage.evidence.manifest');
    }
    return t('machineStorage.evidence.unknown');
}

export function storageWorktreeActivityLabel(reason: StorageReasonV1): string | undefined {
    const agentIds = reason.runningAgentIds;
    if (!agentIds?.length) return undefined;
    const agents = joinList(agentIds.map(agentId => resolveAgentCatalogTitle(agentId)));
    return t('machineStorage.worktrees.workingAgents', { agents, count: agentIds.length });
}

export function storageReasonLabel(reason: StorageReasonV1): string {
    const number = reason.detail?.number;
    if ((reason.code === 'open_pr' || reason.code === 'merged_clean') && typeof number === 'number' && number > 0) {
        return t(`machineStorage.reasonsNumbered.${reason.code}`, { number });
    }
    if (reason.code === 'in_use') {
        return storageWorktreeActivityLabel(reason) ?? t('machineStorage.reasons.in_use');
    }
    if (reason.code === 'merged_clean' && reason.detail?.mergedByPatchId === true) {
        return t('sessionGitBranches.mergedByPatchId');
    }
    if (reason.code === 'changed_since_review' && typeof reason.detail?.paths === 'string') {
        // Enough to see what changed; the next review lists everything.
        const paths = reason.detail.paths.split('\n');
        return [t('machineStorage.reasons.changed_since_review'), ...paths.slice(0, 10), ...(paths.length > 10 ? ['…'] : [])].join('\n');
    }
    if (reason.code === 'policy_unavailable') return t('machineStorage.reasons.facts_unavailable');
    if (reason.code === 'facts_unavailable') {
        switch (reason.detail?.cause) {
            case 'worktree_use_unavailable': return t('machineStorage.reasons.worktree_use_unavailable');
            case 'worktree_draft_unavailable': return t('machineStorage.reasons.worktree_draft_unavailable');
            case 'worktree_pull_request_unavailable': return t('machineStorage.reasons.worktree_pull_request_unavailable');
            case 'worktree_git_unavailable': return t('machineStorage.reasons.worktree_git_unavailable');
        }
    }
    if (reason.code === 'unsupported') {
        if (reason.detail?.cause === 'main_checkout_lifecycle_unsupported') return t('machineStorage.ownerLimitations.mainCheckout');
        const categoryId = reason.detail?.categoryId;
        if (reason.detail?.cause === 'owner_requires_whole_item'
            && (categoryId === 'sessionFolders' || categoryId === 'modelPacks' || categoryId === 'recordings')) {
            return t('machineStorage.ownerLimitations.wholeItem', { category: storageCategoryTitle(categoryId) });
        }
    }
    const count = reason.detail?.count;
    if ((reason.code === 'changed_files' || reason.code === 'unpushed_commits') && typeof count === 'number' && count > 0) {
        return t(`machineStorage.reasonsCounted.${reason.code}`, { count });
    }
    return t(`machineStorage.reasons.${reason.code}`);
}

/** Reasons that say the item can be deleted outright (it came from a finished piece of work). */
const CAN_DELETE_REASONS: ReadonlySet<StorageReasonCode> = new Set(['merged_clean', 'branch_gone', 'clean_pushed', 'stopped']);

export type StorageVerdictChip = Readonly<{
    variant: StatusPillVariant;
    chrome: 'pill' | 'plain';
    icon: IconName | null;
    /** "Safe · downloads again", "Keep · in use", "Always kept". */
    label: string;
    /** The label split for the chip: the verdict word leads and its reason reads quieter (lab `reason` / `verdict`). */
    word?: string;
    detail?: string;
}>;

/**
 * An item's verdict as its row's chip. What Happier can rebuild (Safe), a caution and a check read quietly (a plain
 * mark and word); a finished piece of work (Can delete, tinted) and a reason to stop (Keep, Forbidden) are pills.
 */
export function describeStorageVerdict(item: Pick<StorageItemV1, 'verdict' | 'reason'>): StorageVerdictChip {
    const reason = storageReasonLabel(item.reason);
    const withReason = (word: string) => ({ label: `${word} · ${reason}`, word, detail: reason });
    switch (item.verdict) {
        case 'safe':
            return CAN_DELETE_REASONS.has(item.reason.code)
                ? { variant: 'success', chrome: 'pill', icon: 'check', ...withReason(t('machineStorage.verdicts.canDelete')) }
                : { variant: 'success', chrome: 'plain', icon: 'check-circle', ...withReason(t('machineStorage.verdicts.safe')) };
        case 'caution':
            return { variant: 'attention', chrome: 'plain', icon: 'warning-circle', ...withReason(t('machineStorage.verdicts.caution')) };
        case 'keep':
            return item.reason.code === 'always_kept'
                ? { variant: 'neutral', chrome: 'pill', icon: 'lock', label: t('machineStorage.verdicts.alwaysKept') }
                : { variant: 'neutral', chrome: 'pill', icon: 'lock', ...withReason(t('machineStorage.verdicts.keep')) };
        case 'forbidden':
            return { variant: 'neutral', chrome: 'pill', icon: 'octagon-x', ...withReason(t('machineStorage.verdicts.forbidden')) };
        case 'check':
            return { variant: 'neutral', chrome: 'plain', icon: 'question', ...withReason(t('machineStorage.verdicts.check')) };
    }
}

/** Reasons whose confirmation names a specific loss; any other reason reads as its own label. */
const LOSS_CODES = new Set<StorageReasonCode>(['main_checkout', 'in_use', 'changed_files', 'unpushed_commits', 'unsaved_edits', 'open_pr',
    'attachments_go', 'feature_waits', 'not_rebuildable', 'personal_folder', 'agent_home', 'credentials', 'user_protected', 'contains']);

/**
 * What a Keep confirmation (and the review sheet's Keep row) says is lost (R42.1): "3 files with
 * changes are deleted.", "A session is working in it; it stops." — one sentence per reason the
 * machine gave, with its counts.
 */
export function describeStorageLosses(
    reasons: readonly StorageReasonV1[],
    item?: Readonly<{ file?: boolean }>,
): string {
    const losses = reasons.map(reason => {
        const raw = reason.detail?.count;
        const count = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
        // One file in use loses the file; the folder sentence is a folder's.
        if (reason.code === 'in_use' && item?.file === true) return t('machineStorage.loses.in_use_file', { count });
        return LOSS_CODES.has(reason.code)
            ? t(`machineStorage.loses.${reason.code as 'in_use'}`, { count })
            : t('machineStorage.loses.other', { reason: storageReasonLabel(reason) });
    });
    // Two findings can lose the same thing; it reads once.
    return [...new Set(losses)].join(' ');
}
