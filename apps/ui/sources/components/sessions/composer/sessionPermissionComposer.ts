import * as React from 'react';

import type { ComposerTextStore } from '@/components/sessions/agentInput/composerTextStore';
import type { SessionPermissionChoice } from '@/sync/ops/sessionPermissionChoices';

export type PermissionRedirectTarget = Readonly<{
    requestId: string;
    turnId: string;
    requestCreatedAt?: number;
    label: string;
    choice: SessionPermissionChoice;
}>;

export type MountedPermissionComposer = Readonly<{
    kind: 'mounted';
    sessionId: string;
    targets: readonly PermissionRedirectTarget[];
    textSource: Pick<ComposerTextStore, 'subscribe'>;
    readRedirectDraftPresent: () => boolean;
    attachmentState: 'ready' | 'uploading' | 'unavailable';
    uploadingAttachmentCount: number;
    /** After a denial has settled, the next submit recovers the draft by sending it. */
    recoveringDelivery: boolean;
    redirect: (targets: readonly PermissionRedirectTarget[]) => void;
}>;

export type PermissionComposerPlacement = MountedPermissionComposer | Readonly<{ kind: 'noComposer' }>;

export const NO_PERMISSION_REDIRECT_TARGETS: readonly PermissionRedirectTarget[] = Object.freeze([]);
export const NO_PERMISSION_COMPOSER: PermissionComposerPlacement = Object.freeze({ kind: 'noComposer' });
export const PermissionComposerPlacementContext = React.createContext<PermissionComposerPlacement>(NO_PERMISSION_COMPOSER);

const subscribeToEmptyDraft = () => () => {};

/** The button and cards observe only whether the draft can go to the main conversation. */
export function usePermissionRedirectDraftPresent(composer: MountedPermissionComposer | null): boolean {
    const read = React.useCallback(() => composer?.readRedirectDraftPresent() ?? false, [composer]);
    return React.useSyncExternalStore(composer?.textSource.subscribe ?? subscribeToEmptyDraft, read, read);
}

export function useMountedPermissionDecision(
    sessionId: string | null | undefined,
    occurrence: Readonly<{ requestId: string; turnId: string }> | null,
) {
    const placement = React.useContext(PermissionComposerPlacementContext);
    const mountedComposer = placement.kind === 'mounted' && placement.sessionId === sessionId ? placement : null;
    const redirectTarget = occurrence
        ? mountedComposer?.targets.find(target => target.requestId === occurrence.requestId && target.turnId === occurrence.turnId)
        : undefined;
    const hasRedirectDraft = usePermissionRedirectDraftPresent(redirectTarget ? mountedComposer : null);
    const redirectsDraft = hasRedirectDraft && mountedComposer?.attachmentState === 'ready';
    return { mountedComposer, redirectTarget, hasRedirectDraft, redirectsDraft };
}
