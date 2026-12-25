import * as React from 'react';
import type { SessionAccessActionResultById } from '@happier-dev/plugin-sdk/actions';
import { useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';

import { createActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import type { SessionAccessApprovalPendingError } from '@/sync/api/session/sessionAccessApi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { presentSessionAccessApprovalSettlement } from './presentSessionAccessFailure';
import type { SessionAccessUiError } from './sessionAccessEditorTypes';

export type SessionAccessApprovalActionId =
    | 'session.access.grant.set'
    | 'session.access.grant.remove'
    | 'session.access.context.set'
    | 'session.access.encryption.prepare'
    | 'session.access.encryption.reprepare'
    | 'session.access.layout.update'
    | 'session.public_link.create'
    | 'session.public_link.remove';

type HeldChange = Readonly<{ scopeKey: string; key: string; artifactId: string; serverId: string }>;

const NO_APPROVAL_REFRESH = () => {};

/**
 * One mounted Session-access surface's hold on the changes the canonical Action
 * policy routed to approval Artifacts.
 *
 * `sessionAccessApi` reports that routing as the family's typed
 * `SessionAccessApprovalPendingError`; this binds it to the shared continuation
 * owner (the Board's and the responsibility picker's) so the exact intent is
 * settled once from its Artifact. Nothing has committed while it is held. Only the
 * same change waits: removing anybody never waits for an open invitation.
 */
export function useSessionAccessApprovalHold(input: Readonly<{
    scopeKey: string;
    scope: ServerAccountScope;
}>) {
    const router = useDestinationRouter();
    const { scopeKey } = input;
    const { serverId, accountId } = input.scope;
    const approval = useActionApprovalContinuation({ scopeKey, serverId, onExecuted: NO_APPROVAL_REFRESH });
    const [held, setHeld] = React.useState<readonly HeldChange[]>([]);
    const heldRef = React.useRef(held);
    const updateHeld = React.useCallback((next: readonly HeldChange[]) => {
        heldRef.current = next;
        setHeld(next);
    }, []);
    const current = held.find((change) => change.scopeKey === scopeKey) ?? null;
    const requestApproval = approval.requestApproval;

    const hold = React.useCallback(<TActionId extends SessionAccessApprovalActionId>(
        routed: SessionAccessApprovalPendingError,
        actionId: TActionId,
        expectedInput: unknown,
        settle: Readonly<{
            isCurrent: () => boolean;
            onSucceeded: (value: SessionAccessActionResultById[TActionId]) => Promise<void>;
            /** `null` is the person's own decline or cancel: nothing changed. */
            onFailed: (issue: SessionAccessUiError | null) => void;
        }>,
        /** Names the same change made again; the Action itself unless it can be about several people. */
        key: string = actionId,
    ) => {
        const release = () => updateHeld(heldRef.current.filter((change) => change.artifactId !== routed.artifactId));
        updateHeld([...heldRef.current, { scopeKey, key, artifactId: routed.artifactId, serverId }]);
        requestApproval(createActionApprovalContinuation<SessionAccessActionResultById[TActionId], TActionId>({
            artifactId: routed.artifactId,
            actionId,
            scope: { serverId, accountId },
            expectedInput,
            onSucceeded: async (value) => {
                if (!settle.isCurrent()) return;
                release();
                await settle.onSucceeded(value);
            },
            onFailed: (code) => {
                if (!settle.isCurrent()) return;
                release();
                settle.onFailed(presentSessionAccessApprovalSettlement(code));
            },
        }));
    }, [accountId, requestApproval, scopeKey, serverId, updateHeld]);

    const open = React.useCallback((matches: (change: HeldChange) => boolean): boolean => {
        const change = heldRef.current.find((candidate) => candidate.scopeKey === scopeKey && matches(candidate));
        if (!change) return false;
        router.push(`/inbox/approvals/${encodeURIComponent(change.artifactId)}?serverId=${encodeURIComponent(change.serverId)}`);
        return true;
    }, [router, scopeKey]);
    /** Opens the held approval where it is decided, like the responsibility row. */
    const openPendingApproval = React.useCallback(() => { open(() => true); }, [open]);
    /** Making a waiting change again opens its approval instead of asking for it twice. */
    const openIfHeld = React.useCallback((key: string) => open((change) => change.key === key), [open]);

    return {
        pendingApproval: current ? { artifactId: current.artifactId, serverId: current.serverId } : null,
        hold,
        openIfHeld,
        openPendingApproval,
    };
}
