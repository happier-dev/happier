import {
  BrowserAutomationActionResultV1Schema,
  BrowserAutomationTimelineV1Schema,
  type BrowserAutomationActionRequestV1,
} from '@happier-dev/protocol/browser/automation/v1';
import type { BrowserCommandDispatchResultV1 } from '@happier-dev/protocol';
import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { describe, expect, it, vi } from 'vitest';

import { registerTranscriptSecret, TRANSCRIPT_SECRET_REDACTED } from '@/api/session/client/transport/transcriptSecretRedaction';

import { createBrowserAutomationDaemonService } from './service';
import type { BrowserAutomationAdapter } from './adapters/types';
import { createBrowserAutomationCdpAdapter } from './adapters/cdp';
import { createBrowserAutomationOwnerRegistry } from './owners';

const view = { browserSessionId: 'browser_session_1', viewId: 'view_1' } as const;
const agentRef = { kind: 'agent', id: 'agent_1' } as const;
const pluginRef = { kind: 'plugin', id: 'plugin_1' } as const;
type ViewLifecycleEvent = Readonly<{
  type: 'bound' | 'unbound';
  browserSessionId: string;
  viewId: string;
  sourceDestroyed?: boolean;
}>;

function readOnlyAdapter(): BrowserAutomationAdapter {
  return {
    adapterKind: 'chromiumSidecar',
    execute: vi.fn(async () => ({
      status: 'succeeded' as const,
      fidelity: 'cdp' as const,
      trustedInput: true,
      resultSummary: { nodes: 3 },
    })),
  };
}

function request(
  overrides: Partial<BrowserAutomationActionRequestV1> = {},
): BrowserAutomationActionRequestV1 {
  return {
    v: 1,
    automationRequestId: `req_${Math.random().toString(36).slice(2)}`,
    browserSessionId: 'browser_session_1',
    viewId: 'view_1',
    navigationGeneration: 0,
    requestedBy: 'agent',
    requesterRef: agentRef,
    actionKind: 'snapshot',
    payload: {},
    timeoutMs: 5_000,
    ...overrides,
  } as BrowserAutomationActionRequestV1;
}

describe('browser automation daemon service', () => {
  it('records only the withholding fact for a typed Browser operand', async () => {
    const service = createBrowserAutomationDaemonService({ adapter: readOnlyAdapter() });
    try {
      const inputs = request({
        automationRequestId: 'type-search',
        actionKind: 'type',
        payload: { locator: '#search', text: 'AC/DC?' },
      });
      await expect(service.execute(inputs, { callerSessionId: view.browserSessionId }, 'browser.automation.type'))
        .resolves.toMatchObject({ status: 'succeeded' });
      const [evidence] = service.readReviewActions(view);
      expect(evidence).toMatchObject({ requestId: 'type-search', withheldOperand: { protection: 'unobserved' } });
      expect(evidence?.input).toBeUndefined();
      expect(JSON.stringify(evidence)).not.toContain('AC/DC?');
    } finally { service.dispose(); }
  });

  it('keeps queries and entered text out of the page address a Review reader sees', async () => {
    let currentUrl = '';
    const service = createBrowserAutomationDaemonService({ adapter: { ...readOnlyAdapter(), readReviewPageUrl: () => currentUrl } });
    const run = async (automationRequestId: string, actionKind: 'check' | 'type' | 'navigate', payload: Record<string, unknown>) => {
      await expect(service.execute(request({ automationRequestId, actionKind, payload }),
        { callerSessionId: view.browserSessionId }, `browser.automation.${actionKind}`)).resolves.toMatchObject({ status: 'succeeded' });
    };
    const addressAt = async (url: string) => {
      currentUrl = url;
      const automationRequestId = `check:${url}`;
      await run(automationRequestId, 'check', { expect: { kind: 'url', match: 'contains', value: '/' } });
      return service.readReviewActions(view).find(action => action.requestId === automationRequestId)?.pageUrl;
    };
    try {
      expect.soft(await addressAt('https://example.test/magic?8f3kd02lqpz9xw1c')).toBe('https://example.test/magic');
      await run('type-search', 'type', { locator: '#search', text: 'Jane@example.com' });
      expect.soft(await addressAt('https://example.test/search/jane%40example.com/results')).toBe('https://example.test');
      await run('open-reset', 'navigate', { url: 'https://example.test/reset/blue-river' });
      expect.soft(await addressAt('https://example.test/reset/blue-river/confirm')).toBe('https://example.test');
      expect.soft(await addressAt('https://example.test/invoices')).toBe('https://example.test/invoices');
    } finally { service.dispose(); }
  });

  it('withholds printable presses and preserves navigation keys and shortcuts', async () => {
    const service = createBrowserAutomationDaemonService({ adapter: readOnlyAdapter() });
    try {
      for (const [automationRequestId, payload] of [
        ['printable', { locator: '#entry', key: '7' }],
        ['navigation', { locator: '#entry', key: 'Tab' }],
        ['shortcut', { locator: '#entry', key: 'a', modifiers: ['control'] }],
      ] as const) {
        await service.execute(request({ automationRequestId, actionKind: 'press', payload }),
          { callerSessionId: view.browserSessionId }, 'browser.automation.press');
      }
      const [printable, navigation, shortcut] = service.readReviewActions(view);
      expect.soft(printable).toMatchObject({ withheldOperand: { protection: 'unobserved' } });
      expect.soft(printable?.input).toBeUndefined();
      expect(navigation?.input).toMatchObject({ payload: { key: 'Tab' } });
      expect(shortcut?.input).toMatchObject({ payload: { key: 'a', modifiers: ['control'] } });
      const entry = service.getTimeline(view).entries.find(entry => entry.automationRequestId === 'printable');
      expect(entry).toBeDefined();
      expect(entry?.targetSummary).not.toHaveProperty('key');
    } finally { service.dispose(); }
  });

  it('carries a confirmed protected target into Review evidence without its text', async () => {
    const service = createBrowserAutomationDaemonService({ adapter: {
      ...readOnlyAdapter(),
      execute: async () => ({ status: 'succeeded', fidelity: 'cdp', trustedInput: true, protectedOperand: true }),
    } });
    try {
      await service.execute(request({
        automationRequestId: 'type-password',
        actionKind: 'type',
        payload: { locator: '#password', text: 'sample field value' },
      }), { callerSessionId: view.browserSessionId }, 'browser.automation.type');
      expect(service.readReviewActions(view)).toContainEqual(expect.objectContaining({
        requestId: 'type-password', withheldOperand: { protection: 'protected' },
      }));
      expect(JSON.stringify(service.readReviewActions(view))).not.toContain('sample field value');
    } finally { service.dispose(); }
  });

  it('marks a typed operand containing a registered live secret as protected', async () => {
    const service = createBrowserAutomationDaemonService({ adapter: readOnlyAdapter() });
    const syntheticValue = 'fixture private value for Browser evidence';
    const release = registerTranscriptSecret(syntheticValue);
    try {
      const inputs = request({
        automationRequestId: 'type-protected',
        actionKind: 'type',
        payload: { locator: '#search', text: syntheticValue },
      });
      await expect(service.execute(inputs, { callerSessionId: view.browserSessionId }, 'browser.automation.type'))
        .resolves.toMatchObject({ status: 'succeeded' });
      expect(service.readReviewActions(view)).toContainEqual(expect.objectContaining({
        requestId: 'type-protected', withheldOperand: { protection: 'protected' },
      }));
      expect(JSON.stringify(service.readReviewActions(view)).includes(syntheticValue)).toBe(false);
    } finally { release(); service.dispose(); }
  });

  it('masks registered secrets in the Browser check result handed to a Workflow', async () => {
    const secret = 'fixture private value for Workflow check';
    const release = registerTranscriptSecret(secret);
    const service = createBrowserAutomationDaemonService({ adapter: {
      ...readOnlyAdapter(),
      execute: async () => ({ status: 'succeeded', fidelity: 'cdp', trustedInput: true,
        resultSummary: { check: { met: false, expected: 'A ready invoice', observed: `Invoice for ${secret}` } } }),
    } });
    try {
      const result = await service.execute(request({
        requestedBy: 'system', actionKind: 'check',
        payload: { locator: '#invoice', expect: { kind: 'text', match: 'equals', value: 'A ready invoice' } },
      }), { workflowAction: true }, BROWSER_AUTOMATION_CHECK_ACTION_ID_V1);
      expect(result.check).toEqual({ met: false, expected: 'A ready invoice', observed: `Invoice for ${TRANSCRIPT_SECRET_REDACTED}` });
    } finally { release(); service.dispose(); }
  });

  it('uses the Browser event as the chapter identity and withholds proof for a reused request ID', async () => {
    const service = createBrowserAutomationDaemonService({ adapter: readOnlyAdapter() });
    const chapters: string[] = [];
    const unsubscribe = service.subscribeActionChapters(view, ({ chapter }) => chapters.push(chapter.chapterId));
    try {
      const inputs = request({ automationRequestId: 'reused' });
      await expect(service.execute(inputs, { callerSessionId: view.browserSessionId }, 'browser.automation.snapshot'))
        .resolves.toMatchObject({ status: 'succeeded' });
      // The second event need not qualify as Review evidence to make its request ID ambiguous.
      await expect(service.execute(inputs)).resolves.toMatchObject({ status: 'succeeded' });
      const entries = service.getTimeline(view).entries;
      expect(chapters).toEqual(entries.map(entry => entry.timelineEntryId));
      expect(new Set(chapters).size).toBe(2);
      expect(service.readReviewActions(view)).toEqual([
        { requestId: 'reused', actionId: 'browser.automation.snapshot', status: 'succeeded', ambiguousRequestId: true },
      ]);
    } finally { unsubscribe?.(); service.dispose(); }
  });

  it('withholds Review evidence when an earlier occurrence of a request ID fell out of the timeline', async () => {
    const service = createBrowserAutomationDaemonService({ adapter: readOnlyAdapter() });
    try {
      const inputs = request({ automationRequestId: 'reused' });
      await service.execute(inputs);
      const { maxEntries } = service.getTimeline(view);
      if (maxEntries === undefined) throw new Error('Expected the Browser timeline to report its capacity.');
      for (let index = 0; index < maxEntries - 1; index += 1) {
        await service.execute(request({ automationRequestId: `filler_${index}` }));
      }
      await service.execute(inputs, { callerSessionId: view.browserSessionId }, 'browser.automation.snapshot');
      expect(service.getTimeline(view).entries.filter(entry => entry.automationRequestId === 'reused')).toHaveLength(1);
      expect(service.readReviewActions(view)).toEqual([
        { requestId: 'reused', actionId: 'browser.automation.snapshot', status: 'succeeded', ambiguousRequestId: true },
      ]);
    } finally { service.dispose(); }
  });

  it('leaves input admission to the input owner without a service preflight', async () => {
    const service = createBrowserAutomationDaemonService({ adapter: readOnlyAdapter() });
    try {
      expect(await service.execute(request())).toMatchObject({ status: 'succeeded' });
      const preflight = vi.spyOn(service.getInputControl(view), 'getAdmissionFailure');
      expect(await service.execute(request({ actionKind: 'click', payload: { locator: { kind: 'css', value: '#submit' } } })))
        .toMatchObject({ status: 'succeeded' });
      expect(preflight).not.toHaveBeenCalled();
    } finally { service.dispose(); }
  });
  it.each(['disconnect', 'handBack', 'close', 'dispose'] as const)('releases the held physical pointer on viewer %s', async boundary => {
    let pointerHeld = true;
    const service = createBrowserAutomationDaemonService({ adapter: {
      ...readOnlyAdapter(),
      // Physical input is an external CDP boundary; custody and lifecycle stay real.
      releaseInput: async () => { pointerHeld = false; },
    } });
    try {
      await service.recordHumanInput({ ...view, authority: 'present_user' });
      expect(service.claimViewerInput({ ...view, viewerId: 'viewer' })).toEqual({ ok: true });
      if (boundary === 'disconnect') service.releaseViewerInput({ ...view, viewerId: 'viewer' });
      else if (boundary === 'handBack') await service.handBack({ ...view, authority: 'present_user' });
      else if (boundary === 'close') service.closeView(view);
      else service.dispose();
      await Promise.resolve();
      expect(pointerHeld).toBe(false);
    } finally { service.dispose(); }
  });

  it('keeps human control until the physical pointer release settles before hand back', async () => {
    let finishRelease: () => void = () => undefined;
    const release = new Promise<void>(resolve => { finishRelease = resolve; });
    const service = createBrowserAutomationDaemonService({ adapter: { ...readOnlyAdapter(), releaseInput: () => release } });
    try {
      await service.recordHumanInput({ ...view, authority: 'present_user' });
      expect(service.claimViewerInput({ ...view, viewerId: 'viewer' })).toEqual({ ok: true });
      const yielding = service.handBack({ ...view, authority: 'present_user' });
      expect(service.getStatus(view).controller).toBe('human');
      expect(service.isViewerControlling({ ...view, viewerId: 'viewer' })).toBe(false);
      finishRelease();
      expect(await yielding).toEqual({ ok: true });
      expect(service.getStatus(view).controller).toBe('none');
    } finally { finishRelease(); service.dispose(); }
  });

  it('yields disconnected viewer control after physical release without releasing a newer viewer', async () => {
    let finishRelease: () => void = () => undefined;
    const release = new Promise<void>(resolve => { finishRelease = resolve; });
    const service = createBrowserAutomationDaemonService({ adapter: { ...readOnlyAdapter(), releaseInput: () => release } });
    try {
      await service.recordHumanInput({ ...view, authority: 'present_user' });
      service.claimViewerInput({ ...view, viewerId: 'old' });
      const disconnecting = service.releaseViewerInput({ ...view, viewerId: 'old' });
      expect(service.getStatus(view).controller).toBe('human');
      expect(service.claimViewerInput({ ...view, viewerId: 'new' })).toEqual({ ok: true });
      finishRelease();
      await disconnecting;
      expect(service.isViewerControlling({ ...view, viewerId: 'new' })).toBe(true);
      await service.releaseViewerInput({ ...view, viewerId: 'new' });
      await vi.waitFor(() => expect(service.getStatus(view).controller).toBe('none'));
    } finally { finishRelease(); service.dispose(); }
  });

  it('counts somebody who only watches as looking at the Browser, never as its controller', async () => {
    const service = createBrowserAutomationDaemonService({ adapter: readOnlyAdapter() });
    const watcher = { ...view, viewerId: 'watcher' };
    try {
      service.registerViewer({ ...watcher, watchOnly: true });
      expect(service.hasSessionViewer(view.browserSessionId)).toBe(true);
      await service.recordHumanInput({ ...view, authority: 'present_user' });
      expect(service.isViewerControlling(watcher)).toBe(false);
      await service.releaseViewerInput(watcher);
      expect(service.hasSessionViewer(view.browserSessionId)).toBe(false);
      expect(service.getStatus(view).controller).toBe('human');
    } finally { service.dispose(); }
  });

  it.each([false, true])('keeps the sole presentation in control after the second closes (opened before takeover: %s)', async secondBeforeTakeover => {
    const service = createBrowserAutomationDaemonService({ adapter: readOnlyAdapter() });
    const first = { ...view, viewerId: 'first-presentation' };
    const second = { ...view, viewerId: 'second-presentation' };
    try {
      service.registerViewer(first);
      if (secondBeforeTakeover) service.registerViewer(second);
      // Navigation takes human control before either presentation sends stream input.
      await service.recordHumanInput({ ...view, authority: 'present_user' });
      if (!secondBeforeTakeover) service.registerViewer(second);
      await service.releaseViewerInput(second);
      expect(service.isViewerControlling(first)).toBe(true);
      expect(service.claimViewerInput(first)).toEqual({ ok: true });
      await service.releaseViewerInput(first);
      expect(service.isViewerControlling(first)).toBe(false);
      expect(service.getStatus(view).controller).toBe('none');
    } finally { service.dispose(); }
  });

  it('gives control to the screen that types an address, also from the screen that had it', async () => {
    const service = createBrowserAutomationDaemonService({ adapter: readOnlyAdapter() });
    const [anna, ben] = [{ ...view, viewerId: 'anna' }, { ...view, viewerId: 'ben' }];
    const dispatched: BrowserCommandDispatchResultV1 = { v: 1, commandId: 'go', status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] };
    try {
      service.registerViewer(anna);
      service.registerViewer(ben);
      await service.recordHumanInput({ ...ben, authority: 'present_user' });
      await service.executeControlCommand({ kind: 'navigate', commandId: 'go', url: 'https://example.test/', ...anna }, 'present_user', async () => dispatched);
      expect(service.isViewerControlling(anna)).toBe(true);
      expect(service.isViewerControlling(ben)).toBe(false);
    } finally { service.dispose(); }
  });

  it('retains human control when the physical pointer release is unknown so hand back can be retried', async () => {
    let releaseFails = true;
    const service = createBrowserAutomationDaemonService({ adapter: { ...readOnlyAdapter(), releaseInput: async () => {
      if (releaseFails) throw new Error('CDP acknowledgement lost');
    } } });
    const [anna, ben] = [{ ...view, viewerId: 'anna' }, { ...view, viewerId: 'ben' }];
    try {
      service.registerViewer(anna);
      service.registerViewer(ben);
      await service.recordHumanInput({ ...anna, authority: 'present_user' });
      expect(await service.handBack({ ...view, authority: 'present_user' })).toEqual({ ok: false });
      expect(service.getStatus(view).controller).toBe('human');
      expect(service.isViewerControlling(anna)).toBe(true);
      releaseFails = false;
      expect(await service.handBack({ ...view, authority: 'present_user' })).toEqual({ ok: true });
    } finally { service.dispose(); }
  });

  it('owns recent activity retention and retires the closed view', async () => {
    const service = createBrowserAutomationDaemonService({ adapter: readOnlyAdapter() });
    for (let index = 0; index < 501; index++) {
      expect((await service.execute(request({ automationRequestId: `recent_${index}` }))).status).toBe('succeeded');
    }
    const timeline = service.getTimeline(view);
    expect(timeline.entries).toHaveLength(500);
    expect(timeline.entries[0]?.automationRequestId).toBe('recent_1');
    expect(timeline.entries.at(-1)?.automationRequestId).toBe('recent_500');
    service.closeView(view);
    expect(service.getRuntimeStats().runtimeCount).toBe(0);
    expect(service.getTimeline(view).entries).toEqual([]);
    service.dispose();
  });
  it('publishes uncertainty recovery only after a successful fresh observation without replaying the interrupted input', async () => {
    let finishClick: () => void = () => undefined;
    const click = new Promise<void>(resolve => { finishClick = resolve; });
    let snapshotSucceeds = false;
    const physicalActions: string[] = [];
    const service = createBrowserAutomationDaemonService({ adapter: {
      adapterKind: 'chromiumSidecar',
      execute: async input => {
        physicalActions.push(input.actionKind);
        if (input.actionKind === 'click') {
          await click;
          return { status: 'canceled', fidelity: 'cdp', trustedInput: true, errorCode: 'user_canceled', interruptionCompletion: 'uncertain' };
        }
        return { status: snapshotSucceeds ? 'succeeded' : 'failed',
          fidelity: 'cdp', trustedInput: true,
          ...(!snapshotSucceeds ? { errorCode: 'runtime_unavailable' as const } : {}) };
      },
    } });
    const events: unknown[] = [];
    service.subscribeBrowserEvents(event => events.push(event));
    try {
      const pending = service.execute(request({ actionKind: 'click' }));
      const takeover = service.recordHumanInput({ ...view, authority: 'present_user' });
      finishClick();
      await pending;
      await takeover;
      expect(service.getStatus(view)).toMatchObject({ controller: 'human', uncertain: true });
      expect(await service.execute(request({ requestedBy: 'user' }))).toMatchObject({ status: 'failed' });
      expect(service.getStatus(view)).toMatchObject({ controller: 'human', uncertain: true });
      snapshotSucceeds = true;
      expect(await service.execute(request({ requestedBy: 'user' }))).toMatchObject({ status: 'succeeded' });
      expect(events.at(-1)).toMatchObject({ kind: 'controllerChanged', state: { controller: 'human', uncertain: false } });
      expect(physicalActions).toEqual(['click', 'snapshot', 'snapshot']);
    } finally { service.dispose(); }
  });
  it('preserves the physical producer native observation qualification on a prepared target', async () => {
    const service = createBrowserAutomationDaemonService({ adapter: createBrowserAutomationCdpAdapter({ transport: {
      ownsView: () => true,
      dispatchControlCommand: async () => { throw new Error('unexpected navigation'); },
      dispatchPageQuery: async () => ({ ok: true }),
      // This is the physical CDP transport boundary; the service and shared input owner remain real.
      prepareConfidentialFill: async () => ({ nativeObservation: 'not_observable',
        fill: async () => ({ status: 'filled', code: 'filled' }),
        finish: async () => undefined,
      }),
    } }) });
    const target = await service.prepareConfidentialFill({
      serverId: 'home', sessionId: 'session', machineId: 'machine', purpose: 'Sign in', ...view,
      tabId: 'tab', frameId: 'frame', documentId: 'document', navigationGeneration: 0,
      origin: 'https://example.test', field: { fieldId: '1', focusId: '1', locator: '#password' },
    }, { authority: 'present_user', actionCaller: { kind: 'host' } });
    try {
      expect(target).toMatchObject({ nativeObservation: 'not_observable' });
    } finally { if (!('status' in target)) await target.finish(); service.dispose(); }
  });
  it('refuses another confidential preparation while one is still active', async () => {
    const owners = createBrowserAutomationOwnerRegistry();
    const physicalPreparation: string[] = [];
    let releasePreparation: () => void = () => undefined;
    const preparing = new Promise<void>(resolve => { releasePreparation = resolve; });
    let resolveStarted: () => void = () => undefined;
    const started = new Promise<void>(resolve => { resolveStarted = resolve; });
    const service = createBrowserAutomationDaemonService({ owners, adapter: createBrowserAutomationCdpAdapter({ transport: {
      ownsView: () => true,
      dispatchControlCommand: async () => { throw new Error('unexpected navigation'); },
      dispatchPageQuery: async () => ({ ok: true }),
      prepareConfidentialFill: async () => {
        physicalPreparation.push('prepare');
        resolveStarted();
        await preparing;
        return { fill: async () => ({ status: 'filled', code: 'filled' }),
          finish: async () => undefined };
      },
    } }) });
    const confidentialRequest = {
        serverId: 'home', sessionId: 'session', machineId: 'machine', purpose: 'Sign in', ...view,
        tabId: 'tab', frameId: 'frame', documentId: 'document', navigationGeneration: 0,
        origin: 'https://example.test', field: { fieldId: '1', focusId: '1', locator: '#password' },
    };
    const firstPreparation = service.prepareConfidentialFill(confidentialRequest, { authority: 'present_user', actionCaller: { kind: 'host' } });
    await started;
    const overlapping = service.prepareConfidentialFill(confidentialRequest,
      { authority: 'present_user', actionCaller: { kind: 'host' } });
    releasePreparation();
    const first = await firstPreparation;
    try {
      expect(await overlapping).toEqual({ status: 'refused', code: 'observation_unavailable' });
      expect('status' in first).toBe(false);
      expect(await service.prepareConfidentialFill(confidentialRequest,
        { authority: 'present_user', actionCaller: { kind: 'host' } })).toEqual({ status: 'refused', code: 'observation_unavailable' });
      expect(physicalPreparation).toEqual(['prepare']);
      expect(owners.isObservationHeld(view)).toBe(true);
    } finally { if (!('status' in first)) await first.finish(); service.dispose(); }
  });

  it.each(['filled', 'unknown'] as const)('preserves older confidentiality and admits fresh human input only after known %s settlement', async firstStatus => {
    const owners = createBrowserAutomationOwnerRegistry();
    let preparation = 0;
    let physicalFills = 0;
    const service = createBrowserAutomationDaemonService({ owners, adapter: createBrowserAutomationCdpAdapter({ transport: {
      ownsView: () => true,
      dispatchControlCommand: async () => { throw new Error('unexpected navigation'); },
      dispatchPageQuery: async () => ({ ok: true }),
      prepareConfidentialFill: async () => {
        const ordinal = ++preparation;
        return {
          isSafe: async () => ordinal === 3,
          fill: async () => { physicalFills += 1; return ordinal === 3 ? { status: 'refused', code: 'target_changed' }
            : ordinal === 1 && firstStatus === 'unknown' ? { status: 'unknown', code: 'delivery_unknown' }
              : { status: 'filled', code: 'filled' }; },
          finish: async () => undefined,
        };
      },
    } }) });
    try {
      for (const [index, locator] of ['#username', '#password', '#declined'].entries()) {
        const target = await service.prepareConfidentialFill({
          serverId: 'home', sessionId: 'session', machineId: 'machine', purpose: 'Sign in', ...view,
          tabId: 'tab', frameId: 'frame', documentId: 'document', navigationGeneration: 0,
          origin: 'https://example.test', field: { fieldId: String(index + 1), focusId: String(index + 1), locator },
        }, { authority: 'present_user', actionCaller: { kind: 'host' } });
        expect('status' in target).toBe(false);
        if ('status' in target) throw new Error('expected independently approved physical target');
        try {
          expect(await target.fill(new Uint8Array([1]))).toMatchObject({
            status: index === 0 ? firstStatus : firstStatus === 'unknown' ? 'refused' : index === 1 ? 'filled' : 'refused',
          });
        } finally { await target.finish(); }
        expect(owners.isObservationHeld(view)).toBe(true);
      }
      expect(preparation).toBe(3);
      expect(physicalFills).toBe(firstStatus === 'unknown' ? 1 : 3);
      expect(service.getStatus(view).uncertain).toBe(firstStatus === 'unknown');
      if (firstStatus === 'unknown') {
        expect(owners.getInputControl(view).observe(owners.getControlEpoch(view))).toBe(false);
        expect(service.getInputControl(view).getAdmissionFailure('human')).toBe('uncertain');
      }
      expect(await service.execute(request())).toMatchObject({ status: 'failed', errorCode: 'policy_denied' });
    } finally { service.dispose(); }
  });
  it('names what the action works on until that action settles, also while a person stops it', async () => {
    let release: () => void = () => undefined;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const target = { x: 0.5, y: 0.5, width: 0.2, height: 0.1 };
    const service = createBrowserAutomationDaemonService({ adapter: { adapterKind: 'chromiumSidecar',
      execute: async (_request, context) => {
        context?.onActiveTarget?.(target);
        await pending;
        context?.onActiveTarget?.(target); // A late native callback after takeover must not revive it.
        return { status: 'succeeded', fidelity: 'cdp', trustedInput: true };
      } } });
    const events: unknown[] = [];
    service.subscribeBrowserEvents(event => events.push(event));
    try {
      const action = service.execute(request({ actionKind: 'click', payload: { selector: '#go' } }));
      expect(service.getStatus(view)).toMatchObject({ activeActionKind: 'click', activeTarget: target });
      const takeover = service.recordHumanInput({ ...view, authority: 'present_user' });
      expect(service.getStatus(view)).toMatchObject({ controller: 'human', interruptionSettling: true, activeTarget: target });
      release();
      // It was finished before it could be stopped: said as done, or the Agent would do it again.
      expect(await action).toMatchObject({ status: 'succeeded', resultSummary: { interruptionCause: 'human_interrupted' } });
      expect(await takeover).toEqual({ ok: true, completion: 'stopped' });
      expect(service.getStatus(view).activeTarget).toBeUndefined();
      expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'controllerChanged', state: expect.objectContaining({ activeTarget: target }) })]));
    } finally { release(); service.dispose(); }
  });
  it('executes a read-only snapshot without a lease and records a timeline entry', async () => {
    const service = createBrowserAutomationDaemonService({ adapter: readOnlyAdapter() });

    const result = await service.execute(request({ actionKind: 'snapshot' }));

    expect(BrowserAutomationActionResultV1Schema.safeParse(result).success).toBe(true);
    expect(result.status).toBe('succeeded');

    const timeline = service.getTimeline(view);
    expect(BrowserAutomationTimelineV1Schema.safeParse(timeline).success).toBe(true);
    expect(timeline.entries).toHaveLength(1);
    expect(timeline.entries[0]?.actionKind).toBe('snapshot');
  });

  it('executes a mutating action with nothing to acquire first', async () => {
    const adapter: BrowserAutomationAdapter = {
      adapterKind: 'chromiumSidecar',
      execute: vi.fn(async () => ({ status: 'succeeded' as const, fidelity: 'cdp' as const, trustedInput: false })),
    };
    const service = createBrowserAutomationDaemonService({ adapter });

    const result = await service.execute(
      request({ actionKind: 'navigate', payload: { url: 'https://x.test/' } }),
    );

    expect(result.status).toBe('succeeded');
    expect(adapter.execute).toHaveBeenCalledOnce();
  });

  it('refuses a second concurrent mutating action while one is in flight', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const adapter: BrowserAutomationAdapter = {
      adapterKind: 'chromiumSidecar',
      execute: vi.fn(async () => {
        await gate;
        return { status: 'succeeded' as const, fidelity: 'cdp' as const, trustedInput: false };
      }),
    };
    const service = createBrowserAutomationDaemonService({ adapter });

    const first = service.execute(request({ actionKind: 'click', payload: { selector: '#go' } }));
    const second = await service.execute(request({ actionKind: 'type', payload: { text: 'hi' } }));

    expect(second.status).toBe('failed');
    expect(second.errorCode).toBe('automation_busy');

    release();
    await first;

    // Single-flight releases when the first action settles: the view is dispatchable again.
    const third = await service.execute(request({ actionKind: 'type', payload: { text: 'hi' } }));
    expect(third.status).toBe('succeeded');
  });

  it('projects an active plugin automation request as the agent controller', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = createBrowserAutomationDaemonService({
      adapter: {
        adapterKind: 'chromiumSidecar',
        execute: vi.fn(async () => {
          await gate;
          return { status: 'succeeded' as const, fidelity: 'cdp' as const, trustedInput: false };
        }),
      },
    });

    const pending = service.execute(request({
      automationRequestId: 'plugin_request_1',
      requestedBy: 'plugin',
      requesterRef: pluginRef,
      actionKind: 'click',
      payload: { locator: { kind: 'css', value: '#go' } },
    }));

    expect(service.getStatus(view)).toMatchObject({
      controller: 'agent',
      activeAutomationRequestId: 'plugin_request_1',
    });

    release();
    await pending;
  });

  it('lets a present user take over an in-flight action and advances control epoch', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const adapter: BrowserAutomationAdapter = {
      adapterKind: 'chromiumSidecar',
      execute: vi.fn(async () => {
        await gate;
        return { status: 'canceled' as const, fidelity: 'cdp' as const, trustedInput: false, errorCode: 'user_canceled' as const, interruptionCompletion: 'uncertain' as const };
      }),
    };
    const service = createBrowserAutomationDaemonService({ adapter });

    const pending = service.execute(
      request({ actionKind: 'navigate', payload: { url: 'https://x.test/' } }),
    );

    const canceled = service.cancelActive({ ...view, authority: 'present_user' });
    expect(service.getStatus(view).activeAutomationRequestId).toBeDefined();
    release();
    expect(await canceled).toEqual({ ok: true, completion: 'uncertain' });

    const result = await pending;
    expect(result.status).toBe('canceled');
    expect(result.errorCode).toBe('user_canceled');
    expect(result.controlEpochBefore).toBe(0);
    expect(result.controlEpochAfter).toBe(1);

    release();

    const timeline = service.getTimeline(view);
    expect(timeline.entries.some((entry) => entry.status === 'canceled')).toBe(true);
  });

  it('lets a present user take over a differently-provenanced in-flight action', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = createBrowserAutomationDaemonService({
      adapter: {
        adapterKind: 'chromiumSidecar',
        execute: vi.fn(async () => {
          await gate;
          return { status: 'canceled' as const, fidelity: 'cdp' as const, trustedInput: false, errorCode: 'user_canceled' as const, interruptionCompletion: 'uncertain' as const };
        }),
      },
    });

    const pending = service.execute(request({
      requestedBy: 'plugin',
      requesterRef: pluginRef,
      actionKind: 'navigate',
      payload: { url: 'https://x.test/' },
    }));

    const canceled = service.cancelActive({ ...view, authority: 'present_user' });

    release();
    expect(await canceled).toEqual({ ok: true, completion: 'uncertain' });
    expect((await pending).status).toBe('canceled');
    release();
  });

  it('negotiates supportedOperations: fails closed up-front for an unsupported op without dispatching (BA-6)', async () => {
    const execute = vi.fn(async () => ({ status: 'succeeded' as const, fidelity: 'cdp' as const, trustedInput: false }));
    const adapter: BrowserAutomationAdapter = {
      adapterKind: 'chromiumSidecar',
      // Host version that supports navigation + snapshot but NOT type (engine skew).
      supportedOperations: new Set(['snapshot', 'navigate']),
      execute,
    };
    const service = createBrowserAutomationDaemonService({ adapter });

    const result = await service.execute(request({ actionKind: 'type', payload: { text: 'hi' } }));

    expect(result.status).toBe('failed');
    expect(result.errorCode).toBe('unsupported_action');
    // Negotiated UP-FRONT: the adapter was never asked to dispatch the unsupported verb.
    expect(execute).not.toHaveBeenCalled();
  });

  it('distinguishes never-implemented automation verbs from host-version unsupported operations', async () => {
    const execute = vi.fn(async () => ({ status: 'succeeded' as const, fidelity: 'cdp' as const, trustedInput: false }));
    const service = createBrowserAutomationDaemonService({
      adapter: {
        adapterKind: 'chromiumSidecar',
        supportedOperations: new Set(['snapshot', 'navigate']),
        execute,
      },
    });
    const result = await service.execute(
      request({
        actionKind: 'evaluate',
        payload: {
          diagnosticsEvalRequest: {
            v: 1,
            evalRequestId: 'eval_1',
            viewId: view.viewId,
            navigationGeneration: 0,
            tier: 'cdp',
            expression: 'document.title',
            objectGroupId: 'automation_eval_1',
            diagnosticsInteractionEnabled: true,
          },
        },
      }),
    );

    expect(result.status).toBe('failed');
    expect(result.errorCode).toBe('not_implemented');
    expect(execute).not.toHaveBeenCalled();
  });

  it('still dispatches a supported op when supportedOperations is declared (BA-6)', async () => {
    const adapter: BrowserAutomationAdapter = {
      adapterKind: 'chromiumSidecar',
      supportedOperations: new Set(['snapshot', 'navigate']),
      execute: vi.fn(async () => ({
        status: 'succeeded' as const,
        fidelity: 'cdp' as const,
        trustedInput: true,
        resultSummary: { nodes: 1 },
      })),
    };
    const service = createBrowserAutomationDaemonService({ adapter });

    const result = await service.execute(request({ actionKind: 'snapshot' }));

    expect(result.status).toBe('succeeded');
    expect(adapter.execute).toHaveBeenCalledOnce();
  });

  it('exposes the supported operations for host/agent negotiation, null when undeclared (BA-6)', () => {
    const declared = createBrowserAutomationDaemonService({
      adapter: {
        adapterKind: 'chromiumSidecar',
        supportedOperations: new Set(['snapshot', 'navigate']),
        execute: vi.fn(async () => ({ status: 'succeeded' as const, fidelity: 'cdp' as const, trustedInput: true })),
      },
    });
    expect(declared.getSupportedOperations()).toEqual(new Set(['snapshot', 'navigate']));

    const undeclared = createBrowserAutomationDaemonService({ adapter: readOnlyAdapter() });
    expect(undeclared.getSupportedOperations()).toBeNull();
  });

  it('returns the view to an uncontrolled status once the in-flight action settles', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = createBrowserAutomationDaemonService({
      adapter: {
        adapterKind: 'chromiumSidecar',
        execute: vi.fn(async () => {
          await gate;
          return { status: 'succeeded' as const, fidelity: 'cdp' as const, trustedInput: false };
        }),
      },
    });

    expect(service.getStatus(view).controller).toBe('none');

    const pending = service.execute(request({ automationRequestId: 'req_status', actionKind: 'click' }));
    expect(service.getStatus(view)).toMatchObject({
      controller: 'agent',
      activeAutomationRequestId: 'req_status',
    });

    release();
    await pending;

    const settled = service.getStatus(view);
    expect(settled.controller).toBe('none');
    expect(settled.activeAutomationRequestId).toBeUndefined();
  });

  it('evicts view runtimes when the sidecar lifecycle reports views closed', async () => {
    let lifecycleListener: ((event: ViewLifecycleEvent) => void) | null = null;
    const service = createBrowserAutomationDaemonService({
      adapter: readOnlyAdapter(),
      subscribeViewLifecycle: (listener) => {
        lifecycleListener = listener;
        return () => {
          lifecycleListener = null;
        };
      },
    });
    const emitLifecycle = (event: ViewLifecycleEvent): void => {
      if (!lifecycleListener) throw new Error('expected lifecycle listener');
      lifecycleListener(event);
    };
    const baseline = service.getRuntimeStats().runtimeCount;

    for (let index = 0; index < 6; index += 1) {
      await service.execute(request({
        automationRequestId: `runtime_req_${index}`,
        viewId: `view_${index}`,
      }));
    }
    expect(service.getRuntimeStats().runtimeCount).toBe(baseline + 6);

    for (let index = 0; index < 6; index += 1) {
      emitLifecycle({
        type: 'unbound',
        browserSessionId: 'browser_session_1',
        viewId: `view_${index}`,
      });
    }

    expect(service.getRuntimeStats().runtimeCount).toBe(baseline);
  });

  it('does not leave an ordinary closed view holding observation admission', () => {
    const owners = createBrowserAutomationOwnerRegistry();
    const service = createBrowserAutomationDaemonService({ adapter: readOnlyAdapter(), owners });
    service.getStatus(view);
    service.closeView(view);
    expect(owners.isObservationHeld(view)).toBe(false);
    expect(owners.getInputControl(view).isClosed()).toBe(false);
    service.dispose();
  });

  it('releases a destroyed confidential source while its native input is still draining', async () => {
    const owners = createBrowserAutomationOwnerRegistry();
    let lifecycleListener: ((event: ViewLifecycleEvent) => void) | undefined;
    let enter: () => void = () => undefined;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const service = createBrowserAutomationDaemonService({ owners,
      adapter: { adapterKind: 'chromiumSidecar', execute: async () => {
        enter();
        await gate;
        return { status: 'succeeded', fidelity: 'cdp', trustedInput: true };
      } },
      subscribeViewLifecycle: listener => { lifecycleListener = listener; return () => undefined; },
    });
    await owners.acquireConfidentiality(view);
    const pending = service.execute(request({ requestedBy: 'user', actionKind: 'click' }));
    try {
      await entered;
      lifecycleListener?.({ type: 'unbound', ...view, sourceDestroyed: true });
      release();
      await pending;
      expect(owners.isObservationHeld(view)).toBe(false);
    } finally { release(); await pending; service.dispose(); }
  });

  it('keeps still-bound view runtimes when one lifecycle view closes', async () => {
    let lifecycleListener: ((event: ViewLifecycleEvent) => void) | null = null;
    const service = createBrowserAutomationDaemonService({
      adapter: readOnlyAdapter(),
      subscribeViewLifecycle: (listener) => {
        lifecycleListener = listener;
        return () => {
          lifecycleListener = null;
        };
      },
    });
    const emitLifecycle = (event: ViewLifecycleEvent): void => {
      if (!lifecycleListener) throw new Error('expected lifecycle listener');
      lifecycleListener(event);
    };

    await service.execute(request({ automationRequestId: 'runtime_req_active_1', viewId: 'view_active_1' }));
    await service.execute(request({ automationRequestId: 'runtime_req_closed', viewId: 'view_closed' }));
    await service.execute(request({ automationRequestId: 'runtime_req_active_2', viewId: 'view_active_2' }));
    expect(service.getRuntimeStats().runtimeCount).toBe(3);

    emitLifecycle({
      type: 'unbound',
      browserSessionId: 'browser_session_1',
      viewId: 'view_closed',
    });

    expect(service.getRuntimeStats().runtimeCount).toBe(2);
    expect(service.getTimeline({ browserSessionId: 'browser_session_1', viewId: 'view_active_1' }).entries).toHaveLength(1);
    expect(service.getTimeline({ browserSessionId: 'browser_session_1', viewId: 'view_active_2' }).entries).toHaveLength(1);
    expect(service.getRuntimeStats().runtimeCount).toBe(2);
  });
});
