import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import type { HostedFileHead, HostedFileHeadPress, RenderContext } from '@happier-dev/plugin-sdk/ui';

import type { OfficeTyping, OfficeTypingState } from '../../office/typing/typing.js';
import { hasTypingSeat } from '../../office/typing/useOfficeTyping.js';
import { useDocumentPreviewCopy } from '../copy.js';

export function useOfficeHead(
    host: RenderContext['hostApi'],
    typing: OfficeTyping | null,
    state: OfficeTypingState | null,
    /** `waits`: a change is to be kept or undone first. `opening`: the viewer starts, also with the next version of the same file.
     *  `ownAnswers`: Cancel and Save stand under the file, so the head keeps its room for the file's name. */
    { waits, opening, computerAway, ownAnswers, say }: Readonly<{ waits: boolean; ownAnswers?: boolean; opening: boolean; computerAway?: boolean; say: (text: string) => void }>,
    openFind?: () => void,
    menu?: Readonly<{ rows: NonNullable<HostedFileHead['menu']>; press(id: string): void }>,
): Readonly<{ hosted: boolean; head: HostedFileHead | null }> {
    const copy = useDocumentPreviewCopy();
    const rows = menu?.rows.length ? menu.rows : undefined;
    const mode: HostedFileHead['mode'] | null = waits || computerAway ? 'view'
        : !state ? openFind || rows ? 'view' : null
        : state.phase.kind === 'saving' ? 'saving'
        : state.phase.kind !== 'ready' && hasTypingSeat(state) ? 'asks'
        : state.editing ? 'editing' : 'view';
    // The words are in no file until they are saved, also while a card asks what to do with them or the computer is off.
    const unsaved = (mode !== 'view' || computerAway === true) && !!state?.drafts.length;
    const canFind = mode === 'view' && openFind !== undefined;
    const canEdit = mode === 'view' && state !== null && !state.viewOnly && !computerAway;
    const offered = mode === 'view' || mode === 'asks' ? rows : undefined;
    const shown = ownAnswers && (mode === 'editing' || mode === 'saving') ? 'asks' : mode;
    const head = useMemo<HostedFileHead | null>(() => shown && {
        mode: shown,
        ...(canEdit ? { edit: true } : {}),
        ...(canFind ? { find: true } : {}),
        ...(unsaved ? { unsaved: true } : {}),
        ...(offered ? { menu: offered } : {}),
    }, [canEdit, canFind, offered, shown, unsaved]);
    const pressedEarly = useRef<'find' | 'edit' | null>(null);
    const run = useEffectEvent((press: 'find' | 'edit') => {
        if (press === 'find') { if (canFind) openFind?.(); return; }
        if (!canEdit) return;
        if (waits) say(copy('officePage.answerFirst'));
        else void typing?.begin();
    });
    useEffect(() => {
        const press = pressedEarly.current;
        pressedEarly.current = null;
        if (!opening && press) run(press);
    }, [opening]);
    const onPress = useEffectEvent((pressed: HostedFileHeadPress) => {
        const { press } = pressed;
        if (pressed.press === 'menu') menu?.press(pressed.id);
        if (press === 'find' || press === 'edit') {
            if (opening) pressedEarly.current = press;
            else run(press);
        }
        if (head?.mode !== 'editing') return;
        if (press === 'cancel') void typing?.cancel();
        if (press === 'save' && head.unsaved) void typing?.save();
    });
    const [listeningHost, setListeningHost] = useState<RenderContext['hostApi'] | null>(null);

    useEffect(() => {
        if (!host.setHead || !host.onHeadPress) return;
        let closed = false;
        let subscription: { dispose(): void } | undefined;
        void host.onHeadPress(press => { if (!closed) onPress(press); }).then(registered => {
            if (closed) { registered.dispose(); return; }
            subscription = registered;
            setListeningHost(host);
        }).catch(() => undefined);
        return () => {
            closed = true;
            subscription?.dispose();
            if (subscription) void host.setHead?.(null).catch(() => undefined);
        };
    }, [host]);

    const hosted = listeningHost === host;
    useEffect(() => {
        // While the next version opens, the head keeps what it shows: nothing leaves it and comes back.
        if (hosted && (!opening || computerAway)) void host.setHead?.(head).catch(() => undefined);
    }, [computerAway, head, host, hosted, opening]);
    return { hosted, head };
}
