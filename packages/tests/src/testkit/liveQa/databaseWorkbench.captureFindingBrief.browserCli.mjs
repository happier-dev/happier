/**
 * F2. Run with the signed DBW browser harness against a matched App, Home and daemon,
 * using the standard Playwright admission and a Docker-capable worker.
 *
 * ./apps/stack/bin/hstack-exec --allow-target --target=WORKER -- \
 *   ./apps/stack/bin/hstack-exec --heavyweight-admission --class=playwright-ui --require-inherited -- \
 *   env HAPPIER_STACK_STORAGE_DIR=/absolute/worker/stack-state TSX_TSCONFIG_PATH=apps/cli/tsconfig.runtime.json node \
 *   --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/databaseWorkbench.captureFindingBrief.browserCli.mjs --bed-url=https://APP \
 *   --home-url=https://HOME --home-id=srv_ID --home-stack=APP_SEAT_STACK --loaded-sha=OBSERVED_SHA \
 *   --daemon-stack=/absolute/daemon-stack --app-asset=OBSERVED_PATH --app-asset-sri=OBSERVED_SRI
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionPolicyOutputSchemas } from '@happier-dev/protocol/actions/actionPolicyActionFamily';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { projectTranscriptBodySemanticContent } from '@happier-dev/protocol/sessions/messages/transcriptBodySemanticProjection';
import { buildDatabaseFindingBriefV1 } from '../../../../plugins/database-workbench/src/insights/brief.ts';
import { parseMcpActionExecuteResult } from '../externalMcp.ts';
import { attestDatabaseWorkbenchRuntime, databaseWorkbenchConfiguration } from './databaseWorkbench.browserCliHarness.mjs';
import { withFindingBriefCapture } from './databaseWorkbenchFindingBriefCapture.mjs';
import { CAPTURE_BUILD_MCP_PROMPT, replayFindingBriefSession } from './databaseWorkbenchFindingBriefSession.mjs';
import { databaseWorkbenchFrameBasis, databaseWorkbenchFrames } from './databaseWorkbenchFrames.ts';
import { captureDatabaseWorkbenchQueriesGallery } from './databaseWorkbenchGallery.ts';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';

// --gallery takes the Queries frames instead of sending a brief.
const config = databaseWorkbenchConfiguration({ gallery: { type: 'boolean' } });
const report = (step, fields = {}) => console.log(JSON.stringify({ step, ...fields }));
const buildActionId = DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1;

async function verifyInternalMcpBuild({ invoke, sessionId, input, expected }) {
    const request = { actionId: buildActionId, input };
    const localId = randomUUID();
    const replied = SessionMessageSendResultV1Schema.parse(await invoke(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
        sessionId, localId, reply: 'wait', timeoutSeconds: 65,
        message: CAPTURE_BUILD_MCP_PROMPT + JSON.stringify(request),
    }));
    assert.equal(replied.status, 'replied');
    assert.equal(replied.localId, localId);
    assert.equal(replied.outcome.kind, 'answer');

    const transcript = await invoke(SESSION_TRANSCRIPT_GET_ACTION_ID_V1, {
        sessionId, roles: ['assistant'], limit: 20, includeTools: true,
        includeRaw: true, includeStructuredPayload: true, maxRawPayloadChars: null,
    });
    const messages = transcript.items.map(row => ({
        truncated: row.rawTruncated,
        semantic: projectTranscriptBodySemanticContent(row.raw),
    }));
    const calls = messages.flatMap(({ semantic }) => semantic?.toolCalls ?? [])
        .filter(call => call.name === 'action_execute' || call.input?._acp?.title === 'action_execute');
    const callIds = new Set(calls.map(call => call.callId));
    assert.equal(callIds.size, 1, 'The selected Session ran one internal Action tool');
    for (const { input: observed } of calls) {
        assert.equal(observed.actionId, request.actionId);
        assert.deepEqual(observed.input, request.input);
    }
    const results = messages.flatMap(({ truncated, semantic }) => (semantic?.toolResults ?? [])
        .filter(result => callIds.has(result.callId)).map(result => ({ result, truncated })));
    assert.equal(results.length, 1, 'The internal Build has one correlated result');
    const [{ result, truncated }] = results;
    assert(!truncated, 'The transcript retained the full internal Build result');
    const outcome = parseMcpActionExecuteResult({
        content: Array.isArray(result.output) ? result.output : result.output?.content,
        isError: result.isError || result.output?.isError,
    });
    assert(outcome.ok, outcome.errorCode);
    assert.deepEqual(outcome.result.brief, expected);
    report('r22-f2-internal-mcp', { sameSelectedFinding: true, verification: true, oneToolCall: true });
}

async function exercise(resources, { root, databaseTarget, captureFinding, invoke, reviewed }) {
    const { finding, captureSelection } = await captureFinding();
    const input = { captureSelection };
    const expected = buildDatabaseFindingBriefV1(finding);
    const built = await invoke(buildActionId, input);
    assert.equal(built.ok, true, 'Signed public Worktree Build succeeded');
    assert.deepEqual(built.brief, expected);
    const evidence = JSON.parse(built.brief.evidence.items[0].text);
    assert.equal(evidence.currentDetail.evidenceIdentity, captureSelection.findingId);
    assert.equal(evidence.verification.readBefore.input.traceId, captureSelection.traceId);
    assert.deepEqual(evidence.verification.readBefore.input.databaseTarget, databaseTarget);
    assert.deepEqual(evidence.verification.readBefore.input.page, captureSelection.page);
    report('r22-f2-public-build', { sameSelectedFinding: true, verification: true });

    const grant = { actionId: buildActionId, audience: 'mcp' };
    const applied = ActionPolicyOutputSchemas['actions.policy.set'].parse(
        await reviewed('actions.policy.set', { ...grant, mode: 'allowed' }, false),
    );
    assert.equal(applied.actionId, grant.actionId);
    assert.equal(applied.audience, grant.audience);
    assert.equal(applied.mode, 'allowed');
    const stored = ActionPolicyOutputSchemas['actions.policy.get'].parse(
        await invoke('actions.policy.get', grant, { onMachine: false }),
    );
    assert.equal(stored.mode, 'allowed');

    await replayFindingBriefSession(resources, {
        root, databaseTarget, expected, invoke, report,
        edit: ' DBW managed Mac receipt for the selected Finding.',
        selectFinding: async page => {
            await page.getByRole('tab', { name: 'Queries', exact: true }).click();
            await page.getByTestId('telemetry.capture.queryGroups').getByLabel(/Likely N\+1, (?:GET )?\/orders$/).click();
        },
        mcp: { actionId: buildActionId, verify: sessionId => verifyInternalMcpBuild({ invoke, sessionId, input, expected }) },
    });
}

async function captureQueries(resources, { databaseTarget, captureFinding }) {
    for (let request = 0; request < 2; request++) await captureFinding();
    await resources.browserStep(async (page, open) => {
        await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
        page.setDefaultTimeout(45_000);
        const frames = databaseWorkbenchFrames(databaseWorkbenchFrameBasis(config, resources.capture));
        await captureDatabaseWorkbenchQueriesGallery({ page, frames, target: databaseTarget,
            open: async path => { assert((await open(path))?.ok()); } });
        await attestDatabaseWorkbenchRuntime(config);
        frames.finish();
    }, { restoreAccount: true });
}

if (config.values['check-config']) {
    report('capture-finding-brief-config-ready', { revision: config.values['loaded-sha'] });
} else if (config.values.gallery) {
    await withFindingBriefCapture(config, captureQueries, { orderCount: 24 });
} else {
    await withFindingBriefCapture(config, exercise);
}
