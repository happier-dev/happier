import * as React from 'react';
import type { FileViewerFindSnapshot } from '../details/useFileViewerFind';

type ScrollTargetOptions = Readonly<{
    inline: boolean;
    jumpRequestId?: number;
    selectedRange?: Readonly<{ id: string; key: number }>;
}>;

/** The file content owner arbitrates deep links, Find, and the reading line when its viewport is replaced. */
export function useFileContentScrollTarget(
    jumpTarget: string | undefined,
    find?: Pick<FileViewerFindSnapshot, 'open' | 'lineTarget'>,
    rememberedTarget?: string,
    identity?: string,
    options?: ScrollTargetOptions,
) {
    const viewport = React.useMemo(() => {
        let line: string | undefined;
        return { read: () => line, remember: (id: string) => { line = id; } };
    }, [identity, options?.inline]);
    const current = { viewport, identity, jumpTarget, jumpRequestId: options?.jumpRequestId };
    const previous = React.useRef(current);
    const lastSelection = React.useRef<number | undefined>(undefined);
    const handoff = previous.current.viewport !== viewport && previous.current.identity === identity;
    const selected = options?.selectedRange?.key !== lastSelection.current ? options?.selectedRange : undefined;
    const isOldJump = jumpTarget === previous.current.jumpTarget && current.jumpRequestId === previous.current.jumpRequestId;
    const [landing, setLanding] = React.useState<{
        viewport: typeof viewport;
        consumedJump: typeof jumpTarget;
        consumedRequest: number | undefined;
        line?: string;
        selectionKey?: number;
    }>();
    const currentLanding = landing?.viewport === viewport ? landing : undefined;
    const consumed = currentLanding !== undefined && currentLanding.consumedJump === jumpTarget
        && currentLanding.consumedRequest === current.jumpRequestId;
    const jump = consumed || ((handoff || selected) && isOldJump) ? undefined : jumpTarget;
    const intent = React.useMemo(() => ({ target: jump, request: current.jumpRequestId, retired: false, memoryRetired: false }), [viewport]);

    React.useLayoutEffect(() => {
        if (selected) lastSelection.current = selected.key;
        if (handoff || selected) {
            // The outgoing reader writes its anchor during unmount, before this layout effect.
            setLanding({
                viewport,
                consumedJump: previous.current.jumpTarget,
                consumedRequest: previous.current.jumpRequestId,
                line: (find?.open && find.lineTarget) || jump ? undefined : selected?.id ?? previous.current.viewport.read(),
                selectionKey: selected?.key,
            });
        } else if (currentLanding && !isOldJump) {
            setLanding(undefined);
        } else if (currentLanding?.line && find?.open && find.lineTarget) {
            setLanding({ ...currentLanding, line: undefined });
        }
        previous.current = current;
        if (intent.target !== jump || intent.request !== current.jumpRequestId) {
            intent.target = jump;
            intent.request = current.jumpRequestId;
            intent.retired = false;
        }
        if (find?.open) intent.retired = true;
        if ((find?.open && find.lineTarget) || jump) intent.memoryRetired = true;
    });

    const activeJump = jump && !(intent.retired && intent.target === jump && intent.request === current.jumpRequestId) ? jump : undefined;
    const findTarget = find?.open ? find.lineTarget ?? undefined : undefined;
    const memory = handoff || currentLanding ? undefined : rememberedTarget;
    const selectedLine = selected?.id ?? currentLanding?.line;
    const restored = selectedLine ?? (intent.memoryRetired ? undefined : memory);
    const lineId = find?.open ? findTarget ?? (jump ? undefined : restored) : activeJump ?? restored;
    const selectionKey = selected?.key ?? currentLanding?.selectionKey;
    return {
        lineId,
        requestId: lineId && !findTarget && !activeJump && selectionKey !== undefined ? -selectionKey : current.jumpRequestId,
        alignment: lineId && lineId === restored && !findTarget && !activeJump && selectionKey === undefined ? 'start' as const : undefined,
        remember: viewport.remember,
    };
}
