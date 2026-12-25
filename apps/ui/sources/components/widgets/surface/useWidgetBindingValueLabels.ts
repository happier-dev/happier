import { EMPTY_STORAGE_SCOPE } from '@/sync/domains/state/storageSubscriptions';
import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { VoiceTrackedSessionAddressV1Schema } from '@happier-dev/protocol/sessions/follow/voiceTrackedTargetsCompatibilityV1';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { WorkspaceRefV1Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { MachineTargetV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { readWidgetInputTargetV1, type WidgetInputBindingsV1 } from '@happier-dev/protocol/widgets';

import type { WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { useStorage, useSessionDisplayNameProjections, type SessionDisplayNameSource } from '@/sync/domains/state/storage';
import { workspaceScopeFromAddress } from '@/sync/domains/workspaces/workspaceScope';
import { readProjectWorkspaceRefs } from '@/sync/store/domains/projectAccountRows';
import { resolveWorkspaceDisplayPresentation } from '@/sync/domains/workspaces/workspaceDisplayPresentation';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';

import { describeWidgetBindingPinValue, summarizeWidgetBindingReadings, type WidgetBindingLabelField, type WidgetBindingReading, type WidgetBindingValueLabel, type WidgetBindingValueLabels } from './widgetBindingValueLabel';

const EMPTY_WIDGET_KEYS: readonly string[] = Object.freeze([]);
const EMPTY_WIDGET_MACHINE_SCOPE = Object.freeze({
    machines: EMPTY_WIDGET_KEYS,
    machineListByServerId: EMPTY_WIDGET_KEYS,
    machineListStatusByServerId: EMPTY_WIDGET_KEYS,
});

const WORKSPACE_SCOPE = Object.freeze({ projectAccountRows: true, profileScope: true } as const);
const NO_SESSION_ADDRESSES = Object.freeze([]);
const NO_NAMES: readonly (string | null)[] = Object.freeze([]);

const sessionName = (source: SessionDisplayNameSource | null) => source ? getSessionName(source, source.serverId) : null;

/** Live display words for declared pins; labels never become part of the stored binding. */
export function useWidgetBindingValueLabels(
    bindings: WidgetInputBindingsV1,
    candidate: Pick<WidgetCandidate, 'inputs' | 'sessionInputPath'> | null | undefined,
    groupFields?: readonly WidgetBindingLabelField[],
): WidgetBindingValueLabels {
    const presented = useLayoutPresentationActive();
    const isSessionVisible = useSessionRecordingVisibility();
    const entries = React.useMemo(() => {
        const fields = candidate?.inputs?.fields ?? [];
        const target = readWidgetInputTargetV1(candidate ?? {});
        const paths = fields.map(field => field.path);
        // Installed descriptors may declare their exact Session ABI without field hints.
        if (target.kind === 'session' && !paths.includes(target.path)) paths.unshift(target.path);
        const declarations = groupFields ?? paths.map(slot => ({
            slot, field: fields.find(field => field.path === slot), sessionTarget: target.kind === 'session' && target.path === slot,
        }));
        return declarations.map(({ slot, field, sessionTarget }) => {
            const binding = bindings[slot];
            const value = binding?.kind === 'value' ? binding.value : undefined;
            const session = value !== undefined && (sessionTarget
                || (field?.inputType && 'hostType' in field.inputType && field.inputType.hostType === 'session'))
                ? VoiceTrackedSessionAddressV1Schema.safeParse(value) : null;
            const workspace = value !== undefined && field?.inputType && 'hostType' in field.inputType && field.inputType.hostType === 'workspace'
                ? WorkspaceRefV1Schema.safeParse(value) : null;
            const machine = value !== undefined && field?.inputType && 'hostType' in field.inputType && field.inputType.hostType === 'machine'
                ? MachineTargetV1Schema.safeParse(value) : null;
            return { slot, field, value, sessionTarget, session: session?.success ? session.data : null, workspace: workspace?.success ? workspace.data : null,
                machine: machine?.success ? machine.data : null };
        });
    }, [bindings, candidate, groupFields]);
    const addresses = React.useMemo(() => entries.flatMap(entry => entry.session && isSessionVisible(entry.session) ? [entry.session] : []), [entries, isSessionVisible]);
    // The pinned Sessions are named from encrypted content: they demand it like visible list rows.
    useSessionContentDemand(addresses, { tag: 'widgets.hydrateBoundSessions', hydrate: 'unsettled', active: presented, contentDemand: 'list-display' });
    const sessionNames = useSessionDisplayNameProjections(presented ? addresses : NO_SESSION_ADDRESSES, sessionName);
    // Select the displayed words only: unrelated workspace changes do not invalidate these pins.
    const workspaceNames = useStorage(useShallow(state => !presented ? NO_NAMES : entries.map(entry => entry.workspace ? resolveWorkspaceDisplayPresentation({
        scope: workspaceScopeFromAddress(workspaceAddressFromRefV2(entry.workspace)), workspaceRefs: readProjectWorkspaceRefs(state), fallbackPathLabel: entry.workspace.rootPath,
        legacyLabel: entry.workspace.label,
    }).displayTitle : null)), presented && entries.some(entry => entry.workspace !== null) ? WORKSPACE_SCOPE : EMPTY_STORAGE_SCOPE);
    const machineSubscriptionScope = React.useMemo(() => {
        const machineIds = new Set<string>();
        const homeKeys = new Set<string>();
        const activeServerId = getActiveServerSnapshot().serverId;
        for (const entry of entries) {
            if (!entry.machine) continue;
            if (entry.machine.machineId) machineIds.add(entry.machine.machineId);
            const targetServerId = entry.machine.serverId ?? activeServerId;
            if (targetServerId) {
                for (const key of resolveSessionListHomeSubscriptionKeys(targetServerId)) homeKeys.add(key);
            }
        }
        if (machineIds.size === 0 && homeKeys.size === 0) return EMPTY_WIDGET_MACHINE_SCOPE;
        const resolvedHomeKeys = [...homeKeys];
        return {
            machines: [...machineIds],
            machineListByServerId: resolvedHomeKeys,
            machineListStatusByServerId: resolvedHomeKeys,
        };
    }, [entries]);
    const machineNames = useStorage(useShallow(state => !presented ? NO_NAMES : entries.map(entry => {
        if (!entry.machine) return null;
        const machine = resolveServerScopedMachine(state, entry.machine.serverId, entry.machine.machineId);
        // The Home's list disambiguates near-identical names; the frame says the same name as that list.
        const inventory = state.machineListByServerId?.[entry.machine.serverId ?? getActiveServerSnapshot().serverId ?? ''] ?? undefined;
        return machine ? getMachineDisplayName(machine, inventory) : null;
    })), presented ? machineSubscriptionScope : EMPTY_STORAGE_SCOPE);
    return React.useMemo(() => {
        let sessionIndex = 0;
        const labels: Record<string, WidgetBindingValueLabel> = Object.create(null);
        const bySlot = new Map<string, WidgetBindingReading[]>();
        entries.forEach((entry, index) => {
            const { field, value } = entry;
            let label: WidgetBindingValueLabel;
            if (entry.session) label = isSessionVisible(entry.session) ? sessionNames[sessionIndex++] ?? null : null;
            else if (entry.workspace) label = workspaceNames[index] ?? null;
            else if (entry.machine) label = machineNames[index] ?? null;
            else if (value !== undefined) label = describeWidgetBindingPinValue(field, value, entry.sessionTarget, groupFields !== undefined);
            if (!groupFields || value === undefined) labels[entry.slot] = label;
            else {
                const reading = { value, label };
                const readings = bySlot.get(entry.slot);
                if (readings) readings.push(reading);
                else bySlot.set(entry.slot, [reading]);
            }
        });
        for (const [slot, readings] of bySlot) {
            const summary = summarizeWidgetBindingReadings(readings);
            labels[slot] = summary?.kind === 'single' ? summary.label : null;
        }
        return labels;
    }, [entries, sessionNames, workspaceNames, machineNames, isSessionVisible, groupFields]);
}
