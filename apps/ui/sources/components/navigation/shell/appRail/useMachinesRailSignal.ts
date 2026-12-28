import * as React from 'react';

import { describeMachinePresenceCounts } from '@/components/machines/MachinePresenceCounts';
import { describeMachinesRailTooltip } from '@/components/machines/summary/machineResourceSentences';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useMachineResourceFleetAttention, type MachineResourceFleetAttention } from '@/sync/domains/machines/resources/useMachineResourceFleetAttention';
import { useMachinesSettingsGroups } from '@/components/settings/machines/machinesSettingsViewModel';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useShownMachineCollectionPresence } from '@/components/settings/machines/collection/useMachineCollection';
import { useMachinesRailSeen } from '@/sync/domains/state/machineAdministrationUiState';

import { resolveAppRailBadgeTone, type AppRailBadgeSignal } from './AppRailBadge';

/** What this device has seen within one exact Account and Home. */
export type MachinesRailSeen = Readonly<{ look: Readonly<Record<string, readonly string[]>>; guardSeenAt: number }>;

export type MachinesRailLevel = 'needs_you' | 'look' | 'guard';

function isUnseenLook(entry: Pick<MachineResourceFleetAttention['look'][number], 'machineKey' | 'reasonKey'>, seen: MachinesRailSeen): boolean {
    return !(seen.look[entry.machineKey] ?? []).includes(entry.reasonKey);
}

/** What the icon names: the fleet's headline, or under a dot the first look reason this device has not seen. */
function selectRailSubject(level: MachinesRailLevel | null, fleet: MachineResourceFleetAttention, seen: MachinesRailSeen): MachineResourceFleetAttention['headline'] {
    if (level !== 'look') return fleet.headline;
    const unseen = fleet.look.filter(entry => isUnseenLook(entry, seen));
    const headline = unseen.find(entry => entry.reason === fleet.headline?.reason) ?? unseen[0];
    return headline ? { machineKey: headline.target, reason: headline.reason } : fleet.headline;
}

/**
 * The rail icon's one badge rule (R4, MPG-15): a count of the machines that need you now (until they
 * recover); else a dot for a "worth a look" reason this device has not seen since it appeared or got
 * worse; else a muted dot when the guard acted since the popover was last opened; else nothing (calm
 * and offline say nothing).
 */
export function resolveMachinesRailSignal(input: Readonly<{ fleet: MachineResourceFleetAttention; seen: MachinesRailSeen }>): Readonly<{
    level: MachinesRailLevel | null;
    signal: AppRailBadgeSignal | null;
}> {
    const { fleet, seen } = input;
    if (fleet.needsYou.length > 0) {
        return { level: 'needs_you', signal: { kind: 'count', value: fleet.needsYou.length, tone: resolveAppRailBadgeTone({ source: 'machines', level: 'needs_you' }) } };
    }
    if (fleet.look.some(entry => isUnseenLook(entry, seen))) {
        return { level: 'look', signal: { kind: 'dot', tone: resolveAppRailBadgeTone({ source: 'machines', level: 'look' }) } };
    }
    if (fleet.lastAutomaticAction && fleet.lastAutomaticAction.action.at > seen.guardSeenAt) {
        return { level: 'guard', signal: { kind: 'dot', tone: resolveAppRailBadgeTone({ source: 'machines', level: 'guard' }) } };
    }
    return { level: null, signal: null };
}

/**
 * What opening the popover records (MPG-16): every current "worth a look" reason per machine (a machine
 * whose reasons are gone is dropped, so a later recurrence badges again) and the moment of opening.
 */
/** A fresh device-local navigation record, readable wherever `MachinesRailSeen` is. */
export function buildMachinesRailSeen(fleet: MachineResourceFleetAttention, nowMs: number): { look: Record<string, string[]>; guardSeenAt: number } {
    const look: Record<string, string[]> = {};
    for (const entry of fleet.look) (look[entry.machineKey] ??= []).push(entry.reasonKey);
    return { look, guardSeenAt: nowMs };
}

/** Forget only reasons a reporting machine has actually recovered from; never acknowledge a new one. */
export function forgetRecoveredMachinesRailReasons(fleet: MachineResourceFleetAttention, seen: ReturnType<typeof buildMachinesRailSeen>): ReturnType<typeof buildMachinesRailSeen> {
    const reporting = new Set(fleet.reportingMachineKeys);
    const current = buildMachinesRailSeen(fleet, seen.guardSeenAt).look;
    let look = seen.look;
    for (const [machineKey, reasons] of Object.entries(seen.look)) {
        if (!reporting.has(machineKey)) continue;
        const retained = reasons.filter(reason => current[machineKey]?.includes(reason));
        if (retained.length === reasons.length) continue;
        if (look === seen.look) look = { ...look };
        if (retained.length > 0) look[machineKey] = retained;
        else delete look[machineKey];
    }
    return look === seen.look ? seen : { look, guardSeenAt: seen.guardSeenAt };
}

/**
 * The closed rail icon's signal, tooltip and accessible name. It reads only string-keyed projections — the
 * fleet attention, the seen record, presence counts, and (only while one is named) one machine's name and
 * published reason — so an unrelated machine update renders nothing (MPG-30).
 */
export function useMachinesRailSignal(): Readonly<{
    signal: AppRailBadgeSignal | null;
    level: MachinesRailLevel | null;
    /** The text after "Machines" in the tooltip and accessible name. */
    detail: string | null;
    fleet: MachineResourceFleetAttention;
    seen: ReturnType<typeof useMachinesRailSeen>;
}> {
    const { visibleMachineGroups } = useMachinesSettingsGroups(false);
    const attention = useMachineResourceFleetAttention(visibleMachineGroups);
    // Urgent counts follow the visible roster. Seen look reasons belong to the currently active Account and Home.
    const fleet = React.useMemo((): MachineResourceFleetAttention => {
        const serverId = attention.accountScope?.serverId;
        return { ...attention, look: attention.look.filter(({ target }) =>
            !!serverId && !!target.serverId && areServerProfileIdentifiersEquivalent(target.serverId, serverId)) };
    }, [attention]);
    const seen = useMachinesRailSeen(fleet.accountScope);
    const counts = useShownMachineCollectionPresence(visibleMachineGroups);
    const { level, signal } = React.useMemo(() => resolveMachinesRailSignal({ fleet, seen }), [fleet, seen]);
    // The one machine the tooltip names: the headline (needs you or the look shown), or the guard's latest.
    const guard = level === 'guard' ? fleet.lastAutomaticAction : null;
    const subject = React.useMemo(() => selectRailSubject(level, fleet, seen), [fleet, level, seen]);
    const namedKey = guard?.machineKey ?? (fleet.needsYou.length === 1 || level === 'look' ? subject?.machineKey : null);
    const name = useServerScopedMachineLabel(namedKey?.serverId, namedKey?.machineId);
    const reason = level !== 'guard' ? subject?.reason : undefined;
    const language = usePreferredLanguage();
    const detail = React.useMemo(() => {
        void language;
        return describeMachinesRailTooltip({
            needsYouCount: fleet.needsYou.length,
            subject: name && reason ? { name, reason } : null,
            guard: guard && name ? { action: guard.action, machineName: name } : null,
            presence: describeMachinePresenceCounts(counts) || null,
        });
    }, [counts, fleet.needsYou.length, guard, language, name, reason]);
    return { signal, level, detail, fleet, seen };
}
