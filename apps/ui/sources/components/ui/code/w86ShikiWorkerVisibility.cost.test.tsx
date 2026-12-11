import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushHookEffects, renderScreen } from "@/dev/testkit";
import { PluginSurfaceFocusEligibilityProvider } from "@/components/ui/presentation/PluginSurfaceFocusEligibility";
import { installCodeBlockCommonModuleMocks } from "./blocks/codeBlockTestHelpers";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installCodeBlockCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import("@/dev/testkit/mocks/reactNative");
        return createReactNativeWebMock({
            View: ({ children, ...props }: any) => React.createElement("View", props, children),
            Text: ({ children, ...props }: any) => React.createElement("Text", props, children),
            Pressable: ({ children, ...props }: any) => React.createElement("Pressable", props, children),
            ScrollView: ({ children, ...props }: any) => React.createElement("ScrollView", props, children),
            Platform: {
                OS: "web",
                select: (options: any) => options?.web ?? options?.default ?? options?.ios ?? options?.android,
            },
            AppState: {
                addEventListener: () => ({ remove: () => {} }),
            },
        });
    },
    modal: async () => (await import("@/dev/testkit/mocks/modal")).createModalModuleMock().module,
    text: async () => (await import("@/dev/testkit/mocks/text")).createTextModuleMock({ translate: (key: string) => key }),
    unistyles: async () => (await import("@/dev/testkit/mocks/unistyles")).createUnistylesMock({
        theme: {
            dark: false,
            colors: {
                border: { default: "#ddd" },
                surface: { base: "#fff", inset: "#fff" },
                text: { primary: "#111", secondary: "#666" },
                syntax: {
                    default: "#111",
                    keyword: "#123456",
                    string: "#0a3069",
                    comment: "#666",
                    number: "#0550ae",
                    function: "#8250df",
                },
            },
        },
    }),
});

vi.mock("expo-clipboard", () => ({
    setStringAsync: vi.fn(async () => {}),
}));
vi.mock("@/components/ui/code/highlighting/shiki/generatedShikiGrammarAssets", () => ({ SHIKI_LANGUAGE_ASSETS: {} }));

const { storage } = await import("@/sync/domains/state/storage");
await import("./highlighting/shiki/loadShikiLanguages");
const initialSettings = storage.getState().settings;

type MockWorkerHandle = {
    requests: any[];
    terminated: boolean;
    onmessage: ((event: { data: any }) => void) | null;
    onerror: ((event: { message?: string }) => void) | null;
};

let workers: MockWorkerHandle[] = [];

class VisibilityTestShikiWorker implements MockWorkerHandle {
    requests: any[] = [];
    terminated = false;
    onmessage: ((event: { data: any }) => void) | null = null;
    onerror: ((event: { message?: string }) => void) | null = null;

    constructor(_url: string) {
        workers.push(this);
    }

    postMessage(message: any) {
        if (this.terminated) return;
        this.requests.push(message);
        if (message.type !== "tokenizeLines") return;
        queueMicrotask(() => {
            if (this.terminated) return;
            const tokensByLine = String(message.code).split("\n").map((line) => [{ text: line, color: "#f00" }]);
            this.onmessage?.({ data: { id: message.id, ok: true, type: "tokenizeLines", fg: "#000", tokensByLine } });
        });
    }

    terminate() {
        this.terminated = true;
    }
}

beforeEach(() => {
    workers = [];
    vi.stubGlobal("Worker", VisibilityTestShikiWorker);
    storage.setState({
        settings: {
            ...initialSettings,
            experiments: true,
            featureToggles: {
                ...initialSettings.featureToggles,
                "files.diffSyntaxHighlighting": true,
                "files.syntaxHighlighting.advanced": true,
            },
            filesDiffSyntaxHighlightingMode: "advanced",
            filesDiffTokenizationMaxBytes: 1_000_000,
            filesDiffTokenizationMaxLines: 10_000,
            filesDiffTokenizationMaxLineLength: 10_000,
        },
    });
});

afterEach(() => {
    storage.setState({ settings: initialSettings });
    vi.unstubAllGlobals();
});

async function flushWork() {
    await flushHookEffects({ cycles: 8, turns: 20 });
}

describe("W86 P0 — retainShikiWorker visibility gating on RetainedPanelSurface tabs", () => {
    it("CodeBlockView releases Shiki worker deterministically when hidden without rerendering, and reacquires when visible again", async () => {
        const { CodeBlockView } = await import("./blocks/CodeBlockView.web");
        const blockCommits: string[] = [];
        const onProfileRender = (_id: string, phase: string) => { blockCommits.push(phase); };
        const ProfiledCodeBlock = React.memo(function ProfiledCodeBlock(props: Readonly<{ code: string }>) {
            return (
                <React.Profiler id="code-block" onRender={onProfileRender}>
                    <CodeBlockView code={props.code} language="typescript" showCopyButton={false} />
                </React.Profiler>
            );
        });

        const renderWithPresentation = (presented: boolean, code: string) => (
            <PluginSurfaceFocusEligibilityProvider active={presented} presentationActive={presented}>
                <ProfiledCodeBlock code={code} />
            </PluginSurfaceFocusEligibilityProvider>
        );

        const screen = await renderScreen(renderWithPresentation(true, "const tabVisible = 1;"));
        await flushWork();
        expect(workers).toHaveLength(1);
        expect(workers[0]!.terminated).toBe(false);

        const commitsBeforeHide = blockCommits.length;

        // Switching away from a desktop RetainedPanelSurface tab sets presentationActive=false while staying mounted.
        await screen.update(renderWithPresentation(false, "const tabVisible = 1;"));
        await flushWork();

        // Worker MUST terminate deterministically when hidden (refcount 1 -> 0).
        expect(workers[0]!.terminated).toBe(true);
        // Using useLayoutPresentationSignal + followSignal must NOT trigger an extra CodeBlockView commit on hide.
        expect(blockCommits.length).toBe(commitsBeforeHide);

        // Updating uncached code while hidden MUST NOT respawn the Shiki worker.
        await screen.update(renderWithPresentation(false, "const updatedWhileHidden = 2;"));
        await flushWork();
        expect(workers).toHaveLength(1);

        // Switching back to the tab (presentationActive=true) cleanly reacquires and highlights the new uncached code.
        await screen.update(renderWithPresentation(true, "const updatedWhileHidden = 2;"));
        await flushWork();
        expect(workers).toHaveLength(2);
        expect(workers[1]!.terminated).toBe(false);
        const redSpans = screen.findAllByType("Text").filter((node) => {
            const style = node.props?.style;
            return (Array.isArray(style) ? style.flat() : [style]).some((entry: any) => entry?.color === "#f00");
        });
        expect(redSpans.length).toBeGreaterThan(0);

        await screen.unmount();
        await flushWork();
        expect(workers[1]!.terminated).toBe(true);
    });

    it("CodeLinesView releases Shiki worker deterministically when hidden and reacquires when presented again", async () => {
        const { CodeLinesView } = await import("./view/CodeLinesView.web");
        const makeLines = (text: string) => [{
            id: "f:1",
            sourceIndex: 0,
            hunkIndex: null,
            kind: "file" as const,
            oldLine: null,
            newLine: 1,
            renderPrefixText: "",
            renderCodeText: text,
            renderIsHeaderLine: false,
            selectable: false,
        }];
        const syntaxHighlighting = {
            mode: "advanced" as const,
            language: "typescript",
            maxBytes: 1_000_000,
            maxLines: 10_000,
            maxLineLength: 10_000,
        };

        const renderLines = (presented: boolean, text: string) => (
            <PluginSurfaceFocusEligibilityProvider active={presented} presentationActive={presented}>
                <CodeLinesView
                    lines={makeLines(text)}
                    virtualized={false}
                    syntaxHighlighting={syntaxHighlighting}
                />
            </PluginSurfaceFocusEligibilityProvider>
        );

        const screen = await renderScreen(renderLines(true, "const linesVisible = 1;"));
        await flushWork();
        expect(workers).toHaveLength(1);
        expect(workers[0]!.terminated).toBe(false);

        await screen.update(renderLines(false, "const linesVisible = 1;"));
        await flushWork();
        expect(workers[0]!.terminated).toBe(true);

        // Hidden uncached update spawns 0 workers.
        await screen.update(renderLines(false, "const linesUpdatedHidden = 2;"));
        await flushWork();
        expect(workers).toHaveLength(1);

        // Returning to visible cleanly spawns and highlights.
        await screen.update(renderLines(true, "const linesUpdatedHidden = 2;"));
        await flushWork();
        expect(workers).toHaveLength(2);
        expect(workers[1]!.terminated).toBe(false);

        await screen.unmount();
        await flushWork();
        expect(workers[1]!.terminated).toBe(true);
    });
});
