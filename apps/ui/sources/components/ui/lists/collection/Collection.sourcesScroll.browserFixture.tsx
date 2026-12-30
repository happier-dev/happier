import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { Text, View } from 'react-native';

import { Collection } from '../../../../../../../packages/plugin-ui/src/components/Collection';
import { PluginUiHostPresentationScope } from '../../../../../../../packages/plugin-ui/src/components/PluginUiProvider';
import { projectHappierUiEnvironment } from '../../../../../../../packages/plugin-ui/src/environment/projectEnvironment';
import { buildHappierCapabilityCollectionAnatomy } from '../../../../../../../packages/plugin-ui/src/presentation/capabilities/capabilityCollectionAnatomy';
import { useHappierCollection } from '../../../../../../../packages/plugin-ui/src/presentation/collection/useCollection';
import type { PluginUiPresentationHost } from '../../../../../../../packages/plugin-ui/src/presentationHost/context';
import { createSurfaceContextFixture } from '../../../../../../../packages/plugin-sdk/src/ui/surfaceContext.fixture';

const first = { key: 'registry:new', title: 'New registry' };
const initial = [first];
const loaded = [first, ...Array.from({ length: 10 }, (_, index) => ({ key: `source-${index}`, title: `Source ${index + 1}` }))];
const keyOf = (item: typeof first) => item.key;
const splitHost: PluginUiPresentationHost = {
    renderMarkdown: () => null,
    renderCodeBlock: () => null,
    renderIcon: ({ size }) => <View style={{ width: size, height: size }} />,
    renderPopover: () => null,
};
const landingHost = { ...splitHost, renderPageScroller: (children: React.ReactNode) => children };
const environment = projectHappierUiEnvironment(createSurfaceContextFixture({ colorScheme: 'light' }));
const anatomy = buildHappierCapabilityCollectionAnatomy<typeof first>({
    title: row => row.title,
    description: row => row.key === first.key ? 'Paste a link to start' : 'example.org/catalog',
    mark: () => <View style={{ width: 18, height: 18 }} />,
    facts: row => ({ presentation: 'row', extra: row.key === first.key ? [] : ['Built in'] }),
    accessibilityLabel: row => row.title,
    testID: row => `sources:row:${row.key}`,
}, {
    facts: facts => facts.extra?.length ? <Text style={{ fontSize: 12, lineHeight: 16 }}>{facts.extra.join(' ')}</Text> : null,
    status: () => null,
    summary: text => <Text>{text}</Text>,
});

function Sources({ height, initialSource }: { height: number; initialSource: string }) {
    const [ready, setReady] = React.useState(false);
    const [chosenKey, setChosenKey] = React.useState<string | null>(null);
    const openKey = ready ? chosenKey ?? initialSource : null;
    const model = useHappierCollection({ items: ready ? loaded : initial, keyOf, openKey, onOpenChange: setChosenKey });
    return <>
        <button onClick={() => setReady(true)}>Deliver registry sources</button>
        <View style={{ width: 864, height }}>
            <PluginUiHostPresentationScope environment={environment} presentationHost={ready ? splitHost : landingHost}>
                <Collection model={model} anatomy={anatomy} accessibilityLabel="Sources" presentation="list" detail="auto"
                    renderDetail={key => <Text testID="sources:detail-selection">{key}</Text>}
                    {...(openKey === null ? { scroll: 'page' as const } : {})}
                    minListWidth={320} minDetailWidth={440} preferredListRatio={0.4}
                    listTestID="sources:list" detailTestID="sources:detail-pane" />
            </PluginUiHostPresentationScope>
        </View>
    </>;
}

Object.assign(globalThis, {
    mountSources(options: React.ComponentProps<typeof Sources>) {
        createRoot(document.getElementById('root')!).render(<Sources {...options} />);
    },
});
