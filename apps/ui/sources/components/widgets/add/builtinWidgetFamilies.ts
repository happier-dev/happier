import { MACHINE_BUILTIN_WIDGET_IDS_V1, PROJECT_BUILTIN_WIDGET_IDS_V1, SESSION_COMPANION_BUILTIN_ITEM_IDS, USAGE_BUILTIN_WIDGET_IDS_V1 } from '@happier-dev/protocol/widgets';

import type { WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { t } from '@/text';

/**
 * Happier's built-in families that read as one group of their own (plan 60 AGW-14, lab `rw` AD; usage
 * lab `d2edit-G`): Machines, Usage, the Project widgets and the Session details widgets (Session summary,
 * Plan, Changes, Local services: each needs a chosen Session). The family matching the presenting
 * surface leads (Project, Machines or Usage); other families keep this order, including on Account Home.
 */
export const BUILTIN_WIDGET_FAMILIES = [
    { id: 'machines', ids: new Set<string>(MACHINE_BUILTIN_WIDGET_IDS_V1), ownerKind: 'corePage', pageId: 'machines', title: () => t('machines.widgets.machine_fleet') },
    { id: 'usage', ids: new Set<string>(USAGE_BUILTIN_WIDGET_IDS_V1), ownerKind: 'corePage', pageId: 'usage', title: () => t('usage.board.page.title') },
    { id: 'projects', ids: new Set<string>(PROJECT_BUILTIN_WIDGET_IDS_V1), ownerKind: 'project', pageId: null, title: () => t('tabs.projects') },
    { id: 'session', ids: new Set<string>(SESSION_COMPANION_BUILTIN_ITEM_IDS), ownerKind: null, pageId: null, title: () => t('widgetAdd.sessionDetails') },
] as const;
export type BuiltinWidgetFamily = (typeof BUILTIN_WIDGET_FAMILIES)[number];

export function builtinWidgetFamilyOf(candidate: WidgetCandidate): BuiltinWidgetFamily | null {
    const definition = candidate.definition;
    return definition?.kind === 'builtin' ? BUILTIN_WIDGET_FAMILIES.find(family => family.ids.has(definition.id)) ?? null : null;
}
