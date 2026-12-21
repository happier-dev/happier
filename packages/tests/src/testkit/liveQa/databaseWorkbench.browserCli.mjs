/**
 * Capture Configure and F3 Statistics Enable on an origin-backed DBW QA bed.
 *
 * ./apps/stack/bin/hstack-exec --allow-target --target=WORKER -- \
 *   ./apps/stack/bin/hstack-exec --heavyweight-admission --class=playwright-ui --machine=worker -- \
 *   env HAPPIER_STACK_STORAGE_DIR=/worker/seat-stack-state node \
 *   --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/databaseWorkbench.browserCli.mjs \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=srv_ID --loaded-sha=OBSERVED_SHA \
 *   --daemon-stack=/worker/seat-stack-state/daemon-stack --home-stack=APP_SEAT_STACK \
 *   --app-asset=/path/to/the/served/entry.js
 *
 * Use the shared source App and its corresponding prepared daemon on the worker.
 * For an entry without a content-addressed filename, include --app-asset-sri=sha256-BASE64.
 * Use --journey=standalone-mcp-stop or --journey=standalone-mcp-statement for the F1 witnesses.
 */
import assert from 'node:assert/strict';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';

const report = (step, fields = {}) => console.log(JSON.stringify({ step, ...fields }));
const config = databaseWorkbenchConfiguration({ journey: { type: 'string', multiple: true } });
const standaloneMcpJourneys = ['standalone-mcp-stop', 'standalone-mcp-statement'];
const selectedJourneys = config.values.journey ?? [];
assert(selectedJourneys.length > 0 && selectedJourneys.every(journey => standaloneMcpJourneys.includes(journey)),
    'Select a standalone MCP Database Workbench journey');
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
    const { replayStandaloneMcpDatabase } = await import('./databaseWorkbenchStopPolicy.ts');
    await replayStandaloneMcpDatabase({
        journey, homeUrl: resources.home, serverId: homeId, machineId, accountId,
        auth: resources.auth, testDir, installationId, launchSpec: resources.spec,
        reviewed, executeAsPerson, mounted, report,
        cli: async (label, args, stdin) => unwrap(await resources.cli(label, args, stdin)),
    });
}

const failures = [];
for (const journey of selectedJourneys) {
    if (config.values['check-config']) {
        await import('./databaseWorkbenchStopPolicy.ts');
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
