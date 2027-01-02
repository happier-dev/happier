import * as React from 'react';

import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { t } from '@/text';

import type { AppMapEdit } from './appMapDraft';
import { effectiveAppMapEdits } from './appMapProposal';

/** Corrects the map. What was `said` about a change offers to take it back. */
export type AppMapEditing = (next: Exclude<AppMapEdit, { kind: 'undo' }>, said?: Readonly<{ text: string; emphasis?: string }>) => void;

/** What the person corrected so far. `save` keeps it somewhere; without it the corrections live as long as the page. */
export function useAppMapEdits({ noticeKey, initial, save }: Readonly<{
    noticeKey: string;
    initial: () => readonly AppMapEdit[];
    save?: (edits: readonly AppMapEdit[]) => void;
}>): Readonly<{ edits: readonly AppMapEdit[]; edit: AppMapEditing; discard: () => void }> {
    const [edits, setEdits] = React.useState(initial);
    const latest = React.useRef(edits);
    const change = useEventCallback((next: readonly AppMapEdit[]) => { latest.current = next; setEdits(next); save?.(next); });
    const edit = useEventCallback((next: Parameters<AppMapEditing>[0], said?: Parameters<AppMapEditing>[1]) => {
        const before = effectiveAppMapEdits(latest.current).length;
        change([...latest.current, next]);
        if (!said) return;
        publishPresentationNotice({ key: noticeKey, severity: 'info', message: said.text, emphasis: said.emphasis, undo: { label: t('common.undo'), run: () => {
            // What was changed since belongs to it: the name two joined features got.
            const steps = Math.max(0, effectiveAppMapEdits(latest.current).length - before);
            change([...latest.current, ...Array.from({ length: steps }, () => ({ kind: 'undo' as const }))]);
        } } });
    });
    const discard = useEventCallback(() => change([]));
    return { edits, edit, discard };
}
