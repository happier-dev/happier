import type { PluginUiInlineSurfaceRoleV1 } from '@happier-dev/protocol/plugins/ui';
import { arePluginMachineExecutionRoutingsEqual, getPluginMachineExecutionRouting } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { createContext } from 'react';
import {
    getPluginExecutionOriginCandidateOrigin,
    isPluginMachineExecutionOriginCandidateSelectable,
    type PluginExecutionOriginCandidateV1,
} from '@/sync/domains/machines/administration/pluginExecutionOrigin';

/** More than one selectable origin can still belong to the same computer. */
export function hasPluginSurfaceMachineChoice(candidates: readonly PluginExecutionOriginCandidateV1[]): boolean {
    let firstTarget: ReturnType<typeof getPluginMachineExecutionRouting> | undefined;
    for (const candidate of candidates) {
        if (!isPluginMachineExecutionOriginCandidateSelectable(candidate)) continue;
        const target = getPluginMachineExecutionRouting(getPluginExecutionOriginCandidateOrigin(candidate));
        if (firstTarget && !arePluginMachineExecutionRoutingsEqual(target, firstTarget)) return true;
        firstTarget = target;
    }
    return false;
}

/**
 * The plugin whose surface the pane scope's side column presents (it draws that plugin's Run-on chip), or `null`
 * when the side column is closed, folded or shows a built-in pane. The scope host provides it around its Details
 * column only.
 */
export const PluginSideColumnPluginContext = createContext<string | null>(null);

/**
 * Who draws a surface's Machine chip. An App page draws its own in its route controls; so does a page companion
 * (opened from its page's own navigation item), which runs in that page's Machine scope rather than choosing a
 * second one. An inline placement (an Agent's settings, a Session pane or info section) runs in its host's
 * Machine scope too, so the host owns the chip; a widget is a glance on its own and keeps its chip. A Details tab
 * or pane beside its own plugin's side-column surface leaves the chip to that surface, which draws it once
 * (dbRail/table lab); with the side column closed or folded, Details draws its own. A Details tab beside an App page
 * of ours (a task beside its Discussion) leaves the choice to the plugin's page too. Every other placement draws the chip in its own band.
 */
export function pluginSurfacePageOwnsMachineChip(
    descriptor: Readonly<{
        contributionKind?: string;
        pluginId?: string;
        binding?: Readonly<{ kind?: string; container?: string; targetKind?: string }> | null;
    }> | null | undefined,
    openedFromPage: boolean,
    inlineRole?: PluginUiInlineSurfaceRoleV1,
    sideColumnPluginId: string | null = null,
): boolean {
    if (descriptor?.contributionKind !== 'surfacePlacement') return false;
    if (descriptor.binding?.kind === 'inline') return inlineRole !== undefined && inlineRole !== 'widget';
    if (descriptor.binding?.kind !== 'destination') return false;
    const container = descriptor.binding.container;
    const besideOwnSideColumn = (container === 'detailsTab' || container === 'detailsPane')
        && sideColumnPluginId !== null && sideColumnPluginId === descriptor.pluginId;
    const besideAppPage = container === 'detailsTab' && descriptor.binding.targetKind === 'app';
    return container === 'appPage' || besideAppPage || openedFromPage || besideOwnSideColumn;
}
