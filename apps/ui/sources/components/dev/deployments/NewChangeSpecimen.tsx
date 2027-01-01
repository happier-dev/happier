import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { NewChangeView } from '@/components/projects/deployments/versions/newChange/NewChangeView';
import { ExampleLine, NoteLine } from '@/components/projects/deployments/versions/newChange/ExampleLine';
import type { PagePictures } from '@/components/projects/deployments/versions/newChange/PageChoice';
import { askedValues, readyChanges } from '@/components/projects/deployments/versions/newChange/ReadyChoices';
import { VersionsChoiceContent, type VersionsReach } from '@/components/projects/deployments/versions/newChange/VersionsChip';
import type { DeploymentPages } from '@/components/projects/deployments/versions/useDeploymentPages';
import { createVisitorFlags } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

export const NEW_CHANGE_STATES = ['test', 'test-app', 'test-domain', 'flag', 'flag-app', 'flag-domain', 'flag-first', 'pages', 'pages-edit', 'pages-pictures', 'pages-uncounted', 'say', 'say-versions', 'say-flag', 'have', 'have-none', 'values', 'values-none'] as const;
export type NewChangeSpecimenState = (typeof NEW_CHANGE_STATES)[number];

const NOOP = () => {};
const PLACES = [{ environmentId: 'env-production', name: 'production' }, { environmentId: 'env-app', name: 'phone app' }];
const PICTURES: PagePictures = { ...Object.fromEntries(['/newsletter', '/', '/shop/soup-bowl'].map((path, index) => [path, { title: ['Sign up for our letters', 'Pots for every day', 'Soup bowl'][index]!, uri: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 236"><rect width="320" height="236" fill="${['#e7d9c3', '#c9d6c4', '#d3cbe0'][index]}"/></svg>`)}` }])), '/presents': null };
/** Frames of a Design, each longer than the picture it stands in. */
const FRAMES = ['#e7d9c3', '#c9d6c4', '#d3cbe0'].map((fill) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="2400" viewBox="0 0 1440 2400"><rect width="1440" height="2400" fill="${fill}"/><rect x="90" y="90" width="600" height="90" fill="#3a2a1e"/><rect x="90" y="260" width="1260" height="700" fill="#fffdf8"/></svg>`)}`);
const PAGES: DeploymentPages = { status: 'ready', address: 'https://shop.example.com', pages: ([['/newsletter', 7400], ['/', 7380], ['/shop/soup-bowl', 4200], ['/presents', 2600], ['/shop/teapot', 1300],
    ['/about', 1120], ['/checkout', 610], ['/help/glazes', 480], ['/help/how-long-does-a-parcel-take-and-what-does-it-cost-abroad', 1]] as const).map(([path, visitorsPerWeek]) => ({ path, title: null, visitorsPerWeek })) };

/** The fixture's one number, asked four ways. */
function manyValues(flags: ReturnType<typeof createVisitorFlags>) {
    const [first] = askedValues(flags, 'env-production');
    return first ? ([['Free delivery', { kind: 'number', number: 50 }], ['Greeting on the first page', { kind: 'text', text: 'Made by the river' }],
        ['Most pieces in one order', { kind: 'number', number: 60 }], ['Thank-you after an order', { kind: 'text', text: 'Order received' }]] as const).map(([title, value], index) => ({
        change: { ...first.change, key: `value-${index}`, title }, version: { ...first.version, choices: first.version.choices.map((choice) => ({ ...choice, value })) },
    })) : [];
}

/** What the composer's versions chip opens. */
function VersionsMenu() {
    const [versions, setVersions] = React.useState(3);
    const [reach, setReach] = React.useState<VersionsReach>('agent');
    return <View style={styles.menu}><VersionsChoiceContent versions={versions} onVersions={setVersions} drawWith={null} onDrawWith={NOOP} reach={reach} onReach={setReach} serverId="home" agent={{ agentId: 'claude', label: 'Claude', machineId: null }} /></View>;
}

/** New test and New flag, question by question, over fixture data (lab agents-at-work-1227, stories 14 and 15). */
export function NewChangeSpecimen({ state }: Readonly<{ state: NewChangeSpecimenState }>) {
    const flags = createVisitorFlags();
    const flag = state.includes('flag') || state.startsWith('values');
    const none = state.endsWith('none');
    return (
        <View testID="visitor-versions-specimen" style={styles.root}>
            <NewChangeView key={state} first={state === 'flag-first'} kind={flag ? 'flag' : 'test'} pages={state === 'pages-uncounted' ? { ...PAGES, status: 'notCounted', pages: [] } : PAGES}
                outOfReach={state.endsWith('app') ? 'app' : state.endsWith('domain') ? 'noDomain' : null} onOpenDomains={NOOP} ready={none ? [] : readyChanges(flags, 'env-production')} values={none ? [] : manyValues(flags)}
                designs={none ? [] : [{ id: 'design-1', title: 'Newsletter with a letter', pictureUris: [], updatedAt: Date.now() - 6 * 86_400_000 }, ...[3, 2].map((count) => ({ id: `design-${count}`, title: count === 3 ? 'Sign-up page, spring' : 'Product page on a table', pictureUris: FRAMES.slice(0, count), updatedAt: Date.now() - 7 * 86_400_000 }))]}
                pictures={state.endsWith('pictures') || state === 'say' ? PICTURES : undefined} places={PLACES} placeId="env-production" onPlace={NOOP}
                initialPath={state === 'say' || state === 'say-versions' ? '/newsletter' : null}
                initialStep={state === 'pages-edit' ? 'pageToChange' : state.startsWith('pages') ? 'pageForVersions' : state.startsWith('say') ? 'say' : state.startsWith('have') ? 'have' : state.startsWith('values') ? 'value' : 'ask'}
                onBack={NOOP} onChangePage={NOOP} onStartReady={NOOP} onOpenValue={NOOP} onBuildDesign={NOOP} onTurnOnInsights={NOOP}
                renderComposer={(say, { example, note }) => (<>
                    {state === 'say-versions' ? <VersionsMenu /> : <View style={styles.composer} aria-label={JSON.stringify(say)} />}
                    {example ? <ExampleLine example={example} hidden={false} onPress={NOOP} /> : null}
                    {note ? <NoteLine>{note}</NoteLine> : null}
                </>)} />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.base },
    menu: { width: 320, borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base, overflow: 'hidden' },
    composer: { height: 126, marginTop: 8, marginBottom: 32, borderRadius: theme.borderRadius.xxl, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill },
}));
