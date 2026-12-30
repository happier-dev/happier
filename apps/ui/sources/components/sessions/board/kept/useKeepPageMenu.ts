import * as React from 'react';
import { readSessionSurfaceNoteTextV1, type SessionSurfaceItemV1 } from '@happier-dev/protocol/sessions/board';

import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { t } from '@/text';

import type { SessionBoardItemMenuInput } from '../sessionBoardItemMenu';
import { useKeepPage } from './useKeepPage';

/** A page an agent makes and keeps up to date. A note is the person's own text and an installed widget has its own place. */
export function isLivePage(item: SessionSurfaceItemV1 | null): boolean {
    const source = item?.source;
    return source?.kind === 'hostedHtml' || (source?.kind === 'declarative' && readSessionSurfaceNoteTextV1(source.document) === null);
}

/**
 * Keep in Overview / Take it out of Overview for one card's menu. The card asks for the kept pages when its
 * menu is first opened, not before; it goes on holding them so the press outlives the menu that closes on it.
 */
export function useKeepPageMenu(input: Readonly<{
    serverId: string | null;
    sessionId: string;
    itemId: string;
    item: SessionSurfaceItemV1 | null;
    menuOpen: boolean;
    active: boolean;
}>): SessionBoardItemMenuInput['keep'] {
    const { serverId, sessionId, itemId } = input;
    const offered = serverId !== null && input.active && isLivePage(input.item);
    const [opened, setOpened] = React.useState(false);
    if (input.menuOpen && !opened) setOpened(true);
    const { kept, settled, keep, takeOut } = useKeepPage({ serverId: serverId ?? '', sessionId, itemId, enabled: offered && opened });
    return React.useMemo(() => {
        if (!offered) return undefined;
        const run = (change: typeof keep, done: string) => () => {
            void change().then(result => publishPresentationNotice({
                key: `${sessionId}:${itemId}:keep-in-overview`,
                severity: result.ok ? 'info' : 'error',
                message: result.ok ? done : t('keptPages.failed'),
            }));
        };
        return { kept, settled, onKeep: run(keep, t('keptPages.stays')), onTakeOut: run(takeOut, t('keptPages.takenOut')) };
    }, [itemId, keep, kept, offered, sessionId, settled, takeOut]);
}
