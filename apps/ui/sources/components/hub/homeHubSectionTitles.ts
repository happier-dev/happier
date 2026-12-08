import { resolveWidgetInstanceTitle, type WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { readWidgetGroupTitle } from '@/components/widgets/group/widgetGroupTitle';
import { t } from '@/text';
import type { HomeHubSection } from './layout/homeHubLayout';

const builtinTitles: ReadonlyMap<string, () => string> = new Map([
    ['start', () => t('settingsOverview.homeStartSection')],
    ['attention', () => t('settingsOverview.attentionTitle')],
    ['reviews', () => t('homeSettings.groups.reviews')],
    ['setup', () => t('settingsOverview.setupTitle')],
    ['automations', () => t('homeWidgets.latestRunsTitle')],
]);

/** What a section is called in its menu and in Customize. */
export function homeHubSectionTitle(section: HomeHubSection<WidgetCandidate>): string {
    // Missing widget definitions use the card's fallback title.
    if (section.kind === 'widget') return resolveWidgetInstanceTitle(section.instance, section.widget);
    if (section.kind === 'group') return readWidgetGroupTitle(section.group) ?? section.children.map(homeHubSectionTitle).join(' · ');
    return builtinTitles.get(section.id)?.() ?? section.id;
}

/** What a widget or group is called on Home, for group names and menus. */
export function homeChildTitle(sections: readonly HomeHubSection<WidgetCandidate>[]) {
    return (instanceId: string): string => {
        for (const section of sections) {
            if (section.kind === 'widget' && section.id === instanceId) return homeHubSectionTitle(section);
            if (section.kind === 'group') {
                const child = section.children.find(entry => entry.id === instanceId);
                if (child) return homeHubSectionTitle(child);
            }
        }
        return resolveWidgetInstanceTitle(null, null);
    };
}
