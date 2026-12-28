import * as React from 'react';
import type { ToolCall } from '@happier-dev/session-core/messages';

import type { SessionTranscriptSource } from '@/components/sessions/transcript/source/types';
import type { SessionToolOutputRead } from '@/sync/api/session/sessionToolOutput';
import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

const LOADING = { status: 'loading' } as const;
const UNAVAILABLE = { status: 'unavailable' } as const;
type OutputState = typeof LOADING | SessionToolOutputRead;
type Listener = () => void;
type Read = { viewers: number; controller: AbortController; output: OutputState };
type Entry = { listeners: Set<Listener>; read?: Read };
type SessionCache = { entries: Map<string, Entry>; findListeners: Set<Listener>; loadedSnapshot: object };
const EMPTY_LOADED_SNAPSHOT = {};
const sessions = new Map<string, SessionCache>();
const noop = () => {};

function getSession(key: string): SessionCache {
    const existing = sessions.get(key);
    if (existing) return existing;
    const session = { entries: new Map(), findListeners: new Set<Listener>(), loadedSnapshot: EMPTY_LOADED_SNAPSHOT };
    sessions.set(key, session);
    return session;
}

function getEntry(session: SessionCache, key: string): Entry {
    const existing = session.entries.get(key);
    if (existing) return existing;
    const entry = { listeners: new Set<Listener>() };
    session.entries.set(key, entry);
    return entry;
}

function releaseSession(key: string, session: SessionCache) {
    if (session.entries.size === 0 && session.findListeners.size === 0) sessions.delete(key);
}

function releaseEntry(sessionKey: string, session: SessionCache, key: string, entry: Entry) {
    if (!entry.read && entry.listeners.size === 0) session.entries.delete(key);
    releaseSession(sessionKey, session);
}

function outputKey(scope: ServerAccountScope, sessionId: string, tool: ToolCall): string | null {
    const toolUseId = tool.sourceToolId ?? tool.id;
    if (tool.toolOutputAvailability?.status !== 'available' || !tool.toolOutputMessageId || !toolUseId) return null;
    return serverAccountScopedResourceKey(scope, sessionId,
        tool.toolOutputMessageId, toolUseId, String(tool.toolOutputUpdatedAt ?? ''));
}

function publish(session: SessionCache, entry: Entry, loadedChanged: boolean) {
    if (loadedChanged) {
        session.loadedSnapshot = {};
        session.findListeners.forEach(listener => listener());
    }
    entry.listeners.forEach(listener => listener());
}

/** Find observes retained results without becoming a reader or extending their lifetime. */
export function useLoadedToolOutputSnapshot(scope: ServerAccountScope | null, sessionId: string, enabled: boolean) {
    const key = enabled && scope ? serverAccountScopedResourceKey(scope, sessionId) : null;
    const subscribe = React.useCallback((listener: Listener) => {
        if (!key) return noop;
        const session = getSession(key);
        session.findListeners.add(listener);
        return () => {
            session.findListeners.delete(listener);
            releaseSession(key, session);
        };
    }, [key]);
    const snapshot = React.useCallback(() => (key ? sessions.get(key)?.loadedSnapshot : undefined) ?? EMPTY_LOADED_SNAPSHOT, [key]);
    return React.useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function readLoadedToolOutput(scope: ServerAccountScope | null, sessionId: string, tool: ToolCall) {
    const key = scope && outputKey(scope, sessionId, tool);
    const output = key && scope
        ? sessions.get(serverAccountScopedResourceKey(scope, sessionId))?.entries.get(key)?.read?.output : undefined;
    return output?.status === 'available' ? output : undefined;
}

/** One opened body per viewer/Home/Session and row revision, shared by the inline row and details. */
export function useDetachedToolOutput(source: SessionTranscriptSource, tool: ToolCall, demand = true): OutputState | null {
    const { viewerScope } = source.useAuthorship();
    const connection = source.useConnectionState();
    const { loadToolOutput, sessionId } = source;
    const key = viewerScope && connection === 'live' && loadToolOutput ? outputKey(viewerScope, sessionId, tool) : null;
    const sessionKey = viewerScope ? serverAccountScopedResourceKey(viewerScope, sessionId) : null;
    const messageId = tool.toolOutputMessageId;
    const toolUseId = tool.sourceToolId ?? tool.id;
    const subscribe = React.useCallback((listener: Listener) => {
        if (!key || !sessionKey) return noop;
        const session = getSession(sessionKey);
        const entry = getEntry(session, key);
        entry.listeners.add(listener);
        return () => {
            entry.listeners.delete(listener);
            releaseEntry(sessionKey, session, key, entry);
        };
    }, [key, sessionKey]);
    const snapshot = React.useCallback(() => key && sessionKey
        ? sessions.get(sessionKey)?.entries.get(key)?.read?.output : undefined, [key, sessionKey]);
    const cached = React.useSyncExternalStore(subscribe, snapshot, snapshot);

    React.useEffect(() => {
        if (!demand || !key || !sessionKey || !viewerScope || !messageId || !toolUseId || !loadToolOutput) return;
        const session = getSession(sessionKey);
        const entry = getEntry(session, key);
        if (!entry.read) {
            const read: Read = { viewers: 0, controller: new AbortController(), output: LOADING };
            entry.read = read;
            const settle = (output: SessionToolOutputRead) => {
                if (read.controller.signal.aborted) return;
                read.output = output;
                publish(session, entry, output.status === 'available');
            };
            void loadToolOutput({ scope: viewerScope, messageId, toolUseId, signal: read.controller.signal })
                .then(settle, () => settle(UNAVAILABLE));
        }
        const read = entry.read;
        read.viewers++;
        return () => {
            if (--read.viewers > 0) return;
            read.controller.abort();
            delete entry.read;
            publish(session, entry, read.output.status === 'available');
            releaseEntry(sessionKey, session, key, entry);
        };
    }, [demand, key, sessionKey, viewerScope, messageId, toolUseId, loadToolOutput]);

    if (tool.toolOutputAvailability?.status === 'expired') return tool.toolOutputAvailability;
    if (tool.toolOutputAvailability?.status !== 'available') return null;
    return cached ?? (demand ? key ? LOADING : UNAVAILABLE : null);
}

export function applyLoadedToolOutput(tool: ToolCall, output: OutputState | null | undefined): ToolCall {
    if (output?.status === 'expired') return { ...tool, toolOutputAvailability: output };
    if (output?.status !== 'available') return tool;
    return { ...tool, result: output.result, toolOutputAvailability: undefined };
}

export function detachedToolOutputStatusText(output: OutputState | null) {
    switch (output?.status) {
        case 'loading': return t('common.loading');
        case 'unavailable': return t('common.unavailable');
        case 'corrupt': return t('common.error');
        case 'expired': return t('tools.fullView.outputExpired', { days: output.days });
        default: return null;
    }
}
