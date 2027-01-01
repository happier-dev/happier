import { useCallback, useMemo, useState } from 'react';

import type { useOfficeDocument } from '../../office/page/useOfficeDocument.js';
import { useDocumentPreviewCopy } from '../copy.js';

const COPY_ROW = 'word-copy';
const COMMENTS_ROW = 'word-comments';

/** What a Word file adds to the file's own menu: its comments where none has a place to press, and what a change here leaves. `say` puts a line on the page; one that `stays` waits for the next. */
export function useWordMenu(office: ReturnType<typeof useOfficeDocument>, say: (text: string, stays?: boolean) => void) {
    const copy = useDocumentPreviewCopy();
    const [busy, setBusy] = useState(false);
    const { computerAway, trackedCopy, copyTrackedChanges, openRemarks } = office;
    const press = useCallback(async (id: string) => {
        if (id === COMMENTS_ROW) return openRemarks();
        if (id !== COPY_ROW || busy || computerAway) return;
        setBusy(true);
        say(copy('word.copying'), true);
        const result: Awaited<ReturnType<typeof copyTrackedChanges>> = await copyTrackedChanges().catch(() => ({ status: 'failed' }));
        setBusy(false);
        say(result.status === 'saved'
            ? result.name ? copy('word.copyNamed', { name: result.name }) : copy('word.copySaved')
            : copy('code' in result && result.code === 'could_not_load' ? 'word.copyNotLoaded' : 'word.copyFailed'));
    }, [busy, computerAway, copy, copyTrackedChanges, openRemarks, say]);
    const { earlierVersionGone } = office;
    const comments = office.remarksPlaceless && !office.remarks;
    const rows = useMemo(() => [...comments ? [{ id: COMMENTS_ROW, label: copy('word.comments') }] : [], ...earlierVersionGone ? [{ id: 'word-gone', label: copy('word.gone'), note: true }]
        : !computerAway && trackedCopy ? [{ id: COPY_ROW, label: copy('word.copy'), busy,
            detail: copy(trackedCopy.hadPriorRevisions ? 'word.olderMarks' : 'word.copyFor') }] : []], [busy, comments, computerAway, copy, earlierVersionGone, trackedCopy]);
    return { rows, press };
}
