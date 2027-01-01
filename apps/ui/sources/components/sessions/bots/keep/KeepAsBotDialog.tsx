import * as React from 'react';
import type { SessionBotFaceV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';

import type { SessionActionSession } from '@/components/sessions/actions/sessionActionTypes';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { Modal } from '@/modal';
import type { CustomModalChromeConfig, CustomModalInjectedProps } from '@/modal/types';

/** What the person changed before it became a Bot; nothing stands here for what they left alone. */
export type KeepAsBotChoice = Readonly<{ name?: string; face?: SessionBotFaceV1 }>;

export type KeepAsBotDialogProps = Readonly<{
    session: SessionActionSession;
    sessionId: string;
    serverId: string;
    /** Makes the Bot. Only this writes: the window asks nothing of the Home but its reads. */
    onKeep: (choice: KeepAsBotChoice) => Promise<void>;
}>;

const LazyKeepAsBotDialogBody = retryableLazy(() =>
    import('./KeepAsBotDialogBody').then((module) => ({ default: module.KeepAsBotDialogBody })),
);

function KeepAsBotDialog(props: KeepAsBotDialogProps & CustomModalInjectedProps) {
    return <React.Suspense fallback={null}><LazyKeepAsBotDialogBody {...props} /></React.Suspense>;
}

export const KEEP_AS_BOT_CHROME: CustomModalChromeConfig = { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded',
    bodyScroll: 'auto', dimensions: { size: 'md' }, testID: 'keep-as-bot' };

/** "Keep it as a Bot?" (lab agents-at-work, story 4): what stays, what is new each time and what is left out, before the chat is a Bot. */
export function showKeepAsBotDialog(props: KeepAsBotDialogProps): void {
    Modal.show({ component: KeepAsBotDialog, webPlacement: 'top', chrome: KEEP_AS_BOT_CHROME, props });
}
