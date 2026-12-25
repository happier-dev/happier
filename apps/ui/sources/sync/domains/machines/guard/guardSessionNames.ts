import * as React from 'react';
import type { MachineGuardActivityListV1, MachineGuardActivityRowV1 } from '@happier-dev/protocol/machines/guard/activityV1';
import type { MachineGuardViewV1 } from '@happier-dev/protocol/machines/guard/guardRpcV1';

import { useSessionDisplayNameProjections } from '@/sync/domains/state/storage';
import { readableSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';

/**
 * The daemon names a Session from what it was started with. Where this device lists the Session, Guard says the
 * list's own name instead; a Session it doesn't list keeps the daemon's.
 */
export type GuardSessionNames = ReadonlyMap<string, string>;

export function useGuardSessionNames(serverId: string | null | undefined, sessionIds: Iterable<string>): GuardSessionNames {
    const idsKey = JSON.stringify([...new Set(sessionIds)].sort());
    const addresses = React.useMemo(() => (JSON.parse(idsKey) as string[]).map(sessionId => ({ sessionId, serverId })), [idsKey, serverId]);
    const titles = useSessionDisplayNameProjections(addresses, readableSessionDisplayTitle);
    return React.useMemo(() => new Map(addresses.flatMap((address, index) => {
        const title = titles[index];
        return title ? [[address.sessionId, title] as const] : [];
    })), [addresses, titles]);
}

function activitySessionIds(entries: readonly MachineGuardActivityRowV1[]): string[] {
    return entries.flatMap(entry => entry.subject?.kind === 'session' ? [entry.subject.sessionId] : []);
}

export function guardViewSessionIds(view: MachineGuardViewV1 | null): string[] {
    return view ? [
        ...view.idle.map(entry => entry.sessionRef),
        ...view.ladder.steps.flatMap(step => step.candidates.flatMap(candidate => candidate.sessionId ?? [])),
        ...activitySessionIds(view.recentActivity),
    ] : [];
}

export function guardActivitySessionIds(list: MachineGuardActivityListV1 | null): string[] {
    return list ? activitySessionIds(list.entries) : [];
}

function nameActivity(entries: MachineGuardActivityRowV1[], names: GuardSessionNames): MachineGuardActivityRowV1[] {
    return entries.map(entry => {
        const subject = entry.subject;
        const title = subject?.kind === 'session' ? names.get(subject.sessionId) : undefined;
        return title && subject?.kind === 'session' ? { ...entry, subject: { ...subject, title } } : entry;
    });
}

export function nameGuardView(view: MachineGuardViewV1, names: GuardSessionNames): MachineGuardViewV1 {
    if (names.size === 0) return view;
    return {
        ...view,
        idle: view.idle.map(entry => ({ ...entry, title: names.get(entry.sessionRef) ?? entry.title })),
        ladder: { ...view.ladder, steps: view.ladder.steps.map(step => ({ ...step, candidates: step.candidates.map(candidate => ({
            ...candidate, label: (candidate.sessionId ? names.get(candidate.sessionId) : undefined) ?? candidate.label })) })) },
        recentActivity: nameActivity(view.recentActivity, names),
    };
}

export function nameGuardActivityList(list: MachineGuardActivityListV1, names: GuardSessionNames): MachineGuardActivityListV1 {
    return names.size === 0 ? list : { ...list, entries: nameActivity(list.entries, names) };
}
