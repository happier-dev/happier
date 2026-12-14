import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderScreen } from "@/dev/testkit";

vi.mock("socket.io-client", async (importOriginal) =>
    (await import("@/dev/testkit/harness/serverAccountConnectionHarness")).createSocketIoClientBoundary(importOriginal));

const widgetHookSpies = vi.hoisted(() => ({
    sessionPluginRuntime: 0,
    inputFieldOptions: 0,
    hydrateSession: 0,
    useSession: 0,
    workspaceRefs: 0,
    connectedCatalog: 0,
    useProfile: 0,
    recordingVisibility: 0,
}));

vi.mock("@/components/sessions/plugins/useSessionPluginRuntime", () => ({
    useSessionPluginRuntime: () => {
        widgetHookSpies.sessionPluginRuntime += 1;
        return { pluginUiProjection: null, pluginBrowserProjection: null, phase: "unavailable", interactionEnabled: false, machineId: null, serverId: null, platform: "web", accountLifetime: null };
    },
}));

vi.mock("@/components/sessions/actions/useInputFieldOptions", () => ({
    useInputFieldOptions: () => {
        widgetHookSpies.inputFieldOptions += 1;
        return { state: () => undefined, retry: () => {}, refresh: () => {} };
    },
}));

vi.mock("@/hooks/session/useHydrateSessionForRoute", () => ({
    useHydrateSession: () => {
        widgetHookSpies.hydrateSession += 1;
        return { kind: "idle" };
    },
}));

vi.mock("@/sync/domains/workspaces/projectAccountRows", () => ({
    useProjectAccountWorkspaceRefs: () => {
        widgetHookSpies.workspaceRefs += 1;
        return [];
    },
}));

vi.mock("@/sync/store/settings/useConnectedAccountCatalog", () => ({
    useConnectedAccountCatalog: () => {
        widgetHookSpies.connectedCatalog += 1;
        return { status: "idle", stale: false, value: null };
    },
}));

vi.mock("@/hooks/session/useSessionListRecordingPrivacy", () => ({
    useSessionRecordingVisibility: () => {
        widgetHookSpies.recordingVisibility += 1;
        return () => true;
    },
}));

vi.mock("@/components/sessions/companion/glances/BuiltinWidgetBody", () => ({
    BuiltinWidgetBody: (props: any) => React.createElement("mock-builtin-widget-body", { testID: `${props.testID}.body`, widgetId: props.id }),
}));

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const { createPartialStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    return createPartialStorageModuleMock(importOriginal, {
    useActiveServerAccountScope: () => ({ serverId: "srv-w61", accountId: "acct-w61" }),
    useSession: () => {
            widgetHookSpies.useSession += 1;
            return null;
        },
    useProfile: () => {
            widgetHookSpies.useProfile += 1;
            return { id: "acct-w61", connectedAccountsV4: [], connectedAccountGroupsV4: [] } as any;
        },
});
});

import { WidgetSurface } from "@/components/widgets/surface/WidgetSurface";
import { readWidgetDescriptor } from "@/components/widgets/widgetCatalog";
import { normalizeUsageQuery } from "@happier-dev/protocol/inputs/usageQuery";
import { readInputPath } from "@happier-dev/protocol/inputs";
import { StrictJsonValueSchema } from "@happier-dev/protocol/json/strictJsonValue";
import { readUsageWidgetPageContext, readUsageWidgetPageScope } from "@/components/settings/usage/usageWidgetPageContext";

const UI_ROOT = path.resolve(__dirname, "../..");
const UI_SRC = path.resolve(UI_ROOT, "sources");
const EXTS = [
    ".web.tsx", ".web.ts", ".tsx", ".ts", ".web.jsx", ".web.js", ".jsx", ".js",
    "/index.web.tsx", "/index.web.ts", "/index.tsx", "/index.ts", "/index.js",
];

function resolveImport(fromFile: string, spec: string): string | null {
    if (!spec.startsWith("@/") && !spec.startsWith(".")) return `PKG:${spec}`;
    const base = spec.startsWith("@/")
        ? path.join(UI_SRC, spec.slice(2))
        : path.resolve(path.dirname(fromFile), spec);
    for (const candidate of [base, ...EXTS.map((ext) => `${base}${ext}`)]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return path.relative(UI_ROOT, candidate).replace(/\\/g, "/");
        }
    }
    return null;
}

function readStaticImports(relFile: string): string[] {
    const abs = path.join(UI_ROOT, relFile);
    let src = fs.readFileSync(abs, "utf8");
    src = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const out = new Set<string>();
    const re = /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\bfrom\s+)?["']([^"']+)["']/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(src)) !== null) {
        const stmt = match[0];
        const brace = stmt.match(/\{([\s\S]*?)\}/);
        if (brace && !/import\s+[A-Za-z_$*]/.test(stmt) && !/export\s+\*/.test(stmt)) {
            const items = brace[1]!.split(",").map((item) => item.trim()).filter(Boolean);
            if (items.length > 0 && items.every((item) => item.startsWith("type "))) continue;
        }
        const resolved = resolveImport(abs, match[1]!);
        if (resolved) out.add(resolved);
    }
    return [...out];
}

describe("W61-WEB-FLAMES P0-W60-3 preload edges & P2-W60-5 host/widget cost contracts", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        widgetHookSpies.sessionPluginRuntime = 0;
        widgetHookSpies.inputFieldOptions = 0;
        widgetHookSpies.hydrateSession = 0;
        widgetHookSpies.useSession = 0;
        widgetHookSpies.workspaceRefs = 0;
        widgetHookSpies.connectedCatalog = 0;
        widgetHookSpies.useProfile = 0;
        widgetHookSpies.recordingVisibility = 0;
    });

    it("T5: detaches secondary static preload edges from VoiceSessionRuntime, ClientActionReverseRuntime, TeamSetupPlanProvider, and theme CSS consumers", () => {
        const voiceImports = new Set(readStaticImports("sources/voice/session/VoiceSessionRuntime.tsx"));
        expect(voiceImports.has("sources/components/appShell/currentUiContext/currentUiContextVoiceToolPort.ts")).toBe(false);

        const reverseRpcImports = new Set(readStaticImports("sources/components/appShell/runtime/ClientActionReverseRuntime.tsx"));
        expect(reverseRpcImports.has("sources/components/appShell/currentUiContext/currentUiContextVoiceToolPort.ts")).toBe(false);

        const teamSetupImports = new Set(readStaticImports("sources/components/teams/setup/TeamSetupPlanProvider.tsx"));
        expect(teamSetupImports.has("sources/components/teams/setup/useTeamSetupPlan.ts")).toBe(false);
        expect(teamSetupImports.has("sources/components/teams/setup/useTeamSetupBatchProgress.ts")).toBe(false);

        const themeDepsImports = new Set(readStaticImports("sources/sync/ops/actions/themeActionDeps.ts"));
        expect(themeDepsImports.has("sources/theme/css/prepareThemeCss.ts")).toBe(false);

        const usePreparedCssImports = new Set(readStaticImports("sources/theme/css/usePreparedThemeCss.ts"));
        expect(usePreparedCssImports.has("sources/theme/css/prepareThemeCss.ts")).toBe(false);

        const themeActionResultImports = new Set(readStaticImports("sources/components/tools/renderers/system/useThemeActionResultModel.ts"));
        expect(themeActionResultImports.has("sources/theme/css/prepareThemeCss.ts")).toBe(false);
    });

    it("T6: memoizes desktopHostKind/desktopHostPlatform and readBrowserIrohHostCapabilities per immutable browser realm", async () => {
        const { Platform } = await import("react-native");
        const origPlatformOs = Platform.OS;
        (Platform as any).OS = "web";
        const desktopHost = await import("@/utils/platform/desktopHost");
        const hostEligibility = await import("@/sync/runtime/browserIroh/hostEligibility");

        expect(typeof (desktopHost as any).withImmutableDesktopHostCacheForTests).toBe("function");
        expect(typeof (hostEligibility as any).withImmutableBrowserIrohCapabilitiesCacheForTests).toBe("function");

        let uaReads = 0;
        let tauriInternalsReads = 0;
        let sharedWorkerReads = 0;
        const origNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
        const origInternals = Object.getOwnPropertyDescriptor(globalThis, "__TAURI_INTERNALS__");
        const origSharedWorker = Object.getOwnPropertyDescriptor(globalThis, "SharedWorker");

        try {
            Object.defineProperty(globalThis, "navigator", {
                configurable: true,
                value: {
                    get userAgent() {
                        uaReads += 1;
                        return "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/150.0.0.0 Safari/537.36";
                    },
                },
            });
            Object.defineProperty(globalThis, "__TAURI_INTERNALS__", {
                configurable: true,
                get() {
                    tauriInternalsReads += 1;
                    return undefined;
                },
            });
            Object.defineProperty(globalThis, "SharedWorker", {
                configurable: true,
                get() {
                    sharedWorkerReads += 1;
                    return function SharedWorkerStub() {};
                },
            });

            (desktopHost as any).withImmutableDesktopHostCacheForTests(() => {
                (hostEligibility as any).withImmutableBrowserIrohCapabilitiesCacheForTests(() => {
                    for (let i = 0; i < 200; i += 1) {
                        expect(desktopHost.desktopHostKind()).toBe(null);
                        expect(desktopHost.desktopHostPlatform()).toBe("macos");
                        expect(hostEligibility.readBrowserIrohHostCapabilities().hasSharedWorker).toBe(true);
                        expect(hostEligibility.resolveBrowserIrohHostDecision().eligible).toBe(true);
                    }
                });
            });

            expect(uaReads).toBe(1);
            expect(tauriInternalsReads).toBe(1);
            expect(sharedWorkerReads).toBe(1);
        } finally {
            if (origNavigator) Object.defineProperty(globalThis, "navigator", origNavigator);
            else delete (globalThis as any).navigator;
            if (origInternals) Object.defineProperty(globalThis, "__TAURI_INTERNALS__", origInternals);
            else delete (globalThis as any).__TAURI_INTERNALS__;
            if (origSharedWorker) Object.defineProperty(globalThis, "SharedWorker", origSharedWorker);
            else delete (globalThis as any).SharedWorker;
            (Platform as any).OS = origPlatformOs;
        }
    });

    it("T7: mounts real J5e Usage builtin WidgetSurface (usage_period_summary) with 0 unused session/workspace/options/profile hooks", async () => {
        const definition = { kind: "builtin" as const, id: "usage_period_summary" as const };
        const descriptor = readWidgetDescriptor(null, definition)!;
        expect(descriptor).not.toBeNull();
        const query = normalizeUsageQuery({ period: { relative: "30days" }, metric: "tokens" });
        const bindings: Record<string, any> = {};
        for (const field of descriptor.inputs!.fields) {
            bindings[field.path] = field.contextMode === "follow"
                ? { kind: "context", slot: field.path }
                : { kind: "value", value: StrictJsonValueSchema.parse(readInputPath(query, field.path)) };
        }
        const providedContext = readUsageWidgetPageContext(readUsageWidgetPageScope(query));
        const instance: any = {
            v: 1,
            id: "inst-usage-1",
            definition,
            bindings,
        };
        const appRuntime: any = {
            pluginUiProjection: null,
            phase: "current",
            interactionEnabled: true,
            machineId: null,
            serverId: "srv-w61",
            accountLifetime: { scope: { serverId: "srv-w61", accountId: "acct-w61" }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) },
        };

        const screen = await renderScreen(
            <WidgetSurface
                scope={{ serverId: "srv-w61", accountId: "acct-w61", owner: { kind: "corePage", pageId: "usage", area: "main", layoutId: "overview" } } as any}
                providedContext={providedContext}
                descriptor={descriptor}
                instance={instance}
                appRuntime={appRuntime}
                presentation="content"
                recordRevision="rev-1"
                testID="w61-usage-widget"
            />
        );
        expect(screen.findByTestId("w61-usage-widget.geometry")).toBeTruthy();
        expect(screen.findByTestId("w61-usage-widget.body")).toBeTruthy();

        expect(widgetHookSpies.sessionPluginRuntime).toBe(0);
        expect(widgetHookSpies.inputFieldOptions).toBe(0);
        expect(widgetHookSpies.hydrateSession).toBe(0);
        expect(widgetHookSpies.useSession).toBe(0);
        expect(widgetHookSpies.workspaceRefs).toBe(0);
        expect(widgetHookSpies.connectedCatalog).toBe(0);
        expect(widgetHookSpies.useProfile).toBe(0);
        expect(widgetHookSpies.recordingVisibility).toBe(0);
    });
});
