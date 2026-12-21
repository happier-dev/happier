import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function preparePartialResourcesFixture(testDir, providerPath) {
    const selection = join(testDir, 'procfs-selection');
    await writeFile(selection, '');
    // This real child remains in the vendor process tree until the provider's pipe closes.
    await writeFile(providerPath, [
        "import { spawn as spawnFixtureChild } from 'node:child_process';",
        "const extra = spawnFixtureChild(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'] });",
        'extra.stdin.unref(); extra.unref();',
        await readFile(providerPath, 'utf8'),
    ].join('\n'));
    const hook = new URL('./session-resources-procfs.mjs', import.meta.url).href;
    return {
        selection,
        env: {
            HAPPIER_TEST_RESOURCES_PROCFS_SELECTION: selection,
            NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import', hook].filter(Boolean).join(' '),
        },
    };
}

export async function checkPartialResources({ page, cli, testDir, sessionId, machineId, serverId, selection, makeProvider,
    readToolOutcome, waitFor, providerTimeoutMs, parseProcesses }) {
    const machineTarget = { machineId, serverId };
    async function execute(id, input, targetSession = sessionId) {
        const response = await cli(`partial-${id}-${randomUUID()}`, ['session', 'actions', 'execute', targetSession, id,
            '--input-json', JSON.stringify(input)]);
        assert(response.ok, `${id} refused with ${response.error?.code}`);
        const result = response.data?.result ?? response.data;
        if (result.kind !== 'approval_request_created') return result;
        const decision = await execute('approval.request.decide', { artifactId: result.artifactId, decision: 'approve' });
        assert(decision.status === 'executed' && decision.execution?.ok === true, 'Signed approval retained the effect');
        return decision.execution.result;
    }

    const terminal = await execute('machines.terminal.open', { ...machineTarget, sessionId, cwd: testDir,
        terminalKey: 'session-resources-partial', launch: { kind: 'shell_command', command: 'sleep infinity' } });
    assert(terminal.ok && typeof terminal.terminalId === 'string');
    const run = await execute('execution.run.start', { sessionId, intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, childSelection: 'agentDefault',
        instructions: 'DAEMON_RUNTIME_CONTINUITY_HOLD_session_resources_partial_run', permissionMode: 'read_only',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' });
    assert.equal(typeof run.runId, 'string');
    const ownerLocator = (kind, id) => page.getByTestId(`machine-processes-row-o:${kind}:${id}`).first();
    await Promise.all([ownerLocator('terminal', terminal.terminalId).waitFor(), ownerLocator('run', run.runId).waitFor()]);

    const tree = parseProcesses(await execute('machines.processes.list', { ...machineTarget, sessionId, view: 'tree', scope: 'happier' }));
    const members = tree.owners?.find(row => row.owner.kind === 'session' && row.owner.sessionId === sessionId)?.members ?? [];
    assert(members.length >= 3, 'Fixture needs separate measured, missing, and warming process generations');
    const [missing, warming] = members.slice(-2);
    await writeFile(selection, `${missing.pid} ${warming.pid}`);

    const reader = await makeProvider({ testDir: join(testDir, 'agent-reader'), scenario: 'session-mcp-tool',
        captureEnvironmentKeys: [], logFullStdin: false });
    const created = await cli('partial-agent', ['session', 'create', '--path', testDir, '--machine-id', machineId,
        '--agent', 'claude', '--permission-mode', 'read-only', '--terminal-json', '{"mode":"plain"}',
        '--env', `HAPPIER_CLAUDE_PATH=${reader.executablePath}`, '--env', `HAPPIER_CLAUDE_CONFIG_DIR=${reader.configDir}`]);
    assert(created.ok && typeof created.data?.session?.id === 'string');
    const agent = created.data.session.id;
    const id = randomUUID();
    const message = JSON.stringify({ id, name: 'action_execute',
        arguments: { actionId: 'machines.processes.list', input: { ...machineTarget, sessionId, view: 'session-summary' } } });

    // Match the Agent receipt against a committed browser observation, including its painted meters.
    await page.evaluate(() => {
        const readings = new Map();
        let frame;
        const capture = () => {
            const meters = document.querySelector('[data-testid="session-resources-total"]');
            const key = meters && Object.keys(meters).find(name => name.startsWith('__reactFiber$'));
            let fiber = meters?.[key];
            let root = fiber;
            while (root?.return) root = root.return;
            if (root?.stateNode?.current !== root) fiber = fiber?.alternate;
            while (fiber) {
                const detail = fiber.memoizedProps?.detail;
                if (detail?.kind === 'detail' && detail.state === 'live') {
                    readings.set(detail.observedAtMs, { sessionId: detail.sessionId, total: detail.total,
                        owners: detail.associatedOwners.map(row => row.owner),
                        memory: meters.querySelector('[data-testid="session-resources-memory"]')?.innerText,
                        cpu: meters.querySelector('[data-testid="session-resources-cpu"]')?.innerText });
                    break;
                }
                fiber = fiber.return;
            }
            frame = requestAnimationFrame(capture);
        };
        capture();
        window.takeSessionResourcesObservations = () => {
            cancelAnimationFrame(frame);
            delete window.takeSessionResourcesObservations;
            return [...readings.entries()];
        };
    });
    let outcome;
    let readings;
    try {
        await execute('session.message.send', { sessionId: agent, message, localId: id, reply: 'none' }, agent);
        await waitFor(async () => Boolean(outcome = await readToolOutcome(reader.logPath, id)),
            { context: 'Agent receives the finite Session resource reading', timeoutMs: providerTimeoutMs });
    } finally {
        readings = await page.evaluate(() => window.takeSessionResourcesObservations());
    }
    assert(!outcome.failure && outcome.result?.isError !== true);
    const finite = parseProcesses(JSON.parse(outcome.result.content.find(item => item.type === 'text').text));
    assert.equal(finite.kind, 'session-summary');
    assert.equal(finite.sessionId, sessionId);
    assert.equal(finite.result.state, 'live');
    const { observedAtMs, total } = finite.result;
    const observed = readings.find(([at]) => at === observedAtMs)?.[1];
    assert(observed, `Resources never painted the Agent's observation at ${observedAtMs}`);
    assert.equal(observed.sessionId, sessionId);
    assert.deepEqual(observed.total, total);
    assert(observed.owners.some(owner => owner.kind === 'terminal' && owner.terminalId === terminal.terminalId));
    assert(observed.owners.some(owner => owner.kind === 'run' && owner.runId === run.runId));
    assert.equal(total.state, 'measured');
    assert.equal(total.processCount, members.length);
    assert.equal(total.memoryBytes.state, 'known');
    assert.equal(total.memoryBytes.missingCount, 1);
    assert.equal(total.cpuPercent.state, 'known');
    assert.equal(total.cpuPercent.missingCount, 1);
    assert.equal(total.cpuPercent.warmingCount, 1);
    assert.match(observed.memory, /\d[\d.,]*\s+[KMGT]iB/u);
    assert.match(observed.memory, /partial/iu);
    assert.match(observed.cpu, /measuring|partial/iu);
    console.info('Agent and Resources rendered a shared partial warming observation', {
        observedAtMs, total, memory: observed.memory, cpu: observed.cpu,
    });
}
