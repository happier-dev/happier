import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { renderHook } from '@/dev/testkit';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { normalizePluginUiProjection, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { formatMCPTitle, formatMCPToolSubtitle } from './mcpToolTitle';
import { useContributedActionCallTitle } from './contributedActionCallTitle';

const pluginId = 'acme.external';
const call = { actionId: `${pluginId}/actions/turn/restore`, input: { ref: 'work/1' } };
const invoked = { actionId: 'action.invoke', input: { action: { pluginId, localId: 'turn/restore' }, input: call.input } };
const tool = 'mcp__happier__action_execute';
const stops: Array<() => void> = [];
afterEach(() => { for (const stop of stops.splice(0)) stop(); });

function projection(): PluginUiProjectionModel {
    const base = normalizePluginUiProjection(PluginProjectionV2Schema.parse({ v: 2, generation: 1,
        installedPackagesById: { [pluginId]: { id: pluginId, displayName: 'External', enabled: true, source: { kind: 'path', locator: '/fixture' } } },
        familiesById: {} }), 'web');
    return { ...base, installedPackagesById: { ...base.installedPackagesById, [pluginId]: { ...base.installedPackagesById[pluginId]!,
        actionPresentationsById: { 'turn/restore': { title: 'Restore an earlier version', dangerLevel: 'safe' } } } } };
}

describe('a tool call that runs a plugin Action', () => {
    it.each([call, invoked])('is named by the Action once its plugin is known ($actionId)', async (input) => {
        const row = await renderHook(() => useContributedActionCallTitle(tool, input));
        expect(row.getCurrent()).toBeNull();
        await act(async () => { stops.push(publishCommittedAppShellPluginUiProjection(() => projection())); });
        expect(row.getCurrent()).toBe('Restore an earlier version');
        expect(formatMCPTitle(tool, undefined, input)).toBe('Restore an earlier version');
        expect(formatMCPToolSubtitle(tool, input)).toBe('');
        await row.unmount();
    });

    it('keeps the ordinary name for an unknown plugin and for other tools', () => {
        stops.push(publishCommittedAppShellPluginUiProjection(() => projection()));
        expect(formatMCPTitle(tool, undefined, { actionId: 'acme.other/actions/go' })).toBe('MCP: Happier Action Execute');
        expect(formatMCPTitle('mcp__acme__do_it', undefined, call)).toBe('MCP: Acme Do It');
    });
});
