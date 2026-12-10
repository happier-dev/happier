import { afterEach, describe, expect, it, vi } from "vitest";
import { View } from "react-native";
import type { PluginUiActionControlController } from "@happier-dev/plugin-sdk/ui";
import { mountThroughReactNativeWeb } from "../rnwMount.testSupport.js";
import { createHostApiStub, createSurfaceContext } from "../surfaceFixture.testSupport.js";
import { PluginUiProvider } from "./PluginUiProvider.js";
import { PaneHeaderContent } from "./PaneHeaderContent.js";
import { DragSource, DropTarget } from "./EntityDragDrop.js";
import { ActionControl } from "./ActionControl.js";

afterEach(() => {
    vi.restoreAllMocks();
});

const stubController: PluginUiActionControlController = {
    prepare: () => ({ ok: true, input: {} }),
    onSettled: () => undefined,
};

describe("W74 Plugin-UI Hot Paths Cost Contracts", () => {
    it("PaneHeaderContent compares line segments across re-renders with 0 JSON.stringify calls", async () => {
        const context = createSurfaceContext();
        const hostApi = createHostApiStub(context);
        const spy = vi.spyOn(JSON, "stringify");
        const renderTree = () => (
            <PluginUiProvider hostApi={hostApi} context={context}>
                <PaneHeaderContent line={["2 live", { text: "1 needs you", attention: true }]} />
            </PluginUiProvider>
        );
        const mounted = mountThroughReactNativeWeb(renderTree());
        try {
            for (let i = 0; i < 10; i += 1) {
                await mounted.render(renderTree());
            }
            const lineCalls = spy.mock.calls.filter(([arg]) => Array.isArray(arg) && arg[0] === "2 live").length;
            expect(lineCalls).toBe(0);
        } finally {
            mounted.unmount();
        }
    });

    it("DragSource and DropTarget compare reference/input across re-renders with 0 JSON.stringify calls", async () => {
        const context = createSurfaceContext();
        const hostApi = createHostApiStub(context);
        const spy = vi.spyOn(JSON, "stringify");
        const renderTree = () => (
            <PluginUiProvider hostApi={hostApi} context={context}>
                <DropTarget targetId="column-1" input={{ lane: "todo", index: 0 }} disabled>
                    <DragSource sourceId="card" reference={{ cardId: "c-42", rev: 1 }} disabled>
                        <View />
                    </DragSource>
                </DropTarget>
            </PluginUiProvider>
        );
        const mounted = mountThroughReactNativeWeb(renderTree());
        try {
            for (let i = 0; i < 10; i += 1) {
                await mounted.render(renderTree());
            }
            const dndCalls = spy.mock.calls.filter(([arg]) =>
                arg !== null && typeof arg === "object" && ("cardId" in (arg as object) || "lane" in (arg as object))
            ).length;
            expect(dndCalls).toBe(0);
        } finally {
            mounted.unmount();
        }
    });

    it("ActionControl builds actionKey with 0 JSON.stringify calls", async () => {
        const context = createSurfaceContext();
        const hostApi = createHostApiStub(context);
        const spy = vi.spyOn(JSON, "stringify");
        const renderTree = () => (
            <PluginUiProvider hostApi={hostApi} context={context}>
                <ActionControl action={{ pluginId: "happier.demo", localId: "run_check" }} controller={stubController} title="Run" />
            </PluginUiProvider>
        );
        const mounted = mountThroughReactNativeWeb(renderTree());
        try {
            for (let i = 0; i < 10; i += 1) {
                await mounted.render(renderTree());
            }
            const actionCalls = spy.mock.calls.filter(([arg]) =>
                Array.isArray(arg) && arg[0] === "happier.demo" && arg[1] === "run_check"
            ).length;
            expect(actionCalls).toBe(0);
        } finally {
            mounted.unmount();
        }
    });
});
