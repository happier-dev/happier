// @vitest-environment jsdom
import * as React from "react";
import { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/sync/sync", () => ({
    sync: {
        ensureSessionVisibleForMessageRoute: vi.fn(() => new Promise(() => {})),
        getSessionEncryption: vi.fn(() => null),
    },
}));

vi.mock("@/components/approvals/ApprovalReviewFacts", () => ({
    ApprovalReviewFacts: React.memo(function MockApprovalReviewFacts() {
        const ctx = React.useContext(SharePrincipalNamesContext);
        sharePrincipalValues.push(ctx);
        return null;
    }),
}));

const MOCK_BINDING = Object.freeze({
    accountId: "acct-1",
    scope: Object.freeze({ serverId: "home-authored", accountId: "acct-1" }),
    isCurrent: () => true,
});
const MOCK_BINDING_RESULT = Object.freeze({
    binding: MOCK_BINDING,
    resolution: Object.freeze({ kind: "bound" as const, binding: MOCK_BINDING }),
});

vi.mock("@/sync/domains/scope/useServerCredentialAccountScopes", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/sync/domains/scope/useServerCredentialAccountScopes")>();
    return {
        ...actual,
        useServerCredentialAccountScopeBinding: (serverId?: string | null) =>
            serverId === "home-authored" ? MOCK_BINDING_RESULT : actual.useServerCredentialAccountScopeBinding(serverId),
    };
});

import { renderHook, renderScreen, standardCleanup } from "@/dev/testkit";
import * as storageSubscriptions from "@/sync/domains/state/storageSubscriptions";
import { storage } from "@/sync/domains/state/storageStore";
import type { Session } from "@/sync/domains/state/storageTypes";
import { SharePrincipalNamesContext } from "@/components/sharing/sharePrincipalNames";
import { ActionConfirmationReviewFacts } from "@/components/approvals/ActionConfirmationReview";
import { FirstRunPersonalHomeContext, PersonalHomeBootstrapRequestContext } from "@/components/personalHome/bootstrap/personalHomeBootstrapRequest";
import { PersonalHomeBootstrapAdmission } from "@/components/personalHome/bootstrap/PersonalHomeBootstrapAdmission";
import { useMachinePoolEditorServerStatus } from "@/components/settings/machines/pools/MachinePoolEditorScreen";
import { ProjectSetupAuthoredLine } from "@/components/projects/projectSetup/ProjectSetupAuthoredLine";

const sharePrincipalValues: Array<unknown> = [];
const baselineState = storage.getState();

afterEach(() => {
    sharePrincipalValues.length = 0;
    standardCleanup();
    vi.restoreAllMocks();
    storage.setState(baselineState, true);
});

function makeSession(id: string, serverId: string, name: string): Session {
    return {
        id,
        seq: 1,
        serverId,
        createdAt: 1_000,
        updatedAt: 1_000,
        active: true,
        activeAt: 1_000,
        metadata: { path: `/repo/${id}`, host: "box", name },
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: "online",
    } as unknown as Session;
}

function spyRealStoragePathWakes(targetField?: PropertyKey) {
    let counting = false;
    let wakes = 0;
    const orig = storageSubscriptions.subscribeStoragePaths;
    vi.spyOn(storageSubscriptions, "subscribeStoragePaths").mockImplementation((paths, listener) => {
        const matchesField = targetField === undefined || paths.some((p) => p[1] === targetField);
        return orig(paths, (event) => {
            if (counting && matchesField) wakes += 1;
            listener(event);
        });
    });
    return {
        startCounting: () => { counting = true; },
        getWakes: () => wakes,
    };
}

describe("W75-P12 UI Context Providers & Keyed Store Scope Cost Contracts", () => {
    it("ActionConfirmationReviewFacts preserves SharePrincipalNamesContext identity across 10 unrelated re-renders", async () => {
        const principalNames = new Map([["user-1", "Alice"]]);
        const args = {};
        const renderTree = (summaryPlacement: "body" | "host", tick: number) => (
            <ActionConfirmationReviewFacts
                serverId="srv-1"
                testID={`review-${tick}`}
                actionId="account.avatar.remove"
                preview={null}
                actionArgs={args}
                principalNames={principalNames}
                summaryPlacement={summaryPlacement}
            />
        );
        const screen = await renderScreen(renderTree("body", 0));
        expect(sharePrincipalValues.length).toBeGreaterThan(0);
        const firstValue = sharePrincipalValues[0];
        for (let i = 1; i <= 10; i += 1) {
            await screen.update(renderTree("body", i));
        }
        const distinctIdentities = new Set(sharePrincipalValues).size;
        expect(distinctIdentities).toBe(1);
        expect(sharePrincipalValues.every((v) => v === firstValue)).toBe(true);
    });

    it("PersonalHomeBootstrapAdmission preserves FirstRunPersonalHomeContext identity across 10 unrelated parent re-renders", async () => {
        const observed: Array<unknown> = [];
        let triggerFirstRun: ((entry?: "first-run") => void) | null = null;

        const RequestCapturer = React.memo(function RequestCapturer() {
            triggerFirstRun = React.useContext(PersonalHomeBootstrapRequestContext);
            return null;
        });
        const FirstRunObserver = React.memo(function FirstRunObserver() {
            const firstRun = React.useContext(FirstRunPersonalHomeContext);
            observed.push(firstRun);
            return null;
        });

        const Runtime = (props: Readonly<{ requested: boolean; onSettled: () => void; children: React.ReactNode }>) => (
            <>{props.children}</>
        );
        const stableChildren = <><RequestCapturer /><FirstRunObserver /></>;

        const screen = await renderScreen(
            <PersonalHomeBootstrapAdmission admission="offer" recoverExistingHome={false} runtime={Runtime}>
                {stableChildren}
            </PersonalHomeBootstrapAdmission>,
        );

        await act(async () => {
            triggerFirstRun?.("first-run");
        });
        const afterEnterCount = observed.length;
        const activeContextValue = observed[observed.length - 1];
        expect(activeContextValue).not.toBeNull();

        for (let i = 1; i <= 10; i += 1) {
            await screen.update(
                <PersonalHomeBootstrapAdmission admission="offer" recoverExistingHome={false} runtime={Runtime} onRequest={() => undefined}>
                    {stableChildren}
                </PersonalHomeBootstrapAdmission>,
            );
        }
        const spuriousRenders = observed.length - afterEnterCount;
        expect(spuriousRenders).toBe(0);
    });

    it("useMachinePoolEditorServerStatus wakes 0 times on 15 unrelated Home writes and still tracks target Home changes", async () => {
        const spy = spyRealStoragePathWakes("machineListStatusByServerId");
        storage.setState((prev) => ({
            machineListStatusByServerId: {
                ...prev.machineListStatusByServerId,
                "home-target": "idle",
            },
        }));
        const hook = await renderHook(() => useMachinePoolEditorServerStatus("home-target"));
        expect(hook.getCurrent()).toBe("idle");
        spy.startCounting();
        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    machineListStatusByServerId: {
                        ...prev.machineListStatusByServerId,
                        [`home-other-${i}`]: i % 2 === 0 ? "loading" : "idle",
                    },
                }));
            }
        });
        expect(spy.getWakes()).toBe(0);
        // Real-change control: target Home status update reaches the consumer.
        await act(async () => {
            storage.setState((prev) => ({
                machineListStatusByServerId: {
                    ...prev.machineListStatusByServerId,
                    "home-target": "loading",
                },
            }));
        });
        expect(hook.getCurrent()).toBe("loading");
        expect(spy.getWakes()).toBe(1);
    });

    it("ProjectSetupAuthoredLine wakes 0 times on 15 unrelated sessions writes and makes 0 JSON.stringify calls", async () => {
        const stringifySpy = vi.spyOn(JSON, "stringify");
        const spy = spyRealStoragePathWakes("sessions");
        const workspace = {
            serverId: "home-authored",
            workspaceId: "ws-1",
            machineId: "m-1",
            rootPath: "/repo/app",
        };
        await renderScreen(<ProjectSetupAuthoredLine workspace={workspace} />);
        spy.startCounting();
        stringifySpy.mockClear();
        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    sessions: {
                        ...prev.sessions,
                        [`unrelated-sess-${i}`]: makeSession(`unrelated-sess-${i}`, "home-other", `Other ${i}`),
                    },
                }));
            }
        });
        const authoredStringifyCalls = stringifySpy.mock.calls.filter(([arg]) => Array.isArray(arg) && arg.length === 2).length;
        expect(spy.getWakes()).toBe(0);
        expect(authoredStringifyCalls).toBe(0);
    });
});
