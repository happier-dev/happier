import * as React from 'react';
import { View } from 'react-native';

import type { ScmBranchListEntry} from '@happier-dev/protocol/scm/branches';
import type { ScmStashEntry, ScmWorktreeMergeStatus } from '@happier-dev/protocol/scm';

import type { SelectableMenuItem } from '@/components/ui/forms/dropdown/selectableMenuTypes';
import { t } from '@/text';
import { Icon } from '@/components/ui/icons/Icon';
import { useItemSubtitleTextStyle } from '@/components/ui/lists/ItemSubtitleText';
import { StartEllipsisText } from '@/components/ui/text/StartEllipsisText';
import { Text } from '@/components/ui/text/Text';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { formatExactCount } from '@/components/ui/navigation/tabBadge/tabBadgeModel';
import { formatScmTimelineWhen } from '@/scm/history/historyPresentation';
import { resolveScmStashIconName, resolveScmStashOrigin, resolveScmStashTitle } from '@/scm/stash/stashPresentation';

import { readWorktreePatchMergeLabel, renderWorktreePatchMergeBadge } from '../worktrees/WorktreePatchMergeBadge';

function WorktreePathSubtitle({ path }: Readonly<{ path: string }>) {
    return <StartEllipsisText style={useItemSubtitleTextStyle()}>{path}</StartEllipsisText>;
}

/** The merged mark under the row's own line: beside it, the pill takes half the menu and crushes the text. */
function WorktreeMergedSubtitle({ badge, children }: Readonly<{ badge: React.ReactElement; children: React.ReactNode }>) {
    const style = useItemSubtitleTextStyle();
    return (
        <View style={{ gap: 4, maxWidth: '100%' }}>
            {typeof children === 'string' ? <Text style={style}>{children}</Text> : children}
            <View style={{ flexDirection: 'row' }}>{badge}</View>
        </View>
    );
}

export type RepoWorktreeRow = Readonly<{
    path: string;
    branch: string | null;
    isCurrent?: boolean;
    isMain?: boolean;
    isPrunable?: boolean;
    mergedByPatchId?: boolean;
    mergeStatus?: ScmWorktreeMergeStatus;
}>;

/** Item ids the branch popover's owner handles besides `branch:*`, `worktree:*` and the remotes toggle. */
export const GIT_BRANCH_MENU_ITEM_IDS = Object.freeze({
    newBranch: 'git:new-branch',
    keepAside: 'git:keep-aside',
    stashPrefix: 'stash:',
});

/**
 * The branch popover's rows (Git lab BR), one list read top to bottom: where you are (the current branch, what
 * it tracks, what is waiting), the other branches, what Happier kept aside, the worktrees, then what you can
 * start. Rows a surface cannot back are left out (no recency exists, so there is no "Recent" section); an
 * operation a daemon can't run is not offered, and one that can't run *now* says why.
 */
export function buildWorkspaceScmBranchPopoverItems(input: Readonly<{
    branches: ReadonlyArray<ScmBranchListEntry>;
    canCheckout: boolean;
    canCreateWorktrees: boolean;
    canLaunchWorktreeSession: boolean;
    canOpenWorktree?: boolean;
    canReadBranches: boolean;
    currentBranch: string | null;
    hasMachineTarget: boolean;
    includeRemotes: boolean;
    loading: boolean;
    worktreeRows: ReadonlyArray<RepoWorktreeRow>;
    checkIconColor: string;
    homeDir?: string | null;
    /** The working tree's facts for the current row (session pane); omitted, the row shows only what it tracks. */
    current?: Readonly<{ changedCount: number; ahead: number }>;
    /** Stashes to list under "Kept aside" (session pane). */
    keptAside?: ReadonlyArray<ScmStashEntry>;
    /** "Keep changes aside": offered only when the daemon can create a stash. */
    keepAside?: Readonly<{ available: boolean; changedCount: number }>;
    /** "New branch from <head>…": offered when a branch can be created. */
    newBranch?: Readonly<{ available: boolean }>;
    /** A load failure to say in the list instead of a dialog. */
    loadError?: string | null;
}>): Readonly<{
    branchItems: ReadonlyArray<SelectableMenuItem>;
    worktreeItems: ReadonlyArray<SelectableMenuItem>;
}> {
    const branchItems: SelectableMenuItem[] = [];
    const worktreeItems: SelectableMenuItem[] = [];
    const glyph = (name: React.ComponentProps<typeof Icon>['name']) => <Icon name={name} size={15} color={input.checkIconColor} />;
    const startCategory = t('sessionGitBranches.category.start');
    const waitsForMachine = input.hasMachineTarget ? null : t('pluginSurfaces.state.unreachable.title');

    if (input.canCreateWorktrees) {
        worktreeItems.push({
            id: 'worktree:create-current-branch',
            title: t('files.branchMenu.worktrees.createFromCurrentBranchTitle'),
            subtitle: waitsForMachine ?? (input.currentBranch
                ? t('files.branchMenu.worktrees.createFromCurrentBranchSubtitle', { branch: input.currentBranch })
                : t('files.branchMenu.worktrees.createFromCurrentBranchDetachedSubtitle')),
            category: t('sessionGitBranches.category.worktrees'),
            left: glyph('git-branch'),
            disabled: !input.hasMachineTarget || !input.currentBranch,
        });
        worktreeItems.push({
            id: 'worktree:prune',
            title: t('files.branchMenu.worktrees.pruneTitle'),
            subtitle: waitsForMachine ?? t('files.branchMenu.worktrees.pruneSubtitle'),
            category: t('sessionGitBranches.category.worktrees'),
            disabled: !input.hasMachineTarget,
        });
    }

    if (input.canLaunchWorktreeSession && input.worktreeRows.length > 0) {
        for (const worktree of input.worktreeRows) {
            const mergeBadge = renderWorktreePatchMergeBadge(worktree);
            const mergeLabel = readWorktreePatchMergeLabel(worktree);
            if (input.canOpenWorktree !== false) {
                const title = worktree.branch ?? worktree.path;
                const path = <WorktreePathSubtitle path={formatPathRelativeToHome(worktree.path, input.homeDir)} />;
                worktreeItems.push({
                    id: `worktree:open:${worktree.path}`,
                    title,
                    subtitle: worktree.path,
                    subtitleNode: mergeBadge ? <WorktreeMergedSubtitle badge={mergeBadge}>{path}</WorktreeMergedSubtitle> : path,
                    accessibilityLabel: [worktree.branch, worktree.path, mergeLabel].filter(Boolean).join(', '),
                    category: t('sessionGitBranches.category.worktrees'),
                    left: glyph('git-branch'),
                    disabled: worktree.isCurrent === true,
                    checked: worktree.isCurrent === true,
                });
            }

            if (input.canCreateWorktrees && worktree.isCurrent !== true && worktree.isMain !== true) {
                const subtitle = waitsForMachine ?? t('files.branchMenu.worktrees.removeSubtitle', { target: worktree.branch ?? worktree.path });
                worktreeItems.push({
                    id: `worktree:remove:${worktree.path}`,
                    title: t('files.branchMenu.worktrees.removeTitle'),
                    subtitle,
                    category: t('sessionGitBranches.category.worktrees'),
                    // Without an Open row, this is the only row that can say the branch was merged.
                    ...(input.canOpenWorktree === false && mergeBadge
                        ? {
                            subtitleNode: <WorktreeMergedSubtitle badge={mergeBadge}>{subtitle}</WorktreeMergedSubtitle>,
                            accessibilityLabel: `${t('files.branchMenu.worktrees.removeTitle')}. ${subtitle}. ${mergeLabel}`,
                        }
                        : {}),
                    disabled: !input.hasMachineTarget,
                });
            }
        }
    }

    if (input.canCreateWorktrees) {
        worktreeItems.push({
            id: 'worktree:create-from-another-branch',
            title: t('sessionGitBranches.newWorktree'),
            subtitle: t('sessionGitBranches.newWorktreeSubtitle'),
            category: startCategory,
            left: glyph('git-branch'),
        });
    }

    if (input.loading && input.branches.length === 0) {
        branchItems.push({
            id: 'loading',
            title: t('common.loading'),
            disabled: true,
            category: t('sessionGitBranches.category.branches'),
        });
    } else if (!input.canReadBranches) {
        branchItems.push({
            id: 'unsupported',
            title: t('files.branchMenu.unavailable'),
            disabled: true,
            category: t('sessionGitBranches.category.branches'),
        });
    } else {
        const current = input.currentBranch;
        const currentEntry = input.branches.find((branch) => branch.isCurrent === true || (current !== null && branch.name === current));
        if (currentEntry) {
            const facts = [
                currentEntry.upstream ? t('sessionGitBranches.tracks', { upstream: currentEntry.upstream }) : t('sessionGitBranches.onlyHere'),
                input.current && input.current.changedCount > 0
                    ? t('sessionGitBranches.changed', { count: formatExactCount(input.current.changedCount) })
                    : null,
            ].filter((fact): fact is string => Boolean(fact));
            branchItems.push({
                id: `branch:${currentEntry.name}`,
                title: currentEntry.name,
                subtitle: facts.join(' · '),
                category: t('sessionGitBranches.category.current'),
                left: glyph('git-branch'),
                checked: true,
                accessibilityLabel: [currentEntry.name, ...facts].join(', '),
                // The menu draws the check beside this designation.
                right: input.current && input.current.ahead > 0 ? (
                    <Icon name="arrow-up" size={12} color={input.checkIconColor} accessibilityLabel={t('sessionGitBranches.ahead', { count: formatExactCount(input.current.ahead) })} />
                ) : null,
            });
        }
        for (const branch of input.branches) {
            if (branch === currentEntry) continue;
            branchItems.push({
                id: `branch:${branch.name}`,
                title: branch.name,
                subtitle: branch.upstream
                    ? t('sessionGitBranches.tracks', { upstream: branch.upstream })
                    : branch.type === 'remote' ? undefined : t('sessionGitBranches.onlyHere'),
                category: branch.type === 'remote'
                    ? t('sessionGitBranches.category.remote')
                    : t('sessionGitBranches.category.branches'),
                left: glyph('git-branch'),
                disabled: !input.canCheckout,
            });
        }
        if (input.loadError) {
            branchItems.push({
                id: 'load-error',
                title: t('sessionGitBranches.loadFailed'),
                subtitle: input.loadError,
                disabled: true,
                category: t('sessionGitBranches.category.branches'),
            });
        }
        branchItems.push({
            id: input.includeRemotes ? 'remotes_off' : 'remotes_on',
            title: input.includeRemotes ? t('files.branchMenu.remotes.hide') : t('files.branchMenu.remotes.show'),
            category: input.includeRemotes ? t('sessionGitBranches.category.remote') : t('sessionGitBranches.category.branches'),
        });
    }

    for (const stash of input.keptAside ?? []) {
        const when = typeof stash.createdAt === 'number' ? formatScmTimelineWhen(stash.createdAt) : '';
        const origin = resolveScmStashOrigin(stash, 'short');
        branchItems.push({
            id: `${GIT_BRANCH_MENU_ITEM_IDS.stashPrefix}${stash.stashRef}`,
            title: resolveScmStashTitle(stash),
            subtitle: when ? t('sessionGitBranches.keptAsideWhen', { origin, when }) : origin,
            category: t('sessionGitBranches.category.keptAside'),
            left: glyph(resolveScmStashIconName(stash)),
        });
    }

    if (input.newBranch?.available) {
        branchItems.push({
            id: GIT_BRANCH_MENU_ITEM_IDS.newBranch,
            title: input.currentBranch
                ? t('sessionGitBranches.newBranch', { branch: input.currentBranch })
                : t('sessionGitBranches.newBranchDetached'),
            subtitle: t('sessionGitBranches.newBranchSubtitle'),
            category: startCategory,
            left: glyph('plus'),
        });
    }
    if (input.keepAside?.available) {
        const nothing = input.keepAside.changedCount === 0;
        branchItems.push({
            id: GIT_BRANCH_MENU_ITEM_IDS.keepAside,
            title: t('sessionGitBranches.keepAside'),
            subtitle: nothing
                ? t('sessionGitBranches.keepAsideNothing')
                : t('sessionGitBranches.keepAsideSubtitle', { count: formatExactCount(input.keepAside.changedCount) }),
            category: startCategory,
            left: glyph('archive'),
            disabled: nothing,
        });
    }

    return { branchItems, worktreeItems };
}
