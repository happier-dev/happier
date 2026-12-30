import { widgetAreaStockLayoutNameV1, type WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
import type { IconName } from '@/components/ui/icons/Icon';
import type { ProjectPageV1 } from '@/components/workspaceCockpit/project/projectCockpitState';
import { t } from '@/text';

const PAGE_GLYPHS: Readonly<Record<ProjectPageV1, IconName>> = {
    overview: 'list-bullets', code: 'code', changes: 'git-branch', scripts: 'play',
    services: 'hard-drives', deployments: 'rocket-launch', context: 'stack', memory: 'book-bookmark', experiments: 'flask', defaults: 'sliders-horizontal',
};

export function projectPageGlyph(page: ProjectPageV1): IconName {
    return PAGE_GLYPHS[page];
}

export function projectPageLabel(page: ProjectPageV1): string {
    switch (page) {
        case 'overview': return t('projects.pages.overview');
        case 'code': return t('projects.pages.code');
        case 'changes': return t('projects.pages.changes');
        case 'scripts': return t('projects.pages.scripts');
        case 'services': return t('projects.pages.services');
        case 'deployments': return t('projects.pages.deployments');
        case 'context': return t('projects.pages.context');
        case 'memory': return t('projects.pages.memory');
        case 'experiments': return t('experiments.crumb');
        case 'defaults': return t('projects.pages.defaults');
    }
}

/** Use the page's localized title for the stock dashboard, including after a widget edit saves it. */
export function projectDashboardDisplayName(dashboard?: Readonly<{ surface: WidgetSurfaceRefV1; name: string | undefined }>): string {
    if (!dashboard || dashboard.name === undefined) return projectPageLabel('overview');
    const { surface, name } = dashboard;
    // The parsed Project surface omits layoutId for the default Overview.
    return surface.owner.kind === 'project' && surface.owner.layoutId === undefined && name === widgetAreaStockLayoutNameV1(surface)
        ? projectPageLabel('overview')
        : name;
}
