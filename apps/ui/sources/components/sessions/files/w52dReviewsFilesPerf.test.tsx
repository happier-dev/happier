import * as React from "react";
import { View } from "react-native";
import { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ReviewCommentV1 } from "@happier-dev/protocol/reviews/comments/v1";
import type { ScmFileStatus } from "@/scm/scmStatusFiles";
import type { SessionAttributedFile } from "@/scm/scmAttribution";
import {
    SPECIMEN_ANALYSIS_COMPLETE,
    SPECIMEN_COMPARISON,
    SPECIMEN_WALKTHROUGH,
} from "@/components/dev/changes/walkthroughSpecimenFixture";
import { createThemeFixture, renderScreen, reviewCommentLabelsFixture } from "@/dev/testkit";
import { createCommittedFiberRenderCounter, readTestRendererRoot } from "@/dev/testkit/performance/committedFiberCounts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const scrollRequests = vi.hoisted(() => [] as Array<{ y: number; animated: boolean }>);
const filterAttributedSpy = vi.hoisted(() => vi.fn());
const statsWidthSpy = vi.hoisted(() => vi.fn());

vi.mock("react-native", async () => {
    const { createReactNativeWebMock } = await import("@/dev/testkit/mocks/reactNative");
    const ScrollView = React.forwardRef<{ scrollTo: (req: { y: number; animated: boolean }) => void }, { children?: React.ReactNode }>(
        function ScrollView(props, ref) {
            React.useImperativeHandle(ref, () => ({ scrollTo: (req) => scrollRequests.push(req) }), []);
            return React.createElement("ScrollView", props);
        },
    );
    return createReactNativeWebMock({
        ScrollView,
        Platform: { OS: "web", select: (v: Record<string, unknown>) => v?.web ?? v?.default ?? null },
    });
});
vi.mock("@legendapp/list/react-native", async () => {
    const { createLegendListModuleMock } = await import("@/dev/testkit/mocks/legendList");
    return createLegendListModuleMock({ renderItems: true });
});
vi.mock("@/components/ui/text/Text", async () => {
    const { createUiTextModuleMock } = await import("@/dev/testkit/mocks/uiText");
    return createUiTextModuleMock();
});
vi.mock("@/text", async () => {
    const { createTextModuleMock } = await import("@/dev/testkit/mocks/text");
    return createTextModuleMock({
        translate: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key),
    });
});
vi.mock("@/components/ui/code/diff/DiffViewer", () => ({
    DiffViewer: (props: Record<string, unknown>) => React.createElement("DiffViewer", props),
}));
vi.mock("@/components/markdown/MarkdownView", () => ({
    MarkdownView: (props: Record<string, unknown>) => React.createElement("MarkdownView", props, typeof props.markdown === "string" ? props.markdown : null),
}));
vi.mock("@/scm/scmAttribution", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/scm/scmAttribution")>();
    return {
        ...actual,
        filterPresentableSessionAttributedFiles: (files: SessionAttributedFile[]) => {
            filterAttributedSpy(files);
            return actual.filterPresentableSessionAttributedFiles(files);
        },
    };
});
vi.mock("@/components/workspaces/scm/changes/ScmChangeRow", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/components/workspaces/scm/changes/ScmChangeRow")>();
    return {
        ...actual,
        resolveScmChangeStatsColumnWidth: (files: readonly ScmFileStatus[]) => {
            statsWidthSpy(files);
            return actual.resolveScmChangeStatsColumnWidth(files);
        },
    };
});

// Isolate useSessionScmDiffSummaryBinding external dependencies so we test its Zustand subscription locality cleanly.
const diffSummaryBindingStub = vi.hoisted(() => vi.fn((input: Record<string, unknown>) => input));
vi.mock("./comparison/useScmDiffSummaryBinding", () => ({
    useScmDiffSummaryBinding: (input: Record<string, unknown>) => diffSummaryBindingStub(input),
}));
vi.mock("@/components/sessions/model/useSessionMachineTarget", () => ({
    useSessionMachineTarget: () => ({ machineId: "m1", basePath: "/repo" }),
}));
vi.mock("@/components/sessions/model/useSessionMachineReachability", () => ({
    useSessionMachineReachability: () => ({ machineReachable: true, machineRpcTargetAvailable: true }),
}));
vi.mock("@/hooks/session/useSessionExecutionRunLaunchability", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/hooks/session/useSessionExecutionRunLaunchability")>()),
    useSessionExecutionRunLaunchability: (_sessionId: string, session: { active?: boolean } | null | undefined) => ({
        canLaunchExecutionRuns: session?.active !== false,
        canShowExecutionRunLauncher: true,
        launchUnavailableReason: null,
        executionRunsBackends: {},
        executionRunsSupported: true,
        sessionServerId: "srv-1",
    }),
}));
vi.mock("@/components/sessions/model/useSessionExternalSessionRuntime", () => ({
    useSessionExternalSessionRuntime: () => ({ externalSessionLink: null, status: null }),
}));
vi.mock("@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession", () => ({
    usePreferredServerIdForSession: () => "srv-1",
}));

import { storage } from "@/sync/domains/state/storageStore";
import { buildWalkthroughReading } from "./walkthrough/walkthroughReading";
import { WalkthroughView } from "./walkthrough/WalkthroughView";
import { WalkthroughStopSection } from "./walkthrough/WalkthroughStopSection";
import { WalkthroughEditorialHeader } from "./walkthrough/WalkthroughEditorialHeader";
import { WalkthroughContents } from "./walkthrough/WalkthroughContents";
import { ChangedFilesList } from "./content/ChangedFilesList";
import { ScmChangeRow } from "@/components/workspaces/scm/changes/ScmChangeRow";
import { useSessionScmDiffSummaryBinding } from "./comparison/useSessionScmDiffSummaryBinding";
import { ReviewCommentsList } from "@/components/reviews/ReviewCommentsList";
import { ReviewCommentThreadRow } from "@/components/reviews/ReviewCommentThread";
import { VirtualizedList } from "@/components/ui/lists/virtualized/VirtualizedList";

afterEach(() => {
    vi.clearAllMocks();
});

function makeFile(index: number): ScmFileStatus {
    return {
        fileName: `file${index}.ts`,
        filePath: "src",
        fullPath: `src/file${index}.ts`,
        status: "modified",
        isIncluded: false,
        linesAdded: index + 1,
        linesRemoved: 1,
    };
}

function makeComment(id: string): ReviewCommentV1 {
    return {
        v: 1,
        id,
        accountId: "account-1",
        projectId: "project-1",
        anchor: { kind: "file", filePath: "src/a.ts" },
        snapshot: { kind: "too_large", filePath: "src/a.ts", sizeBytes: 2, capBytes: 1, capturedAt: 1 },
        body: `${id}\n\nSummary.\n\nExpanded detail for ${id}.`,
        bodyVersion: 1,
        edits: [],
        author: { kind: "plugin", pluginId: "review-coderabbit" },
        state: "open",
        flags: {},
        dispositions: {},
        threadId: id,
        transitions: [
            {
                transitionId: `tr-${id}`,
                toState: "open",
                transitionedAt: 1,
                transitionedBy: { kind: "plugin", pluginId: "review-coderabbit" },
                serverRevision: 1,
            },
        ],
        createdAt: 1,
        updatedAt: 1,
        serverRevision: 1,
    };
}

describe("W52-D UI Reviews, Diffs & Workspace Files Cost Contracts", () => {
    it("1. WalkthroughView scroll across stop boundaries triggers 0 WalkthroughStopSection, 0 WalkthroughEditorialHeader, 0 WalkthroughContents, and 0 renderStopFindings re-runs", async () => {
        const baseStops = SPECIMEN_WALKTHROUGH.stops;
        const manyStops = Array.from({ length: 10 }, (_, idx) => {
            const template = baseStops[idx % baseStops.length]!;
            return { ...template, id: `stop-${idx + 1}`, title: `Stop ${idx + 1}` };
        });
        const reading = buildWalkthroughReading({
            comparison: SPECIMEN_COMPARISON,
            walkthrough: { state: "complete", value: { ...SPECIMEN_WALKTHROUGH, stops: manyStops } },
            analysis: SPECIMEN_ANALYSIS_COMPLETE,
            reviewed: null,
        });
        const renderStopFindings = vi.fn((stop: { id: string }) => ({
            refs: React.createElement(View, { testID: `ref-${stop.id}` }),
        }));
        const counter = createCommittedFiberRenderCounter();
        let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
        const screen = await renderScreen(
            <React.Profiler id="wt" onRender={() => { if (readRoot) counter.onCommitRoot(readRoot()); }}>
                <WalkthroughView
                    reading={reading}
                    scopeLabel="This session"
                    layout="wide"
                    onToggleReviewed={vi.fn()}
                    review={{ renderStopFindings }}
                />
            </React.Profiler>,
        );
        readRoot = readTestRendererRoot(screen.tree.root);

        // Measure stop layouts (every 200px).
        const scrollView = screen.findAllByType("ScrollView" as never).find((node) => typeof node.props.onScroll === "function")!;
        const stopHosts = manyStops.map((s) => screen.findHostByTestId(`walkthrough-stop-${s.id}`)!);
        await act(async () => {
            stopHosts.forEach((host, idx) => {
                let parent = host.parent;
                while (parent && typeof parent.props.onLayout !== "function") parent = parent.parent;
                parent?.props.onLayout({ nativeEvent: { layout: { y: idx * 200 } } });
            });
        });

        renderStopFindings.mockClear();
        counter.start();
        await act(async () => {
            scrollView.props.onScroll({ nativeEvent: { contentOffset: { y: 400 }, contentSize: { height: 2400 }, layoutMeasurement: { height: 600 } } });
        });
        await act(async () => {
            scrollView.props.onScroll({ nativeEvent: { contentOffset: { y: 1000 }, contentSize: { height: 2400 }, layoutMeasurement: { height: 600 } } });
        });
        await act(async () => {
            scrollView.props.onScroll({ nativeEvent: { contentOffset: { y: 1600 }, contentSize: { height: 2400 }, layoutMeasurement: { height: 600 } } });
        });

        const snapshot = counter.read();
        const stopSectionRenders = snapshot.rendersFor(WalkthroughStopSection);
        const headerRenders = snapshot.rendersFor(WalkthroughEditorialHeader);
        const contentsRenders = snapshot.rendersFor(WalkthroughContents);
        const findingsCalls = renderStopFindings.mock.calls.length;
        console.info(`[W52-D:walkthroughScroll] stopSectionRenders=${stopSectionRenders} headerRenders=${headerRenders} contentsRenders=${contentsRenders} renderStopFindingsCalls=${findingsCalls}`);

        // Current stop key hint MUST have moved to stop-9 (y=1600 + 96 -> stop-9 at 1600), and left stop-1.
        expect(screen.findByTestId("walkthrough-mark-key-stop-9")).not.toBeNull();
        expect(screen.findByTestId("walkthrough-mark-key-stop-1")).toBeNull();

        expect(stopSectionRenders).toBe(0);
        expect(headerRenders).toBe(0);
        expect(contentsRenders).toBe(0);
        expect(findingsCalls).toBe(0);
        await screen.unmount();
    });

    it("2. useSessionScmDiffSummaryBinding renders 0 times on 10 unrelated session ticks and updates when session.active changes", async () => {
        const sessionId = "w52d-session-1";
        storage.setState((state) => ({
            ...state,
            sessions: {
                ...state.sessions,
                [sessionId]: {
                    id: sessionId,
                    serverId: "srv-1",
                    seq: 1,
                    createdAt: 1,
                    updatedAt: 1,
                    active: true,
                    activeAt: 1,
                    metadata: { path: "/repo", host: "m1" },
                    metadataVersion: 1,
                    metadataLayoutVersion: 0,
                    agentState: null,
                    agentStateVersion: 1,
                    thinking: false,
                    thinkingAt: 0,
                    presence: "online",
                    access: {
                        level: "edit",
                        capabilities: {
                            readTranscript: true,
                            submitAgentInput: true,
                            approveRuntimePermissions: true,
                        },
                    },
                } as never,
            },
        }));

        let renderCount = 0;
        let lastCanSend = false;
        const comparison = { kind: "workingTree" as const };
        function Harness() {
            renderCount += 1;
            const result = useSessionScmDiffSummaryBinding({
                sessionId,
                serverId: "srv-1",
                comparison,
                output: "walkthrough",
            }) as unknown as { canSend: boolean };
            lastCanSend = result.canSend;
            return null;
        }

        const screen = await renderScreen(<Harness />);
        expect(lastCanSend).toBe(true);
        renderCount = 0;

        for (let tick = 1; tick <= 10; tick += 1) {
            await act(async () => {
                storage.setState((state) => ({
                    ...state,
                    sessions: {
                        ...state.sessions,
                        [sessionId]: {
                            ...state.sessions[sessionId]!,
                            seq: 1 + tick,
                            activeAt: 1000 + tick,
                            updatedAt: 1000 + tick,
                            thinking: tick % 2 === 1,
                            thinkingAt: 1000 + tick,
                            draft: `draft-${tick}`,
                        },
                    },
                }));
            });
        }
        console.info(`[W52-D:sessionBinding] unrelatedTickRenders=${renderCount}`);
        expect(renderCount).toBe(0);

        // Real authority change MUST still propagate.
        await act(async () => {
            storage.setState((state) => ({
                ...state,
                sessions: {
                    ...state.sessions,
                    [sessionId]: {
                        ...state.sessions[sessionId]!,
                        access: {
                            level: "view",
                            capabilities: {
                                readTranscript: true,
                                submitAgentInput: false,
                                approveRuntimePermissions: false,
                            },
                        },
                    } as never,
                },
            }));
        });
        expect(renderCount).toBe(1);
        expect(lastCanSend).toBe(false);
        await screen.unmount();
    });

    it("3. ChangedFilesList computes only the active view mode and skips row re-renders on parent re-render with stable props", async () => {
        const theme = createThemeFixture();
        const repoFiles = Array.from({ length: 20 }, (_, idx) => makeFile(idx));
        const sessionFiles: SessionAttributedFile[] = repoFiles.map((file) => ({
            file,
            confidence: "high",
            source: "turn",
            evidence: [],
        }) as unknown as SessionAttributedFile);
        const onFilePress = vi.fn();
        const counter = createCommittedFiberRenderCounter();
        let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;

        function Wrapper({ tick }: { tick: number }) {
            return (
                <View testID={`wrap-${tick}`}>
                    <ChangedFilesList
                        theme={theme}
                        changedFilesViewMode="repository"
                        allRepositoryChangedFiles={repoFiles}
                        sessionAttributedFiles={sessionFiles}
                        repositoryOnlyFiles={repoFiles}
                        onFilePress={onFilePress}
                    />
                </View>
            );
        }

        const screen = await renderScreen(
            <React.Profiler id="cfl" onRender={() => { if (readRoot) counter.onCommitRoot(readRoot()); }}>
                <Wrapper tick={0} />
            </React.Profiler>,
        );
        readRoot = readTestRendererRoot(screen.tree.root);
        const initialAttributedFilterCalls = filterAttributedSpy.mock.calls.length;
        const initialStatsWidthCalls = statsWidthSpy.mock.calls.length;

        filterAttributedSpy.mockClear();
        statsWidthSpy.mockClear();
        counter.start();
        await screen.update(
            <React.Profiler id="cfl" onRender={() => { if (readRoot) counter.onCommitRoot(readRoot()); }}>
                <Wrapper tick={1} />
            </React.Profiler>,
        );
        const rerenderAttributedFilterCalls = filterAttributedSpy.mock.calls.length;
        const rerenderStatsWidthCalls = statsWidthSpy.mock.calls.length;
        const rowRenders = counter.read().rendersFor(ScmChangeRow);
        console.info(`[W52-D:changedFilesList] initFilter=${initialAttributedFilterCalls} initStats=${initialStatsWidthCalls} rerenderFilter=${rerenderAttributedFilterCalls} rerenderStats=${rerenderStatsWidthCalls} rowRenders=${rowRenders}`);

        expect(initialAttributedFilterCalls).toBe(0);
        expect(initialStatsWidthCalls).toBe(1);
        expect(rerenderAttributedFilterCalls).toBe(0);
        expect(rerenderStatsWidthCalls).toBe(0);
        expect(rowRenders).toBe(0);
        await screen.unmount();
    });

    it("4. ReviewCommentsList toggling 1 row expand causes 0 list/VirtualizedList renders and 1 ReviewCommentThreadRow render", async () => {
        const comments = Array.from({ length: 12 }, (_, idx) => makeComment(`c${idx}`));
        const counter = createCommittedFiberRenderCounter();
        let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
        const screen = await renderScreen(
            <React.Profiler id="rcl" onRender={() => { if (readRoot) counter.onCommitRoot(readRoot()); }}>
                <ReviewCommentsList comments={comments} labels={reviewCommentLabelsFixture} />
            </React.Profiler>,
        );
        readRoot = readTestRendererRoot(screen.tree.root);

        counter.start();
        await screen.pressByTestIdAsync("review-comment-c0-fold");
        const snap = counter.read();
        const listRenders = snap.rendersFor(ReviewCommentsList);
        const vlistRenders = snap.rendersFor(VirtualizedList);
        const threadRowRenders = snap.rendersFor(ReviewCommentThreadRow);
        console.info(`[W52-D:reviewCommentsList] listRenders=${listRenders} virtualizedListRenders=${vlistRenders} threadRowRenders=${threadRowRenders}`);

        expect(screen.getTextContent()).toContain("Expanded detail for c0.");
        expect(listRenders).toBe(0);
        expect(vlistRenders).toBe(0);
        expect(threadRowRenders).toBe(1);
        await screen.unmount();
    });
});
