import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderScreen, standardCleanup } from "@/dev/testkit";
import type { ScmStashDetailsAdapter } from "./scmStashAdapter";

const probe = vi.hoisted(() => ({
    toolbarMounts: 0,
    toolbarUnmounts: 0,
    diffListHeaderProps: [] as unknown[],
    seenBeforeListProps: [] as Array<Readonly<{ keyExtractor: unknown; renderItem: unknown; style: unknown }>>,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
                Platform: { OS: "ios", select: (opts: Record<string, unknown>) => opts.ios ?? opts.default },
                useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
            }
    );
});
vi.mock("react-native-unistyles", async () => {
    const { createUnistylesMock } = await import("@/dev/testkit/mocks/unistyles");
    return createUnistylesMock();
});
vi.mock("@expo/vector-icons", async () => {
    const { createExpoVectorIconsMock } = await import("@/dev/testkit/mocks/icons");
    return createExpoVectorIconsMock();
});
vi.mock("@/text", async () => {
    const { createTextModuleMock } = await import("@/dev/testkit/mocks/text");
    return createTextModuleMock({ translate: (key) => key });
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        spies: {
            alert: vi.fn(),
            confirm: vi.fn(async () => true),
            show: vi.fn(),
        },
    }).module;
});
vi.mock("@/components/ui/text/Text", () => ({
    Text: (props: Readonly<{ children?: React.ReactNode }>) => React.createElement("Text", null, props.children),
}));
vi.mock("@/components/ui/icons/Icon", () => ({
    Icon: () => null,
    ICON_SIZE: { xs: 12, sm: 14, md: 16, lg: 20 },
}));
vi.mock("@/components/ui/buttons/ToolbarButton", () => ({
    TOOLBAR_BUTTON_MD_HEIGHT_PX: 32,
    ToolbarButton: (props: Readonly<{ label: string; disabled?: boolean; onPress?: () => void }>) => {
        React.useEffect(() => {
            probe.toolbarMounts += 1;
            return () => {
                probe.toolbarUnmounts += 1;
            };
        }, []);
        return React.createElement("ToolbarButtonMock", props);
    },
}));
vi.mock("@/components/ui/code/diff/DiffFilesListView", () => ({
    DiffFilesListView: (props: Readonly<{ ListHeaderComponent?: unknown }>) => {
        probe.diffListHeaderProps.push(props.ListHeaderComponent);
        return React.createElement("DiffFilesListViewMock", null);
    },
}));
vi.mock("@/components/ui/code/diff/DiffPresentationStyleToggleButton", () => ({
    DiffPresentationStyleToggleButton: () => null,
}));
vi.mock("@/components/ui/code/WrapLinesToggleButton", () => ({
    WrapLinesToggleButton: () => null,
}));
vi.mock("@/components/ui/forms/dropdown/DropdownMenu", () => ({
    DropdownMenu: () => null,
}));
vi.mock("@/components/ui/scroll/useScrollEdgeFades", () => ({
    useScrollEdgeFades: () => ({
        visibility: { top: false, bottom: false },
        onViewportLayout: vi.fn(),
        onContentSizeChange: vi.fn(),
        onScroll: vi.fn(),
    }),
}));
vi.mock("@/components/ui/scroll/ScrollEdgeFades", () => ({ ScrollEdgeFades: () => null }));
vi.mock("@/components/ui/scroll/ScrollEdgeIndicators", () => ({ ScrollEdgeIndicators: () => null }));
vi.mock("@/components/ui/scroll/useViewableItemIndices", () => ({
    useViewableItemIndices: () => ({ onViewableItemsChanged: vi.fn() }),
}));
vi.mock("@/scm/review/useScmReviewViewabilityConfig", () => ({
    useScmReviewViewabilityConfig: () => ({}),
}));
vi.mock("@/components/workspaces/scm/review/useScmDiffExpandedKeys", () => ({
    useScmDiffExpandedKeys: () => ({
        expandedKeys: new Set<string>(),
        toggleCollapsed: vi.fn(),
    }),
}));
vi.mock("@/components/appShell/panes/details/header/DetailsTabHeader", () => ({
    DetailsTabHeader: () => null,
}));
vi.mock("@/components/appShell/panes/details/header/DetailsDiffSummaryRow", () => ({
    DetailsDiffSummaryRow: () => null,
}));
vi.mock("@/components/ui/surfaces/SurfaceStateCard", () => ({ SurfaceStateCard: () => null }));
vi.mock("@/components/ui/surfaces/SurfaceFreshnessLine", () => ({ SurfaceFreshnessLine: () => null }));
vi.mock("@/components/workspaces/scm/history/ScmTimelineGutter", () => ({ ScmTimelineGutter: () => null }));
vi.mock("@/hooks/server/useFeatureEnabled", () => ({ useFeatureEnabled: () => true }));
vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
    useSetting: () => true,
});
});
vi.mock("@/sync/store/hooks", () => ({ useArtifact: () => null }));
vi.mock("@/sync/ops/actions/resolveActionExecutionFailureMessage", () => ({
    resolveActionExecutionErrorMessage: () => "err",
}));
vi.mock("@/components/markdown/MarkdownView", () => ({ MarkdownView: () => null }));
vi.mock("@/components/reviews/plugins/ReviewPluginContent", () => ({ ReviewFindingPluginContent: () => null }));
vi.mock("@/components/ui/code/blocks/CodeBlockViewFrame", () => ({ CodeBlockViewFrame: () => null }));
vi.mock("@/components/ui/code/diff/DiffViewer", () => ({ DiffViewer: () => null }));
vi.mock("@/components/ui/code/diff/reviewComments/DiffReviewCommentsViewer", () => ({ DiffReviewCommentsViewer: () => null }));
vi.mock("@/agents/catalog/catalog", async (importOriginal) => ({
    ...await importOriginal<typeof import("@/agents/catalog/catalog")>(),
    hasAgentIconMark: () => false,
}));
vi.mock("@/agents/registry/AgentIcon", () => ({ AgentIcon: () => null }));
vi.mock("@/components/appShell/workspace/destinationRoute", () => ({
    Link: (props: Readonly<{ children?: React.ReactNode }>) => React.createElement("LinkMock", null, props.children),
}));
vi.mock("@/components/work/workTheme", () => ({ useWorkTheme: () => ({}) }));
vi.mock("@happier-dev/plugin-ui", () => ({
    HappierReviewFindingBody: (props: Readonly<{ seenBefore?: React.ReactNode }>) =>
        React.createElement("HappierReviewFindingBodyMock", null, props.seenBefore),
}));
vi.mock("@/components/ui/lists/virtualized/VirtualizedList", () => ({
    VirtualizedList: (props: Readonly<{ keyExtractor?: unknown; renderItem?: unknown; style?: unknown }>) => {
        probe.seenBeforeListProps.push({
            keyExtractor: props.keyExtractor,
            renderItem: props.renderItem,
            style: props.style,
        });
        return React.createElement("VirtualizedListMock", null);
    },
}));

const { ScmChangesSelectionHeaderRow } = await import(
    "@/components/sessions/sourceControl/commitSelection/ScmChangesSelectionHeaderRow"
);
const { ScmStashDetailsCore } = await import("./ScmStashDetailsCore");
const { ReviewFindingBody } = await import("@/components/reviews/finding/ReviewFindingBody");

describe("W76 Mobile Native Pass 14 — native view remount & VirtualizedList prop churn cost contracts", () => {
    beforeEach(() => {
        probe.toolbarMounts = 0;
        probe.toolbarUnmounts = 0;
        probe.diffListHeaderProps = [];
        probe.seenBeforeListProps = [];
    });

    afterEach(() => {
        standardCleanup();
    });

    it("ScmChangesSelectionHeaderRow keeps ToolbarButton mounted with 0 unmounts across 5 selection count updates", async () => {
        const onSelectAll = vi.fn();
        const onSelectNone = vi.fn();
        const theme = {
            colors: {
                text: { link: "#007aff", secondary: "#666" },
                border: { default: "#ccc" },
                surface: { inset: "#f5f5f5" },
            },
        };

        const screen = await renderScreen(
            <ScmChangesSelectionHeaderRow
                theme={theme}
                selectedCount={1}
                totalCount={20}
                onSelectAll={onSelectAll}
                onSelectNone={onSelectNone}
            />,
        );
        for (let count = 2; count <= 5; count += 1) {
            await screen.update(
                <ScmChangesSelectionHeaderRow
                    theme={theme}
                    selectedCount={count}
                    totalCount={20}
                    onSelectAll={onSelectAll}
                    onSelectNone={onSelectNone}
                />,
            );
        }

        expect(probe.toolbarMounts).toBe(2);
        expect(probe.toolbarUnmounts).toBe(0);
    });

    it("ScmStashDetailsCore passes a stable React element (never an inline arrow component type) to DiffFilesListView ListHeaderComponent", async () => {
        const stashOid = "a".repeat(40);
        const adapter: ScmStashDetailsAdapter = {
            list: vi.fn(async () => ({
                success: true,
                stashes: [{ stashRef: "stash@{0}", stashOid, kind: "branch" as const, branch: "main" }],
            })),
            show: vi.fn(async () => ({
                success: true,
                diff: "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ a/a.ts\n@@ -1 +1 @@\n-old\n+new\n",
                truncated: true,
            })),
            pop: vi.fn(async () => ({ success: true })),
            drop: vi.fn(async () => ({ success: true })),
            apply: vi.fn(async () => ({ success: true })),
        };

        const screen = await renderScreen(
            <ScmStashDetailsCore
                adapter={adapter}
                scopeResetKey="repo"
                applyButtonTestId="apply-0"
                restoreButtonTestId="restore"
                discardButtonTestId="discard"
            />,
        );
        // Clear initial loading render before adapter.show resolves with truncated: true.
        probe.diffListHeaderProps = [];
        for (let i = 1; i <= 4; i += 1) {
            await screen.update(
                <ScmStashDetailsCore
                    adapter={adapter}
                    scopeResetKey="repo"
                    applyButtonTestId={`apply-${i}`}
                    restoreButtonTestId="restore"
                    discardButtonTestId="discard"
                />,
            );
        }

        expect(probe.diffListHeaderProps.length).toBeGreaterThanOrEqual(4);
        for (const headerProp of probe.diffListHeaderProps) {
            expect(typeof headerProp).not.toBe("function");
            expect(React.isValidElement(headerProp)).toBe(true);
        }
        expect(new Set(probe.diffListHeaderProps).size).toBe(1);
    });

    it("ReviewFindingBody keeps seen-before VirtualizedList keyExtractor, renderItem, and style referentially stable across re-renders", async () => {
        const href = vi.fn((match: Readonly<{ reviewId: string; commentId: string }>) => `/r/${match.reviewId}/${match.commentId}`);
        const onRetry = vi.fn();
        const history = {
            status: "ready" as const,
            loading: false,
            error: null,
            data: {
                matches: [
                    { reviewId: "rev-1", commentId: "c-1", createdAt: 1000 },
                    { reviewId: "rev-2", commentId: "c-2", createdAt: 2000 },
                ],
            },
        };
        const finding = {
            kind: "finding" as const,
            id: "f-1",
            severity: "warning" as const,
            title: "Test finding",
            body: "Body copy",
            file: "a.ts",
            line: 10,
        };

        const screen = await renderScreen(
            <ReviewFindingBody
                rowId="row-1"
                finding={finding as never}
                reviewers={[]}
                seenBefore={{ history: history as never, href, onRetry }}
                conversation={null}
            />,
        );
        for (let i = 0; i < 3; i += 1) {
            await screen.update(
                <ReviewFindingBody
                    rowId="row-1"
                    finding={finding as never}
                    reviewers={[]}
                    seenBefore={{ history: history as never, href, onRetry }}
                conversation={null}
                />,
            );
        }

        expect(probe.seenBeforeListProps.length).toBeGreaterThanOrEqual(4);
        expect(new Set(probe.seenBeforeListProps.map((p) => p.keyExtractor)).size).toBe(1);
        expect(new Set(probe.seenBeforeListProps.map((p) => p.renderItem)).size).toBe(1);
        expect(new Set(probe.seenBeforeListProps.map((p) => p.style)).size).toBe(1);
    });
});
