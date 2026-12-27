import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';

const { chromium, expect } = createRequire(import.meta.url)('@playwright/test');
const run = promisify(execFile);

// Run against a controlled stack with its real OpenCode fixture. The fixture
// supplies the CLI launcher, two Full guests and their installed Skills. The
// runner reads recovery material locally and only enters it on the App origin.
// Fixture keys: cli (executable taking the Account alias before CLI args),
// accountsDir, cliHome, workspace, and plain/encrypted { account, machine, skill }.
const { values } = parseArgs({ options: {
    app: { type: 'string' },
    home: { type: 'string' },
    cdp: { type: 'string' },
    fixture: { type: 'string' },
    'open-yes': { type: 'string', default: '1' },
} });
const app = new URL(values.app);
const home = new URL(values.home);
assert.equal(app.protocol, 'https:');
assert.equal(home.protocol, 'https:');
const openYes = Number(values['open-yes']);
assert(Number.isSafeInteger(openYes) && openYes >= 1);
const config = JSON.parse(await readFile(values.fixture, 'utf8'));
const browser = await chromium.connectOverCDP(values.cdp);
const runId = randomUUID().slice(0, 8);
const evidence = (mode, journey, step, data = {}) => {
    console.log(JSON.stringify({ at: new Date().toISOString(), mode, journey, step, ...data }));
};

function navigate(page, path, returnTo) {
    const url = new URL(path, app);
    url.searchParams.set('server', home.origin);
    if (returnTo) url.searchParams.set('returnTo', returnTo);
    return page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 90000 });
}

async function restore(context, accountPath) {
    const page = await context.newPage();
    let stage = 'restore page';
    try {
        await navigate(page, '/restore/manual', '/');
        const input = page.getByTestId('restore-manual-wizard').locator('input').first();
        const keep = page.getByTestId('home-admission-keep-keys');
        const retry = page.getByTestId('home-unreachable-use-another');
        await input.or(keep).or(retry).first().waitFor({ timeout: 90000 });
        stage = 'Home retry';
        if (await retry.isVisible()) await retry.click();
        await input.or(keep).first().waitFor({ timeout: 90000 });
        stage = 'Home confirmation';
        if (await keep.isVisible()) await keep.click();
        assert.equal(new URL(page.url()).origin, app.origin);
        const account = JSON.parse(await readFile(accountPath, 'utf8'));
        stage = 'recovery submission';
        await input.fill(account.recoveryKey);
        await page.getByTestId('restore-manual-submit').click();
        const modal = page.getByTestId('web-modal-confirm').filter({ visible: true }).last();
        const nav = page.getByTestId('navigation-sidebar').or(page.getByTestId('main-app-tabbar')).first();
        const alert = page.getByTestId('restore-manual-wizard').locator('[role=alert]').first();
        const skip = page.getByTestId('onboarding-showcase-story-skip');
        for (let confirmations = 0; confirmations < 5; confirmations++) {
            stage = 'restored App';
            await nav.or(modal).or(alert).or(skip).filter({ visible: true }).first().waitFor({ timeout: 90000 });
            if (await nav.isVisible()) return;
            stage = 'recovery refusal';
            if (await alert.isVisible()) throw new Error('Fixture recovery was refused');
            stage = 'restore modal';
            if (await modal.isVisible()) {
                // Use the focused dialog action. The prior restore surface can
                // still own pointer hit-testing while its transition exits.
                await modal.press('Enter');
                await modal.waitFor({ state: 'hidden' });
            }
            stage = 'onboarding skip';
            if (await skip.isVisible()) await skip.click();
        }
        throw new Error('Fixture recovery did not reach the App');
    } catch (error) {
        throw new Error(`Fixture App sign-in stopped at ${stage} (${error.name})`);
    } finally {
        await page.close();
    }
}

async function ask(cli, source, tool, fixture, label, marker) {
    const time = Date.now();
    const args = {
        actionId: 'session.spawn_new',
        input: {
            title: `Session approval ${label} ${runId}`,
            executionTarget: { serverId: config.cliHome, machineId: fixture.machine },
            directory: { kind: 'path', path: config.workspace },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
            configuration: {
                model: { value: 'guestbed/fixture', updatedAtMs: time, selectionSource: 'explicit' },
                mode: { value: null, updatedAtMs: time },
                permissionIntent: { value: null, updatedAtMs: time },
                options: {},
            },
            initialInput: { text: `ECHO ${marker}` },
            capabilitySelection: { skills: {
                v: 1, forceIncludeSkillIds: [fixture.skill], forceExcludeSkillIds: [], excludeNativeSkillNames: [],
            } },
        },
    };
    const turn = await cli('session', 'send', source, `TOOL ${tool} ${JSON.stringify(args)}`, '--wait');
    const text = turn.outcome?.text ?? '';
    const artifact = text.match(/"artifactId"\s*:\s*"([a-f0-9-]+)"/i)?.[1];
    assert.ok(artifact, 'The Agent action must create a real Ask');
    return artifact;
}

const decisionWrite = (request, artifact) => new URL(request.url()).origin === home.origin
    && new URL(request.url()).pathname === `/v1/artifacts/${artifact}`
    && ['PUT', 'POST', 'PATCH'].includes(request.method());

async function decide(page, artifact, yes, closeAtDecision) {
    await navigate(page, `/inbox/approvals/${artifact}`);
    await page.getByTestId('approvals.header').waitFor({ timeout: 90000 });
    const control = page.getByTestId(yes ? 'approvals.approve' : 'approvals.reject');
    await control.waitFor({ timeout: 30000 });
    const receipt = closeAtDecision ? Promise.withResolvers() : null;
    if (receipt) {
        await page.route(url => url.origin === home.origin && url.pathname === `/v1/artifacts/${artifact}`, async route => {
            if (!decisionWrite(route.request(), artifact)) return route.continue();
            try {
                // Home really saves the answer. Close before the App can
                // consume the HTTP reply and continue into claim or delivery.
                const committed = await route.fetch();
                receipt.resolve(committed.status());
            } catch (error) {
                receipt.reject(error);
            }
        });
    }
    await control.click();
    const confirm = page.getByTestId('web-modal-confirm');
    if (await confirm.isVisible()) await confirm.click();
    if (receipt) {
        let deadline;
        try {
            const status = await Promise.race([receipt.promise, new Promise((_, reject) => {
                deadline = setTimeout(() => reject(new Error('Home did not acknowledge the decision')), 60000);
            })]);
            assert.equal(status, 200);
        } finally {
            clearTimeout(deadline);
        }
        await page.context().close();
    }
}

async function runMode(mode, fixture) {
    const sessions = new Set();
    const contexts = new Set();
    const failures = [];
    const cli = async (...argv) => {
        let output;
        try {
            ({ stdout: output } = await run(config.cli, [fixture.account, ...argv, '--json'], { timeout: 110000 }));
        } catch (error) {
            output = error.stdout;
        }
        const line = output?.split('\n').filter(line => line.startsWith('{')).at(-1);
        assert.ok(line, `CLI ${argv.slice(0, 2).join(' ')} returned no JSON`);
        const result = JSON.parse(line);
        assert.equal(result.ok, true, `CLI ${argv.slice(0, 2).join(' ')}: ${result.error?.code ?? result.code ?? 'failed'}`);
        return result.data;
    };
    const readAsk = artifact => cli('actions', 'invoke', 'approval.request.get', '--artifact-id', artifact)
        .then(result => {
            const request = result.request;
            if (request.execution?.result?.sessionId) sessions.add(request.execution.result.sessionId);
            return request;
        });
    const signedIn = async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        contexts.add(context);
        await restore(context, join(config.accountsDir, `${fixture.account}.json`));
        return context;
    };

    let context;
    try {
        const spawned = await cli('spawn', '--machine-id', fixture.machine, '--server-id', config.cliHome,
            '--path', config.workspace, '--agent', 'opencode', '--model', 'guestbed/fixture',
            '--title', `Session approval source ${mode} ${runId}`);
        const source = spawned.session.id;
        sessions.add(source);
        await cli('actions', 'policy', 'set', '--input-json', JSON.stringify({
            session: { sessionId: source }, actionId: 'session.spawn_new', audience: 'agent', mode: 'ask_first',
        }));
        const control = await cli('session', 'send', source, `ECHO approval-control-${runId}`, '--wait');
        const tool = JSON.parse(control.outcome.text.replace(/^GUESTBED ECHO: /, ''))
            .tools.find(value => value.includes('action_execute'));
        assert.ok(tool, 'The real Agent must receive the action tool');
        context = await signedIn();
        evidence(mode, 'setup', 'signed-in');
        const journeys = [
            ...Array.from({ length: openYes }, (_, index) => ({ label: `yes-${index + 1}`, yes: true, close: false })),
            { label: 'yes-fresh-app', yes: true, close: true },
            { label: 'no-open', yes: false, close: false },
            { label: 'no-fresh-app', yes: false, close: true },
        ];
        for (const { label, yes, close } of journeys) {
            const marker = `APPROVAL_CHILD_${mode}_${label}_${runId}`;
            let page;
            let artifact;
            let stage = 'agent-ask';
            try {
                artifact = await ask(cli, source, tool, fixture, label, marker);
                const open = await readAsk(artifact);
                assert.equal(open.status, 'open');
                evidence(mode, label, 'ask', { artifact });
                stage = 'review-decision';
                page = await context.newPage();
                await decide(page, artifact, yes, close);
                if (close) {
                    stage = 'home-saved-with-page-closed';
                    const saved = await readAsk(artifact);
                    assert.equal(saved.status, yes ? 'approved' : 'rejected');
                    assert.equal(saved.executionClaim, undefined);
                    assert.equal(saved.execution, undefined);
                    assert.equal(saved.delivery, undefined);
                    evidence(mode, label, 'saved-without-execution-or-delivery');
                    stage = 'fresh-app';
                    context = await signedIn();
                    page = await context.newPage();
                    if (yes) {
                        await navigate(page, `/inbox/approvals/${artifact}`);
                        await page.getByTestId('approvals.not-run').waitFor({ timeout: 30000 });
                        await page.getByTestId('approvals.approve').click();
                    } else {
                        await navigate(page, `/inbox/approvals/${artifact}`);
                    }
                }
                stage = 'real-home-record';
                await expect.poll(async () => {
                    const request = await readAsk(artifact);
                    if (request.execution?.ok === false) return request.execution.errorCode;
                    return [request.status, request.delivery?.status].join('/');
                }, { timeout: 90000 }).toMatch(new RegExp(`^${yes ? 'executed' : 'rejected'}/(?:accepted|alreadyAccepted)$`));
                const settled = await readAsk(artifact);
                assert.deepEqual(settled.actionArgs, open.actionArgs);
                assert.equal(settled.requestInputDigest, open.requestInputDigest);
                stage = 'asking-session-result';
                await expect.poll(async () => {
                    const history = await cli('session', 'history', source);
                    return history.messages.filter(message => {
                        if (message.role !== 'user' || !message.text?.startsWith('{')) return false;
                        try {
                            const result = JSON.parse(message.text);
                            return result.artifactId === artifact && result.status === settled.status;
                        } catch { return false; }
                    }).length;
                }, { timeout: 90000 }).toBe(1);
                if (yes) {
                    stage = 'child-answer';
                    assert.equal(settled.execution?.ok, true);
                    const child = settled.execution?.result?.sessionId;
                    assert.ok(child, 'Daemon admission must return a child Session');
                    await expect.poll(async () => {
                        try {
                            const history = await cli('session', 'history', child);
                            return history.messages.filter(message => message.role === 'agent' && message.text?.includes(marker)).length;
                        } catch { return 0; }
                    }, { timeout: 90000 }).toBe(1);
                    const history = await cli('session', 'history', child);
                    assert.equal(history.messages.filter(message => message.role === 'user' && message.text === `ECHO ${marker}`).length, 1);
                } else {
                    assert.equal(settled.execution, undefined);
                }
                evidence(mode, label, 'pass', { artifact, delivery: settled.delivery.status, child: settled.execution?.result?.sessionId });
            } catch (error) {
                failures.push(label);
                evidence(mode, label, 'fail', { artifact, stage, error: String(error.message).split('\n')[0] });
                if (artifact) await readAsk(artifact).catch(() => {});
                if (close) context = await signedIn();
            } finally {
                await page?.close().catch(() => {});
            }
        }
    } finally {
        for (const context of contexts) await context.close().catch(() => {});
        for (const session of [...sessions].reverse()) {
            try {
                await cli('session', 'stop', session);
                evidence(mode, 'cleanup', 'session-stopped', { session });
            } catch (error) {
                failures.push('cleanup');
                evidence(mode, 'cleanup', 'stop-failed', { session, error: error.message });
            }
        }
    }
    assert.deepEqual(failures, [], `${mode} journeys failed`);
}

const failedModes = [];
try {
    for (const mode of ['plain', 'encrypted']) {
        try {
            await runMode(mode, config[mode]);
        } catch (error) {
            failedModes.push(mode);
            evidence(mode, 'mode', 'fail', { error: String(error.message).split('\n')[0] });
        }
    }
} finally {
    await browser.close();
}
assert.deepEqual(failedModes, []);
