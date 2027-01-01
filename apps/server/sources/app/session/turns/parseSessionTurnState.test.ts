import { describe, expect, it } from "vitest";

import {
    parseStoredSessionRuntimeIssue,
    parseStoredSessionTurn,
} from "./parseSessionTurnState";

describe("parseSessionTurnState", () => {
    it("excludes two answered waits from worked time without counting their overlap twice", () => {
        const row = { turnId: 'turn-with-waits', status: 'completed', startedAt: 100, updatedAt: 600, terminalAt: 600,
            usageWaitsJson: JSON.stringify([
                { requestId: 'question', kind: 'user_action', requestedAt: 210, decidedAt: 470 },
                { requestId: 'approval', kind: 'permission', requestedAt: 90, decidedAt: 220 },
                { requestId: 'cancelled', kind: 'permission', requestedAt: 480, decidedAt: null },
            ]) };
        expect(parseStoredSessionTurn(row)).toMatchObject({ workedDurationMs: 130 });
        expect(parseStoredSessionTurn(row)).not.toHaveProperty('usageWaits');
        expect(parseStoredSessionTurn(row, false)).not.toHaveProperty('workedDurationMs');
    });

    it.each(["user", "agent_session", "host", "workflow"] as const)("projects persisted %s turn facts through the strict reader", (initiator) => {
        const facts = { initiator, workDepth: 3,
            ...(initiator === "workflow" ? { workflowInvocation: { runId: "run-1", invocationRecordId: "step-1" } } : {}) };
        const row = { turnId: "quiet-turn", status: "failed", startedAt: 100, updatedAt: 200, terminalAt: 200,
            ...facts, workflowInvocationJson: facts.workflowInvocation ? JSON.stringify(facts.workflowInvocation) : null };
        expect(parseStoredSessionTurn(row)).toMatchObject(facts);
    });

    it("preserves remote-dev persisted provider process-exit-after-switch runtime issues", () => {
        const issueJson = JSON.stringify({
            v: 1,
            scope: "primary_session",
            status: "failed",
            code: "agent_process_exit_after_switch",
            source: "agent_process_exit_after_switch",
            occurredAt: 2_000,
            provider: "pi",
            agentProcessExitAfterSwitch: {
                exitCode: 1,
                signal: null,
                lastStderrLine: "session file missing",
                vendorResumeId: "019e6942",
                materializationRoot: "/tmp/happier/connected-services/pi",
                effectiveStateMode: "isolated",
            },
        });

        expect(parseStoredSessionRuntimeIssue(issueJson)).toMatchObject({
            source: "agent_process_exit_after_switch",
            agentProcessExitAfterSwitch: {
                exitCode: 1,
                signal: null,
                lastStderrLine: "session file missing",
                vendorResumeId: "019e6942",
                materializationRoot: "/tmp/happier/connected-services/pi",
                effectiveStateMode: "isolated",
            },
        });
        expect(parseStoredSessionTurn({
            turnId: "turn-1",
            status: "failed",
            startedAt: 1_000,
            updatedAt: 2_000,
            terminalAt: 2_000,
            lastRuntimeIssueJson: issueJson,
        })?.lastRuntimeIssue).toMatchObject({
            source: "agent_process_exit_after_switch",
        });
    });

    it("preserves existing and remote-dev temporary throttle recoverability values", () => {
        for (const recoverability of ["wait", "manual"] as const) {
            expect(parseStoredSessionRuntimeIssue(JSON.stringify({
                v: 1,
                scope: "primary_session",
                status: "failed",
                code: "provider_temporary_throttle",
                source: "agent_status_error",
                occurredAt: 2_000,
                temporaryThrottle: {
                    v: 1,
                    retryAfterMs: null,
                    recoverability,
                },
            }))?.temporaryThrottle?.recoverability).toBe(recoverability);
        }
    });
});
