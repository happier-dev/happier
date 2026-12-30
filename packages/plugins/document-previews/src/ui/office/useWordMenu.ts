import { useCallback, useMemo, useState } from 'react';

import type { useOfficeDocument } from '../../office/page/useOfficeDocument.js';
import { useDocumentPreviewCopy } from '../copy.js';

const COPY_ROW = 'word-copy';

/** What a Word file that was changed here adds to the file's own menu. `say` puts a line on the page; one that `stays` waits for the next. */
export function useWordMenu(office: ReturnType<typeof useOfficeDocument>, say: (text: string, stays?: boolean) => void) {
    const copy = useDocumentPreviewCopy();
    const [busy, setBusy] = useState(false);
    const { computerAway, trackedCopy, copyTrackedChanges } = office;
    const press = useCallback(async (id: string) => {
        if (id !== COPY_ROW || busy || computerAway) return;
        setBusy(true);
        say(copy('word.copying'), true);
        const result: Awaited<ReturnType<typeof copyTrackedChanges>> = await copyTrackedChanges().catch(() => ({ status: 'failed' }));
        setBusy(false);
        say(result.status === 'saved'
            ? result.name ? copy('word.copyNamed', { name: result.name }) : copy('word.copySaved')
            : copy('code' in result && result.code === 'could_not_load' ? 'word.copyNotLoaded' : 'word.copyFailed'));
    }, [busy, computerAway, copy, copyTrackedChanges, say]);
    const { earlierVersionGone } = office;
    const rows = useMemo(() => earlierVersionGone ? [{ id: 'word-gone', label: copy('word.gone'), note: true }]
        : !computerAway && trackedCopy ? [{ id: COPY_ROW, label: copy('word.copy'), busy,
            detail: copy(trackedCopy.hadPriorRevisions ? 'word.olderMarks' : 'word.copyFor') }] : [], [busy, computerAway, copy, earlierVersionGone, trackedCopy]);
    return { rows, press };
}
