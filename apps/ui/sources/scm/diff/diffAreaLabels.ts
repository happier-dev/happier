import type { ScmDiffArea } from '@happier-dev/protocol/scm/workingSnapshot';

import { t } from '@/text';

/**
 * The words for a diff area. They follow what the areas are, not how the commit is picked: the `included` area is
 * the index, so a backend that has one (it offers that area) says Unstaged / Staged / Both. "+" and "✓" belong to
 * the commit selection, which can be Happier's own, so a staged file is never called included while it still offers
 * "+". A backend without an index (one working copy) has Pending / Combined. The file header and Review's area choice
 * both read them here.
 */
export function resolveScmDiffAreaLabels(hasIndex: boolean): Readonly<Record<ScmDiffArea, string>> {
    return {
        pending: hasIndex ? t('detailsSurface.file.areaUnstaged') : t('files.diffModes.pending'),
        included: t('detailsSurface.file.areaStaged'),
        both: hasIndex ? t('detailsSurface.file.areaBoth') : t('files.diffModes.combined'),
    };
}

/** What a list showing only the other area leaves out ("Staged changes in 3 files not shown"). A file can hold both. */
export function resolveScmDiffAreaNotShownLabel(area: Exclude<ScmDiffArea, 'both'>, count: number): string {
    return area === 'pending' ? t('detailsSurface.file.notShownUnstaged', { count }) : t('detailsSurface.file.notShownStaged', { count });
}
