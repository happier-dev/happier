import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect } from '@playwright/test';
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
import { resolveUsageMeasuredTokens } from '@happier-dev/protocol/usage/usageAggregation';
import { UsageQueryBatchResultSchema } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { USAGE_COACH_APPLY_ACTION_ID, USAGE_COACH_UNDO_ACTION_ID } from '@happier-dev/protocol/usage/usageActionIdsV1';
import {
  createUsageSessionWidgetPresets,
  createUsageWidgetPresets,
  flattenWidgetLayoutWidgetsV1,
} from '@happier-dev/protocol/widgets';
import {
  getUsageAnalyticsQueryRequestKey,
  UsageAnalyticsQueryBatchRequestSchema,
  UsageAnalyticsQueryBatchResponseSchema,
  UsageAnalyticsQueryResponseSchema,
} from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import {
  createIsolatedFakeClaudeControlShim,
  FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
  readFakeClaudeLogEvents,
} from '../fakeClaude.ts';
import {
  USAGE_SESSION_EVIDENCE_PATH,
  UsageSessionEvidenceResponseSchema,
} from '@happier-dev/protocol/usage/usageSessionEvidence';
import {
  SESSION_SYSTEM_RECORDS_PROTOCOL_HTTP_HEADER,
} from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';
import { withLiveUsageAccountLifetime } from './usageLiveAccount.mjs';
import { repoRootDir } from '../paths.ts';
import { fetchSessionV2 } from '../sessions.ts';
import { waitFor } from '../timing.ts';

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

/** The Claude boundary this journey drives. Set it before its Session starts. */
export async function prepareCoachReceiptVendor({ scratch, env }) {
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

/**
 * The mounted Usage page shows the requester Session's Coach remedy, the Session proposes it,
 * the person approves it in the App Inbox, the original receipt reopens cold (a fresh page and a
 * later Session turn) and its retained reversal is approved as Undo. An edit between a second
 * Apply and its Undo is kept, another Account reads none of the evidence, a failed refresh keeps
 * the finding and Session Usage stays keyed to its Session. Runs in either Account mode.
 */
export async function replayCoachReceipt({ home, live, label, emit, vendor, fixture }) {
  const { openMounted, capture } = live;
  const { auth, serverId, machineId, scratch, act, ownedSessions } = fixture;
  const { startPluginHostedMcpLoopbackServer } = await import(
    pathToFileURL(
      join(repoRootDir(), 'apps/cli/src/mcp/hosted/startPluginHostedMcpLoopbackServer.ts'),
    ).href
  );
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

    async function startMeasuredSession(prompts) {
      const born = SessionSpawnNewActionResultV1Schema.parse(await act(SESSION_SPAWN_NEW_ACTION_ID_V1, {
        executionTarget: { serverId, machineId }, directory: { kind: 'path', path: scratch }, terminal: { mode: 'plain' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        connectedServices: { v: 2, bindingsByServiceId: {} },
      }, true));
      assert.equal(born.type, 'success', 'session_spawn_refused');
      ownedSessions.add(born.sessionId);
      let previousTurn;
      for (const message of prompts) {
        const accepted = SessionMessageSendResultV1Schema.parse(await act(SESSION_MESSAGE_SEND_ACTION_ID_V1,
          { sessionId: born.sessionId, message, reply: 'none' }, true));
        assert.equal(accepted.status, 'accepted', 'session_turn_input_refused');
        await waitFor(async () => {
          const session = await fetchSessionV2(home.origin, auth.token, born.sessionId);
          if (session.latestTurnStatus !== 'completed' || !session.latestTurnId || session.latestTurnId === previousTurn) return false;
          previousTurn = session.latestTurnId;
          return true;
        }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, intervalMs: 1_000, context: 'native turn reached Home' });
      }
      return born.sessionId;
    }
    const prompts = ['Reply ready without calling any tools.', 'Reply again without calling any tools.'];
    const sessionId = await startMeasuredSession(prompts);
    emit('requester_native_turns_completed', { turns: prompts.length });

    // Keep the evidence range on the completed turns; later turns propose or reopen approvals.
    const query = {
      session: sessionId,
      period: { endMs: Date.now() },
      includeComparison: false,
      includeQuota: false,
      includeQuotaHistory: false,
      includeWorkEvidence: false,
    };
    let evidenceDemand;
    const mounted = await openMounted(
      '/settings/usage',
      {
        layoutId: 'coach',
        scope: JSON.stringify({ session: sessionId, period: query.period }),
      },
      ['usage-page.header'],
      { observe: page => page.on('request', observed => {
        const url = new URL(observed.url());
        if (url.origin !== home.origin || url.pathname !== USAGE_SESSION_EVIDENCE_PATH) return;
        const body = observed.postDataJSON();
        if (!evidenceDemand && body?.requests?.some(row => [row.query?.session].flat().includes(sessionId)
          || row.sessionIds?.includes(sessionId))) {
          evidenceDemand = { body, proof: observed.headers()[SESSION_SYSTEM_RECORDS_PROTOCOL_HTTP_HEADER.toLowerCase()] };
        }
      }) },
    );
    await expect(mounted.getByTestId(findingTestId)).toBeVisible({
      timeout: 120_000,
    });
    await expect(
      mounted.getByTestId(`${findingTestId}.apply`),
    ).toBeVisible();
    await capture(mounted, 'coach-finding');
    await mounted.close();
    emit('mounted_coach_recommendation_visible');

    // Same-scope foreign refusal: replay the mounted page's own Session evidence demand as the
    // requester and as another Account; only the requester's read returns private facts.
    assert(evidenceDemand, 'mounted page issued no Session evidence demand');
    const readEvidence = async token => {
      const response = await fetch(new URL(USAGE_SESSION_EVIDENCE_PATH, home), { method: 'POST', redirect: 'error',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json',
          ...(evidenceDemand.proof ? { [SESSION_SYSTEM_RECORDS_PROTOCOL_HTTP_HEADER]: evidenceDemand.proof } : {}) },
        body: JSON.stringify(evidenceDemand.body) });
      assert.equal(response.status, 200, 'session_evidence_batch_refused');
      return UsageSessionEvidenceResponseSchema.parse(await response.json()).results.find(row => row.sessionId === sessionId);
    };
    const owned = await readEvidence(auth.token);
    assert(owned?.detail?.status === 200 || owned?.workFacts, 'requester Session evidence missing');
    await withLiveUsageAccountLifetime({ home, label: `${label}-foreign`, emit }, async foreign => {
      const denied = await readEvidence(foreign.auth.token);
      assert.equal(denied?.detail?.status, 404, 'foreign Session evidence was not denied');
      assert(Object.keys(denied).every(key => key === 'sessionId' || key === 'detail'), 'foreign read received private facts');
    });
    emit('foreign_session_evidence_denied', { status: 404 });

    async function readRemedy(evidenceQuery) {
      let current;
      await waitFor(async () => {
        current = UsageQueryBatchResultSchema.parse(await act('usage.query', { queries: [evidenceQuery] }))
          .results[0]?.coach?.findings.find(row => row.detectorId === detectorId);
        return current?.remedy?.kind === 'mcp_binding';
      }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, intervalMs: 2_000, context: 'requester reads the Coach remedy' });
      assert.equal(current.remedy.bindingId, binding.id);
      assert.equal(current.remedy.enabled, false);
      return current;
    }
    const finding = await readRemedy(query);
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
    async function openReceipt(artifactId, decide, label = 'Executed') {
      const path = `/inbox/approvals/${encodeURIComponent(artifactId)}`;
      const page = await openMounted(path, {}, ['approvals.status']);
      if (decide) {
        const approve = page.getByTestId('approvals.approve');
        await expect(approve).toBeEnabled();
        await approve.click();
      }
      // Wait for a terminal status, then compare: a different outcome names itself.
      // A failed receipt repeats its status in the header.
      const status = page.getByTestId('approvals.status').filter({ visible: true }).first();
      await expect(status)
        .toHaveText(/Executed|Failed|Declined|Canceled|Not entered|Not run|Expired/u, { timeout: 65_000 })
        .catch(() => undefined);
      const settled = (await status.textContent())?.trim();
      if (!settled?.includes(label)) emit('mounted_receipt_status', { expected: label, settled });
      expect(settled).toContain(label);
      if (!decide) await capture(page, `receipt-${artifactId.slice(0, 8)}`);
      await page.close();
    }
    async function approveAndReopen(actionId, input, enabledBefore, status = 'executed') {
      const label = status === 'executed' ? 'Executed' : 'Failed';
      const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(
        await fromSession(actionId, input),
      );
      assert.equal(
        (await readBinding()).enabled,
        enabledBefore,
        'binding changed before approval',
      );
      try {
        await openReceipt(artifactId, true, label);
      } catch (error) {
        const observed = ApprovalRequestGetResultV1Schema.safeParse(
          await fromSession(APPROVAL_REQUEST_GET_ACTION_ID_V1, { artifactId }).catch(() => undefined));
        emit('receipt_settled_unexpectedly', { actionId, expected: status,
          status: observed.success ? observed.data.request.status : undefined,
          code: observed.success ? observed.data.request.execution?.errorCode : undefined });
        throw error;
      }
      emit('mounted_inbox_approved', { actionId, status });
      await openReceipt(artifactId, false, label);
      const receipt = ApprovalRequestGetResultV1Schema.parse(
        await fromSession(APPROVAL_REQUEST_GET_ACTION_ID_V1, {
          artifactId,
        }),
      );
      assert.equal(receipt.artifactId, artifactId);
      assert.equal(receipt.request.actionId, actionId);
      assert.equal(receipt.request.status, status);
      emit('original_receipt_reopened_cold', { actionId, status });
      return status === 'executed' ? receipt.request.execution?.result : receipt.request.execution;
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
    emit('signed_undo_effect', { enabled: true });

    // Repeated round with an intervening edit. Undo gave the binding a new edit stamp, so the first
    // Session's evidence no longer supports a remedy; a new Session observes the restored binding.
    // The person then turns the binding back on directly, and Undo settles as a conflict.
    const otherSessionId = await startMeasuredSession(prompts);
    const nextQuery = { ...query, session: otherSessionId, period: { endMs: Date.now() } };
    const reapply = { query: nextQuery, evidenceKey: (await readRemedy(nextQuery)).evidenceKey };
    const reapplied = UsageCoachApplyResultSchema.parse(
      await approveAndReopen(USAGE_COACH_APPLY_ACTION_ID, reapply, true),
    );
    assert(reapplied.reversal, 'Repeated Apply did not retain its reversal');
    assert.equal((await readBinding()).enabled, false);
    await act('mcp.rules.set', { items: [{ serverId: mcpServerId }],
      change: { kind: 'replace', rules: [{ target: { t: 'allMachines' }, enabled: true }] } }, true);
    const edited = await readBinding();
    assert.equal(edited.enabled, true, 'intervening edit did not re-enable the binding');
    emit('intervening_edit_applied');
    const refusal = await approveAndReopen(USAGE_COACH_UNDO_ACTION_ID,
      { ...reapply, reversal: reapplied.reversal }, true, 'failed');
    assert.equal(refusal?.ok, false);
    assert.equal(refusal?.errorCode, 'conflict', 'stale Undo must refuse with conflict');
    assert.deepEqual(await readBinding(), edited, 'refused Undo changed the edited binding');
    emit('intervening_edit_undo_refused', { code: 'conflict' });

    // Stale refresh: a live re-read that fails keeps the mounted finding and offers Retry. Once the
    // network returns, the next pushed usage fact re-reads by itself; until one does, Retry stays.
    const refreshed = await openMounted('/settings/usage', { layoutId: 'coach', scope: JSON.stringify({ session: sessionId }) },
      ['usage-page.header']);
    await expect(refreshed.getByTestId(findingTestId)).toBeVisible({ timeout: 120_000 });
    let restored = false;
    const blocked = route => restored ? route.continue() : route.abort('connectionfailed');
    const reads = url => url.origin === home.origin && url.pathname.startsWith('/v2/usage/');
    await refreshed.route(reads, blocked);
    const { latestTurnId } = await fetchSessionV2(home.origin, auth.token, sessionId);
    const accepted = SessionMessageSendResultV1Schema.parse(await act(SESSION_MESSAGE_SEND_ACTION_ID_V1,
      { sessionId, message: 'Reply once more without calling any tools.', reply: 'none' }, true));
    assert.equal(accepted.status, 'accepted', 'session_turn_input_refused');
    const retry = refreshed.getByTestId('usage-page.header.retry').or(refreshed.getByTestId('usage-page.unread.retry')).filter({ visible: true });
    await expect(retry.first()).toBeVisible({ timeout: 120_000 });
    await expect(refreshed.getByTestId(findingTestId)).toBeVisible();
    await waitFor(async () => {
      const session = await fetchSessionV2(home.origin, auth.token, sessionId);
      return session.latestTurnStatus === 'completed' && session.latestTurnId !== latestTurnId;
    }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, intervalMs: 1_000, context: 'the refreshing turn settled' });
    await expect(retry.first()).toBeVisible();
    emit('stale_refresh_retained_with_retry');
    let reread = false;
    const recovery = refreshed.waitForResponse(response => reads(new URL(response.url()))
      && response.request().method() === 'POST' && response.ok(), { timeout: 120_000 }).then(() => { reread = true; });
    recovery.catch(() => undefined);
    restored = true;
    await retry.first().click({ timeout: 15_000 }).catch(error => {
      // Retry may leave only because the page already read again; losing it while stale strands the person.
      if (!reread) throw error;
    });
    await recovery;
    await expect(retry).toHaveCount(0, { timeout: 120_000 });
    await expect(refreshed.getByTestId(findingTestId)).toBeVisible();
    await refreshed.close();
    emit('stale_refresh_recovered');

    // Session-scoped placement: the second Session gives the Account more usage than the first.
    // The first Session's own Usage page reads its scoped key in the shared batch; a signed
    // batch of the scoped and unscoped queries returns distinct keyed totals that agree.
    const batchPath = '/v2/usage/query-batch';
    const batchTotals = async (response, contentType) => {
      const chunks = contentType?.includes('application/x-ndjson')
        ? (await response.text()).split(/\r?\n/u).filter(line => line.trim()).map(line => JSON.parse(line))
        : [await response.json()];
      const totals = new Map();
      for (const chunk of chunks) {
        for (const row of UsageAnalyticsQueryBatchResponseSchema.parse(chunk).results) {
          assert(!('error' in row), 'usage batch operand refused');
          const key = getUsageAnalyticsQueryRequestKey(row.query);
          assert(!totals.has(key), 'usage batch operand repeated');
          totals.set(key, resolveUsageMeasuredTokens(row.value.totals.tokens).total);
        }
      }
      return totals;
    };
    const signedPost = (path, body) => fetch(new URL(path, home), { method: 'POST', redirect: 'error',
      headers: { authorization: `Bearer ${auth.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const onlySession = query => query.filters?.sessionIds?.length === 1 && query.filters.sessionIds[0] === sessionId;
    const sessionPath = `/session/${encodeURIComponent(sessionId)}/usage`;
    const now = Date.now();
    let mountedBatch;
    const sessionPage = await openMounted(sessionPath, { serverId, metric: 'tokens',
      scope: JSON.stringify({ period: { startMs: now - 86_400_000, endMs: now + 1_000 } }) }, ['usage-page.header'],
    { observe: page => {
      mountedBatch = page.waitForResponse(response => {
        const url = new URL(response.url());
        if (url.origin !== home.origin || url.pathname !== batchPath || response.request().method() !== 'POST') return false;
        const posted = UsageAnalyticsQueryBatchRequestSchema.safeParse(response.request().postDataJSON());
        return posted.success && posted.data.queries.some(onlySession);
      }, { timeout: 180_000 });
    } });
    const sessionBatch = await mountedBatch;
    assert(sessionBatch.ok(), 'mounted Session Usage batch refused');
    const [sessionPreset] = createUsageSessionWidgetPresets();
    const sessionValue = flattenWidgetLayoutWidgetsV1(sessionPreset.items).find(({ instance }) =>
      instance.definition.kind === 'builtin' && instance.definition.id === 'usage_session_value');
    assert(sessionValue, 'Session preset must carry the Session value widget');
    await expect(sessionPage.getByTestId(`usage-area.widget.${sessionValue.instance.id}.body`).filter({ visible: true }))
      .toBeVisible({ timeout: 120_000 });
    const scoped = UsageAnalyticsQueryBatchRequestSchema.parse(sessionBatch.request().postDataJSON()).queries.find(onlySession);
    const { sessionIds: _sessionIds, ...unscopedFilters } = scoped.filters;
    const control = { ...scoped, filters: unscopedFilters };
    const sessionKey = getUsageAnalyticsQueryRequestKey(scoped);
    const controlKey = getUsageAnalyticsQueryRequestKey(control);
    assert.notEqual(sessionKey, controlKey, 'Session scope collapsed into the Account key');
    const scalar = async query => {
      const response = await signedPost('/v2/usage/query', query);
      assert(response.ok, 'signed usage query refused');
      return resolveUsageMeasuredTokens(UsageAnalyticsQueryResponseSchema.parse(await response.json()).totals.tokens).total;
    };
    const [mountedTotals, signed, sessionTokens, controlTokens] = await Promise.all([
      batchTotals(sessionBatch, sessionBatch.headers()['content-type']),
      signedPost(batchPath, { queries: [scoped, control], includeContributions: false }),
      scalar(scoped), scalar(control),
    ]);
    assert(signed.ok, 'signed usage batch refused');
    const signedTotals = await batchTotals(signed, signed.headers.get('content-type'));
    assert(sessionTokens > 0 && controlTokens > sessionTokens, 'Account control does not discriminate the Session');
    assert.equal(mountedTotals.get(sessionKey), sessionTokens, 'mounted Session amount differs from the signed scalar');
    assert(signedTotals.size === 2 && signedTotals.get(sessionKey) === sessionTokens
      && signedTotals.get(controlKey) === controlTokens, 'signed batch keyed totals disagree');
    await capture(sessionPage, 'session-usage');
    await sessionPage.close();
    emit('session_scoped_placement_keyed', { sessionTokens, controlTokens });
  } finally {
    await endpoint.dispose();
  }
}
