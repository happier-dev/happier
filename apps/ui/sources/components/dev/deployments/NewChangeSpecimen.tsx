import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { NewChangeView } from '@/components/projects/deployments/versions/newChange/NewChangeView';
import { askedValues, readyChanges } from '@/components/projects/deployments/versions/newChange/ReadyChoices';
import type { DeploymentPages } from '@/components/projects/deployments/versions/useDeploymentPages';
import { createVisitorFlags } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

export const NEW_CHANGE_STATES = ['test', 'test-app', 'flag', 'flag-app', 'pages', 'pages-uncounted', 'say', 'say-flag', 'have', 'have-none', 'values', 'values-none'] as const;
export type NewChangeSpecimenState = (typeof NEW_CHANGE_STATES)[number];

const NOOP = () => {};
const PAGES: DeploymentPages = { status: 'ready', address: 'https://shop.example.com', pages: ([['/newsletter', 7400], ['/', 7380], ['/shop/soup-bowl', 4200], ['/presents', 2600], ['/shop/teapot', 1300],
    ['/about', 1120], ['/checkout', 610], ['/help/glazes', 480], ['/help/how-long-does-a-parcel-take-and-what-does-it-cost-abroad', 1]] as const).map(([path, visitorsPerWeek]) => ({ path, title: null, visitorsPerWeek })) };

/** New test and New flag, question by question, over fixture data (lab agents-at-work-1227, stories 14 and 15). */
export function NewChangeSpecimen({ state }: Readonly<{ state: NewChangeSpecimenState }>) {
    const flags = createVisitorFlags();
    const flag = state.includes('flag') || state.startsWith('values');
    const none = state.endsWith('none');
    return (
        <View testID="visitor-versions-specimen" style={styles.root}>
            <NewChangeView key={state} kind={flag ? 'flag' : 'test'} pages={state === 'pages-uncounted' ? { ...PAGES, status: 'notCounted', pages: [] } : PAGES}
                outOfReach={state.endsWith('app') ? 'app' : null} ready={none ? [] : readyChanges(flags, 'env-production')} values={none ? [] : askedValues(flags, 'env-production')}
                designs={none ? [] : [{ id: 'design-1', title: 'Newsletter with a letter', pictureUri: null }]}
                initialStep={state.startsWith('pages') ? 'pageForVersions' : state.startsWith('say') ? 'say' : state.startsWith('have') ? 'have' : state.startsWith('values') ? 'value' : 'ask'}
                onBack={NOOP} onStartReady={NOOP} onOpenValue={NOOP} onBuildDesign={NOOP} onTurnOnInsights={NOOP}
                renderComposer={(say) => <View style={styles.composer} aria-label={JSON.stringify(say)} />} />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.base },
    composer: { height: 126, borderRadius: theme.borderRadius.xxl, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill },
}));
