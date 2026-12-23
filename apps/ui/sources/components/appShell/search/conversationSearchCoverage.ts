import type { ConversationSearchMachineStatus, ConversationSearchResult } from '@/sync/domains/search/searchConversations';
import { t } from '@/text';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';

type CoverageGap = Exclude<ConversationSearchMachineStatus['status'], 'ok'>;

/** Most blocking first: a machine that cannot answer at all, then one that answered in part. */
const GAP_ORDER: readonly CoverageGap[] = ['offline', 'outdated', 'disabled-by-settings', 'partial'];

function describeGap(gap: CoverageGap, machines: string): string {
    switch (gap) {
        case 'offline': return t('conversationSearch.coverageOffline', { machines });
        case 'outdated': return t('conversationSearch.coverageOutdated', { machines });
        case 'disabled-by-settings': return t('conversationSearch.coverageDisabled', { machines });
        case 'partial': return t('conversationSearch.coveragePartial', { machines });
    }
}

/** Past this many machines their names stop helping (and often repeat), so the line counts them. */
const MACHINE_NAMES_MAX = 3;

/** Machines are counted by id: two machines may share a display name. */
function describeMachines(machineIds: readonly string[], machineName: (machineId: string) => string | null | undefined): string {
    if (machineIds.length === 1) return machineName(machineIds[0]!) || getMachineSentenceName(undefined);
    const names = machineIds.map(machineName);
    return machineIds.length <= MACHINE_NAMES_MAX && names.every(Boolean) && new Set(names).size === names.length
        ? names.join(', ')
        : t('conversationSearch.coverageMachineCount', { count: machineIds.length });
}

/**
 * The one quiet line saying which machines a conversation search did not fully cover, and why. Full
 * coverage says nothing. The palette, its scan results and History read it the same way, so a machine
 * that is offline is "offline" everywhere rather than "partial" in one place. Sources that failed are
 * one summary here; a surface with per-source Retry lists them itself.
 */
export function describeConversationSearchCoverage(input: Readonly<{
    machines: ConversationSearchResult['machines'];
    homeStatus?: ConversationSearchResult['homeStatus'];
    failures?: ConversationSearchResult['failures'];
    machineName: (machineId: string) => string | null | undefined;
    /** Gaps this surface does not report (a machine whose index is off, where the Home answers instead). */
    omit?: readonly CoverageGap[];
}>): string {
    const parts: string[] = [];
    if (input.homeStatus === 'unavailable') parts.push(t('conversationSearch.coverageHomeUnavailable'));
    const omitted = input.omit && input.omit.length > 0 ? new Set<CoverageGap>(input.omit) : null;
    const failures = input.failures;
    const hasFailures = Boolean(failures && failures.length > 0);
    let failedMachineIds: Set<string> | null = null;
    if (hasFailures && failures && !omitted?.has('partial')) {
        failedMachineIds = new Set<string>();
        for (let i = 0; i < failures.length; i += 1) {
            const machineId = failures[i]!.machineId;
            if (machineId !== undefined) failedMachineIds.add(machineId);
        }
    }
    const machineIdsByGap = new Map<CoverageGap, Set<string>>();
    const machines = input.machines;
    for (let i = 0; i < machines.length; i += 1) {
        const machine = machines[i]!;
        const status = machine.status;
        if (status === 'ok') continue;
        if (omitted?.has(status)) continue;
        if (status === 'partial' && failedMachineIds?.has(machine.machineId)) continue;
        let ids = machineIdsByGap.get(status);
        if (ids === undefined) {
            ids = new Set<string>();
            machineIdsByGap.set(status, ids);
        }
        ids.add(machine.machineId);
    }
    for (let i = 0; i < GAP_ORDER.length; i += 1) {
        const gap = GAP_ORDER[i]!;
        const ids = machineIdsByGap.get(gap);
        if (ids && ids.size > 0) {
            parts.push(describeGap(gap, describeMachines([...ids], input.machineName)));
        }
    }
    if (hasFailures) parts.push(t('conversationSearch.coverageSourcesFailed'));
    return parts.join(' · ');
}
