import { afterEach, describe, expect, it, vi } from "vitest";
import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from "../../../plugin-sdk/src/ui/surfaceContext.fixture.js";
import { mountThroughReactNativeWeb } from "../rnwMount.testSupport.js";
import { createHostApiStub, createSurfaceContext } from "../surfaceFixture.testSupport.js";
import { PluginUiProvider } from "./PluginUiProvider.js";
import { Form } from "./Form.js";
import { ChartInteractionProvider } from "../presentation/data/ChartDatum.js";
import { UsageDayInAgents } from "../presentation/usage/charts/UsageDayInAgents.js";
import { CollectionCards } from "./CollectionCards.js";
import { useHappierCollection } from "../presentation/collection/useCollection.js";

const paint = { accent: "#007aff", paper: "#ffffff", dark: false };

afterEach(() => {
    vi.restoreAllMocks();
});

describe("W73 Plugin-UI Hot Paths Cost Contracts", () => {
    it("FormLocal does not call JSON.stringify on re-renders with identical or equal props.value", async () => {
        const context = createSurfaceContext();
        const hostApi = createHostApiStub(context);
        const spy = vi.spyOn(JSON, "stringify");
        const initialValue = { name: "Alpha", count: 3, nested: { enabled: true } };
        const hints = {
            title: "Settings",
            fields: [
                { path: "name", title: "Name", widget: "text" as const },
                { path: "count", title: "Count", widget: "number" as const },
            ],
        };
        const renderTree = (value: Record<string, unknown>) => (
            <PluginUiProvider hostApi={hostApi} context={context}>
                <Form hints={hints} value={value} onChange={() => undefined} onSubmit={() => undefined} />
            </PluginUiProvider>
        );
        const mounted = mountThroughReactNativeWeb(renderTree(initialValue));
        try {
            for (let i = 0; i < 10; i += 1) {
                await mounted.render(renderTree({ name: "Alpha", count: 3, nested: { enabled: true } }));
            }
            const valueCalls = spy.mock.calls.filter(([arg]) => arg && typeof arg === "object" && "name" in arg && (arg as Record<string, unknown>).name === "Alpha").length;
            expect(valueCalls).toBe(0);
        } finally {
            mounted.unmount();
        }
    });

    it("UsageDayInAgents renders 16 lanes in lanes and dial modes with 0 JSON.stringify calls", () => {
        const agents = Array.from({ length: 16 }, (_, i) => ({
            id: `agent-${i}`,
            name: `Agent ${i}`,
            shortName: `A${i}`,
            color: `#${String((i * 19 + 32) % 256).padStart(2, "0")}5588`,
        }));
        const lanes = agents.map((a, i) => ({
            agentId: a.id,
            agentTimeMs: (i + 1) * 60_000,
            spans: [{ fromHour: (i % 12) * 1.5, toHour: (i % 12) * 1.5 + 1, waits: [] as readonly (readonly [number, number])[] }],
        }));
        const model = {
            lanes,
            atOnce: Array.from({ length: 24 }, (_, h) => (h % 4) + 1),
            peak: { count: 4, atHour: 11, byAgent: [{ agentId: "agent-0", count: 2 }] },
            waitCount: 2,
        };
        const labels = {
            atOnce: "At once",
            turns: "Turns",
            agentTime: "Agent time",
            waiting: "Waiting",
            unknownAgent: "Unknown",
            peakOnlyCaption: "Peak only",
            duration: (ms: number) => `${Math.round(ms / 60_000)}m`,
            clock: (h: number) => `${Math.floor(h)}:00`,
            peak: (c: number, h: number) => `${c} at ${Math.floor(h)}:00`,
            peakCount: (c: number) => `${c}`,
            peakLine: (h: number) => `${h}:00`,
            caption: { dial: "Dial", lanes: "Lanes" },
            values: {
                show: "Values",
                hide: "Hide",
                agentColumn: "Agent",
                agentTimeColumn: "Time",
                spansColumn: "Spans",
                formatSpan: (a: number, b: number) => `${a}-${b}`,
            },
        };

        const spy = vi.spyOn(JSON, "stringify");
        for (const style of ["lanes", "dial"] as const) {
            const mounted = mountThroughReactNativeWeb(
                <ChartInteractionProvider renderDatum={(_d, visual) => <>{visual}</>}>
                    <UsageDayInAgents
                        theme={theme}
                        paint={paint}
                        agents={agents}
                        width={680}
                        style={style}
                        label="Day"
                        testID={`day-${style}`}
                        model={model}
                        labels={labels}
                    />
                </ChartInteractionProvider>,
            );
            mounted.unmount();
        }
        const agentIdCalls = spy.mock.calls.filter(([arg]) => typeof arg === "string" && arg.startsWith("agent-")).length;
        expect(agentIdCalls).toBe(0);
    });

    it("CollectionBoard narrow mode resolves tabStopKey with 0 eligibleKeys.includes linear scans", () => {
        const context = createSurfaceContext();
        const hostApi = createHostApiStub(context);
        const items = Array.from({ length: 80 }, (_, i) => ({
            id: `card-${i}`,
            group: i < 40 ? "todo" : "doing",
            title: `Card ${i}`,
        }));
        const eligibleKeys = items.map((item) => item.id);
        const origIncludes = Array.prototype.includes;
        let eligibleIncludesCalls = 0;
        vi.spyOn(Array.prototype, "includes").mockImplementation(function (this: unknown[], search: unknown, fromIndex?: number) {
            if (this === eligibleKeys) eligibleIncludesCalls += 1;
            return origIncludes.call(this, search, fromIndex);
        });

        function Harness() {
            const model = useHappierCollection({
                items,
                keyOf: (item) => item.id,
                openKey: null,
                onOpenChange: () => undefined,
                groups: {
                    axis: [
                        { key: "todo", title: "To do" },
                        { key: "doing", title: "Doing" },
                    ],
                    groupOf: (item) => item.group,
                },
            });
            return (
                <CollectionCards
                    presentation="board"
                    model={model}
                    anatomy={{ title: (item) => item.title, accessibilityLabel: (item) => item.title, glyph: () => null }}
                    accessibilityLabel="Board"
                    width={360}
                    narrow={true}
                    selectedKey={null}
                    eligibleKeys={eligibleKeys}
                    tabStopKey="card-999"
                    onFocusedKeyChange={() => undefined}
                />
            );
        }

        const mounted = mountThroughReactNativeWeb(
            <PluginUiProvider hostApi={hostApi} context={context}>
                <Harness />
            </PluginUiProvider>,
        );
        try {
            expect(eligibleIncludesCalls).toBe(0);
        } finally {
            mounted.unmount();
        }
    });
});
