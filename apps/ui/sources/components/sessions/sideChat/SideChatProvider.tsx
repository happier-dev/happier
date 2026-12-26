import * as React from 'react';
import type { PluginUiOpenSideChatRequestV1 } from '@happier-dev/protocol/plugins/ui';
import type { CurrentUiContextRecordRef } from '@/components/appShell/currentUiContext/currentUiContextModel';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { NewSessionHostParams } from '@/components/sessions/new/navigation/newSessionHost';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { SideChatOpenResult, SideChatPresentation } from './sideChatPresentation';

export type SideChatTarget = SessionAddress;

export type SideChatPluginDraftSource = Readonly<{
    contribution: string;
    seed: Extract<PluginUiOpenSideChatRequestV1, { kind: 'seed' }>['seed'];
}>;

type SideChatControls = Readonly<{
    serverId: string;
    presentation?: SideChatPresentation;
    open(target: SideChatTarget, recordRef?: CurrentUiContextRecordRef, isCurrent?: () => boolean): Promise<SideChatOpenResult>;
    openDraft(scope: ServerAccountScope, input: Readonly<{
        params: NewSessionHostParams;
        recordRef?: CurrentUiContextRecordRef;
        onCreated?: (address: SideChatTarget) => void;
        pluginSource?: SideChatPluginDraftSource;
    }>): boolean;
    resumePluginDraft?(scope: ServerAccountScope, record: CurrentUiContextRecordRef, source: SideChatPluginDraftSource):
        Readonly<{ draftId: string; dataId: string | null }> | null;
    promoteArtifactDraft?(scope: ServerAccountScope, draftId: string, artifactId: string): void;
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
    const active = Boolean(presentation && kind && id);
    const read = React.useCallback((): SideChatTarget | null => {
        if (!presentation || !kind || !id) return null;
        const chats = presentation.read();
        for (let i = chats.length - 1; i >= 0; i -= 1) {
            const chat = chats[i]!;
            if (chat.recordRef?.kind === kind && chat.recordRef.id === id) return chat.address;
        }
        return null;
    }, [presentation, kind, id]);
    return React.useSyncExternalStore(
        active ? (presentation!.subscribeRecords ?? presentation!.subscribe) : subscribeNoChats,
        read,
        readNoRecordSession,
    );
}
