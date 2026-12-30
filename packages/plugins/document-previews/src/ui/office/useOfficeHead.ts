import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import type { HostedFileHead, HostedFileHeadPress, RenderContext } from '@happier-dev/plugin-sdk/ui';

import type { OfficeTyping, OfficeTypingState } from '../../office/typing/typing.js';
import { hasTypingSeat } from '../../office/typing/useOfficeTyping.js';

export function useOfficeHead(
    host: RenderContext['hostApi'],
    typing: OfficeTyping | null,
    state: OfficeTypingState | null,
    review: boolean,
    computerAway: boolean,
    openFind?: () => void,
    menu?: Readonly<{ rows: NonNullable<HostedFileHead['menu']>; press(id: string): void }>,
): boolean {
    const rows = menu?.rows.length ? menu.rows : undefined;
    const mode: HostedFileHead['mode'] | null = computerAway ? 'view' : review ? 'asks'
        : !state ? openFind || rows ? 'view' : null
        : state.phase.kind === 'saving' ? 'saving'
        : state.phase.kind !== 'ready' && hasTypingSeat(state) ? 'asks'
        : state.editing ? 'editing' : 'view';
    const unsaved = (mode === 'editing' || mode === 'saving') && !!state?.drafts.length;
    const canFind = mode === 'view' && openFind !== undefined;
    const canEdit = mode === 'view' && state !== null && !computerAway;
    const offered = mode === 'view' || mode === 'asks' ? rows : undefined;
    const head = useMemo<HostedFileHead | null>(() => mode && {
        mode,
        ...(canEdit ? { edit: true } : {}),
        ...(canFind ? { find: true } : {}),
        ...(unsaved ? { unsaved: true } : {}),
        ...(offered ? { menu: offered } : {}),
    }, [canEdit, canFind, mode, offered, unsaved]);
    const onPress = useEffectEvent((pressed: HostedFileHeadPress) => {
        const { press } = pressed;
        if (pressed.press === 'menu') menu?.press(pressed.id);
        if (press === 'find' && head?.find) openFind?.();
        if (press === 'edit' && head?.edit) void typing?.begin();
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
        if (hosted) void host.setHead?.(head).catch(() => undefined);
    }, [head, host, hosted]);
    return hosted;
}
