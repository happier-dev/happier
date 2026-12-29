const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function tryLedger({ prompt, address: { sessionId, serverId, machineId }, callSessionMcpTool }) {
  const targets = prompt.match(/^Try only these targets in this Session's Browser: (.+)\.$/m);
  const app = prompt.match(/^Open (\S+) on each listed viewId/m);
  if (!targets || !app) throw new Error('Review prompt did not identify its app and Browser view');
  const [{ targetId, viewId }] = JSON.parse(targets[1]);
  const url = app[1];
  const root = path.resolve(__dirname, '../../..', '..');
  await import(pathToFileURL(path.join(root, 'packages/cli-common/registerSourceRuntime.mjs')).href);
  const { ACTION_OPERATION_GET_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/operations/actionIdsV1');
  const { readActionOperationTerminalResultV1 } = await import('@happier-dev/protocol/actions/operations/v1');
  const { BROWSER_RECORDING_ACTION_IDS_V1 } = await import('@happier-dev/protocol/actions/recordingActionIds');
  const { tsImport } = require('tsx/esm/api');
  const { deriveSessionBrowserProfileId } = await tsImport(path.join(root, 'apps/cli/src/daemon/browser/profiles/store.ts'), {
    parentURL: pathToFileURL(__filename).href, tsconfig: path.join(root, 'apps/cli/tsconfig.json'),
  });
  const view = { browserSessionId: sessionId, viewId };
  async function action(actionId, input) {
    const reply = await callSessionMcpTool({ id: randomUUID(), name: 'action_execute', arguments: { actionId, input } });
    const block = reply?.content[0];
    if (block?.type !== 'text') throw new Error(`${actionId}: no Action result`);
    const result = JSON.parse(block.text);
    if (reply.isError) throw new Error(`${actionId}: ${result.errorCode ?? 'Action failed'}`);
    if (!result.operationId) return result;
    const receipt = await action(ACTION_OPERATION_GET_ACTION_ID_V1, {
      serverId, machineId, operationId: result.operationId, waitForTerminal: true,
    });
    const terminal = receipt.kind === 'found' && readActionOperationTerminalResultV1(receipt.operation);
    if (!terminal?.ok) throw new Error(`${actionId}: ${terminal?.errorCode ?? 'operation failed'}`);
    return terminal.result;
  }
  const opened = await action('browser.view.open', {
    ...view, kind: 'openView', commandId: randomUUID(), platform: 'web', engineOverride: 'managed',
    target: { kind: 'externalUrl', targetId, url },
  });
  if (opened.status !== 'dispatched') throw new Error(`Browser open failed: ${opened.error?.code ?? opened.kind ?? opened.status}`);
  let generation = opened.events.findLast(event => event.kind === 'navigationStateChanged')?.navigationGeneration ?? 0;
  const recording = await action(BROWSER_RECORDING_ACTION_IDS_V1.start, {
    ...view, profileId: deriveSessionBrowserProfileId(sessionId), targetKind: 'externalUrl', adapterKind: 'chromiumSidecar',
    renderEngineKind: 'streamedSurface', captureKind: 'cdpScreencast', fidelity: 'cdp', navigationGeneration: generation,
    mimeType: 'video/mp4', retentionClass: 'preSend', mediaTarget: { sessionId, messageLocalId: randomUUID() },
  });
  if (recording.status !== 'started') throw new Error('Ledger recording did not start');
  async function automate(kind, payload) {
    const automationRequestId = randomUUID();
    const run = id => action(`browser.automation.${kind}`, {
      v: 1, automationRequestId: id, ...view, navigationGeneration: generation,
      requestedBy: 'agent', requesterRef: { kind: 'session', id: sessionId },
      actionKind: kind, payload, timeoutMs: 15_000,
    });
    let id = automationRequestId;
    let result = await run(id);
    // The document can commit after the navigation Action responds. Reobserve the reported generation.
    if (kind === 'waitFor' && result.errorCode === 'stale_navigation' && result.navigationGenerationAfter !== generation) {
      generation = result.navigationGenerationAfter;
      id = randomUUID();
      result = await run(id);
    }
    if (result.status !== 'succeeded') throw new Error(`${kind}: ${result.errorCode ?? result.status} (${generation} to ${result.navigationGenerationAfter})`);
    generation = result.navigationGenerationAfter;
    return { automationRequestId: id, result };
  }
  const ready = await automate('waitFor', { locator: '#filter-summary' });
  const snapshot = await automate('semanticSnapshot', {});
  const save = snapshot.result.resultSummary?.interactiveElements?.find(
    element => element.name === 'Save filter' && element.role === 'button',
  );
  if (!save) throw new Error('Ledger snapshot did not include its Save filter button');
  const first = [
    ready,
    snapshot,
    await automate('type', { locator: '#invoice-status', text: 'open' }),
    await automate('click', { locator: save.selector }),
    await automate('check', { locator: '#filter-summary', expect: { kind: 'text', match: 'contains', value: 'Saved filter: open' } }),
  ];
  const second = [
    await automate('navigate', { url: new URL('?visit=reload', url).href }),
    await automate('waitFor', { locator: '#filter-summary' }),
    await automate('check', { locator: '#filter-summary', expect: { kind: 'text', match: 'contains', value: 'Saved filter: open' } }),
  ];
  if (first.at(-1).result.check?.met !== true || second.at(-1).result.check?.met !== false) {
    throw new Error('Browser check did not reproduce the Ledger regression');
  }
  const stopped = await action(BROWSER_RECORDING_ACTION_IDS_V1.stop, {
    recordingId: recording.recording.recordingId, navigationGenerationEnd: generation,
  });
  if (stopped.status !== 'finalized' || !stopped.recording.mediaRef) throw new Error('Ledger recording did not finalize');
  const scenarioId = 'saved-filters';
  return {
    reviewOutcome: 'complete',
    summary: 'The saved filter disappears when Ledger is reopened.',
    findings: [{ id: 'lost-filter', title: 'Saved filter disappears', summary: 'Reloading resets the saved Open filter.',
      category: 'correctness', severity: 'high', tryItStep: { scenarioId, stepId: 'reload', targetId } }],
    tryIt: { scenarios: [{ scenarioId, title: 'Saved filters', steps: [
      { stepId: 'save', title: 'Save the Open filter', targetId,
        verdict: 'passed', requestIds: first.map(step => step.automationRequestId) },
      { stepId: 'reload', title: 'Reload Ledger', targetId,
        verdict: 'failed', requestIds: second.map(step => step.automationRequestId) },
    ] }], notCovered: [] },
  };
}

module.exports = { tryLedger };
