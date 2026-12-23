import * as React from 'react';
import { readWidgetHomeFrameHold } from '@/components/widgets/widgetCatalog';
import { View } from 'react-native';

import { LatestRunsBody, latestRunsEmptyBody, latestRunsErrorBody } from '@/components/automations/home/AutomationsLatestRunsSection';
import { projectLatestAutomationRuns } from '@/components/automations/home/latestAutomationRuns';
import { HomeHubSectionList, resolveHomeHubCardPresentation, type HomeHubSectionPlacement } from '@/components/hub/HomeHubSectionList';
import { buildYourHomeModel } from '@/components/hub/yourHome/yourHomeModel';
import { YourHomeWidgetView } from '@/components/hub/yourHome/YourHomeWidgetBody';
import { LocalServicesGlanceView } from '@/components/sessions/companion/glances/LocalServicesGlance';
import { ItemList } from '@/components/ui/lists/ItemList';
import { WidgetFrame, type WidgetFrameBody } from '@/components/widgets/frame/WidgetFrame';
import { createAutomationRunFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { t } from '@/text';

import { resolveHomeHubSpecimenSections } from './homeHubSpecimenLayout';

export type HomeSmallCardsState = 'content' | 'empty' | 'error';
export function isHomeSmallCardsState(value: unknown): value is HomeSmallCardsState {
    return value === 'content' || value === 'empty' || value === 'error';
}

const NEVER_OPENS = () => {};
const MINUTE_MS = 60_000;

/** The lab's day (final-1212/home "months"): every Run today went well, the longest took 12 minutes. */
function labRuns(now: number) {
    const runs = [[8, 12], [35, 5], [70, 9], [95, 3], [150, 7]].map(([ago, minutes], index) => {
        const startedAt = now - ago! * MINUTE_MS - minutes! * MINUTE_MS;
        return createAutomationRunFixture({ id: `lab-${index}`, automationId: 'triage', state: 'succeeded', createdAt: startedAt,
            startedAt, finishedAt: startedAt + minutes! * MINUTE_MS, updatedAt: startedAt });
    });
    return projectLatestAutomationRuns({ automations: [{ id: 'triage', name: 'Morning triage', targetType: 'newSession' }], runs, count: runs.length });
}

const LAB_HOME = buildYourHomeModel([
    { id: 'studio', name: 'Studio Mac', online: true, lastSeenAt: null, isThisComputer: true, sessions: ['work', 'need', 'need'] },
    { id: 'cabin', name: 'Cabin server', online: true, lastSeenAt: null, isThisComputer: false, sessions: ['work'] },
    { id: 'air', name: 'MacBook Air', online: false, lastSeenAt: null, isThisComputer: false, sessions: [] },
]);
const NO_HOME = buildYourHomeModel([]);
const LAB_SERVICES = [['Storefront', ':5173'], ['Billing API', ':8080'], ['Component book', ':6006']].map(([title, detail]) => ({
    id: title!, title: title!, detail: detail!, running: true, openTarget: null, machineId: 'studio', machineName: 'Studio Mac', status: 'running' as const,
}));

/**
 * `/dev/home?smalls=content|empty|error`: Home's three Small cards in one state, through Home's own placement: the row of
 * three (a phone's stack), then two of them in a half-width pair, whose cards are short.
 */
export function HomeSmallCardsSpecimen(props: Readonly<{ state: HomeSmallCardsState }>) {
    const { state } = props;
    const runs = React.useMemo(() => labRuns(Date.now()), []);
    const sections = React.useMemo(() => resolveHomeHubSpecimenSections([], false)
        .filter(section => ['automations', 'your_home', 'local_services_app'].some(id => section.id.endsWith(id))), []);
    const card = (id: string, placement: HomeHubSectionPlacement, group: string) => {
        const testID = `dev-home-smalls.${group}.${id.split(':').at(-1)}`;
        const workflows = id === 'automations';
        const yourHome = id.endsWith('your_home');
        const body: WidgetFrameBody = workflows
            ? state === 'content' ? { kind: 'content', children: <LatestRunsBody rows={runs.slice(0, 4)} countedRows={runs} nextRunAt={Date.now() + 90 * MINUTE_MS} historyComplete onOpen={NEVER_OPENS} /> }
                : state === 'empty' ? latestRunsEmptyBody(NEVER_OPENS) : latestRunsErrorBody(NEVER_OPENS)
            : { kind: 'content', children: yourHome
                ? <YourHomeWidgetView testID={`${testID}.body`} homeName={null} model={state === 'content' ? LAB_HOME : state === 'empty' ? NO_HOME
                    : { ...NO_HOME, machineAvailability: { kind: 'unavailable' } }} />
                : <LocalServicesGlanceView testID={`${testID}.body`} frameStyle="plain" presentation="body" machineName={null} onOpenList={NEVER_OPENS} onRetry={NEVER_OPENS}
                    state={state === 'error' ? { kind: 'error' } : { kind: 'ready', scope: 'app', degraded: [], listedMachineCount: 1,
                        rows: state === 'content' ? LAB_SERVICES : [], runningCount: state === 'content' ? LAB_SERVICES.length : 0 }} /> };
        const holdsFootprint = !workflows && !yourHome && readWidgetHomeFrameHold({ kind: 'builtin', id: 'local_services_app' }).holdsFootprint;
        return (
            <WidgetFrame key={id} testID={testID} frameStyle="card" placement="home" fill body={body}
                mark={workflows ? 'timer' : yourHome ? 'house' : 'hard-drives'}
                title={t(workflows ? 'homeWidgets.latestRunsTitle' : yourHome ? 'homeWidgets.yourHomeTitle' : 'widgetGlances.localServicesTitle')}
                {...(holdsFootprint ? { bodyHeight: 'footprint' as const } : {})}
                widgetPresentation={resolveHomeHubCardPresentation('small', placement)}
                footer={workflows && state === 'content' ? { kind: 'open', label: t('homeWidgets.open', { destination: t('navigation.automations') }), onPress: NEVER_OPENS } : null} />
        );
    };
    return (
        <ItemList testID="dev-home-smalls" pageColumn="dashboard">
            <HomeHubSectionList sections={sections} renderSection={(section, _index, placement) => card(section.id, placement, 'three')} />
            <View>
                <HomeHubSectionList sections={sections.slice(0, 2)} renderSection={(section, _index, placement) => card(section.id, placement, 'pair')} />
            </View>
        </ItemList>
    );
}
