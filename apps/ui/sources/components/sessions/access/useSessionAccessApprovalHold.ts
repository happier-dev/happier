import * as React from 'react';
import type { SessionAccessActionResultById } from '@happier-dev/plugin-sdk/actions';
import { useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';

import { createActionApprovalContinuation, createActionApprovalContinuationObserver } from '@/components/approvals/actionApprovalContinuation';
import { observeActionApprovalContinuation } from '@/components/approvals/observeActionApprovalContinuation';
import type { SessionAccessApprovalPendingError } from '@/sync/api/session/sessionAccessApi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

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

/**
 * One mounted Session-access surface's hold on the changes the canonical Action
 * policy routed to approval Artifacts.
 *
 * `sessionAccessApi` reports that routing as the family's typed
 * `SessionAccessApprovalPendingError`; this binds it to the shared continuation
 * owner (the Board's and the responsibility picker's) so the exact intent is
 * settled once from its Artifact. Nothing has committed while it is held. Only the
 * same change waits: removing anybody never waits for an open invitation. Each
 * change is observed by itself, so they settle in whichever order they are decided.
 */
export function useSessionAccessApprovalHold(input: Readonly<{
    scopeKey: string;
    scope: ServerAccountScope;
}>) {
    const router = useDestinationRouter();
    const { scopeKey } = input;
    const { serverId, accountId } = input.scope;
    const [held, setHeld] = React.useState<readonly HeldChange[]>([]);
    const heldRef = React.useRef(held);
    const updateHeld = React.useCallback((next: readonly HeldChange[]) => {
        heldRef.current = next;
        setHeld(next);
    }, []);
    const current = held.find((change) => change.scopeKey === scopeKey) ?? null;
    const observations = React.useRef(new Map<string, () => void>());
    React.useEffect(() => {
        const mounted = observations.current;
        return () => { for (const stop of [...mounted.values()]) stop(); };
    }, []);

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
        const { artifactId } = routed;
        const scope = { serverId, accountId };
        const ended = new AbortController();
        const observer = createActionApprovalContinuationObserver({ onExecuted: () => {} });
        const deliver = observer.subscribe(() => observer.deliverSettlement());
        const unobserve = observeActionApprovalContinuation({
            observer, scope, isCurrent: () => !ended.signal.aborted,
            fetchArtifact: async (id) => {
                const account = await captureLazyActionAccountContext(serverId, ended.signal, undefined, scope);
                try { return await account.fetchArtifact(id, { signal: ended.signal }); } finally { account.dispose(); }
            },
        });
        const stop = () => {
            observations.current.delete(artifactId);
            ended.abort();
            unobserve();
            deliver();
            observer.dispose();
        };
        const release = () => {
            stop();
            updateHeld(heldRef.current.filter((change) => change.artifactId !== artifactId));
        };
        observations.current.set(artifactId, stop);
        updateHeld([...heldRef.current, { scopeKey, key, artifactId, serverId }]);
        observer.requestApproval(createActionApprovalContinuation<SessionAccessActionResultById[TActionId], TActionId>({
            artifactId,
            actionId,
            scope,
            expectedInput,
            onSucceeded: async (value) => {
                release();
                if (!settle.isCurrent()) return;
                await settle.onSucceeded(value);
            },
            onFailed: (code) => {
                release();
                if (!settle.isCurrent()) return;
                settle.onFailed(presentSessionAccessApprovalSettlement(code));
            },
        }));
    }, [accountId, scopeKey, serverId, updateHeld]);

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
