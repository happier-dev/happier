import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium, expect } from '@playwright/test';
import {
  APPROVAL_REQUEST_GET_ACTION_ID_V1,
  SESSION_MESSAGE_SEND_ACTION_ID_V1,
  SESSION_SPAWN_NEW_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import {
  ActionApprovalRequestCreatedResultSchema,
  ActionExecuteResultSchema,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/actionSchemasV1';
import {
  formatMcpToolWireNameV1,
  normalizeMcpServerWireKeyV1,
} from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import {
  UsageCoachApplyResultSchema,
  UsageCoachUndoResultSchema,
} from '@happier-dev/protocol/usage/coach/coachActions';
import { UsageQueryBatchResultSchema } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import {
  USAGE_COACH_APPLY_ACTION_ID,
  USAGE_COACH_UNDO_ACTION_ID,
} from '@happier-dev/protocol/usage/usageActionIdsV1';
import {
  createUsageWidgetPresets,
  flattenWidgetLayoutWidgetsV1,
} from '@happier-dev/protocol/widgets';
import {
  createIsolatedFakeClaudeControlShim,
  FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
  readFakeClaudeLogEvents,
} from '../../../src/testkit/fakeClaude.ts';
import { withLiveUsageAccount } from '../../../src/testkit/liveQa/usageLiveAccount.mjs';
import { startWorkerBrowser } from '../../../src/testkit/liveQa/usageLiveBrowser.mjs';
import { repoRootDir } from '../../../src/testkit/paths.ts';
import { fetchSessionV2 } from '../../../src/testkit/sessions.ts';
import { waitFor } from '../../../src/testkit/timing.ts';
import { buildAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts';
import { waitForAuthenticatedRouteUi } from '../../../src/testkit/uiE2e/pageNavigation.ts';
import { installAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts';

// Mounted Coach receipt journey: the mounted Usage page shows the requester Session's Coach
// remedy, the Session proposes it, the person approves it in the App Inbox, the original
// receipt reopens cold (a fresh page and a later Session turn) and its retained reversal is
// approved as Undo. Signed MCP binding reads witness both effects. Runs in E2EE or Plain.
const { values } = parseArgs({
  options: {
    'app-url': { type: 'string' },
    'home-url': { type: 'string' },
    'app-sha': { type: 'string' },
    'home-sha': { type: 'string' },
    'account-mode': { type: 'string', default: 'e2ee' },
  },
});
const app = new URL(values['app-url']);
const home = new URL(values['home-url']);
const accountMode = values['account-mode'];
assert(accountMode === 'e2ee' || accountMode === 'plain');
assert.equal(home.protocol, 'https:');
for (const url of [app, home])
  assert(!url.username && !url.password && url.href === `${url.origin}/`);
assert.match(values['app-sha'], /^[0-9a-f]{40}$/u);
assert.match(values['home-sha'], /^[0-9a-f]{40}$/u);
const label = `usage-coach-receipt-${accountMode}-${randomUUID()}`;
const started = performance.now();
const emit = (step, facts = {}) =>
  console.log(
    JSON.stringify({
      step,
      atS: Number(((performance.now() - started) / 1000).toFixed(3)),
      ...facts,
    }),
  );
const mcpName = 'docs';
const mcpTool = 'ext.coach-fixture.find';
const detectorId = 'mcp_overhead';

const coachPreset = createUsageWidgetPresets().find(
  (preset) => preset.id === 'coach',
);
const coachWidget =
  coachPreset &&
  flattenWidgetLayoutWidgetsV1(coachPreset.items).find(
    ({ instance }) =>
      instance.definition.kind === 'builtin' &&
      instance.definition.id === 'usage_coach',
  );
assert(coachWidget, 'Coach preset must carry the Coach widget');
const findingTestId = `usage-area.widget.${coachWidget.instance.id}.body.finding.${detectorId}`;

const repo = repoRootDir();
const source = (path) => import(pathToFileURL(join(repo, path)).href);
const { prepareCliSourceNativeCustody } = await source(
  'apps/stack/scripts/utils/dev_targets/native_custody_preparation.mjs',
);
const { startPluginHostedMcpLoopbackServer } = await source(
  'apps/cli/src/mcp/hosted/startPluginHostedMcpLoopbackServer.ts',
);
await prepareCliSourceNativeCustody(repo, process.env, {
  sessionTargets: false,
});
emit('host_native_session_custody_ready');

const version = await fetch(new URL('/v1/version', home), {
  redirect: 'error',
});
assert.equal(version.status, 200, 'Usage Home version unavailable');
const { source_sha: homeSha } = await version.json();
assert.equal(
  homeSha,
  values['home-sha'],
  'Usage Home revision is not the named cut',
);

async function prepareDaemon({ scratch, env }) {
  const vendor = await createIsolatedFakeClaudeControlShim({
    testDir: scratch,
    scenario: 'permission-prompt-mcp',
    captureEnvironmentKeys: [],
    logFullStdin: false,
    mcpAskTool: formatMcpToolWireNameV1(
      normalizeMcpServerWireKeyV1(mcpName),
      mcpTool,
    ),
  });
  Object.assign(env, {
    HAPPIER_CLAUDE_PATH: vendor.executablePath,
    HAPPIER_CLAUDE_CONFIG_DIR: vendor.configDir,
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
    ANTHROPIC_API_KEY: 'synthetic-only',
  });
  return vendor;
}

const browserLease = await startWorkerBrowser(label, app);
emit('worker_browser_ready', { target: browserLease.endpoint.target });
let browser;
let primary;
try {
  browser = await chromium.connectOverCDP(browserLease.endpoint.cdpHttpUrl);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'en-US',
  });
  let snapshot;
  const freshPage = async () => {
    const page = await context.newPage();
    await installAuthBootstrapStorageSnapshot(page, snapshot);
    return page;
  };
  const appUrl = (pathname, params = {}) => {
    const url = new URL(pathname, app);
    url.search = new URLSearchParams({
      server: home.origin,
      happier_hmr: '0',
      happier_storage_scope: label,
      ...params,
    });
    return url.href;
  };
  async function openMounted(pathname, params, requiredTestIds) {
    const page = await freshPage();
    const target = appUrl(pathname, params);
    const document = await page.goto(target, { waitUntil: 'domcontentloaded' });
    assert(document?.ok(), 'mounted_document_not_ok');
    try {
      await waitForAuthenticatedRouteUi({
        page,
        expectedPathname: pathname,
        targetUrl: target,
        requiredTestIds,
        timeoutMs: 180_000,
      });
    } catch (error) {
      const shown = await page.locator('[data-testid]').evaluateAll(nodes =>
        [...new Set(nodes.map(node => node.getAttribute('data-testid')))].slice(0, 40)).catch(() => []);
      emit('mounted_route_unready', { expected: pathname, observed: new URL(page.url()).pathname, shown });
      throw error;
    }
    return page;
  }

  // Plain Accounts are created through the App's own mode switch before the Machine enrolls.
  async function prepareAccount({ auth, serverId, request }) {
    snapshot = buildAuthBootstrapStorageSnapshot({
      auth,
      serverUrl: home.origin,
      serverIdentityId: serverId,
      mode: 'dataKey',
      storageScope: label,
    });
    if (accountMode === 'e2ee') return;
    const page = await openMounted('/settings/account/security', {}, [
      'settings-account-encryption-mode',
    ]);
    const row = page.getByTestId('settings-account-encryption-mode');
    const toggle = row.getByRole('switch').or(row.and(page.getByRole('switch')));
    await expect(toggle).toHaveAttribute('aria-checked', 'true', {
      timeout: 120_000,
    });
    await expect(toggle).toBeEnabled({ timeout: 120_000 });
    const migrated = page.waitForResponse(
      (response) =>
        new URL(response.url()).origin === home.origin &&
        new URL(response.url()).pathname === '/v1/account/encryption/migrate' &&
        response.request().method() === 'POST',
      { timeout: 120_000 },
    );
    void migrated.catch(() => undefined);
    await toggle.click();
    const confirm = page
      .getByTestId('actions.confirmation-review.decision-approve')
      .or(page.getByTestId('web-modal-confirm'))
      .filter({ visible: true });
    await confirm.first().click({ timeout: 60_000 });
    const response = await migrated;
    assert.equal(response.status(), 200, 'plain_conversion_refused');
    assert.equal((await response.json()).mode, 'plain');
    await page.close();
    assert.equal(
      (await (await request('/v1/account/encryption')).json()).mode,
      'plain',
      'signed_plain_readback',
    );
    // A Plain Account has no data key; later pages sign in with the token alone.
    snapshot = buildAuthBootstrapStorageSnapshot({
      auth,
      serverUrl: home.origin,
      serverIdentityId: serverId,
      mode: 'tokenOnly',
      storageScope: label,
    });
    emit('mounted_plain_conversion_settled');
  }

  await withLiveUsageAccount(
    { app, home, label, emit, prepareDaemon, prepareAccount },
    async ({
      auth,
      serverId,
      machineId,
      scratch,
      act,
      prepared: vendor,
      ownedSessions,
      request,
    }) => {
      assert.equal(
        (await (await request('/v1/account/encryption')).json()).mode,
        accountMode,
        'account_mode_mismatch',
      );
      emit('disposable_account_ready', { mode: accountMode });
      const endpoint = await startPluginHostedMcpLoopbackServer({
        pluginId: 'coach-fixture',
        spec: {
          id: mcpName,
          name: 'Docs',
          transport: {
            kind: 'hosted',
            exposure: { kind: 'loopbackHttp', requested: true },
          },
          hosted: {
            tools: [
              {
                name: mcpTool,
                inputSchema: { type: 'object' },
                handler: async () => ({
                  content: [{ type: 'text', text: 'Documentation' }],
                }),
              },
            ],
          },
        },
      });
      try {
        const catalog = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1[
          'mcp.servers.list'
        ].parse(await act('mcp.servers.list', {}));
        assert.equal(catalog.status, 'ready', 'coach_catalog_unavailable');
        const mcpServerId = randomUUID();
        await act(
          'mcp.servers.create',
          {
            expectedRevision: catalog.revision,
            entries: [
              {
                entry: {
                  id: mcpServerId,
                  name: mcpName,
                  title: 'Docs',
                  transport: 'http',
                  env: {},
                  createdAt: Date.now(),
                  updatedAt: Date.now(),
                  tools: { default: 'allow_all', overrides: {} },
                  remote: {
                    url: endpoint.endpoint.url,
                    headers: {
                      authorization: {
                        t: 'literal',
                        v: endpoint.endpoint.headers.authorization,
                      },
                    },
                  },
                },
                where: {
                  kind: 'replace',
                  rules: [{ target: { t: 'allMachines' }, enabled: true }],
                },
              },
            ],
          },
          true,
        );
        const readBinding = async () => {
          const value = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1[
            'mcp.servers.read'
          ].parse(await act('mcp.servers.read', { serverId: mcpServerId }));
          assert(
            value.status === 'present' && value.bindings.length === 1,
            'Expected one persisted MCP binding',
          );
          return value.bindings[0];
        };
        const binding = await readBinding();
        assert.equal(binding.enabled, true);

        const born = SessionSpawnNewActionResultV1Schema.parse(
          await act(
            SESSION_SPAWN_NEW_ACTION_ID_V1,
            {
              executionTarget: { serverId, machineId },
              directory: { kind: 'path', path: scratch },
              terminal: { mode: 'plain' },
              agentTarget: {
                kind: 'agent',
                identity: {
                  pluginId: 'happier.agent.claude',
                  localId: 'claude',
                },
              },
              connectedServices: { v: 2, bindingsByServiceId: {} },
            },
            true,
          ),
        );
        assert.equal(born.type, 'success', 'session_spawn_refused');
        const { sessionId } = born;
        ownedSessions.add(sessionId);
        emit('requester_session_started');

        let previousTurn;
        for (const prompt of [
          'Reply ready without calling any tools.',
          'Reply again without calling any tools.',
        ]) {
          const accepted = SessionMessageSendResultV1Schema.parse(
            await act(
              SESSION_MESSAGE_SEND_ACTION_ID_V1,
              { sessionId, message: prompt, reply: 'none' },
              true,
            ),
          );
          assert.equal(
            accepted.status,
            'accepted',
            'session_turn_input_refused',
          );
          await waitFor(
            async () => {
              const session = await fetchSessionV2(
                home.origin,
                auth.token,
                sessionId,
              );
              if (
                session.latestTurnStatus !== 'completed' ||
                !session.latestTurnId ||
                session.latestTurnId === previousTurn
              )
                return false;
              previousTurn = session.latestTurnId;
              return true;
            },
            {
              timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
              intervalMs: 1_000,
              context: 'requester native turn reached Home',
            },
          );
        }
        emit('requester_native_turns_completed', { turns: 2 });

        // Keep the evidence range on the completed turns; later turns propose or reopen approvals.
        const query = {
          session: sessionId,
          period: { endMs: Date.now() },
          includeComparison: false,
          includeQuota: false,
          includeQuotaHistory: false,
          includeWorkEvidence: false,
        };
        const mounted = await openMounted(
          '/settings/usage',
          {
            layoutId: 'coach',
            scope: JSON.stringify({ session: sessionId, period: query.period }),
          },
          ['usage-page.header'],
        );
        await expect(mounted.getByTestId(findingTestId)).toBeVisible({
          timeout: 120_000,
        });
        await expect(
          mounted.getByTestId(`${findingTestId}.apply`),
        ).toBeVisible();
        await mounted.close();
        emit('mounted_coach_recommendation_visible');

        let finding;
        await waitFor(
          async () => {
            finding = UsageQueryBatchResultSchema.parse(
              await act('usage.query', { queries: [query] }),
            ).results[0]?.coach?.findings.find(
              (row) => row.detectorId === detectorId,
            );
            return finding !== undefined;
          },
          {
            timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
            intervalMs: 2_000,
            context: 'requester reads the same Coach remedy',
          },
        );
        assert.equal(
          finding.remedy?.kind,
          'mcp_binding',
          'coach_remedy_missing',
        );
        assert.equal(finding.remedy.bindingId, binding.id);
        assert.equal(finding.remedy.enabled, false);
        const apply = { query, evidenceKey: finding.evidenceKey };

        async function fromSession(actionId, input) {
          const requestId = randomUUID();
          const admitted = SessionMessageSendResultV1Schema.parse(
            await act(
              SESSION_MESSAGE_SEND_ACTION_ID_V1,
              {
                sessionId,
                message: `SESSION_MCP_ACTION_JSON:${JSON.stringify({ requestId, actionId, input })}`,
                reply: 'none',
              },
              true,
            ),
          );
          assert.equal(
            admitted.status,
            'accepted',
            'requester_turn_not_admitted',
          );
          let event;
          await waitFor(
            async () => {
              event = (await readFakeClaudeLogEvents(vendor.logPath)).find(
                (row) =>
                  row.type === 'session_mcp_action_result' &&
                  row.requestId === requestId,
              );
              return Boolean(event);
            },
            {
              timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
              intervalMs: 1_000,
              context: `requester Session MCP ${actionId}`,
            },
          );
          const result = ActionExecuteResultSchema.parse(event.result);
          if (!result.ok) {
            emit('requester_session_action_refused', {
              actionId,
              code: result.errorCode,
            });
            throw new Error(`Requester Session ${actionId} refused`);
          }
          return result.result;
        }
        async function openReceipt(artifactId, decide) {
          const path = `/inbox/approvals/${encodeURIComponent(artifactId)}`;
          const page = await openMounted(path, {}, ['approvals.status']);
          if (decide) {
            const approve = page.getByTestId('approvals.approve');
            await expect(approve).toBeEnabled();
            await approve.click();
          }
          await expect(
            page
              .getByTestId('approvals.status')
              .filter({ hasText: 'Executed' }),
          ).toBeVisible({ timeout: 65_000 });
          await page.close();
        }
        async function approveAndReopen(actionId, input, enabledBefore) {
          const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(
            await fromSession(actionId, input),
          );
          assert.equal(
            (await readBinding()).enabled,
            enabledBefore,
            'binding changed before approval',
          );
          await openReceipt(artifactId, true);
          emit('mounted_inbox_approved', { actionId });
          await openReceipt(artifactId, false);
          const receipt = ApprovalRequestGetResultV1Schema.parse(
            await fromSession(APPROVAL_REQUEST_GET_ACTION_ID_V1, {
              artifactId,
            }),
          );
          assert.equal(receipt.artifactId, artifactId);
          assert.equal(receipt.request.actionId, actionId);
          assert.equal(receipt.request.status, 'executed');
          emit('original_receipt_reopened_cold', { actionId });
          return receipt.request.execution?.result;
        }

        const applied = UsageCoachApplyResultSchema.parse(
          await approveAndReopen(USAGE_COACH_APPLY_ACTION_ID, apply, true),
        );
        assert(applied.reversal, 'Reopened Apply did not retain its reversal');
        assert.deepEqual(
          { ...(await readBinding()), updatedAt: binding.updatedAt },
          { ...binding, enabled: false },
        );
        emit('signed_apply_effect', { enabled: false });
        const undone = UsageCoachUndoResultSchema.parse(
          await approveAndReopen(
            USAGE_COACH_UNDO_ACTION_ID,
            { ...apply, reversal: applied.reversal },
            false,
          ),
        );
        assert.equal(undone.evidenceKey, finding.evidenceKey);
        assert.deepEqual(
          { ...(await readBinding()), updatedAt: binding.updatedAt },
          binding,
        );
        emit('signed_undo_effect', {
          enabled: true,
          mode: accountMode,
          homeSha,
          appSha: values['app-sha'],
        });
      } finally {
        await endpoint.dispose();
      }
    },
  );
  emit('usage_coach_receipt_journey_passed', { mode: accountMode });
} catch (error) {
  primary = error;
  throw error;
} finally {
  const closed = await Promise.allSettled([
    browser?.close(),
    browserLease.close(),
  ]);
  if (closed.some((result) => result.status === 'rejected')) {
    emit('fixture_retirement_failed', { owner: 'worker_browser' });
    if (!primary) process.exitCode = 1;
  }
}
