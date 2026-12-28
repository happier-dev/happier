import * as React from 'react';
import type { ToolCallMessage } from '@happier-dev/session-core/messages';
import type { Metadata } from '@happier-dev/session-core/state';

import { resolveToolHeaderTextPresentation } from '@/components/tools/shell/presentation/resolveToolHeaderTextPresentation';
import { resolveToolStatusIndicatorKind } from '@/components/tools/shell/presentation/resolveToolStatusIndicatorKind';
import { resolveToolWorkKind, type ToolWorkKind } from '@/components/tools/shell/presentation/toolWorkKind';
import type { TranscriptDensity } from '@/sync/domains/settings/transcriptDensity';
import { t } from '@/text';

/**
 * The Tool calls group as one line (#996): in Compact its title is a plain digest of what the calls did
 * ("Read 3 files, edited 2, ran a command"), and while it runs, one live line under it names the call in flight
 * instead of adding a row per call. Full keeps "Tool calls · N" and its preview rows.
 */

function digestKind(message: ToolCallMessage): ToolWorkKind {
    return resolveToolWorkKind(resolveToolHeaderTextPresentation({ tool: message.tool, metadata: null }).normalizedToolName);
}

function digestClause(kind: ToolWorkKind, count: number, leads: boolean): string {
    // The first clause names its things ("Read 3 files"); later ones count them ("edited 2"), or name the one.
    if (leads || count === 1) {
        switch (kind) {
            case 'read': return t('session.toolCallsDigest.read', { count });
            case 'edit': return t('session.toolCallsDigest.edit', { count });
            case 'search': return t('session.toolCallsDigest.search', { count });
            case 'run': return t('session.toolCallsDigest.run', { count });
            case 'web': return t('session.toolCallsDigest.web', { count });
            case 'other': return t('session.toolCallsDigest.other', { count });
        }
    }
    switch (kind) {
        case 'read': return t('session.toolCallsDigest.readCount', { count });
        case 'edit': return t('session.toolCallsDigest.editCount', { count });
        case 'search': return t('session.toolCallsDigest.searchCount', { count });
        case 'run': return t('session.toolCallsDigest.runCount', { count });
        case 'web': return t('session.toolCallsDigest.webCount', { count });
        case 'other': return t('session.toolCallsDigest.otherCount', { count });
    }
}

/**
 * "Read 3 files, edited 2, ran a command": the calls by kind, in the order each kind first ran. A call the person
 * refused did none of that: the line ends by counting such calls ("1 not run").
 */
export function resolveToolCallsDigest(toolMessages: readonly ToolCallMessage[]): string | null {
    const counts = new Map<ToolWorkKind, number>();
    let notRun = 0;
    for (const message of toolMessages) {
        if (resolveToolStatusIndicatorKind(message.tool) === 'permission_blocked') {
            notRun += 1;
            continue;
        }
        const kind = digestKind(message);
        counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    // A generic digest repeats the group label and count as soon as the first call settles.
    if (counts.size === 0 || (counts.size === 1 && counts.has('other'))) return null;
    const clauses = [...counts].map(([kind, count], index) => digestClause(kind, count, index === 0));
    if (notRun > 0) clauses.push(t('session.toolCallsDigest.notRunCount', { count: notRun }));
    const digest = clauses
        .join(t('session.toolCallsDigest.separator'));
    return digest.charAt(0).toLocaleUpperCase() + digest.slice(1);
}

export type ToolCallsGroupRunningCall = Readonly<{ id: string; name: string; startedAt: number | null }>;

/**
 * The group's one-line presentation. `title`: the Compact digest of the calls that finished (null keeps
 * "Tool calls"). `count`: the calls the header stands for. `running`: the call in flight, named by its purpose, only while no row already shows it (the
 * group is closed, previews none, and its tools are not hidden: hidden tools are the Session activity line's).
 */
export function resolveToolCallsGroupRunLine(input: Readonly<{
    toolMessages: readonly ToolCallMessage[];
    metadata: Metadata | null;
    density: TranscriptDensity;
    expanded: boolean;
    previewCount: number;
    showToolCalls: boolean | undefined;
}>): Readonly<{ title: string | null; count: number; running: ToolCallsGroupRunningCall | null }> {
    let runningMessage: ToolCallMessage | null = null;
    const settled: ToolCallMessage[] = [];
    for (const message of input.toolMessages) {
        if (message.tool.state === 'running') runningMessage = message;
        else settled.push(message);
    }
    const title = input.density === 'compact' ? resolveToolCallsDigest(settled) : null;
    const showsRunningRow = input.expanded || input.previewCount > 0 || input.showToolCalls === false;
    const running = runningMessage && !showsRunningRow ? {
        id: runningMessage.id,
        name: resolveToolHeaderTextPresentation({ tool: runningMessage.tool, metadata: input.metadata }).title,
        startedAt: runningMessage.tool.startedAt ?? null,
    } : null;
    // The header counts what it summarizes: a call named on the live line is that line's, not the header's.
    return { title, count: input.toolMessages.length - (running ? 1 : 0), running };
}

/** A call shown on the live line stays at least this long, so a run of fast calls reads as steady words. */
export const RUNNING_CALL_MIN_HOLD_MS = 300;

function isSameCall(a: ToolCallsGroupRunningCall | null, b: ToolCallsGroupRunningCall | null): boolean {
    if (a === null || b === null) return a === b;
    return a.id === b.id && a.name === b.name && a.startedAt === b.startedAt;
}

/** The running call to show: a new call, or the line's end, waits until the shown call has had its hold. */
export function useHeldRunningCall(running: ToolCallsGroupRunningCall | null, hold = true): ToolCallsGroupRunningCall | null {
    const [shown, setShown] = React.useState(running);
    const shownAtRef = React.useRef(Date.now());
    const latestRef = React.useRef(running);
    latestRef.current = running;
    const changed = !isSameCall(running, shown);
    React.useEffect(() => {
        if (!changed) return;
        const apply = () => {
            shownAtRef.current = Date.now();
            setShown(latestRef.current);
        };
        const remainingMs = !hold || shown === null ? 0 : RUNNING_CALL_MIN_HOLD_MS - (Date.now() - shownAtRef.current);
        if (remainingMs <= 0) {
            apply();
            return;
        }
        const timer = setTimeout(apply, remainingMs);
        return () => clearTimeout(timer);
    }, [changed, hold, running, shown]);
    return hold ? shown : running;
}
