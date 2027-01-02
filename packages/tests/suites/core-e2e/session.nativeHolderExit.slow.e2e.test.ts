import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { readFakeClaudeRuntimeContinuityEvidence, waitForFakeClaudeRuntimeContinuityEffect } from '../../src/testkit/providers/fakeClaudeContinuity';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

it.skipIf(process.platform === 'win32')('settles the exact turn when only its Agent holder dies, then sends the next message once', async () => {
    onTestFinished(installPersonFirstUseAnswerBoundary());
    const testDir = createRunDirs({ runLabel: 'core' }).testDir('native-holder-exit');
    const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal' });
    onTestFinished(() => fixture.stop());
    const owner = await fixture.createAccount('owner');
    await fixture.claimHomeOwner(owner);
    const agent = await createIsolatedFakeClaudeControlShim({
        testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'daemon-runtime-continuity',
        runtimeContinuityReleaseFile: join(testDir, 'keep-first-turn-open'),
    });
    const machine = await fixture.enrollDaemon(owner, {
        preserveRuntimeOnRestart: true,
        env: { HAPPIER_CLAUDE_PATH: agent.executablePath, HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED: '1' },
    });

    await owner.withPersonActionClient(async (execute, compose, openSession) => {
        const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, await execute('session.spawn_new', {
            executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            permissionMode: 'read-only', approvalProfileId: null,
            connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
        }));
        if (!started.ok) throw new Error(`Session start refused: ${started.errorCode}`);
        const result = SessionSpawnNewActionResultV1Schema.parse(started.result);
        if (result.type !== 'success') throw new Error(`Session start: ${result.type}`);
        const { sessionId } = result;
        const read = () => fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId);
        const receipts = new DatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
        onTestFinished(() => receipts.close());
        const firstPrompt = `DAEMON_RUNTIME_CONTINUITY_HOLD_${randomUUID()}`;
        const nextPrompt = `after-holder-exit-${randomUUID()}`;
        const page = await openSession(sessionId);
        let turnId: string;
        try {
            const opened = receipts.prepare("SELECT mutationId FROM SessionTurnMutationReceipt WHERE sessionId = ? AND action = 'session_opened'");
            await waitFor(() => opened.all(sessionId).length > 0, { timeoutMs: 65_000, context: 'Home acknowledged the first Session host' });
            expect(await compose(sessionId, firstPrompt, undefined)).toMatchObject({ type: 'success' });
            const effect = await waitForFakeClaudeRuntimeContinuityEffect({ logPath: agent.logPath, promptMarker: firstPrompt, timeoutMs: 65_000 });
            const markerDir = join(machine.homeDir, 'tmp', 'daemon-sessions');
            let holderPid: number | undefined;
            await waitFor(async () => {
                for (const name of (await readdir(markerDir)).filter(name => name.endsWith('.json'))) {
                    const json = await readFile(join(markerDir, name), 'utf8').catch((error: NodeJS.ErrnoException) => {
                        if (error.code === 'ENOENT') return null;
                        throw error;
                    });
                    if (json === null) continue;
                    const marker = JSON.parse(json) as {
                        happySessionId?: string; activeTurnId?: string;
                        heldAgentsV1?: readonly { agentPid: number; holderPid: number }[];
                    };
                    if (marker.happySessionId !== sessionId || !marker.activeTurnId) continue;
                    const session = await read();
                    if (session.latestTurnStatus !== 'in_progress' || session.latestTurnId !== marker.activeTurnId) continue;
                    holderPid = marker.heldAgentsV1?.find(held => held.agentPid === effect.pid)?.holderPid;
                    if (holderPid) return true;
                }
                return false;
            }, { timeoutMs: 65_000, context: 'the recorded holder owns the open turn' });
            const session = await read();
            if (typeof session.latestTurnId !== 'string' || !holderPid || holderPid === effect.pid) throw new Error('Missing turn or holder identity');
            turnId = session.latestTurnId;
            onTestFinished(() => {
                try { process.kill(effect.pid, 'SIGKILL'); } catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
                }
            });
            process.kill(holderPid, 'SIGKILL');
            await waitFor(async () => {
                const session = await read();
                return session.latestTurnId === turnId && session.latestTurnStatus === 'failed';
            }, { timeoutMs: 8_000, context: 'Home ends the exact turn without restarting the computer' });
        } finally {
            page.close();
        }

        const reopened = await openSession(sessionId);
        try {
            expect(await read()).toMatchObject({ latestTurnId: turnId, latestTurnStatus: 'failed' });
            expect(await compose(sessionId, nextPrompt, undefined)).toMatchObject({ type: 'success' });
            await waitFor(async () => {
                const session = await read();
                return session.latestTurnId !== turnId && session.latestTurnStatus === 'completed';
            }, { timeoutMs: 65_000, context: 'the next message is answered' });
        } finally {
            reopened.close();
        }

        const provider = await readFakeClaudeRuntimeContinuityEvidence(agent.logPath);
        expect(provider.userPromptPreviews.filter(text => text.includes(firstPrompt))).toHaveLength(1);
        expect(provider.userPromptPreviews.filter(text => text.includes(nextPrompt))).toHaveLength(1);
        expect(provider.sdkInvocationCount).toBe(2);
        expect(new Set(provider.sdkProviderPids).size).toBe(2);

        expect(receipts.prepare('SELECT decision FROM SessionTurnMutationReceipt WHERE sessionId = ? AND turnId = ? AND action = ?')
            .all(sessionId, turnId, 'fail')).toHaveLength(1);
    });
}, 600_000);
