const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function tryLedger({ prompt, address: { sessionId, serverId, machineId, operand = 'AC/DC?', omitFinding = false }, callSessionMcpTool }) {
  const targets = prompt.match(/^Try only these targets in this Session's Browser: (.+)\.$/m);
  if (!targets) throw new Error('Review prompt did not identify its Browser view');
  const [{ targetId, viewId }] = JSON.parse(targets[1]);
  // The prompt hands the tester finished calls. Use them as they stand, so this proves what a real tester receives.
  function readyCall(label, replacements = {}) {
    const start = `- ${JSON.stringify(targetId)}, ${label}: `;
    const line = prompt.split('\n').find(candidate => candidate.startsWith(start));
    if (!line) throw new Error(`Review prompt has no call to ${label}`);
    const [, actionId, json] = line.slice(start.length).match(/^(\S+) (.+)$/);
    const input = JSON.parse(json, (_key, value) => value === '<this Session ID>' ? sessionId : replacements[value] ?? value);
    return { actionId, input };
  }
  const open = readyCall('open');
  const { url } = open.input.target;
  const root = path.resolve(__dirname, '../../..', '..');
  await import(pathToFileURL(path.join(root, 'packages/cli-common/registerSourceRuntime.mjs')).href);
  const { ACTION_OPERATION_GET_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/operations/actionIdsV1');
  const { readActionOperationTerminalResultV1 } = await import('@happier-dev/protocol/actions/operations/v1');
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
  const opened = await action(open.actionId, open.input);
  if (opened.status !== 'dispatched') throw new Error(`Browser open failed: ${opened.error?.code ?? opened.kind ?? opened.status}`);
  let generation = opened.events.findLast(event => event.kind === 'navigationStateChanged')?.navigationGeneration ?? 0;
  const sizeCall = prompt.includes(`- ${JSON.stringify(targetId)}, size: `) ? readyCall('size') : undefined;
  if (sizeCall) {
    const sized = await action(sizeCall.actionId, sizeCall.input);
    if (sized.status !== 'dispatched') throw new Error(`Browser size failed: ${sized.error?.code ?? sized.status}`);
  }
  const record = readyCall('record before the first step');
  const recording = await action(record.actionId, { ...record.input, navigationGeneration: generation });
  if (recording.status !== 'started') throw new Error('Ledger recording did not start');
  function automationInput(kind, payload, automationRequestId) {
    return {
      v: 1, automationRequestId, ...view, navigationGeneration: generation,
      requestedBy: 'agent', requesterRef: { kind: 'session', id: sessionId },
      actionKind: kind, payload, timeoutMs: 15_000,
    };
  }
  async function automate(kind, payload, automationRequestId = randomUUID()) {
    const run = id => action(`browser.automation.${kind}`, automationInput(kind, payload, id));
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
  const size = open.input.emulation ?? sizeCall?.input.emulation;
  const widthCheck = size?.kind === 'custom' ? await automate('check', {
    locator: '#viewport-width', expect: { kind: 'text', match: 'equals', value: String(size.width) },
  }) : undefined;
  if (widthCheck && widthCheck.result.check?.met !== true) throw new Error('Ledger did not open at the requested width');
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
    await automate('reload', {}),
    await automate('waitFor', { locator: '#filter-summary' }),
    await automate('check', { locator: '#filter-summary', expect: { kind: 'text', match: 'contains', value: 'Saved filter: open' } }),
  ];
  const compareReload = [
    await automate('check', { locator: '#filter-summary', expect: { kind: 'text', match: 'contains', value: 'All invoice statuses' } }),
    await automate('waitFor', { locator: '#invoices' }),
  ];
  const invoiceList = [
    await automate('check', { locator: '#invoices', expect: { kind: 'text', match: 'contains', value: 'Northwind' } }),
  ];
  if (
    first.at(-1).result.check?.met !== true
    || second.at(-1).result.check?.met !== false
    || compareReload[0].result.check?.met !== true
    || invoiceList.at(-1).result.check?.met !== true
  ) {
    throw new Error('Browser check did not reproduce the Ledger regression');
  }
  const stop = readyCall('after its last step', { '<recordingId from the start>': recording.recording.recordingId });
  const stopped = await action(stop.actionId, { ...stop.input, navigationGenerationEnd: generation });
  if (stopped.status !== 'finalized' || !stopped.recording.mediaRef) throw new Error('Ledger recording did not finalize');
  const round = prompt.match(/"text":"Review [^,]+, round (\d+)\\n/)?.[1];
  if (!round) throw new Error('Review prompt did not identify its round');
  const pin = '4729';
  const protectedPin = [
    await automate('type', { locator: '#private-pin', text: pin }, 'ledger-protected-pin'),
  ];
  const afterProtectedPin = [
    await automate('check', { locator: '#invoices', expect: { kind: 'text', match: 'contains', value: 'Northwind' } }),
  ];
  const keyedPin = [];
  for (const [index, key] of [...pin].entries()) {
    keyedPin.push(await automate('press', { locator: '#invoice-status', key }, `ledger-pin-key-${index + 1}`));
  }
  const exactPin = await automate('check', { locator: '#invoice-status', expect: { kind: 'value', value: pin } });
  if (exactPin.result.check?.met !== true) throw new Error('Ledger did not enter the PIN character by character');
  const cleared = await automate('setValue', { locator: '#invoice-status', value: '' });
  const text = round === '1' ? operand : `${operand} (retry)`;
  const typed = await automate('type', { locator: '#invoice-status', text }, 'ledger-exact-input');
  const refused = await callSessionMcpTool({
    id: randomUUID(), name: 'action_execute', arguments: {
      actionId: 'browser.automation.type',
      input: { ...automationInput('type', { locator: '#invoice-status', text: 'OTHER CALL' }, typed.automationRequestId), timeoutMs: 0 },
    },
  });
  if (refused?.isError !== true) throw new Error('Ledger accepted the malformed call with a repeated request ID');
  const exact = await automate('check', { locator: '#invoice-status', expect: { kind: 'value', value: text } });
  if (exact.result.check?.met !== true) throw new Error('Ledger did not retain the exact typed operand');
  const privateAddress = await automate('navigate', { url: new URL('/reset/bluebird?token=redkite#results', url).href });
  const scenarioId = 'saved-filters';
  return {
    reviewOutcome: 'complete',
    summary: 'The saved filter disappears when Ledger is reopened.',
    findings: omitFinding ? [] : [{ id: 'lost-filter', title: 'Saved filter disappears', summary: 'Reloading resets the saved Open filter.',
      category: 'correctness', severity: 'high', tryItStep: { scenarioId, stepId: 'reload', targetId } }],
    tryIt: { scenarios: [{ scenarioId, title: 'Saved filters', steps: [
      { stepId: 'save', title: 'Save the Open filter', targetId,
        verdict: 'passed', requestIds: first.map(step => step.automationRequestId) },
      { stepId: 'reload', title: 'Reload Ledger', targetId,
        verdict: 'failed', requestIds: second.map(step => step.automationRequestId) },
      { stepId: 'compare-reload', title: 'Check the reloaded list', targetId,
        verdict: 'passed', requestIds: compareReload.map(step => step.automationRequestId) },
    ] }, { scenarioId: 'invoice-list', title: 'Invoice list', steps: [
      { stepId: 'invoices', title: 'Show invoices', targetId,
        verdict: 'passed', requestIds: invoiceList.map(step => step.automationRequestId) },
    ] }, { scenarioId: 'protected-input', title: 'Protected input', steps: [
      { stepId: 'protected-pin', title: 'Enter the protected PIN', targetId,
        verdict: 'passed', requestIds: protectedPin.map(step => step.automationRequestId) },
      { stepId: 'after-protected-pin', title: 'Continue after the protected PIN', targetId,
        verdict: 'passed', requestIds: afterProtectedPin.map(step => step.automationRequestId) },
    ] }, { scenarioId: 'exact-input', title: 'Enter form values', steps: [
      ...(widthCheck ? [{ stepId: 'viewport-width', title: 'Check the page width', targetId,
        verdict: 'passed', requestIds: [widthCheck.automationRequestId] }] : []),
      { stepId: 'private-pin', title: 'Enter the PIN', targetId, verdict: 'passed',
        requestIds: [...keyedPin, exactPin, cleared].map(step => step.automationRequestId) },
      { stepId: 'private-input', title: 'Enter form values', targetId,
        verdict: 'passed', requestIds: [typed.automationRequestId, exact.automationRequestId, privateAddress.automationRequestId] },
    ] }], notCovered: [] },
  };
}

module.exports = { tryLedger };
