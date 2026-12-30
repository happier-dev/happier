import * as React from 'react';
import { create } from 'zustand';

import type { SessionAddress } from '@/sync/domains/session/sessionAddress';

import { isAnswerable } from '@/components/work/status/waitingWorkOrder';

import type { WorkItem } from './workProjection';

/** Where a waiting helper's request is held: its own Session, or this Session under the Run that raised it. */
export type WorkerQuestionTarget = SessionAddress & Readonly<{ runId?: string }>;

/** A question or permission the person can answer above the message field; blocked work has nothing to answer there. */
export function readWorkerQuestionTarget(item: WorkItem, lead: SessionAddress | null): WorkerQuestionTarget | null {
    if (!lead || item.status.bucket !== 'needs_you') return null;
    if (!isAnswerable(item.status)) return null;
    if (item.open.kind === 'session') return { serverId: lead.serverId, sessionId: item.open.sessionId };
    if (item.kind === 'background_run' && item.open.kind === 'agent_activity' && item.open.runId) {
        return { ...lead, runId: item.open.runId };
    }
    return null;
}

/** The helper whose question the person asked to see, by lead Session; without one the order of Work decides. */
const useChosenHelpers = create<Readonly<Record<string, string>>>(() => ({}));

/**
 * Work's rows choose which helper's question the message field shows. On a phone Work and the chat are two screens of
 * the same Session, so the choice stands beside both of them.
 */
export function useWorkerQuestionChoice(leadSessionId: string): Readonly<{ itemKey: string | null; show: (itemKey: string) => void }> {
    const itemKey = useChosenHelpers(chosen => chosen[leadSessionId] ?? null);
    const show = React.useCallback((key: string) => useChosenHelpers.setState({ [leadSessionId]: key }), [leadSessionId]);
    return { itemKey, show };
}
