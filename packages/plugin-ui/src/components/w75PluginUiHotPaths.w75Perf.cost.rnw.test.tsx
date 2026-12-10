import { afterEach, describe, expect, it, vi } from "vitest";
import { View } from "react-native";
import { mountThroughReactNativeWeb } from "../rnwMount.testSupport.js";
import { createHostApiStub, createSurfaceContext } from "../surfaceFixture.testSupport.js";
import { PluginUiProvider } from "./PluginUiProvider.js";
import { StoredImage } from "./StoredImage.js";
import { CollectionToolbar } from "./CollectionToolbar.js";
import { useExecutePluginAction } from "../hostApi/executeAction.js";
import { useSessionStates } from "../hostApi/sessionState.public.js";
import { useReviewCommentProposalsForEntry } from "../hostApi/reviewCommentProposals.public.js";
import { useHappierInputPicker } from "../presentation/form/inputPicker.js";

afterEach(() => {
    vi.restoreAllMocks();
});

function ExecuteActionProbe() {
    useExecutePluginAction({ pluginId: "happier.demo", localId: "run_probe" });
    return <View />;
}

function SessionStatesProbe(props: { ids: readonly string[] }) {
    useSessionStates(props.ids, { includeActivity: false });
    return <View />;
}

function ReviewCommentProposalsProbe(props: { linked: readonly string[] }) {
    useReviewCommentProposalsForEntry({
        reviewId: "rev-1",
        linkedSessionIds: props.linked,
        entry: { kind: "pullRequest", url: "https://github.com/happier-dev/happier/pull/123" },
    });
    return <View />;
}

function InputPickerProbe() {
    useHappierInputPicker({
        field: {
            path: "target.machine",
            title: "Machine",
            inputType: { hostType: "machine" },
            allowCustomValue: false,
        },
        value: "m-1",
        options: [{ value: "m-1", label: "Devbox" }],
        onSelect: () => undefined,
    });
    return <View />;
}

describe("W75 Plugin-UI Hot Paths Cost Contracts", () => {
    it("StoredImage builds identity across re-renders with 0 JSON.stringify calls", async () => {
        const context = createSurfaceContext();
        const hostApi = createHostApiStub(context);
        const spy = vi.spyOn(JSON, "stringify");
        const image = {
            mediaId: "img-1",
            mediaKind: "image" as const,
            width: 640,
            height: 480,
            sizeBytes: 12345,
            file: {
                sessionId: "sess-1",
                storage: "session" as const,
                path: "shot.png",
                sha256: "abc123",
                mimeType: "image/png" as const,
            },
        };
        const renderTree = () => (
            <PluginUiProvider hostApi={hostApi} context={context}>
                <StoredImage image={image} accessibilityLabel="Screenshot" />
            </PluginUiProvider>
        );
        const mounted = mountThroughReactNativeWeb(renderTree());
        try {
            for (let i = 0; i < 10; i += 1) {
                await mounted.render(renderTree());
            }
            const imgCalls = spy.mock.calls.filter(([arg]) => Array.isArray(arg) && arg[0] === "img-1").length;
            expect(imgCalls).toBe(0);
        } finally {
            mounted.unmount();
        }
    });

    it("useExecutePluginAction builds action identity across re-renders with 0 JSON.stringify calls", async () => {
        const context = createSurfaceContext();
        const hostApi = createHostApiStub(context);
        const spy = vi.spyOn(JSON, "stringify");
        const renderTree = () => (
            <PluginUiProvider hostApi={hostApi} context={context}>
                <ExecuteActionProbe />
            </PluginUiProvider>
        );
        const mounted = mountThroughReactNativeWeb(renderTree());
        try {
            for (let i = 0; i < 10; i += 1) {
                await mounted.render(renderTree());
            }
            const actionCalls = spy.mock.calls.filter(([arg]) =>
                Array.isArray(arg) && arg[0] === "qualified" && arg[1] === "happier.demo"
            ).length;
            expect(actionCalls).toBe(0);
        } finally {
            mounted.unmount();
        }
    });

    it("useSessionStates stabilizes sessionIds across re-renders with 0 JSON.stringify calls", async () => {
        const context = createSurfaceContext();
        const hostApi = createHostApiStub(context);
        const spy = vi.spyOn(JSON, "stringify");
        const renderTree = () => (
            <PluginUiProvider hostApi={hostApi} context={context}>
                <SessionStatesProbe ids={["sess-b", "sess-a"]} />
            </PluginUiProvider>
        );
        const mounted = mountThroughReactNativeWeb(renderTree());
        try {
            for (let i = 0; i < 10; i += 1) {
                await mounted.render(renderTree());
            }
            const idCalls = spy.mock.calls.filter(([arg]) =>
                Array.isArray(arg) && arg[0] === "sess-a" && arg[1] === "sess-b"
            ).length;
            expect(idCalls).toBe(0);
        } finally {
            mounted.unmount();
        }
    });

    it("useReviewCommentProposalsForEntry stabilizes query inputs across re-renders with 0 JSON.stringify and 0 JSON.parse calls", async () => {
        const context = createSurfaceContext();
        const hostApi = createHostApiStub(context);
        const stringifySpy = vi.spyOn(JSON, "stringify");
        const parseSpy = vi.spyOn(JSON, "parse");
        const renderTree = () => (
            <PluginUiProvider hostApi={hostApi} context={context}>
                <ReviewCommentProposalsProbe linked={["sess-1", "sess-2"]} />
            </PluginUiProvider>
        );
        const mounted = mountThroughReactNativeWeb(renderTree());
        try {
            for (let i = 0; i < 10; i += 1) {
                await mounted.render(renderTree());
            }
            const entryStringify = stringifySpy.mock.calls.filter(([arg]) =>
                arg !== null && typeof arg === "object" && !Array.isArray(arg) && (arg as { kind?: unknown }).kind === "pullRequest"
            ).length;
            const entryParse = parseSpy.mock.calls.filter(([arg]) =>
                typeof arg === "string" && arg.includes("pullRequest")
            ).length;
            expect(entryStringify).toBe(0);
            expect(entryParse).toBe(0);
        } finally {
            mounted.unmount();
        }
    });

    it("CollectionToolbar compares view options and freshness across re-renders with 0 JSON.stringify calls", async () => {
        const context = createSurfaceContext();
        const hostApi = createHostApiStub(context);
        const spy = vi.spyOn(JSON, "stringify");
        const renderTree = () => (
            <PluginUiProvider hostApi={hostApi} context={context}>
                <CollectionToolbar
                    views={{
                        label: "View",
                        value: "list",
                        onChange: () => undefined,
                        options: [
                            { value: "list", label: "List", icon: "list" },
                            { value: "board", label: "Board", icon: "grid" },
                        ],
                    }}
                    freshness={{
                        tone: "warning",
                        label: "Updated just now",
                        indicator: true,
                        attentionCount: 2,
                        action: <View />,
                    }}
                />
            </PluginUiProvider>
        );
        const mounted = mountThroughReactNativeWeb(renderTree());
        try {
            for (let i = 0; i < 10; i += 1) {
                await mounted.render(renderTree());
            }
            const toolbarCalls = spy.mock.calls.filter(([arg]) =>
                Array.isArray(arg) && (arg[0] === "Updated just now" || arg[1] === "list")
            ).length;
            expect(toolbarCalls).toBe(0);
        } finally {
            mounted.unmount();
        }
    });

    it("useHappierInputPicker stabilizes picker context across re-renders with 0 JSON.stringify calls", async () => {
        const context = createSurfaceContext();
        const hostApi = createHostApiStub(context);
        const spy = vi.spyOn(JSON, "stringify");
        const renderTree = () => (
            <PluginUiProvider hostApi={hostApi} context={context}>
                <InputPickerProbe />
            </PluginUiProvider>
        );
        const mounted = mountThroughReactNativeWeb(renderTree());
        try {
            for (let i = 0; i < 10; i += 1) {
                await mounted.render(renderTree());
            }
            const pickerCalls = spy.mock.calls.filter(([arg]) =>
                Array.isArray(arg) && arg[0] === "target.machine"
            ).length;
            expect(pickerCalls).toBe(0);
        } finally {
            mounted.unmount();
        }
    });
});
