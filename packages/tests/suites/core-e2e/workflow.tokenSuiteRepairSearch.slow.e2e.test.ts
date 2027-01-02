import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { AccountApiTokensCreateActionOutputV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { WorkflowDefinitionCreateResultV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunListResultV1Schema,
  WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { serializeWorkflowDocumentYamlV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { readWorkflowLocatorRepairSearchStepV1, workflowLocatorRepairSearchRunIdV1 } from '@happier-dev/protocol/workflows/workflowLocatorRepairV1';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { prepareCliPrivateLabel } from '../../../../apps/cli/src/api/privateLabels';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { keepRunFollowUpContent, releaseEndedRunFollowUpContent, takeRunFollowUpContent } from '../../../../apps/cli/src/daemon/workflows/runFollowUpContent';
import { openTokenStart } from '../../../../apps/cli/src/daemon/workflows/runFollowUpContent.testkit';
import { updateAccountSettingsV2WithRetry } from '../../../../apps/cli/src/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { connect } from '../../../../packages/sdk/src/index.public';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { withEncryptedMint } from '../../src/testkit/databaseWorkbenchCallers';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { startLedgerApp } from '../../src/testkit/ledgerApp';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'workflow-token-suite-repair-search' });
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
const literals = (input: Record<string, unknown>) => Object.fromEntries(
  Object.entries(input).map(([name, value]) => [name, { kind: 'literal', value }]));

async function startSuites(mode: 'e2ee' | 'plain', cleanups: (() => unknown)[]) {
  const testDir = run.testDir(mode);
  const features = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
  const ledger = await startLedgerApp({ saveButton: 'renamed' });
  cleanups.push(() => ledger.stop());
  // This address shows the same page, but while held it answers nobody: a suite that opens it stays in that step.
  let letGo: (() => void) | undefined;
  let held = Promise.resolve();
  const hold = () => { heldPages = 0; held = new Promise(resolve => { letGo = resolve; }); return () => letGo?.(); };
  let heldPages = 0;
  const door = createServer((_request, response) => { heldPages += 1; void held.then(() => response.writeHead(302, { location: ledger.url }).end()); });
  await new Promise<void>(resolve => door.listen(0, '127.0.0.1', resolve));
  const doorUrl = `http://127.0.0.1:${(door.address() as AddressInfo).port}/`;
  cleanups.push(() => { letGo?.(); door.closeAllConnections(); door.close(); });
  const agent = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: false });
  const home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite',
    ...(mode === 'plain' ? { daemonAuthentication: 'existing-terminal' as const } : {}),
    serverEnv: { ...process.env, ...features,
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: mode === 'plain' ? 'plaintext_only' : 'required_e2ee' } });
  cleanups.push(() => home.stop());
  const owner = await home.createAccount('Suite author', mode === 'plain' ? { encryptionMode: 'plain' } : {});
  await home.claimHomeOwner(owner);
  const computer = await home.enrollDaemon(owner, { workspaceDir: ledger.projectDir,
    env: { ...features, HAPPIER_CLAUDE_PATH: agent.executablePath } });
  const { machineId } = computer.target;
  const target = { kind: 'machine', machineId, project: { machineId, directory: computer.workspaceDir } } as const;
  // An unattended start can't answer a question, so its person allowed these steps beforehand.
  const allowed: readonly ActionId[] = ['browser.view.open', 'browser.automation.click'];
  await runWithServerHttpBaseUrl(home.actionServerApiUrl, async () => {
    expect(await updateAccountSettingsV2WithRetry({ credentials: owner.credentials, shouldCommit: () => false,
      mutation: { operations: [{ op: 'set', key: 'actionsSettingsV1', value: projectNativeJsonValueForTransport(allowed.reduce((settings, actionId) =>
        setActionApprovalOverride({ settings, actionId, surface: 'api', approvalRequired: false }), normalizeActionsSettingsV1({}))) }] },
    })).toMatchObject({ status: 'applied' });
  });

  const mint = async () => {
    const issue = async (input: Record<string, unknown>) => {
      const result = await owner.executeAsPerson('account.apiTokens.create', { ...input, grant: API_TOKEN_FULL_GRANT_V1 });
      if (!result.ok) throw new Error(result.errorCode);
      return AccountApiTokensCreateActionOutputV1Schema.parse(result.result).token;
    };
    if (mode === 'e2ee') {
      let minted: { token: string; tokenId: string } | undefined;
      await withEncryptedMint(home, owner, async ({ tokenId, label, access, formatCredential }) => {
        minted = { tokenId, token: formatCredential(await issue({ tokenId, label, encryption: { access } })) };
      });
      if (!minted) throw new Error('Missing fixture token');
      return minted;
    }
    const tokenId = randomUUID();
    const accountId = readAccountIdFromToken(owner.auth.token);
    if (!accountId) throw new Error('Missing fixture Account ID');
    const label = await prepareCliPrivateLabel({ endpoint: home.actionServerApiUrl, token: owner.auth.token, accountId,
      accountMode: 'plain', homeId: home.serverId, recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
      binding: { entity: 'account_api_token', field: 'label', id: tokenId }, value: 'CI' });
    return { tokenId, token: await issue({ tokenId, label }) };
  };

  const openPage = (url: string) => ({ kind: 'action', id: 'open', actionId: 'browser.view.open', input: literals({
    kind: 'openView', platform: 'web', engineOverride: 'managed', focus: false,
    target: { kind: 'externalUrl', targetId: 'ledger', url } }) }) as const;
  const open = openPage(ledger.url);
  const press = (name: string) => ({ kind: 'action', id: 'press', actionId: 'browser.automation.click', input: literals({
    v: 1, requestedBy: 'system', actionKind: 'click', timeoutMs: 2_000, payload: { locator: `role=button[name="${name}"]` } }) }) as const;
  const { saved, repository } = await owner.withPersonActionClient(async act => {
    const accepted = (result: Awaited<ReturnType<typeof act>>) => {
      if (!result.ok) throw new Error(JSON.stringify(result));
      return result.result;
    };
    const create = async (input: Record<string, unknown>) =>
      accepted(await act('workflow.definition.create', input, { externalActionTarget: target }));
    const suite = async (title: string, name: string, options: { pages?: readonly (typeof open)[]; automaticLocatorRepair?: false } = {}) => {
      const { pages = [open], ...choices } = options;
      const tests = await Promise.all(pages.map(async page => WorkflowDefinitionCreateResultV1Schema.parse(await create({ definitionId: randomUUID(), metadata: { title: `${title} test` },
        definition: { version: 1, purpose: 'test', blocks: [page, press(name)] } }))));
      const definition = { version: 1, purpose: 'suite', defaults: { agentTarget }, ...choices,
        blocks: tests.map(({ definitionId }, index) => (
          { kind: 'workflow', id: `filter-${index}`, workflowRef: definitionId, input: {}, onFailure: { then: 'continue' } })) };
      const created = WorkflowDefinitionCreateResultV1Schema.parse(await create({ definitionId: randomUUID(), metadata: { title }, definition }));
      return { kind: 'saved', definitionId: created.definitionId, revision: created.revision } as const;
    };
    const opened = OpenProjectResultV1Schema.parse(accepted(await act('projects.open', { ...computer.target,
      source: { kind: 'folder', path: computer.workspaceDir }, materialization: { kind: 'attach' } }, { externalActionTarget: { kind: 'machine', machineId } })));
    if (opened.kind !== 'opened') throw new Error(`Project did not open: ${opened.kind}`);
    const project = { ...target, project: { ...target.project, workspaceRefId: opened.workspace.workspaceId } };
    await mkdir(join(computer.workspaceDir, '.happier/workflows'), { recursive: true });
    // The person saves both files, so the token may start exactly this version.
    const saveFile = async (name: string, definition: object) => {
      const path = `.happier/workflows/${name}.yaml`;
      const draft = await serializeWorkflowDocumentYamlV1({ kind: 'happier.workflow', version: 1, definition: { version: 1,
        blocks: [{ kind: 'wait', id: 'draft', document: { text: 'Draft', references: [], attachments: [] } }] } });
      await writeFile(join(computer.workspaceDir, path), draft);
      accepted(await act('workflow.definition.update', { workflow: `repo:${path}`, expectedHash: createHash('sha256').update(draft).digest('hex'),
        yaml: await serializeWorkflowDocumentYamlV1({ kind: 'happier.workflow', version: 1, definition }) }, { externalActionTarget: project }));
      return `repo:${path}`;
    };
    const child = await saveFile('filter', { version: 1, purpose: 'test', blocks: [open, press('Save filter')] });
    const workflow = await saveFile('suite', { version: 1, purpose: 'suite', defaults: { agentTarget },
      blocks: [{ kind: 'workflow', id: 'filter', workflowRef: child, input: {} }] });
    return { repository: { source: { kind: 'repo', workflow } as const, on: project }, saved: {
      renamed: await suite('Renamed button', 'Save filter'),
      green: await suite('Present button', 'Keep filter'),
      off: await suite('Search turned off', 'Save filter', { automaticLocatorRepair: false }),
      // Its first test misses the button at once, its second one waits at the held page.
      held: await suite('Held page', 'Save filter', { pages: [open, openPage(doorUrl)] }),
    } };
  });

  const ci = await mint();
  const reader = connect({ endpoint: home.actionServerApiUrl, token: (await mint()).token });
  cleanups.push(() => reader.close());
  // A Run is read where it was started: the Project is part of its address.
  const startedOn = new Map<string, typeof target | typeof repository.on>();
  const whereIs = (runId: string) => ({ target: startedOn.get(runId) ?? target });
  const read = async (runId: string) => WorkflowRunGetResultV1Schema.parse(await reader.actions.workflow.run.get({ runId }, whereIs(runId)));
  const exists = async (runId: string) =>
    WorkflowRunListResultV1Schema.parse(await reader.actions.workflow.run.list({ runId }, whereIs(runId))).runs.length > 0;
  // Like a CI job: one request starts the suite, and the connection is gone before its first test.
  const start = async (source: typeof saved.green | typeof repository.source, token = ci.token, on: typeof target | typeof repository.on = target) => {
    const client = connect({ endpoint: home.actionServerApiUrl, token });
    const runId = randomUUID();
    for (const id of [runId, workflowLocatorRepairSearchRunIdV1(runId)]) startedOn.set(id, on);
    try {
      const started = WorkflowRunStartResultV1Schema.parse(await client.actions.workflow.run.start(
        { runId, source, executionTarget: { kind: 'session' } }, { target: on }));
      expect(started.run.id).toBe(runId);
    } finally { await client.close(); }
    return runId;
  };
  const settled = async (runId: string, state: 'failed' | 'succeeded') => {
    await waitFor(async () => (await read(runId)).run.workflowCustodyState === 'settled', { timeoutMs: 120_000, context: `suite ${runId} ends` });
    const ended = await read(runId);
    expect(ended.run, JSON.stringify(ended.run)).toMatchObject(state === 'failed'
      ? { state, errorCode: 'workflow_tests_failed' } : { state });
    return ended;
  };

  const isHeld = async (runId: string) => heldPages > 0 && (await read(runId)).run.state === 'running';
  // The Run goes on while its person acts on it, so a press on a version that just changed is repeated.
  const control = async (actionId: 'workflow.run.pause' | 'workflow.run.resume' | 'workflow.run.cancel', runId: string, input: object = {}) => {
    for (;;) {
      const result = await owner.executeAsPerson(actionId, { ...input, runId, expectedRevision: (await read(runId)).run.revision },
        { externalActionTarget: target });
      if (!result.ok && result.errorCode === 'currentness_conflict') continue;
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
      return;
    }
  };

  return { home, owner, computer, agent, features, target, hold, isHeld, saved, repository, mint, read, exists, start, settled, control };
}

const noContent = { locatorRepairSearch: { code: 'encryption_material_unavailable' } };

describe.each(['e2ee', 'plain'] as const)('a Full token starts a browser suite and hangs up (%s Account)', mode => {
  const cleanups: (() => unknown)[] = [];
  let suites: Awaited<ReturnType<typeof startSuites>>;
  beforeAll(async () => { suites = await startSuites(mode, cleanups); }, 600_000);
  afterAll(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); }, 120_000);

  const expectNoSearch = async (...runIds: string[]) => {
    await new Promise(resolve => setTimeout(resolve, 5_000));
    for (const runId of runIds) expect(await suites.exists(workflowLocatorRepairSearchRunIdV1(runId))).toBe(false);
  };

  it.each(['saved', 'repository'] as const)('looks once for the renamed button of a %s suite', async kind => {
    const { owner, target, saved, repository, read, exists, start, settled } = suites;
    const { source, on } = kind === 'saved' ? { source: saved.renamed, on: target } : repository;
    const runId = await start(source, undefined, on);
    const ended = await settled(runId, 'failed');
    expect(ended.acceptedContext).not.toHaveProperty('locatorRepairSearch');
    const searchId = workflowLocatorRepairSearchRunIdV1(runId);
    await waitFor(() => exists(searchId), { timeoutMs: 30_000, context: `search after the ${kind} suite` });
    const search = await read(searchId);
    const marker = readWorkflowLocatorRepairSearchStepV1(search.authoredDefinition)?.marker;
    expect(marker).toMatchObject({ runId, targets: [{ leafId: 'press', oldLocator: 'role=button[name="Save filter"]' }] });
    // The person's own request for the same search opens the one that is there.
    const asked = await owner.executeAsPerson('workflow.run.locator_repair.search', { runId, occurrences: marker?.occurrences },
      { externalActionTarget: on });
    expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { run: { id: searchId }, admission: 'existing' } });
  }, 300_000);

  it('looks for nothing after a green suite or when the suite turned the search off', async () => {
    const { saved, start, settled } = suites;
    const green = await start(saved.green);
    await settled(green, 'succeeded');
    const off = await start(saved.off);
    expect((await settled(off, 'failed')).acceptedContext).not.toHaveProperty('locatorRepairSearch');
    await expectNoSearch(green, off);
  }, 300_000);

  it('looks for nothing when the token is withdrawn while its suite runs', async () => {
    const { owner, saved, mint, hold, isHeld, read, start } = suites;
    const withdrawn = await mint();
    const letGo = hold();
    const slow = await start(saved.held, withdrawn.token);
    await waitFor(() => isHeld(slow), { timeoutMs: 60_000, context: 'the second test opens the held page' });
    const revoked = await owner.executeAsPerson('account.apiTokens.revoke', { tokenId: withdrawn.tokenId });
    expect(revoked, JSON.stringify(revoked)).toMatchObject({ ok: true });
    letGo();
    await waitFor(async () => (await read(slow)).run.workflowCustodyState === 'settled', { timeoutMs: 120_000, context: 'the withdrawn suite ends' });
    expect((await read(slow)).run.state).toBe('failed');
    await expectNoSearch(slow);
  }, 300_000);

  it.runIf(mode === 'e2ee')('lets the kept content go when its waiting suite is stopped', async () => {
    const { home, owner, computer, saved, hold, read, start, settled, control } = suites;
    const allowAtOnce = async (maxActiveRunsPerMachine: number) => expect((await fetchJson<unknown>(
      `${home.actionServerApiUrl}/v3/automations/settings`, { method: 'PUT',
        headers: { Authorization: `Bearer ${owner.auth.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxActiveRunsPerMachine }) })).status).toBe(200);
    await allowAtOnce(1);
    const letGo = hold();
    try {
      const busy = await start(saved.held);
      await waitFor(async () => (await read(busy)).run.state === 'running', { timeoutMs: 60_000, context: 'the only place is taken' });
      const waiting = await start(saved.held);
      expect((await read(waiting)).run.state).toBe('queued');
      // The same owner code in this process, asking the same Home with the computer's own sign-in.
      const { machineId } = computer.target;
      const request = await openTokenStart();
      const keep = () => keepRunFollowUpContent(machineId, { runId: waiting, authorization: request.authorization,
        accepted: { machineId, definition: { purpose: 'suite' } } });
      const release = () => releaseEndedRunFollowUpContent({ token: owner.auth.token, serverHttpBaseUrl: home.actionServerApiUrl,
        signal: new AbortController().signal }, [waiting]);
      keep();
      await release();
      const kept = takeRunFollowUpContent(waiting);
      expect(kept).toBeDefined();
      kept?.dispose();
      keep();
      request.endRequest();
      await control('workflow.run.cancel', waiting);
      expect((await read(waiting)).run).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
      await release();
      expect(takeRunFollowUpContent(waiting)).toBeUndefined();
      letGo();
      await settled(busy, 'failed');
      await expectNoSearch(waiting);
    } finally { letGo(); await allowAtOnce(4); }
  }, 300_000);

  it.runIf(mode === 'e2ee')('says why it can\'t look after the computer restarted during the suite', async () => {
    const { computer, saved, hold, isHeld, read, start, settled, control } = suites;
    const letGo = hold();
    const resumed = await start(saved.held);
    await waitFor(() => isHeld(resumed), { timeoutMs: 60_000, context: 'its second test opens the held page' });
    await control('workflow.run.pause', resumed);
    letGo();
    await waitFor(async () => (await read(resumed)).run.state === 'paused', { timeoutMs: 60_000, context: 'the suite pauses before it presses' });
    await computer.restart();
    await control('workflow.run.resume', resumed, { mode: 'boundary' });
    expect((await settled(resumed, 'failed')).acceptedContext).toMatchObject(noContent);
    await expectNoSearch(resumed);
  }, 300_000);

  it.runIf(mode === 'e2ee')('starts no suite on another person\'s computer, so nothing is kept there', async () => {
    const { home, owner, agent, features, saved, start } = suites;
    const lender = await home.createAccount('Computer lender');
    const lent = await home.enrollDaemon(lender, { env: { ...features, HAPPIER_CLAUDE_PATH: agent.executablePath } });
    const shared = await lender.executeAsPerson('machines.access.grant.set', { ...lent.target, level: 'view', accessClass: 'full',
      principal: { kind: 'account', accountId: readAccountIdFromToken(owner.credentials.token) } });
    expect(shared, JSON.stringify(shared)).toMatchObject({ ok: true });
    await expect(start(saved.renamed, undefined, { kind: 'machine', machineId: lent.target.machineId,
      project: { machineId: lent.target.machineId, directory: lent.workspaceDir } })).rejects.toMatchObject({ code: 'target_not_local' });
  }, 300_000);
});
