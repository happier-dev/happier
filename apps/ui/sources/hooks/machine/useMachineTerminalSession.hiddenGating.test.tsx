import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react-test-renderer";
import { createDeferred, flushHookEffects, renderScreen, standardCleanup } from "@/dev/testkit";
import { PluginSurfaceFocusEligibilityProvider } from "@/components/ui/presentation/PluginSurfaceFocusEligibility";
import type { EmbeddedTerminalRendererHandle } from "@/components/terminal/embedded/embeddedTerminalRendererHandle";
import type { TerminalStreamReadRequest, TerminalStreamReadResponse } from "@/sync/domains/terminal/stream/model";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockState = vi.hoisted(() => ({
    readCalls: 0,
    readSignals: [] as (AbortSignal | undefined)[],
    nextReadImpl: null as ((req: TerminalStreamReadRequest, opts?: { signal?: AbortSignal }) => Promise<TerminalStreamReadResponse>) | null,
    admitCalls: 0,
}));

vi.mock("@/hooks/server/useFeatureDecision", () => ({ useFeatureDecision: () => ({ state: "enabled" }) }));
vi.mock("@/hooks/ui/useClipboardWrite", () => ({ useClipboardWrite: () => vi.fn(async () => true) }));
vi.mock("@/sync/domains/actionOperations/useActionOperations", () => ({ useTerminalActionOperationState: () => null }));
vi.mock("@/sync/domains/actionOperations/actionOperationRuntime", () => ({ refreshTerminalActionOperation: vi.fn(async () => {}) }));
vi.mock("@/sync/runtime/orchestration/serverScopedRpc/subscribeMachineRpcRecovery", () => ({ subscribeMachineRpcRecovery: () => () => {} }));
vi.mock("@/sync/ops/machineTerminal", () => ({ machineTerminalClose: vi.fn(async () => ({ ok: true })) }));
vi.mock("./useMachineTerminalActionAdmission", () => ({
    useMachineTerminalActionAdmission: () => {
        const lifetime = React.useMemo(() => ({
            scope: { serverId: "srv-1", accountId: "acct-1" },
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        }), []);
        const capture = React.useCallback(async () => lifetime, [lifetime]);
        const admit = React.useCallback(async () => {
            mockState.admitCalls += 1;
            return { ok: true as const, terminalId: "term-hidden-1", reused: true };
        }, []);
        const close = React.useCallback(async () => true, []);
        return {
            workspace: undefined,
            lifetime,
            openCancelled: false,
            approvalId: null,
            approvalPending: false,
            approvalServerId: null,
            capture,
            admit,
            close,
        };
    },
}));
vi.mock("@/sync/domains/terminal/stream/carrier", () => ({
    readTerminalStreamInputErrorCode: (e: unknown) => (e instanceof Error ? e.message : null),
    createMachineRpcTerminalStreamCarrier: () => ({
        kind: "machine-rpc-base64" as const,
        read: (req: TerminalStreamReadRequest, opts?: { signal?: AbortSignal }) => {
            mockState.readCalls += 1;
            mockState.readSignals.push(opts?.signal);
            if (mockState.nextReadImpl) return mockState.nextReadImpl(req, opts);
            return new Promise<TerminalStreamReadResponse>(() => {});
        },
        sendInput: async () => {},
    }),
}));

describe("useMachineTerminalSession hidden-pane output gating", () => {
    beforeEach(() => {
        mockState.readCalls = 0;
        mockState.readSignals = [];
        mockState.nextReadImpl = null;
        mockState.admitCalls = 0;
    });

    afterEach(standardCleanup);

    it("gates noisy output streaming while hidden in a retained surface without aborting idle held reads, then resumes from the preserved cursor when shown", async () => {
        const { useMachineTerminalSession } = await import("./useMachineTerminalSession");

        const writtenChunks: Uint8Array[] = [];
        const terminalRef: React.MutableRefObject<EmbeddedTerminalRendererHandle | null> = {
            current: {
                write: vi.fn(() => true),
                writeBytes: vi.fn((input) => {
                    writtenChunks.push(input.bytes);
                    return true;
                }),
                clear: vi.fn(),
            },
        };

        let chunkSeq = 0;
        let currentOffset = 0;
        const makeFrame = (text: string): TerminalStreamReadResponse => {
            const bytes = new Uint8Array(Buffer.from(text, "utf8"));
            const byteOffset = currentOffset;
            currentOffset += bytes.byteLength;
            return {
                ok: true,
                terminalId: "term-hidden-1",
                mode: "byte-offset",
                holdForOutput: true,
                frames: [{
                    t: "bytes",
                    terminalId: "term-hidden-1",
                    seq: chunkSeq++,
                    byteOffset,
                    byteLength: bytes.byteLength,
                    bytes,
                    source: "byte-stream",
                }],
                nextCursor: currentOffset,
                done: false,
            };
        };

        const heldWhileVisible = createDeferred<TerminalStreamReadResponse>();
        const resumedReads: TerminalStreamReadRequest[] = [];
        let phase: "initial" | "hidden-flood" | "resumed" = "initial";
        let hiddenFloodRemaining = 50;

        mockState.nextReadImpl = (req, opts) => {
            if (phase === "initial") {
                if (mockState.readCalls === 1) {
                    return Promise.resolve(makeFrame("hello-visible\n"));
                }
                return new Promise((resolve, reject) => {
                    opts?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
                    void heldWhileVisible.promise.then(resolve, reject);
                });
            }
            if (phase === "hidden-flood") {
                if (hiddenFloodRemaining > 0) {
                    hiddenFloodRemaining -= 1;
                    return Promise.resolve(makeFrame("NOISY_HIDDEN_LINE\n"));
                }
                return new Promise(() => {});
            }
            resumedReads.push(req);
            if (resumedReads.length === 1) {
                return Promise.resolve(makeFrame("catchup-after-show\n"));
            }
            return new Promise(() => {});
        };

        let controllerRef: ReturnType<typeof useMachineTerminalSession> | null = null;
        function Harness(props: Readonly<{ active: boolean }>) {
            return (
                <PluginSurfaceFocusEligibilityProvider active={props.active}>
                    <Inner />
                </PluginSurfaceFocusEligibilityProvider>
            );
        }
        function Inner() {
            const controller = useMachineTerminalSession({
                machineId: "machine-1",
                serverId: "srv-1",
                cwd: "/repo",
                terminalKey: "hidden-gating-test-1",
                terminalRef,
            });
            controllerRef = controller;
            return null;
        }

        const screen = await renderScreen(<Harness active={true} />);
        await act(async () => { controllerRef?.onReady(80, 24); });
        await flushHookEffects({ cycles: 4, turns: 4 });

        expect(mockState.admitCalls).toBe(1);
        expect(mockState.readCalls).toBe(2);
        expect(writtenChunks).toHaveLength(1);
        expect(Buffer.from(writtenChunks[0]!).toString("utf8")).toBe("hello-visible\n");
        expect(mockState.readSignals[1]?.aborted).toBe(false);

        phase = "hidden-flood";
        const readsBeforeHide = mockState.readCalls;
        await screen.update(<Harness active={false} />);
        await flushHookEffects({ cycles: 4, turns: 4 });
        expect(mockState.readSignals[1]?.aborted).toBe(false);
        expect(mockState.readCalls).toBe(readsBeforeHide);

        const trailingFrame = makeFrame("TRAILING_IN_FLIGHT\n");
        const cursorAfterTrailing = trailingFrame.ok ? trailingFrame.nextCursor : 0;
        await act(async () => { heldWhileVisible.resolve(trailingFrame); });
        await flushHookEffects({ cycles: 8, turns: 12 });

        expect(mockState.readCalls).toBe(readsBeforeHide);
        expect(hiddenFloodRemaining).toBe(50);
        expect(writtenChunks).toHaveLength(2);

        phase = "resumed";
        await screen.update(<Harness active={true} />);
        await flushHookEffects({ cycles: 6, turns: 6 });

        expect(mockState.admitCalls).toBe(1);
        expect(resumedReads[0]).toMatchObject({
            cursor: { value: cursorAfterTrailing },
            ackedByteOffset: cursorAfterTrailing,
            creditBytes: expect.any(Number),
        });
        expect(Buffer.concat(writtenChunks).toString("utf8")).toBe("hello-visible\nTRAILING_IN_FLIGHT\ncatchup-after-show\n");

        await screen.unmount();
    });
});
