import { useState, type ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import {
    CollectionToolbar, ContentInset, HAPPIER_PAGE_METRICS, HappierPressable, HappierTabs, HappierText, Icon, Select, usePluginTheme, usePluginTranslation, type CollectionHeaderSlots,
} from '@happier-dev/plugin-ui';

import type { AppMap } from './appMap.js';
import type { QaProject } from './overview.js';
import type { QaAppView } from './QaOverviewPage.js';

export type QaView = 'tests' | 'app';

/** `HappierTabs` reads each child's props and draws the tab itself. */
function Tab(_props: Readonly<{ value: QaView; title: string }>): null {
    return null;
}

/**
 * Tests · Your app: the one line over the page that says which of the two it shows. In Your app it also carries that
 * view's own search and the Project. Until a Project has a map, the second place says what it would show.
 */
export function QaViewSwitch({ app, map, slots, onViewChange, onProjectChange }: Readonly<{
    app: QaAppView;
    map: AppMap | undefined;
    /** The list's search and page controls, while they are Your app's. */
    slots: CollectionHeaderSlots | undefined;
    onViewChange: (view: QaView) => void;
    onProjectChange: (project: QaProject) => void;
}>): ReactElement {
    const t = usePluginTranslation();
    const theme = usePluginTheme();
    const [tabsWidth, setTabsWidth] = useState(0);
    const { view } = app;
    const none = view === 'tests' && app.onMakeMap !== undefined && map !== undefined && map.groups.length === 0 && map.notReached.length === 0 && map.unreadable === 0;
    const makeLabel = t('plugins.qa.map.make', 'See what your app can do');
    return (
        <ContentInset>
            <View style={{ minHeight: HAPPIER_PAGE_METRICS.controlHeightPx + theme.spacing.small + 1, paddingBottom: theme.spacing.small, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.divider }} testID="qa.view">
                {/* The tabs keep their place in the tree when the tools beside them come and go, so the keyboard stays on them. */}
                <View onLayout={event => setTabsWidth(event.nativeEvent.layout.width)}
                    style={{ position: slots ? 'absolute' : 'relative', top: 0, left: 0, zIndex: 1, flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start' }}>
                    <HappierTabs theme={theme} strip="page" sharedPanel={null} ariaLabel={t('plugins.qa.overview', 'Overview')} testID="qa.view.tabs"
                        value={view} onValueChange={value => onViewChange(value === 'app' ? 'app' : 'tests')}>
                        <Tab value="tests" title={t('plugins.qa.tests', 'Tests')} />
                        {none ? null : <Tab value="app" title={t('plugins.qa.map.app', 'Your app')} />}
                    </HappierTabs>
                    {none ? <HappierPressable onPress={() => app.onMakeMap?.()} accessibilityLabel={makeLabel} testID="qa.map.make" style={{ paddingHorizontal: theme.spacing.small }}>
                        {({ hovered, focused }) => <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <HappierText variant="body" tone={hovered || focused ? 'neutral' : 'secondary'}>{makeLabel}</HappierText>
                            <Icon name="forward" size="small" tone="secondary" />
                        </View>}
                    </HappierPressable> : null}
                </View>
                {slots ? <CollectionToolbar slots={slots} sectionSwitch={<View style={{ flexGrow: 1, flexShrink: 0, flexBasis: tabsWidth }} />}
                    accessory={<Select presentation="chip" label={t('plugins.qa.filter.project', 'Project')} testID="qa.map.project"
                        options={app.projects.map(({ key, label }) => ({ value: key, label, icon: 'folder' as const }))} value={app.project.key}
                        onChange={value => { const next = app.projects.find(({ key }) => key === value); if (next) onProjectChange(next); }} />} /> : null}
            </View>
        </ContentInset>
    );
}
