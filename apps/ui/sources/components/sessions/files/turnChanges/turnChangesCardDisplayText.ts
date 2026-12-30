import type { ScmFileStatus } from '@/scm/scmStatusFiles';
import { resolveScmChangePathTag } from '@/scm/scmChangePathTag';
import { resolveScmChangeRowDisplayText } from '@/components/workspaces/scm/changes/scmChangeRowDisplayText';
import { toolTextBlock, type ToolDisplayTextBlock } from '@/components/tools/renderers/core/toolDisplayTextTypes';
import { t } from '@/text';
import { formatHappierDiffStat } from '@happier-dev/plugin-ui/presentation';
import { summarizeTurnChanges } from './turnChangesCardModel';

export function resolveTurnChangesCardDisplayText(
    files: readonly ScmFileStatus[],
    agentFileCount = files.length,
) {
    // A turn whose changes all came from a command, or from somebody else, names no author.
    const agentEdited = agentFileCount > 0;
    const leadCount = agentEdited ? agentFileCount : files.length;
    const summary = summarizeTurnChanges(leadCount === files.length ? files : files.slice(0, leadCount));
    const alsoCount = files.length - leadCount;
    const stats = summary.linesKnown
        ? formatHappierDiffStat(summary.added, summary.removed)
        : { added: null, removed: null };
    return {
        summary,
        /** Files before the "Also changed" group: the Agent's, or all of them when it reported none. */
        leadCount,
        title: agentEdited
            ? t('turnChanges.card.edited', { count: leadCount })
            : t('turnChanges.card.changed', { count: leadCount }),
        count: summary.folderCount > 1
            ? t('turnChanges.card.fileCountInFolders', { count: leadCount, folders: summary.folderCount })
            : t('turnChanges.card.fileCount', { count: leadCount }),
        also: alsoCount > 0
            ? `${t('turnChanges.card.alsoChanged')} · ${t('turnChanges.card.fileCount', { count: alsoCount })}`
            : null,
        ...stats,
    };
}

/** Only the recap's semantic display text, never its hidden diff payload or action chrome. */
export function projectTurnChangesCardDisplayText(
    files: readonly ScmFileStatus[],
    agentFileCount?: number,
): readonly ToolDisplayTextBlock[] {
    const text = resolveTurnChangesCardDisplayText(files, agentFileCount);
    return [
        ...toolTextBlock('tool-turn-changes-title', text.title),
        ...toolTextBlock('tool-turn-changes-added', text.added),
        ...toolTextBlock('tool-turn-changes-removed', text.removed),
        ...toolTextBlock('tool-turn-changes-count', text.count),
        ...files.flatMap((file, index) => {
            const row = resolveScmChangeRowDisplayText(file, true);
            const prefix = `tool-turn-changes-file-${index}`;
            return [
                ...(index === text.leadCount ? toolTextBlock('tool-turn-changes-also', text.also) : []),
                ...toolTextBlock(`${prefix}-path`, row.path),
                ...toolTextBlock(`${prefix}-tag`, resolveScmChangePathTag(file.fullPath)),
                ...toolTextBlock(`${prefix}-mark`, row.mark),
                ...toolTextBlock(`${prefix}-added`, row.added),
                ...toolTextBlock(`${prefix}-removed`, row.removed),
                ...toolTextBlock(`${prefix}-unavailable`, row.unavailable),
                ...toolTextBlock(`${prefix}-rename`, row.renamedFrom),
            ];
        }),
    ];
}
