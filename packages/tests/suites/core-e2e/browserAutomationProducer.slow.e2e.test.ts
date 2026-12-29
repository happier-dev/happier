import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ActionOperationAcceptedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ACTION_OPERATION_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { ActionOperationGetV1ResponseSchema, readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { BrowserAutomationActionResultV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { BrowserCommandDispatchResultV1Schema, BrowserOpenViewInProgressV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { BrowserContextSnapshotInteractiveElementV1Schema } from '@happier-dev/protocol/browser/context/v1';
import { DaemonBrowserRecordingStartResultV1Schema, DaemonBrowserRecordingStopResultV1Schema } from '@happier-dev/protocol/browser/recording/v1';
import { buildSessionMessagesPath, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import { deriveSessionBrowserProfileId } from '../../../../apps/cli/src/daemon/browser/profiles/store';
import { readStoredSessionMediaMessageMeta } from '../../../../apps/ui/sources/sync/domains/session/media/sessionMediaMessageMeta';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { startLedgerApp } from '../../src/testkit/ledgerApp';
import { createRunDirs } from '../../src/testkit/runDir';
import { startSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';

type Home = Awaited<ReturnType<typeof startProjectDaemonFixture>>;
type Owner = Awaited<ReturnType<Home['createAccount']>>;
type Machine = Awaited<ReturnType<Home['enrollDaemon']>>;
type Person = Parameters<Parameters<Owner['withPersonActionClient']>[0]>[0];
type AutomationKind = 'navigate' | 'type' | 'click' | 'waitFor' | 'semanticSnapshot';

const run = createRunDirs({ runLabel: 'aaw-built-browser-automation-producer' });

async function openLedgerView(execute: Person, machine: Machine, sessionId: string, url: string) {
  const viewId = randomUUID();
  const context = {
    defaultSessionId: sessionId,
    externalActionTarget: { kind: 'machine', machineId: machine.target.machineId } as const,
  };
  async function action(id: Parameters<Person>[0], input: unknown): Promise<unknown> {
    const result = await execute(id, input, context);
    if (!result.ok) throw new Error(`${id}: ${JSON.stringify(result)}`);
    return result.result;
  }
  const opened = await action('browser.view.open', {
    kind: 'openView', commandId: randomUUID(), browserSessionId: sessionId, viewId,
    platform: 'web', engineOverride: 'managed', focus: false,
    target: { kind: 'externalUrl', targetId: 'ledger', url },
  });
  const provisioning = BrowserOpenViewInProgressV1Schema.safeParse(opened);
  const accepted = ActionOperationAcceptedResultSchema.safeParse(opened);
  const operationId = provisioning.success ? provisioning.data.operationId : accepted.data?.operationId;
  let dispatched = opened;
  if (operationId) {
    const receipt = ActionOperationGetV1ResponseSchema.parse(await action(ACTION_OPERATION_GET_ACTION_ID_V1, {
      serverId: machine.target.serverId, machineId: machine.target.machineId, operationId, waitForTerminal: true,
    }));
    const terminal = receipt.kind === 'found' && readActionOperationTerminalResultV1(receipt.operation);
    if (!terminal || !terminal.ok) throw new Error(`Browser open operation: ${JSON.stringify(receipt)}`);
    dispatched = terminal.result;
  }
  const result = BrowserCommandDispatchResultV1Schema.parse(dispatched);
  expect(result).toMatchObject({ status: 'dispatched', adapterKind: 'chromiumSidecar' });
  if (result.status !== 'dispatched') throw new Error(result.error.code);
  let generation = result.events.findLast(event => event.kind === 'navigationStateChanged')?.navigationGeneration ?? 0;
  const profileId = deriveSessionBrowserProfileId(sessionId);
  async function automate(kind: AutomationKind, payload: Record<string, unknown> = {}) {
    const execution = BrowserAutomationActionResultV1Schema.parse(await action(`browser.automation.${kind}`, {
      v: 1, automationRequestId: randomUUID(), browserSessionId: sessionId, viewId,
      navigationGeneration: generation, requestedBy: 'user', requesterRef: { kind: 'user', id: sessionId },
      actionKind: kind, payload, timeoutMs: 15_000,
    }));
    expect(execution, kind).toMatchObject({ status: 'succeeded', adapterKind: 'chromiumSidecar' });
    generation = execution.navigationGenerationAfter;
    return execution.resultSummary;
  }
  return { action, automate, viewId, profileId, get navigationGeneration() { return generation; } };
}

describe('core e2e: browser automation and recording through a real managed Chrome sidecar', () => {
  const testDir = run.testDir('ledger');
  let ledger: Awaited<ReturnType<typeof startLedgerApp>>;
  let home: Home;
  let owner: Owner;
  let machine: Machine;

  beforeAll(async () => {
    ledger = await startLedgerApp();
    home = await startProjectDaemonFixture({
      testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction',
      serverEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      },
    });
    owner = await home.createAccount('ledger-owner', { encryptionMode: 'plain' });
    machine = await home.enrollDaemon(owner, { workspaceDir: ledger.projectDir });
  });

  afterAll(async () => {
    try { await home?.stop(); }
    finally { await ledger?.stop(); }
  });

  async function withLedgerView(runView: (view: Awaited<ReturnType<typeof openLedgerView>>, sessionId: string) => Promise<void>) {
    await owner.withPersonActionClient(async executeAsPerson => {
      const session = await startSessionMcpAgent({
        testDir, directory: machine.workspaceDir, daemonState: machine.daemon.state, executeAsPerson,
      });
      const view = await openLedgerView(executeAsPerson, machine, session.sessionId, ledger.url);
      try {
        await runView(view, session.sessionId);
      } finally {
        await view.action('browser.view.close', {
          kind: 'closeView', commandId: randomUUID(), browserSessionId: session.sessionId, viewId: view.viewId,
        });
      }
    });
  }

  it('navigates, types, clicks, waits, and snapshots the Ledger through public Actions', async () => {
    await withLedgerView(async view => {
      const { automate } = view;
      await automate('navigate', { url: new URL('?visit=filter', ledger.url).href });
      expect(await automate('waitFor', { locator: '#filter-summary' })).toMatchObject({ present: true });
      const initial = await automate('semanticSnapshot');
      expect(initial).toMatchObject({ visibleText: expect.stringContaining('Lakeside (paid)'), interactiveElements: expect.any(Array) });
      const save = (Array.isArray(initial?.interactiveElements) ? initial.interactiveElements : [])
        .map(item => BrowserContextSnapshotInteractiveElementV1Schema.parse(item))
        .find(item => item.name === 'Save filter' && item.role === 'button');
      if (!save) throw new Error('Ledger snapshot did not include its Save filter button');
      await automate('type', { locator: '#invoice-status', text: 'open' });
      await automate('click', { locator: save.selector });
      const filtered = await automate('semanticSnapshot');
      expect(filtered?.visibleText).toEqual(expect.stringContaining('Saved filter: open'));
      expect(filtered?.visibleText).toEqual(expect.stringContaining('Northwind (open)'));
      expect(filtered?.visibleText).not.toEqual(expect.stringContaining('Lakeside (paid)'));

      await automate('navigate', { url: new URL('?visit=reload', ledger.url).href });
      expect(await automate('waitFor', { locator: '#filter-summary' })).toMatchObject({ present: true });
      const reloaded = await automate('semanticSnapshot');
      expect(reloaded?.visibleText).toEqual(expect.stringContaining('All invoice statuses'));
      expect(reloaded?.visibleText).toEqual(expect.stringContaining('Lakeside (paid)'));
    });
  });

  it('returns whole-page screenshot geometry through the signed-in Home Action', async () => {
    await withLedgerView(async (view, sessionId) => {
      const { viewId, action, automate } = view;
      const viewport = { width: 361, height: 300 };
      expect(await action('browser.view.setViewport', {
        kind: 'setViewport', commandId: randomUUID(), browserSessionId: sessionId, viewId,
        emulation: { kind: 'custom', ...viewport },
      })).toMatchObject({ status: 'dispatched' });
      expect(await automate('waitFor', { locator: '#filter-summary' })).toMatchObject({ present: true });
      await expect(action('browser.context.captureScreenshot', {
        browserSessionId: sessionId, viewId, navigationGeneration: view.navigationGeneration,
        contextId: randomUUID(), wholePage: true,
      })).resolves.toMatchObject({
        kind: 'browserScreenshot', lifecycleState: 'available', wholePage: true, viewport,
        scroll: { x: 0, y: 0 }, seen: { x: 0, y: 0, width: viewport.width },
        media: { width: viewport.width, height: expect.any(Number) },
      });
    });
  });

  it('finalizes a real same-view recording and reads it back through its Session media reference', async () => {
    await withLedgerView(async (view, sessionId) => {
      const messageLocalId = randomUUID();
      const started = DaemonBrowserRecordingStartResultV1Schema.parse(await view.action('browser.recording.start', {
        browserSessionId: sessionId, viewId: view.viewId, profileId: view.profileId,
        targetKind: 'externalUrl', adapterKind: 'chromiumSidecar', renderEngineKind: 'streamedSurface',
        captureKind: 'cdpScreencast', fidelity: 'cdp', navigationGeneration: view.navigationGeneration,
        mimeType: 'video/mp4', retentionClass: 'preSend', mediaTarget: { sessionId, messageLocalId },
      }));
      expect(started).toMatchObject({ status: 'started' });
      if (started.status !== 'started') throw new Error(JSON.stringify(started));
      await view.automate('type', { locator: '#invoice-name', text: 'Recording invoice' });
      await view.automate('click', { locator: '#add-invoice' });
      expect(await view.automate('semanticSnapshot')).toMatchObject({
        visibleText: expect.stringContaining('Recording invoice (open)'),
      });

      const stopped = DaemonBrowserRecordingStopResultV1Schema.parse(await view.action('browser.recording.stop', {
        recordingId: started.recording.recordingId, navigationGenerationEnd: view.navigationGeneration,
      }));
      expect(stopped).toMatchObject({ status: 'finalized', recording: { viewId: view.viewId, mediaRef: expect.any(Object) } });
      if (stopped.status !== 'finalized' || !stopped.recording.mediaRef) throw new Error(JSON.stringify(stopped));
      expect(stopped.recording.durationMs).toBeGreaterThan(0);

      const response = await fetch(new URL(buildSessionMessagesPath({ sessionId, scope: 'all', afterSeq: 0 }), home.server.baseUrl), {
        headers: { Authorization: `Bearer ${owner.auth.token}` },
      });
      expect(response.status).toBe(200);
      const transcript = SessionMessagesPageV1Schema.parse(await response.json());
      const message = transcript.messages.find(row => row.localId === messageLocalId);
      expect(message?.content.t).toBe('plain');
      if (message?.content.t !== 'plain') throw new Error('Recording transcript attachment was not found');
      const record = message.content.v;
      const meta = record && typeof record === 'object' && 'meta' in record ? record.meta : undefined;
      const media = readStoredSessionMediaMessageMeta(meta)?.inlineMedia.find(item => item.id === stopped.recording.mediaRef?.mediaId);
      expect(media?.mediaKind).toBe('video');
      if (media?.mediaKind !== 'video') throw new Error('Recording video was not found in the Session media');
      const bytes = await readFile(join(machine.workspaceDir, media.path));
      expect(bytes.length).toBeGreaterThan(0);
      expect(bytes.subarray(4, 8).toString('ascii')).toBe('ftyp');
    });
  });
});
