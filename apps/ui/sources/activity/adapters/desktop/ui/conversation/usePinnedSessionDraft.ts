import * as React from 'react';
import { buildUiActionDispatchRequestV1 } from '@happier-dev/protocol/actions/clientDispatchV1';
import { ComposerTransactionResultV1Schema } from '@happier-dev/protocol/plugins/ui/composer';

import type { ExactSessionMachineTargetIdentity } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { fireAndForget } from '@/utils/system/fireAndForget';

import {
    executeDesktopActivityOverlayAction,
    watchDesktopActivityOverlaySessionDraft,
} from '../../runtime/desktopActivityOverlayActions';

export type PinnedSessionDraft = Readonly<{
    text: string;
    /** The latest text at event time (a key handler must see the character just typed). */
    textRef: React.RefObject<string>;
    /** Returns whether this writer still belongs to the mounted field. */
    setText: (next: string) => boolean;
    prepareClear: (submitted: string) => (() => void) | undefined;
    writeError: string | null;
    retry: () => void;
}>;

/**
 * One Session's writes from this field: its owner revision, the write in flight, the newest text not yet
 * written, and the newest text the person typed. It belongs to the qualified Session, not to a render.
 */
type DraftWrite = string | { clear: true };

type SessionDraftWriter = {
    readonly target: ExactSessionMachineTargetIdentity;
    revision: number | null;
    inFlight: DraftWrite | null;
    pending: DraftWrite | null;
    latest: { text: string };
    writeError: string | null;
    notify: (() => void) | null;
};

// Only unsaved/in-flight writers survive a panel unmount. This is the overlay's transient edit
// buffer; the addressed Session draft remains the persisted owner.
const writers = new Map<string, SessionDraftWriter>();

function readSessionKey(target: ExactSessionMachineTargetIdentity): string {
    return JSON.stringify([target.serverId, target.accountId, target.sessionId]);
}

function isBusy(writer: SessionDraftWriter): boolean {
    return writer.inFlight !== null || writer.pending !== null;
}

function retainFailedEdit(writer: SessionDraftWriter, edit: DraftWrite): boolean {
    if (typeof edit !== 'string') return false;
    if (writer.pending !== null && typeof writer.pending !== 'string') {
        // The person already sent the text. An older failed edit must not replace the queued cleanup.
        writer.pending = null;
        return false;
    }
    writer.pending ??= edit;
    return true;
}

function drain(writerKey: string, writer: SessionDraftWriter): void {
    const next = writer.pending;
    const revision = writer.revision;
    if (next === null || revision === null || writer.inFlight !== null || writer.writeError !== null) {
        if (!isBusy(writer) && !writer.notify) writers.delete(writerKey);
        return;
    }
    writer.pending = null;
    writer.inFlight = next;
    const clearing = typeof next !== 'string';
    const { target: address } = writer;
    fireAndForget((async () => {
        try {
            const outcome = await executeDesktopActivityOverlayAction({
                serverId: address.serverId,
                accountId: address.accountId,
                request: buildUiActionDispatchRequestV1({
                    actionId: 'composer.transaction.apply',
                    input: {
                        scope: { serverId: address.serverId, accountId: address.accountId },
                        ref: { kind: 'session', sessionId: address.sessionId },
                        transaction: { expectedRevision: revision, operations: [{ kind: 'text.set', text: clearing ? '' : next }] },
                    },
                    context: { surface: 'ui', authority: 'present_user' },
                }),
            });
            const parsed = outcome.ok ? ComposerTransactionResultV1Schema.safeParse(outcome.result) : null;
            if (parsed?.success && parsed.data.status === 'applied') {
                if (clearing && writer.pending === null && (writer.revision ?? 0) <= parsed.data.revision) {
                    writer.latest = { text: '' };
                }
                // A newer owner edit supersedes cleanup queued behind an ordinary write.
                if (writer.pending !== null && typeof writer.pending !== 'string' && (writer.revision ?? 0) > parsed.data.revision) {
                    writer.pending = null;
                }
                writer.revision = Math.max(writer.revision ?? 0, parsed.data.revision);
            } else if (parsed?.success && parsed.data.status === 'conflict') {
                writer.revision = Math.max(writer.revision ?? 0, parsed.data.currentRevision);
                retainFailedEdit(writer, next);
            } else if (retainFailedEdit(writer, next)) {
                writer.writeError = outcome.ok ? 'invalid_action_output' : outcome.errorCode;
            }
        } catch (error) {
            if (retainFailedEdit(writer, next)) {
                writer.writeError = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                    ? error.code
                    : 'draft_write_failed';
            }
        } finally {
            writer.inFlight = null;
            writer.notify?.();
            drain(writerKey, writer);
        }
    })(), { tag: 'DesktopActivityOverlay.pinnedDraft.write' });
}

/**
 * The pinned field is that Session's own draft (N4 M6): it reads through the one addressed watch and
 * writes a revision-bound `text.set` to the same draft owner the window and main composers use, so a
 * Bot's text follows it to its window and switching Bots shows each Bot's own draft.
 *
 * Writes are kept per qualified Session (Home, Account, Session), so a re-render, a switch to another
 * Bot or the panel closing never strands text already typed: keystrokes made while a write is in flight
 * coalesce into the next write for the same Session, and a conflict rebases on the owner's revision.
 */
export function usePinnedSessionDraft(target: ExactSessionMachineTargetIdentity | null): PinnedSessionDraft {
    const [text, setLocalText] = React.useState('');
    const [writeError, setWriteError] = React.useState<string | null>(null);
    const textRef = React.useRef('');
    const currentKeyRef = React.useRef<string | null>(null);
    const key = target ? readSessionKey(target) : null;
    currentKeyRef.current = key;
    const { serverId, accountId, sessionId } = target ?? { serverId: '', accountId: '', sessionId: '' };
    // A pending send retains its addressed writer even after an idle panel has unmounted.
    const boundWriter = React.useMemo<SessionDraftWriter | null>(() => key && sessionId
        ? writers.get(key) ?? { target: { serverId, accountId, sessionId }, revision: null, inFlight: null, pending: null, latest: { text: '' }, writeError: null, notify: null }
        : null, [accountId, key, serverId, sessionId]);

    React.useEffect(() => {
        if (!key || !boundWriter) {
            textRef.current = '';
            setLocalText('');
            setWriteError(null);
            return;
        }
        const writer = boundWriter;
        writers.set(key, writer);
        const show = () => {
            if (currentKeyRef.current !== key) return;
            textRef.current = writer.latest.text;
            setLocalText(writer.latest.text);
            setWriteError(writer.writeError);
        };
        writer.notify = show;
        // Text typed for this Bot and not yet written stays on screen until the owner has it.
        textRef.current = isBusy(writer) ? writer.latest.text : '';
        setLocalText(textRef.current);
        setWriteError(writer.writeError);
        const cancellation = new AbortController();
        let stop: (() => Promise<void>) | null = null;
        fireAndForget(watchDesktopActivityOverlaySessionDraft({ serverId, accountId, sessionId }, (snapshot) => {
            if (cancellation.signal.aborted || !snapshot) return;
            if (snapshot.revision < (writer.revision ?? 0)) return;
            const revisionChanged = snapshot.revision !== writer.revision;
            writer.revision = snapshot.revision;
            // Keep unsaved edits over their echoes. Conditional cleanup leaves owner updates visible.
            if (typeof writer.pending !== 'string' && (writer.pending !== null || typeof writer.inFlight !== 'string')) {
                if (revisionChanged || writer.latest.text !== snapshot.text) writer.latest = { text: snapshot.text };
                show();
            }
            drain(key, writer);
        }, { signal: cancellation.signal }).then((dispose) => {
            if (cancellation.signal.aborted) fireAndForget(dispose(), { tag: 'DesktopActivityOverlay.pinnedDraft.unwatch' });
            else stop = dispose;
        }), { tag: 'DesktopActivityOverlay.pinnedDraft.watch' });
        return () => {
            cancellation.abort();
            if (writer.notify === show) writer.notify = null;
            if (stop) fireAndForget(stop(), { tag: 'DesktopActivityOverlay.pinnedDraft.unwatch' });
            if (!isBusy(writer)) writers.delete(key);
        };
    }, [accountId, boundWriter, key, serverId, sessionId]);

    const setText = React.useCallback((next: string) => {
        const writerKey = key;
        const writer = boundWriter;
        if (!writerKey || !writer || writers.get(writerKey) !== writer || currentKeyRef.current !== writerKey || !writer.notify) return false;
        writer.latest = { text: next };
        writer.pending = next;
        writer.writeError = null;
        writer.notify();
        drain(writerKey, writer);
        return true;
    }, [boundWriter, key]);

    const prepareClear = React.useCallback((submitted: string) => {
        if (!key || !boundWriter || boundWriter.latest.text !== submitted) return;
        const occurrence = boundWriter.latest;
        return () => {
            if (boundWriter.latest !== occurrence) return;
            const writer = writers.get(key) ?? boundWriter;
            if (writer !== boundWriter && (isBusy(writer) || writer.revision !== boundWriter.revision
                || writer.latest.text !== submitted)) return;
            if (writer.revision === null || writer.writeError !== null) return;
            writers.set(key, writer);
            writer.pending = { clear: true };
            drain(key, writer);
        };
    }, [boundWriter, key]);

    const retry = React.useCallback(() => {
        const writerKey = key;
        const writer = writerKey ? writers.get(writerKey) : undefined;
        if (!writerKey || !writer) return;
        writer.writeError = null;
        writer.notify?.();
        drain(writerKey, writer);
    }, [key]);

    return React.useMemo(() => ({ text, textRef, setText, prepareClear, writeError, retry }), [prepareClear, retry, setText, text, writeError]);
}
