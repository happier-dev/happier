import { resolve } from 'node:path';
import * as jsxRuntime from 'react/jsx-runtime';

import { describe, expect, it } from 'vitest';

import { OPAQUE_MODULE, UI_PACKAGE_ROOT, evaluateMetroModule, transformLikeMetro } from '@/dev/testkit/performance/metroModuleEvaluation';

import type { MachinePageTabEntry } from './machinePageTabs';

const ROOT = resolve(UI_PACKAGE_ROOT, 'sources/components/machines');

// Count production module requests at Metro's registry boundary. Do not use Vite's eager
// ESM evaluation to measure the shipped inline-requires behavior.
function evaluate(path: string, platform: 'ios' | 'web', requested: Set<string>) {
    return evaluateMetroModule(transformLikeMetro(resolve(ROOT, path), platform), specifier => {
        requested.add(specifier);
        return specifier === 'react/jsx-runtime' ? jsxRuntime : OPAQUE_MODULE;
    });
}

const closedTabModules = [
    'MachineServicesTab', 'MachineScheduledTab', 'MachineProcessesTab', 'MachineStorageTab',
    'GuardTab', 'GuardBarAccessory', 'MachineSecurityTab', 'MachineSetupTab', 'MachineSandboxesTab', 'MachinePluginPageTab',
    // Services, Agents & tools, Security and Settings compose folded tabs (machine-surfaces-1204).
    'MachineTabCompositions', 'MachineToolsTab', 'MachineSettingsTab',
];
const securityPageModules = ['MachineNetworkSection', 'MachineIsolationPage', 'MachineSharingSection', 'MachineWorkSummaryReader'];

describe.each(['ios', 'web'] as const)('Machine page Metro evaluation (%s)', platform => {
    it('requests only the open tab body and accessory, with Overview available synchronously', () => {
        const requested = new Set<string>();
        const modules = () => [...requested].map(specifier => specifier.split('/').at(-1));
        const table = evaluate('page/machinePageTabs.ts', platform, requested) as typeof import('./machinePageTabs');
        function open(raw: Record<string, string>) {
            const { entry } = table.resolveMachinePageTab(raw);
            expect(entry.Body).toBe(OPAQUE_MODULE);
            return entry;
        }
        expect(open({}).BarAccessory).toBeUndefined();
        const plugin = table.machinePagePluginTabEntry({ pluginId: 'example', localId: 'status', label: 'Status' });
        expect(modules()).toContain('MachineOverview');
        expect(modules().filter(name => closedTabModules.some(module => module === name))).toEqual([]);

        const expectOpen = (raw: Record<string, string>, expected: string[], accessory = false) => {
            requested.clear();
            const entry: MachinePageTabEntry = open(raw);
            if (accessory) expect(entry.BarAccessory).toBe(OPAQUE_MODULE);
            expect(modules().filter(name => closedTabModules.some(module => module === name))).toEqual(expected);
        };
        expectOpen({ tab: 'services', page: 'service', service: 'web' }, ['MachineTabCompositions']);
        expectOpen({ tab: 'tools' }, ['MachineToolsTab']);
        expectOpen({ tab: 'settings' }, ['MachineSettingsTab']);
        expectOpen({ tab: 'scheduled' }, ['MachineScheduledTab']);
        expectOpen({ tab: 'processes', filter: 'leftBehind' }, ['MachineProcessesTab'], true);
        expectOpen({ tab: 'storage', page: 'worktrees' }, ['MachineStorageTab'], true);
        expectOpen({ tab: 'guard', page: 'activity' }, ['GuardTab', 'GuardBarAccessory'], true);
        expectOpen({ tab: 'security', page: 'network' }, ['MachineTabCompositions']);
        expectOpen({ tab: 'setup', page: 'tools' }, ['MachineSetupTab']);
        expectOpen({ tab: 'sandboxes' }, ['MachineSandboxesTab']);
        requested.clear();
        expect(plugin.Body).toBe(OPAQUE_MODULE);
        expect(modules()).toContain('MachinePluginPageTab');
    });

    it('requests Security detail leaves only when rendering their own subpage', () => {
        const requested = new Set<string>();
        const { MachineSecurityTab } = evaluate('security/MachineSecurityTab.tsx', platform, requested) as typeof import('../security/MachineSecurityTab');
        const detail = () => [...requested].map(specifier => specifier.split('/').at(-1))
            .filter(name => securityPageModules.some(module => module === name));
        const render = (page?: 'network' | 'sharing' | 'isolation') => MachineSecurityTab({
            serverId: 'home', machineId: 'm1', machineName: 'Studio', online: true,
            params: { id: 'security', ...(page ? { page } : {}) }, setParams: () => {},
        });
        expect(detail()).toEqual([]);
        expect(render()).toBeTruthy();
        expect(detail()).toEqual([]);

        for (const [page, expected] of [
            ['network', ['MachineNetworkSection']],
            ['sharing', ['MachineSharingSection', 'MachineWorkSummaryReader']],
            ['isolation', ['MachineIsolationPage']],
        ] as const) {
            requested.clear();
            const leaf = render(page);
            expect(leaf?.type).toBeTypeOf('function');
            // Execute just the pushed page's body. The renderer test exercises its children.
            const Component = leaf!.type as (props: unknown) => unknown;
            expect(Component(leaf!.props)).toBeTruthy();
            expect(detail()).toEqual(expected);
        }
    });

    it('renders populated What runs here without requesting a full Services screen', () => {
        const requested = new Set<string>();
        const section = evaluate('page/MachineWhatRunsHereSection.tsx', platform, requested) as typeof import('./MachineWhatRunsHereSection');
        const screens = () => [...requested].filter(specifier => /\/(?:AllDeploymentsScreen|MachineServicesTab)$/u.test(specifier));
        expect(screens()).toEqual([]);

        // The opaque registry leaves the section's read populated and runs its real component body.
        // This measures the JSX's component lookup, including the shared rows, before any child evaluates.
        expect(section.MachineWhatRunsHereSection({ serverId: 'home', machineId: 'm1', lifetime: null })).toBeTruthy();
        expect(screens()).toEqual([]);
    });
});
