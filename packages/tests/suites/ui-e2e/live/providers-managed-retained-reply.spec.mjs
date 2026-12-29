import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { access, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

// Run through hstack-exec from the installed checkout. Supply a disposable,
// signed CLI Home with a current Session and pipe its pairing input.
// --copilot-interrupt-session runs Allow once in the main Session and
// Interrupt in a separate fresh Session on the same Account and Machine.
// --cursor-billing requires a fresh native Cursor Luna Session on a disposable
// Account whose provider refuses the turn until a payment method is added.
const repo = pathToFileURL(`${resolve('.')}/`);
const { values } = parseArgs({ options: {
  app: { type: 'string' }, home: { type: 'string' }, 'canonical-home': { type: 'string' },
  stack: { type: 'string' }, 'cli-entry': { type: 'string' }, 'cli-home': { type: 'string' },
  session: { type: 'string' }, machine: { type: 'string' }, model: { type: 'string' },
  'browser-target': { type: 'string' }, 'app-revision': { type: 'string' }, 'check-config': { type: 'boolean' },
  resume: { type: 'boolean' }, replay: { type: 'boolean' }, 'mounted-first': { type: 'boolean' }, account: { type: 'string' }, 'confirm-home-alias': { type: 'boolean' },
  steer: { type: 'boolean' },
  'fx-controls': { type: 'boolean' }, 'fixture-directory': { type: 'string' },
  'copilot-interrupt-session': { type: 'string' },
  'agent-mcp': { type: 'boolean' }, 'agent-session': { type: 'string' }, effort: { type: 'boolean' }, 'cursor-billing': { type: 'boolean' },
} });

let stage = 'preflight';
if (values['check-config']) {
  console.log('providers-managed-retained-reply');
} else {
  try {
    await runJourney();
  } catch (error) {
    console.error(`providers-managed-retained-reply stage=${stage}`);
    throw error;
  }
}

async function runJourney() {
  const app = new URL(values.app);
  const home = new URL(values.home);
  const canonicalHome = new URL(values['canonical-home'] ?? home);
  const cursorBilling = values['cursor-billing'] === true;
  for (const endpoint of [app, home]) {
    const localBrowserBed = cursorBilling && endpoint.protocol === 'http:'
      && (endpoint.hostname === '127.0.0.1' || endpoint.hostname === 'localhost' || endpoint.hostname.endsWith('.localhost'));
    assert.ok(endpoint.protocol === 'https:' || localBrowserBed, 'Use an admitted HTTPS bed or the local Cursor QA bed');
  }
  assert.ok(isAbsolute(values['cli-entry']) && isAbsolute(values['cli-home']));
  assert.match(values['app-revision'], /^[a-f0-9]{40}$/u);
  const { stack, machine: machineId, session: sessionId, model: modelId } = values;
  assert.ok(stack && machineId && sessionId && modelId);
  const features = await fetch(new URL('/v1/features', home), { redirect: 'error' });
  assert.equal(features.status, 200);
  const { homeServerIdentityId: serverId } = (await features.json()).homeConnectionDescriptor;
  assert.match(serverId, /^srv_[\w-]+$/u);
  const resume = values.resume === true;
  const mountedFirst = values['mounted-first'] === true;
  const replay = values.replay === true;
  assert.ok(!replay || (mountedFirst && resume), 'Replay requires Mounted First and Resume');
  const agentMcp = values['agent-mcp'] === true;
  const agentSessionId = values['agent-session'];
  const effort = values.effort === true;
  const steer = values.steer === true;
  const fxControls = values['fx-controls'] === true;
  const copilotInterruptSession = values['copilot-interrupt-session'];
  const mountedControls = fxControls || Boolean(copilotInterruptSession);
  assert.ok(!copilotInterruptSession || (!fxControls && copilotInterruptSession !== sessionId),
    'Supply a distinct Copilot Interrupt Session');
  const mountedActionCount = [resume, agentMcp, agentSessionId, effort, cursorBilling, mountedControls, steer].filter(Boolean).length;
  assert.ok(mountedActionCount <= 1, 'Choose one mounted action');
  assert.ok(!mountedFirst || (!agentMcp && !agentSessionId && !effort && !cursorBilling && !mountedControls && !steer), 'Mounted First runs with retained reply or Resume');
  if (mountedActionCount || mountedFirst) assert.match(values.account, /^[\w-]+$/u);
  const confirmedAlias = values['confirm-home-alias'] ? canonicalHome.origin : undefined;
  if (confirmedAlias) {
    const canonicalFeatures = await fetch(new URL('/v1/features', confirmedAlias), { redirect: 'error' });
    assert.equal(canonicalFeatures.status, 200);
    assert.equal((await canonicalFeatures.json()).homeConnectionDescriptor.homeServerIdentityId, serverId);
  }
  const fromRepo = path => import(new URL(path, repo).href);
  const [{ runQaBrowserSession }, { resolveControlledQaBrowserTarget }, { runQaBrowserSignin }, { readQaBrowserCdpTargets }] = await Promise.all([
    fromRepo('apps/stack/scripts/utils/dev_targets/qa_browser_session.mjs'),
    fromRepo('apps/stack/scripts/utils/dev_targets/service_placement.mjs'),
    fromRepo('apps/stack/scripts/utils/dev_targets/qa_browser_signin.mjs'),
    fromRepo('apps/stack/scripts/utils/dev_targets/qa_browser_cdp.mjs'),
  ]);
  const require = createRequire(new URL('packages/tests/package.json', repo));
  const { chromium } = require('playwright');
  const invoke = promisify(execFile);
  const path = process.env.PATH;
  async function action(id, input, onMachine = true) {
    const requestId = randomUUID();
    const { stdout } = await invoke(process.execPath, [
      '--conditions=happier-source', values['cli-entry'], '--server-url', canonicalHome.origin,
      '--local-server-url', home.origin, 'actions', 'invoke', id, '--server-id', serverId,
      '--request-id', requestId, '--input-json', JSON.stringify(input),
      ...(onMachine ? ['--machine-id', machineId] : []), '--yes', '--json',
    ], { env: { PATH: path, HAPPIER_HOME_DIR: values['cli-home'], HAPPIER_NO_BROWSER_OPEN: '1' } });
    const envelope = JSON.parse(stdout.trim().split('\n').at(-1));
    assert.equal(envelope.ok, true, `${id} must succeed`);
    const data = id === 'session.input.result.get' && envelope.data?.localId ? envelope.data
      : envelope.data?.execution?.result ?? envelope.data?.result ?? envelope.data;
    return { data, requestId };
  }
  const session = { sessionId };
  const status = () => action('session.status.get', { ...session, live: true });
  const history = () => action('session.transcript.get', session, false);
  stage = 'signed-current-session';
  const active = await status();
  assert.equal(active.data.session?.machineId, machineId);
  assert.equal(active.data.session?.active, true);
  if (steer) {
    assert.equal((await action('providers.binding.status', { ...session, machineId })).data.status, 'current');
    let evidence;
    await withMountedSession(async page => {
      stage = 'mounted-steer-held-turn';
      const marker = prefix => prefix + randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();
      const keeper = marker('KEEP');
      const commandMarker = marker('HOLD');
      const added = marker('STEER');
      const sourceId = randomUUID();
      const queuedInput = `Add ${added} exactly once to your eventual reply. Do not use any more tools.`;
      const initial = await action('session.message.send', { ...session, localId: sourceId, reply: 'none',
        message: `Call your shell tool once with this exact command: sleep 30 && printf '${commandMarker}'. Wait for the permission response. Use no other tool. After it returns, reply with ${keeper} and any labels received during this turn, each exactly once.`,
      });
      assert.equal(initial.data.status,'accepted');
      const visible = locator => locator.filter({ visible: true }).first();
      const testId = id => visible(page.getByTestId(id));
      const readInput = localId => action('session.input.result.get', { ...session, localId });
      let permission;
      const terminal = ['completed', 'failed', 'cancelled'];
      const deadline = Date.now() + 110_000;
      while (!permission && Date.now() < deadline) {
        const receipt = await readInput(sourceId);
        if (terminal.includes(receipt.data.turnStatus)) break;
        permission = (await status()).data.pendingRequests?.find(item => item.kind === 'permission' && item.requestId && item.turnId &&
          JSON.stringify(item.arguments ?? {}).includes(commandMarker));
        if (!permission) await new Promise(resolve => setTimeout(resolve, 1500));
      }
      assert.ok(permission, 'Expected one native permission for the held turn');
      try {
        assert.equal((await readInput(sourceId)).data.acceptedTurnId, permission.turnId);
        stage = 'mounted-steer-queue';
        const composer = visible(page.locator('[data-testid="session-composer-input"]:is(textarea,input,[contenteditable=true]), [data-testid="session-composer-input"] :is(textarea,input,[contenteditable=true])'));
        await composer.fill(queuedInput);
        if (await testId('agent-input-send-options').isVisible()) await testId('agent-input-send-options').click();
        else await testId('session-composer-send').click({ button: 'right' });
        await testId('agent-input-send-option-server_pending').click();
        const row = visible(page.locator('[data-testid^="pendingMessages.row:"]').filter({ hasText: added }));
        await row.waitFor();
        const localId = (await row.getAttribute('data-testid')).slice('pendingMessages.row:'.length);
        assert.ok(localId);
        stage = 'mounted-steer-action';
        const allow = await action('session.permission.respond', { ...session, requestId: permission.requestId, turnId: permission.turnId, decision: 'allow' });
        const response = page.waitForResponse(item => item.request().method() === 'PATCH' &&
          new URL(item.url()).pathname === `/v2/sessions/${sessionId}/pending/${localId}/action`);
        void response.catch(() => undefined);
        await row.hover();
        const direct = testId(`pendingMessages.steerNow:${localId}`);
        if (await direct.isVisible()) await direct.click();
        else {
          await testId(`pendingMessages.message:${localId}`).click();
          await visible(page.getByText('Steer now', { exact: true })).click();
        }
        const accepted = await response;
        assert.equal(accepted.status(), 200);
        const applied = await accepted.json();
        assert.equal(applied.didUpdate, true);
        assert.equal(applied.requestedAction?.kind, 'steer_now');
        stage = 'mounted-steer-saved-effect';
        let original, steered;
        const finish = Date.now() + 110_000;
        do {
          [original, steered] = await Promise.all([readInput(sourceId), readInput(localId)]);
          if (terminal.includes(original.data.turnStatus) && terminal.includes(steered.data.turnStatus)) break;
          await new Promise(resolve => setTimeout(resolve, 1000));
        } while (Date.now() < finish);
        console.log(JSON.stringify({ step: 'mounted-steer-terminal-receipts', original: original.data.turnStatus,
          steered: steered.data.turnStatus, originalTurn: original.data.acceptedTurnId, steeredTurn: steered.data.acceptedTurnId,
          originalRequest: original.requestId, steerRequest: steered.requestId }));
        assert.equal(original.data.turnStatus, 'completed');
        const transcript = await history();
        const replyId = original.data.result?.messageRef?.messageId;
        assert.ok(replyId);
        assert.equal(original.data.turnStartWitnessId, permission.turnId);
        assert.equal(steered.data.acceptedTurnId, permission.turnId);
        assert.equal(steered.data.turnStartWitnessId, undefined);
        assert.equal(steered.data.turnStatus, 'completed');
        assert.equal(steered.data.result?.messageRef?.messageId, replyId);
        const rows = transcript.data.items;
        const reply = rows.find(item => item.semanticRole === 'assistant' && item.id === replyId);
        assert.equal(rows.filter(item => item.semanticRole === 'user' && item.text === queuedInput).length, 1);
        assert.ok(reply?.text?.split(keeper).length === 2 && reply.text.split(added).length === 2);
        await visible(page.getByText(reply.text, { exact: true })).waitFor();
        evidence = { localId, turnId: permission.turnId, replyId,
          requestIds: { originalSend: initial.requestId, allow: allow.requestId, original: original.requestId, steered: steered.requestId, history: transcript.requestId } };
      } catch (error) {
        await action('session.stop',session).catch(() => undefined);
        throw error;
      }
    });
    console.log(JSON.stringify({ journey: 'providers-managed-steer', appRevision: values['app-revision'],
      serverId, sessionId, machineId, modelId, ...evidence }));
    return;
  }

  if (mountedControls) {
    // FX additionally checks a file on the same disposable fixture Machine.
    const directory = values['fixture-directory'];
    if (fxControls) assert.ok(directory && isAbsolute(directory), 'Supply the local disposable FX Session directory');
    const effects = [];
    await withMountedSession(async page => {
      for (const [effect, id] of [['allow', sessionId], ['interrupt', copilotInterruptSession ?? sessionId]]) {
        stage = `mounted-native-${effect}`;
        const target = { sessionId: id };
        const targetStatus = () => action('session.status.get', { ...target, live: true });
        if (id !== sessionId) {
          const route = new URL(page.url());
          route.pathname = `/session/${encodeURIComponent(id)}`;
          await page.goto(route.href, { waitUntil: 'commit' });
        }
        if (copilotInterruptSession) {
          assert.equal((await action('providers.binding.status', { ...target, machineId })).data.status, 'current');
          await page.getByTestId('session-composer-input').filter({ visible: true }).first().waitFor();
        }
        const marker = `QACONTROLS${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
        const file = fxControls ? resolve(directory, marker) : undefined;
        const localId = randomUUID();
        const message = file ? `Use your terminal tool to run: printf '${marker}' > ${marker}
Wait for the person if permission is requested. Use no other tool. When the command succeeds, reply with only ${marker}.`
          : `Use your Bash tool to run exactly printf '${marker}'. Wait for approval if asked and then reply with just stdout. Use no other tool.`;
        const send = action('session.message.send', { ...target, localId, message, reply: 'wait', timeoutSeconds: 100 });
        let settled = false;
        const ended = send.then(() => { settled = true; }, () => { settled = true; });
        try {
          let current;
          let pending;
          while (!settled && !pending) {
            current = await targetStatus();
            pending = current.data.pendingRequests?.find(item => item.kind === 'permission' &&
              item.requestId && item.turnId && JSON.stringify(item.arguments ?? {}).includes(marker));
            if (!pending && !settled) {
              await Promise.race([ended, new Promise(resolve => setTimeout(resolve, 2000))]);
            }
          }
          if (fxControls) assert.equal(current?.data.observedControls?.modeId, 'ask');
          assert.ok(pending && !settled, 'Expected a native permission held on the exact command and turn');
          const offered = (pending.nativeChoices?.choices ?? []).filter(choice => choice.scope === 'once' && choice.response?.approved === true);
          assert.equal(offered.length, 1, 'Expected one native Allow once choice');
          const allow = page.getByTestId(`permission-footer.choice.${offered[0].id}`).filter({ visible: true }).last();
          await allow.waitFor({ state: 'visible', timeout: 45_000 });
          const control = effect === 'allow' ? allow : page.getByTestId('agent-input-abort').filter({ visible: true }).first();
          await control.click({ timeout: 30_000 });
          const { data: sent, requestId } = await send;
          const after = await targetStatus();
          assert.equal(after.data.session?.machineId, machineId);
          assert.ok(!after.data.pendingRequests?.some(item => item.requestId === pending.requestId));
          const receipt = await action('session.input.result.get', { ...target, localId });
          assert.equal(receipt.data.acceptedTurnId, pending.turnId);
          let replyId, historyRequest;
          if (effect === 'allow') {
            if (file) assert.equal(await readFile(file, 'utf8'), marker);
            assert.equal(sent.outcome?.kind, 'answer');
            assert.equal(receipt.data.result?.kind, 'final_text');
            replyId = receipt.data.result?.messageRef?.messageId;
            assert.equal(sent.outcome?.messageRef?.messageId, replyId);
            const saved = await action('session.transcript.get', target, false);
            assert.ok(replyId && saved.data.items.some(row => row.id === replyId && row.text?.trim() === marker));
            historyRequest = saved.requestId;
            await readMountedMarker(page, marker);
          } else {
            assert.equal(sent.outcome?.kind, 'cancelled');
            if (file) await assert.rejects(access(file), { code: 'ENOENT' });
            await page.getByTestId('session-composer-send').filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 30_000 });
          }
          effects.push({ effect, sessionId: id, replyId, localId, turnId: pending.turnId, permissionId: pending.requestId,
            requestIds: { before: current.requestId, after: after.requestId, send: requestId, receipt: receipt.requestId, history: historyRequest } });
        } catch (error) {
          if (!settled) await action('session.stop', target).catch(() => undefined);
          await ended;
          throw error;
        }
      }
      return `/session/${encodeURIComponent(copilotInterruptSession ?? sessionId)}`;
    });
    console.log(JSON.stringify({ journey: fxControls ? 'providers-managed-fx-controls' : 'providers-managed-copilot-controls',
      appRevision: values['app-revision'], serverId, sessionId, machineId, modelId, effects }));
    return;
  }

  if (cursorBilling) {
    stage = 'signed-cursor-billing-failure';
    const issueCode = 'cursor_payment_method_required';
    const dashboard = 'https://cursor.com/dashboard';
    const marker = `QACURSOR${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
    const message = `Reply with the single word ${marker}. Use no tools.`;
    const localId = randomUUID();
    const send = await action('session.message.send', { ...session, localId, message, reply: 'wait', timeoutSeconds: 100 });
    assert.equal(send.data.outcome?.kind, 'failed');
    assert.equal(send.data.outcome.runtimeIssueV1?.code, issueCode);
    const [result, transcript, controls] = await Promise.all([
      action('session.input.result.get', { ...session, localId }),
      action('session.transcript.get', { ...session, roles: ['user', 'assistant'], includeRaw: true, includeMeta: true, limit: 20 }, false),
      status(),
    ]);
    assert.equal(result.data.localId, localId);
    assert.equal(result.data.turnStatus, 'failed');
    assert.equal(result.data.result?.kind, 'failed');
    const matchingIssue = issue => issue?.code === issueCode && issue.source === 'agent_status_error'
      && issue.usageLimit?.quotaScope === 'account' && issue.usageLimit.limitCategory === 'plan_invalid'
      && issue.usageLimit.action?.kind === 'open_url' && issue.usageLimit.action.url === dashboard;
    assert.ok(matchingIssue(result.data.result.runtimeIssueV1), 'Signed input must preserve the billing repair');
    assert.equal(controls.data.observedControls?.model?.id, 'gpt-6-luna');
    assert.equal(modelId, 'gpt-6-luna');
    assert.equal(controls.data.observedControls.model.reasoningEffort, 'none');
    const rows = transcript.data.items;
    assert.ok(rows.some(row => row.role === 'user' && row.text === message));
    const assistant = rows.filter(row => row.role === 'assistant' && row.text?.trim());
    assert.equal(assistant.length, 1, 'A fresh failed turn must have one issue and no ordinary assistant reply');
    assert.equal(assistant[0].raw?.meta?.source, 'runtime');
    assert.ok(matchingIssue(assistant[0].raw.meta.runtimeIssueV1), 'Persisted failure must carry the billing repair');

    await withMountedSession(async page => {
      stage = 'mounted-cursor-billing-repair';
      await page.getByText(message, { exact: true }).filter({ visible: true }).last().waitFor();
      await page.getByTestId('transcript-event-runtime-issue').filter({ visible: true }).last().waitFor();
      const repair = page.getByTestId('transcriptEvent.openUrlAction').filter({ visible: true }).last();
      await repair.waitFor({ state: 'visible' });
      const context = page.context();
      await context.route(dashboard, route => route.fulfill({ status: 200, body: 'QA destination' }));
      const sessionUrl = page.url();
      const [tab] = await Promise.all([context.waitForEvent('page'), repair.click()]);
      await tab.waitForURL(dashboard);
      await tab.close();
      assert.equal(page.url(), sessionUrl);
      await repair.waitFor({ state: 'visible' });
    });
    console.log(JSON.stringify({ journey: 'providers-cursor-billing-repair', appRevision: values['app-revision'],
      serverId, sessionId, machineId, modelId, effort: 'none', localId, failure: issueCode }));
    return;
  }
  const binding = await action('providers.binding.status', { ...session, machineId });
  assert.equal(binding.data.status, 'current');

  if (effort) {
    const marker = `QAEFFORT${randomUUID().replaceAll('-', '').slice(0, 9).toUpperCase()}`;
    const prompt = `Reply with the single word ${marker}. Use no tools.`;
    const before = active.data.observedControls?.model?.reasoningEffort;
    const desired = before === 'low' ? 'high' : 'low';
    await withMountedSession(async page => {
      stage = 'mounted-effort-picker';
      await page.getByTestId('agent-input-agent-chip').filter({ visible: true }).first().click();
      const option = page.getByTestId(`model-picker-overlay-selected-option-control-option:reasoning_effort:${desired}`)
        .filter({ visible: true }).first();
      await option.click();
      if (await option.isVisible()) await page.keyboard.press('Escape');
      stage = 'mounted-effort-send';
      await sendMountedInput(page, prompt);
      await readMountedMarker(page, marker);
    });

    stage = 'signed-effort-readback';
    const [transcript, current] = await Promise.all([history(), status()]);
    assert.ok(transcript.data.items.some(row => row.semanticRole === 'user' && row.text?.trim() === prompt));
    const reply = transcript.data.items.find(row => row.semanticRole === 'assistant' && row.text?.trim() === marker);
    assert.ok(reply?.id, 'Expected one saved exact reply after changing effort');
    assert.equal(current.data.session?.machineId, machineId);
    assert.equal(current.data.observedControls?.model?.id, modelId);
    assert.equal(current.data.observedControls?.model?.reasoningEffort, desired);
    console.log(JSON.stringify({ journey: 'providers-managed-effort', appRevision: values['app-revision'],
      serverId, sessionId, machineId, modelId, replyId: reply.id, value: desired,
      requestIds: { transcript: transcript.requestId, statusBefore: active.requestId, status: current.requestId } }));
    return;
  }

  if (agentSessionId) {
    assert.notEqual(agentSessionId, sessionId);
    const driver = { sessionId: agentSessionId };
    const nativeEvents = () => action('session.events.get', { ...driver, limit: 80, format: 'raw', includeRaw: true,
      includeStructuredPayload: true, includeMeta: true });
    const callId = row => row.toolCallId ?? row.callId ?? row.meta?.toolCallId;
    async function throughNativeTool(tool, args, expected) {
      const prior = await nativeEvents();
      const known = new Set((prior.data.items ?? prior.data.events ?? []).map(callId));
      const prompt = `Use the Happier tools_call MCP tool once with ${JSON.stringify({ source: 'happier', tool, args })}. `
        + 'Use no shell, HTTP client, or file tools. Report the typed result without retrying.';
      const send = action('session.message.send', { ...driver, localId: randomUUID(), message: prompt, reply: 'wait', timeoutSeconds: 100 });
      let settled = false;
      const completion = send.then(() => { settled = true; }, () => { settled = true; });
      while (!settled) {
        const current = await action('session.status.get', { ...driver, live: true });
        const permission = current.data.pendingRequests?.find(item => item.kind === 'permission' &&
          JSON.stringify(item.arguments ?? {}).includes(sessionId) && JSON.stringify(item.arguments ?? {}).includes(tool));
        if (permission?.requestId && permission?.turnId) {
          await action('session.permission.respond', { ...driver, requestId: permission.requestId,
            turnId: permission.turnId, decision: 'allow' });
          break;
        }
        await Promise.race([completion, new Promise(resolve => setTimeout(resolve, 2000))]);
      }
      const sent = await send;
      const events = await nativeEvents();
      const rows = events.data.items ?? events.data.events ?? [];
      const calls = rows.filter(row => row.kind === 'tool_call' && callId(row) && !known.has(callId(row)) &&
        [sessionId, tool, args.localId].filter(Boolean).every(value => JSON.stringify(row).includes(value)));
      const callsById = new Set(calls.map(callId));
      assert.ok(callsById.size > 0, 'Expected a new native call for the exact target and action');
      const results = rows.filter(row => row.kind === 'tool_result' && callsById.has(callId(row)));
      const ids = new Set(results.map(callId));
      assert.deepEqual(ids, callsById, 'Each native call must have its exact result');
      assert.ok(results.some(row => JSON.stringify(row).includes(expected)), 'The native result must contain the saved reply');
      return { toolCallIds: [...ids], inputRequest: sent.requestId, eventsRequest: events.requestId };
    }
    const empty = await history();
    assert.equal(empty.data.items.length, 0, 'Native First requires an unused target Session');
    const marker = `QANATIVE${randomUUID().replaceAll('-', '').slice(0, 9).toUpperCase()}`;
    const expected = marker + '_27';
    const localId = randomUUID();
    const message = `Add an underscore and the number twenty-seven after ${marker}. Reply with only that combined string.`;
    stage = 'native-agent-mcp-first-reply';
    const first = await throughNativeTool('session.message.send', { ...session, localId, message, reply: 'wait', timeoutSeconds: 50 }, expected);
    const [transcript, input] = await Promise.all([history(), action('session.input.result.get', { ...session, localId })]);
    const reply = transcript.data.items.find(row => row.semanticRole === 'assistant' && row.text?.trim() === expected);
    assert.ok(reply?.id);
    assert.equal(transcript.data.items.filter(row => row.semanticRole === 'user' && row.text?.trim() === message).length, 1);
    assert.equal(input.data.result?.messageRef?.messageId, reply.id);
    assert.equal((await status()).data.observedControls?.model?.id, modelId);
    const stop = await action('session.stop', session);
    assert.equal((await status()).data.session?.active, false);
    stage = 'native-agent-mcp-retained-reply';
    const retained = await throughNativeTool('session.transcript.get', { ...session, roles: ['assistant'] }, expected);
    const saved = await history();
    assert.ok(saved.data.items.some(row => row.id === reply.id && row.text?.trim() === expected));
    await withMountedSession(page => readMountedMarker(page, expected));
    console.log(JSON.stringify({ journey: 'providers-managed-native-agent-first-retained', appRevision: values['app-revision'],
      serverId, sessionId, agentSessionId, machineId, modelId, replyId: reply.id, first, retained,
      requestIds: { transcript: transcript.requestId, input: input.requestId, stop: stop.requestId, saved: saved.requestId } }));
    return;
  }

  if (agentMcp) {
    stage = 'mounted-agent-mcp';
    const marker = `QAMCP${randomUUID().replaceAll('-', '').slice(0, 9).toUpperCase()}`;
    const input = { ...session, live: true };
    const prompt = `Use the Happier session_status_get MCP tool with ${JSON.stringify(input)}. If the generic action_execute tool is available instead, pass exactly ${JSON.stringify({ actionId: 'session.status.get', input })}. Use no shell, HTTP client, or file tools. If it succeeds, reply with only ${marker}.`;
    await withMountedSession(async page => {
      await sendMountedInput(page, prompt);
      await readMountedMarker(page, marker);
    });

    stage = 'signed-agent-mcp-readback';
    const [transcript, events, current] = await Promise.all([
      history(),
      action('session.events.get', { ...session, limit: 80, format: 'raw', includeRaw: true,
        includeStructuredPayload: true, includeMeta: true }),
      status(),
    ]);
    assert.ok(transcript.data.items.some(row => row.semanticRole === 'user' && row.text?.trim() === prompt));
    const reply = transcript.data.items.find(row => row.semanticRole === 'assistant' && row.text?.trim() === marker);
    assert.ok(reply?.id, 'Expected a saved reply to the mounted MCP call');
    assert.equal(current.data.observedControls?.model?.id, modelId);
    const rows = events.data.items ?? events.data.events ?? [];
    const callId = row => row.toolCallId ?? row.callId ?? row.meta?.toolCallId;
    const calls = rows.filter(row => row.kind === 'tool_call' && callId(row) &&
      /session[._]status[._]get/u.test(JSON.stringify(row)) && JSON.stringify(row).includes(sessionId));
    const result = rows.find(row => row.kind === 'tool_result' && calls.some(call => callId(call) === callId(row)) &&
      [sessionId, machineId, modelId].every(value => JSON.stringify(row).includes(value)));
    assert.ok(result, 'Expected a native tool result matching its call, Session, Machine and model');
    console.log(JSON.stringify({ journey: 'providers-managed-agent-mcp', appRevision: values['app-revision'],
      serverId, sessionId, machineId, modelId, replyId: reply.id, toolCallId: callId(result),
      requestIds: { transcript: transcript.requestId, events: events.requestId, status: current.requestId } }));
    return;
  }

  stage = mountedFirst ? 'mounted-first-reply' : 'signed-saved-reply';
  const marker = `QARETAINED${randomUUID().slice(0, 8).toUpperCase()}`;
  const resumedMarker = resume ? `QARESSECOND${randomUUID().slice(0, 8).toUpperCase()}` : undefined;
  const resumedInput = resumedMarker ? `Reply with the single word ${resumedMarker}. Use no tools.` : undefined;
  const firstInput = `Reply with the single word ${marker}. Use no tools.`;
  let signedSend;
  let settled;
  let childReplay;
  if (mountedFirst) {
    const empty = await history();
    assert.equal(empty.data.items.length, 0, 'Mounted First requires an unused Session');
  } else {
    signedSend = await action('session.message.send', { ...session, localId: randomUUID(),
      message: firstInput, reply: 'wait', timeoutSeconds: 90 });
    settled = await stopAfterFirstReply();
  }
  await withMountedSession(async page => {
    if (mountedFirst) {
      stage = 'mounted-first-input';
      await sendMountedInput(page, firstInput);
      await readMountedMarker(page, marker);
      settled = await stopAfterFirstReply();
      await page.reload({ waitUntil: 'commit' });
    }
    stage = 'mounted-saved-reply';
    await readMountedMarker(page, marker);
    if (resumedInput) {
      stage = 'mounted-resume-send';
      await sendMountedInput(page, resumedInput);
      await readMountedMarker(page, resumedMarker);
    }
    if (replay) {
      childReplay = await replayMountedSession(page, settled.reply.id);
      return childReplay.pathname;
    }
  });
  const { initial, reply, stop, before } = settled;
  function joined(row) {
    return row.semanticRole === 'assistant' && row.text?.trim() === marker;
  }
  async function stopAfterFirstReply() {
    stage = 'signed-first-reply-readback';
    assert.equal((await status()).data.observedControls?.model?.id, modelId);
    const initial = await history();
    const reply = initial.data.items.find(joined);
    assert.ok(reply?.id, 'Expected one saved exact reply');
    if (signedSend) {
      assert.equal(reply.id, signedSend.data.outcome?.messageRef?.messageId, 'Signed Send receipt and saved reply must agree');
    } else {
      assert.ok(initial.data.items.some(row => row.semanticRole === 'user' && row.text?.trim() === firstInput),
        'Expected the exact mounted input and its saved reply');
    }
    stage = 'signed-stop';
    const stop = await action('session.stop', session);
    assert.equal((await status()).data.session?.active, false);
    return { initial, reply, stop, before: await history() };
  }
  async function replayMountedSession(page, parentReplyId) {
    stage = 'mounted-replay-open-child';
    const parentPath = new URL(page.url()).pathname;
    const info = new URL(page.url());
    info.pathname = `${parentPath}/info`;
    await page.goto(info.href, { waitUntil: 'commit' });
    await page.getByTestId('session-info-fork-session').click();
    await page.getByTestId('session-fork-strategy-replay').click();
    const isChild = url => /^\/session\/[^/?#]+$/u.test(url.pathname) && url.pathname !== parentPath;
    const decisionOpen = page.getByTestId('session-fork-strategy-open');
    if (!await page.waitForURL(isChild, { timeout: 40_000 }).then(() => true, () => false)) {
      if (await decisionOpen.isVisible()) await decisionOpen.click();
      await page.waitForURL(isChild, { timeout: 20_000 });
    }
    const pathname = new URL(page.url()).pathname;
    const childId = decodeURIComponent(pathname.split('/').at(-1));
    assert.notEqual(childId, sessionId);
    try {
      const readChild = () => action('session.transcript.get', { sessionId: childId }, false);
      const before = await readChild();
      const originalIds = new Set(before.data.items.map(row => row.id));
      const suffix = `QACHILD${randomUUID().slice(0, 8).toUpperCase()}`;
      const expected = `${marker} ${suffix}`;
      stage = 'mounted-replay-child-reply';
      await sendMountedInput(page, 'Repeat the exact QA word from your first answer in the parent conversation, then append '
        + `${suffix} separated by a single space. Reply with only those two words. Use no tools.`);
      await readMountedMarker(page, expected);
      const [after, current] = await Promise.all([
        readChild(), action('session.status.get', { sessionId: childId, live: true }),
      ]);
      const reply = after.data.items.find(row => row.semanticRole === 'assistant' && row.text?.trim() === expected);
      assert.ok(reply?.id && reply.id !== parentReplyId && !originalIds.has(reply.id), 'Expected a new saved child reply');
      assert.equal(current.data.session?.machineId, machineId);
      assert.equal(current.data.observedControls?.model?.id, modelId);
      return { pathname, childId, replyId: reply.id, requestIds: {
        before: before.requestId, after: after.requestId, status: current.requestId,
      } };
    } finally {
      await action('session.stop', { sessionId: childId }).catch(() => {
        console.error('providers-managed-retained-reply could not stop Replay child', childId);
      });
    }
  }
  stage = 'signed-retained-readback';
  const after = await history();
  assert.ok(after.data.items.some(row => row.id === reply.id && joined(row)));
  const current = await status();
  let resumedReplyId;
  if (resume) {
    stage = 'signed-resume-readback';
    assert.equal(current.data.session?.active, true);
    assert.equal(current.data.session?.machineId, machineId);
    assert.equal(current.data.observedControls?.model?.id, modelId);
    assert.equal((await action('providers.binding.status', { ...session, machineId })).data.status, 'current');
    assert.ok(after.data.items.some(row => row.semanticRole === 'user' && row.text?.trim() === resumedInput));
    resumedReplyId = after.data.items.find(row => row.semanticRole === 'assistant' && row.text?.trim() === resumedMarker)?.id;
    assert.ok(resumedReplyId && resumedReplyId !== reply.id, 'Expected a distinct saved reply from the mounted input');
  } else {
    assert.deepEqual(after.data.items.map(row => row.id), before.data.items.map(row => row.id));
    assert.equal(current.data.session?.active, false);
  }
  console.log(JSON.stringify({ journey: replay ? 'providers-managed-replay' : resume ? 'providers-managed-resume' : 'providers-managed-retained-reply',
    appRevision: values['app-revision'], serverId, machineId, sessionId, modelId, replyId: reply.id, resumedReplyId,
    mountedFirst, childReplay, requestIds: {
      send: signedSend?.requestId, initial: initial.requestId, stop: stop.requestId, before: before.requestId, after: after.requestId,
    } }));

  async function withMountedSession(exercise) {
    stage = 'managed-browser-start';
    const route = new URL(`/session/${encodeURIComponent(sessionId)}`, app);
    if (!cursorBilling) route.search = new URLSearchParams({ serverId, server: home.origin, happier_hmr: '0' }).toString();
    const env = { PATH: path };
    const { target, authority } = await resolveControlledQaBrowserTarget({ stackName: stack, targetName: values['browser-target'], env });
    const browserLifecycle = new EventEmitter();
    const endBrowser = () => browserLifecycle.emit('SIGINT');
    let step;
    let browserError;
    process.on('SIGINT', endBrowser);
    process.on('SIGTERM', endBrowser);
    try {
      await runQaBrowserSession({ target, stackName: stack, stackBaseDir: authority.producerStackBaseDir,
        sessionName: `provider-retained-${randomUUID().slice(0, 12)}`, url: app.href,
        extraUrls: confirmedAlias ? [home.origin, confirmedAlias] : [home.origin], env, onReady: seat => {
          step = openSession(seat).catch(error => { browserError = error; }).finally(endBrowser);
        } }, { signalSource: browserLifecycle });
      assert.ok(step, 'Managed browser exited before pairing');
      await step;
      if (browserError) throw browserError;
    } finally {
      process.off('SIGINT', endBrowser);
      process.off('SIGTERM', endBrowser);
    }
    async function openSession(seat) {
      const browser = await chromium.connectOverCDP(seat.cdpHttpUrl);
      try {
        const context = await browser.newContext();
        stage = 'mounted-pairing';
        const pairingPage = await context.newPage();
        const blank = `about:blank#${randomUUID()}`;
        await pairingPage.goto(blank);
        const targets = await readQaBrowserCdpTargets(seat.cdpHttpUrl);
        const pairingTarget = targets.find(item => item.type === 'page' && item.url === blank);
        assert.ok(pairingTarget, 'Expected the disposable pairing page');
        const login = await runQaBrowserSignin({ sessionName: seat.sessionName, stackName: stack,
          rootDir: resolve('.'), uiUrl: app.origin, homeUrl: home.origin, cdpHttpUrl: seat.cdpHttpUrl,
          targetId: pairingTarget.id, confirmHomeAliasUrl: confirmedAlias, input: process.stdin });
        assert.equal(login.ok, true, 'Pair the browser with the signed fixture Account');
        if (mountedActionCount || mountedFirst) assert.equal(login.accountIdPrefix, values.account.slice(0, 8), 'The browser must pair with the exact requester');
        const page = mountedActionCount || mountedFirst ? pairingPage : await context.newPage();
        await page.goto(route.href, { waitUntil: 'commit' });
        const expectedPath = await exercise(page) ?? route.pathname;
        assert.equal(new URL(page.url()).pathname, expectedPath);
      } finally {
        await browser.close();
      }
    }
  }
}

async function sendMountedInput(page, input) {
  const composer = page.locator(
    '[data-testid="session-composer-input"]:is(textarea,input,[contenteditable=true]), [data-testid="session-composer-input"] :is(textarea,input,[contenteditable=true])',
  ).filter({ visible: true }).first();
  await composer.fill(input);
  await page.getByTestId('session-composer-send').filter({ visible: true }).first().click();
}

async function readMountedMarker(page, marker) {
  await page.getByText(marker, { exact: true }).filter({ visible: true }).last().waitFor({ timeout: 300_000 });
}
