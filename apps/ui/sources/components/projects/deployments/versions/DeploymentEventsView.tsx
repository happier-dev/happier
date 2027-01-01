import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { EmptyState } from '@/components/ui/empty/EmptyState';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { eventMeaning, EventRow, type EventUse } from './EventRow';
import type { DeploymentEventView } from './useDeploymentEvents';
import { MANY_VERSIONS, VersionsToolbar } from './VersionsToolbar';

/** What the app tells Insights, how often it comes and what counts on it. */
export const DeploymentEventsView = React.memo(function DeploymentEventsView({ events, nowMs, pictures, incomplete = false, onRetry, onAdd, onOpenUse, onOpenTests, onPointAgain, onMakePartOfCode, onUseInTest, onTellMe }: Readonly<{
    events: readonly DeploymentEventView[];
    nowMs: number;
    /** Pictures of the pages, by address. */
    pictures?: ReadonlyMap<string, Readonly<{ uri: string }> | null>;
    /** What counts on an event, or what is missing on its page, couldn't be read whole. */
    incomplete?: boolean;
    onRetry?: () => void;
    onAdd?: () => void;
    onOpenUse?: (use: EventUse, eventName: string) => void;
    onOpenTests?: () => void;
    /** The part this event was read from is gone from its page. */
    onPointAgain?: (event: DeploymentEventView) => void;
    onMakePartOfCode?: (event: DeploymentEventView) => void;
    onUseInTest?: (eventName: string) => void;
    onTellMe?: (event: DeploymentEventView) => void;
}>) {
    const phone = useDeviceType() === 'phone';
    const [query, setQuery] = React.useState('');
    const wanted = query.trim().toLocaleLowerCase();
    const [waited] = React.useState(() => new Set<string>());
    for (const event of events) if (event.waitsForFirst) waited.add(event.name);
    // What was just added stands on top, and stays there when its first one arrives.
    const found = events.filter((event) => `${eventMeaning(event) ?? ''} ${event.name}`.toLocaleLowerCase().includes(wanted))
        .sort((a, b) => Number(waited.has(b.name)) - Number(waited.has(a.name)));
    const add = onAdd ? { title: t('visitorVersions.addEvent'), icon: 'plus' as const, testID: 'visitor-events.add', onPress: onAdd } : undefined;
    return (
        <ItemList testID="visitor-events" pageColumn="wide">
            <PageHeader title={t('visitorVersions.events')} description={t('visitorVersions.eventsPurpose')} {...(phone ? {} : { alwaysShowTitle: true, actionsPlacement: 'page' as const })} primaryAction={events.length > 0 ? add : undefined} />
            <ItemGroup surface="none" header="none"><BareSectionContent>
                {events.length === 0 ? <EmptyState testID="visitor-events.empty" layout="centered" iconName="cursor" title={t('visitorVersions.eventsEmptyTitle')} subtitle={t(onAdd ? 'visitorVersions.eventsEmptyBody' : 'visitorVersions.eventsEmptyCode')}
                    {...(onAdd ? { primaryAction: { label: t('visitorVersions.addEvent'), onPress: onAdd } } : {})} /> : (
                    <View style={styles.list}>
                        {incomplete ? <SurfaceFreshnessLine testID="visitor-events.incomplete" reason={t('visitorVersions.eventsSomeMissing')} {...(onRetry ? { action: { label: t('common.retry'), onPress: onRetry, testID: 'visitor-events.retry' } } : {})} /> : null}
                        {events.length >= MANY_VERSIONS ? <VersionsToolbar testID="visitor-events" query={query} onQueryChange={setQuery} placeholder={t('visitorVersions.searchEvents')} anyLabel={t('visitorVersions.all')} filters={[]} /> : null}
                        {found.length === 0 ? <EmptyState testID="visitor-events.none" layout="centered" title={t('visitorVersions.noEventFound')} primaryAction={{ label: t('visitorVersions.showAll'), onPress: () => setQuery('') }} /> : null}
                        {found.map((event, index) => <EventRow key={event.name} event={event} nowMs={nowMs} first={index === 0} phone={phone} picture={event.place ? pictures?.get(event.place.address)?.uri : undefined}
                            arrivedNow={!event.waitsForFirst && waited.has(event.name)} onOpenUse={onOpenUse} onOpenTests={onOpenTests} onPointAgain={onPointAgain} onMakePartOfCode={onMakePartOfCode} onUseInTest={onUseInTest} onTellMe={onTellMe} />)}
                    </View>
                )}
            </BareSectionContent></ItemGroup>
        </ItemList>
    );
});

const styles = StyleSheet.create((theme) => ({
    list: { paddingTop: theme.space.s12, paddingBottom: theme.space.s40 },
}));
