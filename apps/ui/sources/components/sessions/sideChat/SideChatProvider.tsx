import * as React from 'react';
import type { CurrentUiContextRecordRef } from '@/components/appShell/currentUiContext/currentUiContextModel';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { NewSessionHostParams } from '@/components/sessions/new/navigation/newSessionHost';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { SideChatOpenResult, SideChatPresentation } from './sideChatPresentation';

export type SideChatTarget = SessionAddress;

type SideChatControls = Readonly<{
    serverId: string;
    presentation?: SideChatPresentation;
    open(target: SideChatTarget, recordRef?: CurrentUiContextRecordRef, isCurrent?: () => boolean): Promise<SideChatOpenResult>;
    openDraft(scope: ServerAccountScope, input: Readonly<{
        params: NewSessionHostParams;
        recordRef?: CurrentUiContextRecordRef;
        onCreated?: (address: SideChatTarget) => void;
    }>): boolean;
    toggleSwitcher(anchorRef?: React.RefObject<unknown>): void;
}>;

export const SideChatContext = React.createContext<SideChatControls | null>(null);

export function useSideChat(): SideChatControls | null {
    return React.useContext(SideChatContext);
}

const subscribeNoChats = () => () => {};
const readNoRecordSession = () => null;

/** Read the most recently selected chat for this record in the current Home. */
export function useSideChatRecordSession(sideChat: SideChatControls | null, record: CurrentUiContextRecordRef | null): SideChatTarget | null {
    const presentation = sideChat?.presentation;
    const kind = record?.kind;
    const id = record?.id;
    const read = React.useCallback(() => kind && id ? presentation?.read()
        .findLast(chat => chat.recordRef?.kind === kind && chat.recordRef.id === id)?.address ?? null : null, [presentation, kind, id]);
    return React.useSyncExternalStore(presentation?.subscribe ?? subscribeNoChats, read, readNoRecordSession);
}
