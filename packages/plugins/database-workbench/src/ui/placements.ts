import type { PluginUiViewV2Input } from '@happier-dev/plugin-sdk/ui';

/** D23 uses the same renderer for each rail and its details destination. */
export function createDatabaseWorkbenchPlacements(renderers: Readonly<{
    databaseRenderer: string; insightsRenderer: string;
}>): PluginUiViewV2Input[] {
    const views: PluginUiViewV2Input[] = [];
    for (const target of [{ kind: 'session' }, { kind: 'project' }] as const) {
        const { kind } = target;
        for (const [name, renderer] of [['database', renderers.databaseRenderer], ['insights', renderers.insightsRenderer]] as const) {
            for (const container of ['rightSidebarTab', 'detailsTab'] as const) {
                // Local ids are lowercase kebab (the manifest's contribution-id pattern).
                const common = { id: `${name}-${kind}-${container === 'rightSidebarTab' ? 'rail' : 'details'}`, renderer,
                    title: name === 'database' ? { key: 'plugins.databaseWorkbench.text.database', fallback: 'Database' } : { key: 'plugins.databaseWorkbench.text.insights', fallback: 'Insights' },
                    // The tab strip, its overflow menu and the Details tab show this mark (lab dbRail/tab).
                    icon: name === 'database' ? 'database' : 'chart' } as const;
                if (container === 'rightSidebarTab') {
                    views.push(kind === 'session'
                        ? { ...common, container, target: { kind }, defaultPlacement: 'overflow' }
                        : { ...common, container, target: { kind }, defaultPlacement: 'overflow' });
                } else {
                    views.push(kind === 'session'
                        ? { ...common, container, target: { kind }, instancePolicy: 'multiple' }
                        : { ...common, container, target: { kind }, instancePolicy: 'multiple' });
                }
            }
        }
    }
    return views;
}
