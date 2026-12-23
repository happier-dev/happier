/**
 * Capture Configure on an origin-backed DBW QA bed.
 *
 * ./apps/stack/bin/hstack-exec --allow-target --target=WORKER \
 *   --heavyweight-admission --class=playwright-ui --machine=worker -- \
 *   env HAPPIER_STACK_STORAGE_DIR=/worker/seat-stack-state \
 *   TSX_TSCONFIG_PATH=apps/cli/tsconfig.runtime.json node \
 *   --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/databaseWorkbench.browserCli.mjs \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=srv_ID --loaded-sha=OBSERVED_SHA \
 *   --daemon-stack=/worker/seat-stack-state/daemon-stack --home-stack=APP_SEAT_STACK \
 *   --app-asset=/path/to/the/served/entry.js
 *
 * Use the shared source App and its corresponding prepared daemon on the worker.
 * For an entry without a content-addressed filename, include --app-asset-sri=sha256-BASE64.
 * Select cases with --journey=capture-default or --journey=capture-ask.
 * Use --journey=standalone-mcp-stop or --journey=standalone-mcp-statement for the F1 witnesses.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createLocalServiceActionConfirmationNonceV1, LocalServiceActionResultV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import { LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1 } from '@happier-dev/protocol/local/services/actionIdsV1';
import { DaemonLocalServiceLauncherStartResponseV1Schema, LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { waitFor } from '../timing.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';
import { turnOnSelectedWorkbenchCapture } from './databaseWorkbench.mountedCapture.mjs';

const report = (step, fields = {}) => console.log(JSON.stringify({ step, ...fields }));
const config = databaseWorkbenchConfiguration({ journey: { type: 'string', multiple: true } });
const journeys = ['capture-default', 'capture-ask'];
const standaloneMcpJourneys = ['standalone-mcp-stop', 'standalone-mcp-statement'];
const selectedJourneys = config.values.journey ?? [];
assert(selectedJourneys.length > 0 && selectedJourneys.every(journey =>
    journeys.includes(journey) || standaloneMcpJourneys.includes(journey)), 'Select a Database Workbench journey');
assert.equal(new Set(selectedJourneys).size, selectedJourneys.length, 'Select each journey once');
assert.match(config.values['home-id'] ?? '', /^srv_[A-Za-z0-9_-]+$/u);

function unwrap(value) {
    return value?.liveExecution?.result ?? value?.execution?.result ?? value?.value ?? value?.result ?? value;
}

async function replay(journey, resources) {
    const { homeId, signed, accountId, testDir, browserStep, invokeAction, installationId } = resources;
    const { machineId } = signed;
    report('bed', { app: config.app, homeId, sha: config.values['loaded-sha'], journey, accountId, machineId });
    const action = async (id, input, onMachine, wait = false) => unwrap(await resources.action(id, input, { onMachine, change: true, wait }));
    const reviewed = (id, input, onMachine = true, wait = false) => resources.reviewed(id, action(id, input, onMachine, wait), args =>
        Object.entries(input).every(([key, value]) => value === null || typeof value === 'object' || args?.[key] === value));
    let restored = false;
    const mounted = exercise => browserStep(async (page, open) => {
        if (!restored) {
            await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
            restored = true;
        }
        await exercise(page, open);
    }, { restoreAccount: !restored });
    async function executeAsPerson(id, input) {
        const response = await invokeAction(id, input, { onMachine: false, change: true });
        const value = unwrap(response.data);
        if (response.ok && value?.ok !== false) return { ok: true, result: value };
        const failure = parseActionExecuteFailure(value);
        if (failure) return failure;
        const errorCode = response.error?.code ?? value?.errorCode ?? 'fixture_action_refused';
        return { ok: false, errorCode, error: errorCode };
    }
    if (standaloneMcpJourneys.includes(journey)) {
        const { replayStandaloneMcpDatabase } = await import('./databaseWorkbenchStopPolicy.ts');
        await replayStandaloneMcpDatabase({
            journey, homeUrl: resources.home, serverId: homeId, machineId, accountId,
            auth: resources.auth, testDir, installationId, launchSpec: resources.spec,
            reviewed, executeAsPerson, mounted, report,
            cli: async (label, args, stdin) => unwrap(await resources.cli(label, args, stdin)),
        });
        return;
    }
    const root = join(testDir, 'project');
    const serviceName = 'capture-probe';
    const readinessFile = join(root, 'capture-probe.ready');
    const asksFirst = journey === 'capture-ask';
    await mkdir(join(root, '.happier'), { recursive: true });
    await writeFile(join(root, 'capture-probe.cjs'), `const id = require('node:crypto').randomUUID();
const { writeFileSync } = require('node:fs');
const http = require('node:http');
http.createServer((_request, response) => response.end(id)).listen(Number(process.env.PORT), '127.0.0.1', () => {
    writeFileSync(${JSON.stringify(readinessFile)}, id);
});\n`);
    await writeFile(join(root, '.happier/project.json'), JSON.stringify({ version: 1,
        services: { [serviceName]: { source: { kind: 'command', command: `${JSON.stringify(process.execPath)} capture-probe.cjs` }, runtime: { portSlot: 0 } } },
        worktreePorts: { enabled: true, slots: 1 },
    }));
    const opened = OpenProjectResultV1Schema.parse(await reviewed('projects.open', { serverId: homeId, machineId,
        source: { kind: 'folder', path: root }, materialization: { kind: 'attach' } }));
    assert(opened.kind === 'opened', 'Project Open did not attach the fixture folder');
    const workspaceId = opened.workspace.workspaceId;
    async function snapshot() {
        const value = await action('localServices.launcher.snapshot', { machineId, workspaceRoot: root }, true);
        return LocalServiceLauncherSnapshotV1Schema.parse(value?.snapshot ?? value);
    }
    const selected = (await snapshot()).targets.find(row => {
        const selection = row.declaration?.selection;
        return selection?.kind === 'manifest' && selection.name === serviceName;
    });
    assert(selected?.workspace && selected.declaration, 'The fixture project must publish its selected service');
    const current = async () => (await snapshot()).targets.find(row => row.id === selected.id);
    const cleanupService = async () => {
        const row = await current();
        if (row?.sourceClass?.kind !== 'managed_service') return;
        const request = { requestId: randomUUID(), action: 'stop_managed', target: {
            kind: 'managed_service', machineId, managedServiceId: row.sourceClass.managedServiceId,
            workspaceId, declaration: row.declaration, cwd: root,
        }, force: false, confirmationNonce: 'fixture' };
        const stopped = LocalServiceActionResultV1Schema.parse(await reviewed('localServices.actions.stopManaged', { ...request,
            confirmationNonce: createLocalServiceActionConfirmationNonceV1(request) }));
        assert.equal(stopped.requestId, request.requestId);
        assert.equal(stopped.status, 'succeeded', stopped.reasonCode);
        report('capture-selected-service-stopped', { journey, selectedService: serviceName });
    };
    let failed = false;
    try {
        const started = DaemonLocalServiceLauncherStartResponseV1Schema.parse(await reviewed(LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1,
            { machineId, targetId: selected.id, workspace: selected.workspace, declaration: selected.declaration }));
        assert.equal(started.status, 'succeeded');
        async function processMarker() {
            const value = await readFile(readinessFile, 'utf8').catch(error => {
                if (error?.code === 'ENOENT') return '';
                throw error;
            });
            return /^[a-f0-9-]{36}$/u.test(value) ? value : null;
        }
        let initial = null;
        await waitFor(async () => Boolean(initial = await processMarker()), {
            context: 'selected managed Capture service starts', failFast: true,
        });
        if (asksFirst) {
            const policy = { actionId: ACTION_INVOKE_ACTION_ID_V1, audience: 'ui', mode: 'ask_first' };
            const applied = await reviewed('actions.policy.set', policy, false);
            assert.equal(applied.actionId, policy.actionId);
            assert.equal(applied.audience, policy.audience);
            assert.equal(applied.mode, policy.mode);
        }
        await mounted(async (page, open) => {
            let consentAt;
            const openServices = async (path, params) => {
                try {
                    await open(path, params, () => page.getByTestId('project-services-screen').waitFor({ state: 'visible' }));
                } catch (error) {
                    const landmarks = await page.locator('[data-testid]:visible').evaluateAll(elements => elements
                        .map(element => element.getAttribute('data-testid'))
                        .filter(id => /^(?:project-services|project-cockpit|settings|auth|sign-in|workspace)/u.test(id ?? ''))
                        .slice(0, 20)).catch(() => []);
                    report('capture-project-services-not-mounted', { journey, path: new URL(page.url()).pathname, landmarks });
                    throw error;
                }
            };
            await turnOnSelectedWorkbenchCapture({
                page, open: openServices, workspaceId, serviceName, restartCommand: 'capture-probe.cjs',
                initial, processMarker, asksFirst,
                report(step, fields) {
                    if (step === 'capture-review-accepted') consentAt = performance.now();
                    const elapsed = step === 'capture-selected-service-restarted' && consentAt !== undefined
                        ? { consentToListeningMs: Math.round(performance.now() - consentAt) } : {};
                    report(step, { journey, ...fields, ...elapsed });
                },
            });
        });
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        try {
            await cleanupService();
        } catch (error) {
            report('fixture-service-cleanup-failed', { name: error instanceof Error ? error.name : 'unknown' });
            if (!failed) throw error;
        }
    }
}

const failures = [];
for (const journey of selectedJourneys) {
    if (config.values['check-config']) {
        if (standaloneMcpJourneys.includes(journey)) await import('./databaseWorkbenchStopPolicy.ts');
        report('configuration-ok', { journey });
        continue;
    }
    try {
        await withDatabaseWorkbenchAccount(config, resources => replay(journey, resources));
        report('journey-passed', { journey });
    } catch (error) {
        failures.push(new Error(`${journey} failed`, { cause: error }));
    }
}
if (failures.length) throw new AggregateError(failures, 'Database Workbench mounted replay failed');
