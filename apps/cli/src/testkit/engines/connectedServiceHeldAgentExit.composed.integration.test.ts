import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

import { createSessionRunnerRestartAdmission, prepareSessionRunnerRestartAdmission } from '@/agent/runtime/session/input/sessionProviderInputAdmissionRpc';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { createConnectedServiceSwitchDeferralQueue } from '@/daemon/connectedServices/sessionAuthSwitch/connectedServiceSwitchDeferralQueue';
import { requestPlannedRunnerRestart } from '@/daemon/plannedRunnerRestart/requestPlannedRunnerRestart';
import { readSessionRunnerRestartAdmissionCurrent } from '@/daemon/plannedRunnerRestart/sessionRunnerRestartAdmission';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';
import { getAgentTerminalSessionManager } from '@/terminal/pty/agentTerminals';
import { startHeldAgentPtyProcess } from '@/terminal/pty/holderProcess';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';

import { withClaudeEngine } from './claude';
import { openSession } from './host';

const heldAgent = [
    'const { appendFileSync, writeFileSync } = require("node:fs");',
    'const [ready, transcript] = process.argv.slice(1);',
    'process.on("SIGTERM", () => { appendFileSync(transcript, "tail\\n"); process.exit(0); });',
    'writeFileSync(ready, "ready");',
    'setInterval(() => {}, 1_000);',
].join('\n');

it.skipIf(process.platform === 'win32').each(['usage_limit', 'soft_threshold', 'daemon_restart'] as const)(
    'orders the held Agent exit and Session retirement for %s',
    reason => withClaudeEngine(async engine => {
        const home = await createProtectedFirstInputHomeHarness();
        try {
            const fixture = await home.createSession('First input', { enqueueViaAccountHttp: true, metadata: { path: engine.cwd } });
            const { sessionId } = fixture;
            const pid = process.pid;
            const trackingKey = legacyPidSessionTrackingKey(pid);
            const tracked: TrackedSession = {
                trackingKey, pid, happySessionId: sessionId, startedBy: 'daemon',
                processCommandHash: 'first-runner', processStartTimeMs: 1,
            };
            const hold = new AbortController();
            const controlToken = 'held-agent-exit-control';
            const daemon = createDaemonControlApp({
                getChildren: () => [tracked], machineId: 'machine', controlToken,
                stopSession: async () => ({ status: 'not_found' }),
                spawnSession: async () => ({ type: 'success', sessionId }),
                requestShutdown() {}, onHappySessionWebhook() {},
            });
            try {
                await daemon.listen({ host: '127.0.0.1', port: 0 });
                const address = daemon.server.address();
                if (!address || typeof address === 'string') throw new Error('Missing daemon control listener');
                const target = { pid, httpPort: address.port, controlToken };
                const admission = createSessionRunnerRestartAdmission(() => fixture.client.rpcHandlerManager, {
                    readHoldCurrent: (request, signal) => readSessionRunnerRestartAdmissionCurrent(request, { target, signal }),
                });
                const terminals = getAgentTerminalSessionManager();
                const ready = join(engine.cwd, 'held-agent-ready');
                const transcript = join(engine.cwd, 'held-agent-tail');
                const opened = await terminals.ensure({
                    terminalKey: 'held-agent', sessionId, cwd: engine.cwd,
                    launchProcess: { file: process.execPath, args: ['-e', heldAgent, ready, transcript], env: { ...process.env } },
                    agent: { startHeld: startHeldAgentPtyProcess, onOutput() {}, onResize() {}, onExit() {} },
                });
                if (!opened.ok) throw new Error(opened.error);
                try {
                    await vi.waitFor(() => expect(existsSync(ready)).toBe(true), { timeout: 5_000 });
                    expect(terminals.list().find(row => row.terminalId === opened.terminalId)).toMatchObject({ sessionId, ended: false });
                    const first = await openSession(engine, null, undefined, undefined, {
                        ...fixture, readConnectedServiceReplacement: admission.readConnectedServiceReplacement,
                    });
                    const prepareForClose = fixture.client.prepareForClose.bind(fixture.client);
                    const tailAtHomeClose: string[] = [];
                    const closeObserver = vi.spyOn(fixture.client, 'prepareForClose').mockImplementation(() => {
                        tailAtHomeClose.push(existsSync(transcript) ? readFileSync(transcript, 'utf8') : '');
                        prepareForClose();
                    });
                    let closing: Promise<void> | undefined;
                    try {
                        await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.text)).toEqual(['First input']), { timeout: 5_000 });
                        await engine.vendor.finishTurn();
                        await vi.waitFor(async () => expect((await fixture.client.readSessionTurnsProjection())?.turns)
                            .toEqual([expect.objectContaining({ status: 'completed' })]), { timeout: 5_000 });
                        if (reason === 'daemon_restart') closing = first.dispose();
                        else {
                            const restarted = await requestPlannedRunnerRestart({
                                sessionId, tracked, reason,
                                deferral: {
                                    kind: 'connected_service_switch', source: 'automatic', policy: 'defer_until_turn_boundary',
                                    target: { serviceId: 'happier.agent.claude/anthropic', profileId: 'profile-b', groupId: 'pool', generation: 1 },
                                    turnDeferralQueue: createConnectedServiceSwitchDeferralQueue({ disableDeferral: false, emitSessionEvent() {} }),
                                },
                                restartRequestedSessions: new Set(), trackedSessionsByKey: new Map([[trackingKey, tracked]]),
                                isProcessSafeToSignal: async () => true,
                                prepareSignal: signal => prepareSessionRunnerRestartAdmission({
                                    expectedPid: pid, signal: AbortSignal.any([signal, hold.signal]),
                                    onHold: attempt => { tracked.plannedRestartAdmission = attempt; },
                                    callRpc: (request, callSignal) => admission(request, callSignal),
                                }),
                                requestSignal: async request => {
                                    if (!await request.shouldSignal()) return { status: 'skipped_stale_owner' };
                                    closing = first.dispose();
                                    return { status: 'requested' };
                                },
                            });
                            expect(restarted).toMatchObject({ signaled: true });
                        }
                        await closing;
                        const terminal = terminals.list().find(row => row.terminalId === opened.terminalId);
                        const shouldExit = reason === 'usage_limit';
                        expect(tailAtHomeClose[0]).toBe(shouldExit ? 'tail\n' : '');
                        expect(terminal?.ended).toBe(shouldExit);
                        if (!shouldExit) return;

                        const metadata = first.readMetadata();
                        hold.abort();
                        await fixture.restartPublisher({ retireBeforeDispatch: true });
                        const successor = await openSession(engine, null, metadata ?? undefined, undefined, fixture);
                        try {
                            await fixture.enqueueOwnerInput('Next input');
                            await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.text))
                                .toEqual(['First input', 'Next input']), { timeout: 5_000 });
                        } finally {
                            fixture.client.prepareForClose();
                            await successor.dispose();
                        }
                    } finally {
                        closeObserver.mockRestore();
                        hold.abort();
                        await (closing ?? first.dispose());
                    }
                } finally {
                    await terminals.requestStop({ terminalId: opened.terminalId });
                    terminals.close({ terminalId: opened.terminalId });
                }
            } finally {
                await daemon.close();
                await fixture.close();
            }
        } finally {
            await home.close();
        }
    }),
    60_000,
);
