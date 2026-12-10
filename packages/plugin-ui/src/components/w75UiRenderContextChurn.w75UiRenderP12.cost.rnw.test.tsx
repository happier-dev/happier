import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { View } from "react-native";

import { mountThroughReactNativeWeb } from "../rnwMount.testSupport.js";
import {
    PluginUiPresentationHostProviderInternal,
    type PluginUiPresentationHost,
} from "../presentationHost/context.js";
import { createHostApiStub, createSurfaceContext } from "../surfaceFixture.testSupport.js";
import { PluginUiProvider } from "./PluginUiProvider.js";
import { Collection, type CollectionField } from "./Collection.js";
import { useHappierCollection } from "../presentation/collection/useCollection.js";
import { HappierCollectionTableRowContext } from "../presentation/collection/CollectionList.js";
import { CollectionToolbarSearchContext } from "../presentation/collection/searchDisclosure.js";

afterEach(() => {
    vi.restoreAllMocks();
});

type SampleRow = Readonly<{ id: string; name: string; status: string }>;

const SAMPLE_ROWS: readonly SampleRow[] = [
    { id: "row-1", name: "Alpha", status: "Ready" },
    { id: "row-2", name: "Beta", status: "Active" },
];

const ToolbarSearchContextObserver = React.memo(function ToolbarSearchContextObserver(props: Readonly<{
    observed: Array<unknown>;
}>) {
    const search = React.useContext(CollectionToolbarSearchContext);
    props.observed.push(search);
    return <View testID="toolbar-search-observer" />;
});

const TableRowContextObserver = React.memo(function TableRowContextObserver(props: Readonly<{
    observed: Array<unknown>;
    label: string;
}>) {
    const tableRow = React.useContext(HappierCollectionTableRowContext);
    props.observed.push(tableRow);
    return <View testID={`table-row-observer-${props.label}`} />;
});

const EMPTY_SEARCH = Object.freeze({ label: "Filter rows", value: "", onValueChange: () => undefined, placeholder: "Filter rows", testID: "w75-search" });

const PRESENTATION_HOST: PluginUiPresentationHost = {
    renderMarkdown: () => null,
    renderCodeBlock: () => null,
    renderPopover: () => null,
    renderIcon: () => null,
};

function CollectionContextHarness(props: Readonly<{
    tick: number;
    toolbarObserved: Array<unknown>;
    rowObserved: Array<unknown>;
}>) {
    const model = useHappierCollection({
        items: SAMPLE_ROWS,
        keyOf: (row) => row.id,
        openKey: null,
        onOpenChange: () => undefined,
    });
    const fields = React.useMemo<readonly CollectionField<SampleRow>[]>(() => [
        {
            key: "status",
            title: "Status",
            minWidth: 120,
            priority: 1,
            listColumn: true,
            render: (row) => <TableRowContextObserver label={row.id} observed={props.rowObserved} />,
        },
    ], [props.rowObserved]);
    const header = React.useMemo(
        () => <ToolbarSearchContextObserver observed={props.toolbarObserved} />,
        [props.toolbarObserved],
    );
    const anatomy = React.useMemo(() => ({
        title: (row: SampleRow) => row.name,
        glyph: () => null,
        byline: () => "Service",
        testID: (row: SampleRow) => `row:${row.id}`,
        fields,
        accessibilityLabel: (row: SampleRow) => row.name,
        columnTitles: { title: "Name" },
    }), [fields]);
    return (
        <View data-tick={props.tick} style={{ width: 960, height: 600 }}>
            <Collection
                testID="w75-collection"
                model={model}
                accessibilityLabel="Services"
                presentation="list"
                detail="none"
                minListWidth={240}
                minDetailWidth={320}
                preferredListRatio={0.4}
                scroll="page"
                anatomy={anatomy}
                header={header}
                search={EMPTY_SEARCH}
            />
        </View>
    );
}

describe("W75-P12 Plugin-UI Context Provider Render Churn Cost Contracts", () => {
    it("Collection preserves CollectionToolbarSearchContext identity across 10 unrelated parent re-renders", async () => {
        const context = createSurfaceContext();
        const hostApi = createHostApiStub(context);
        const toolbarObserved: Array<unknown> = [];
        const rowObserved: Array<unknown> = [];

        const renderTree = (tick: number) => (
            <PluginUiProvider hostApi={hostApi} context={context}>
                <PluginUiPresentationHostProviderInternal host={PRESENTATION_HOST}>
                    <CollectionContextHarness tick={tick} toolbarObserved={toolbarObserved} rowObserved={rowObserved} />
                </PluginUiPresentationHostProviderInternal>
            </PluginUiProvider>
        );

        const mounted = mountThroughReactNativeWeb(renderTree(0));
        try {
            const initialToolbarRenders = toolbarObserved.length;
            expect(initialToolbarRenders).toBeGreaterThan(0);

            for (let tick = 1; tick <= 10; tick += 1) {
                await mounted.render(renderTree(tick));
            }

            const spuriousToolbarRenders = toolbarObserved.length - initialToolbarRenders;
            expect(spuriousToolbarRenders).toBe(0);
        } finally {
            mounted.unmount();
        }
    });
});
