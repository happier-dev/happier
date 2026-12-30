import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installBugReportHooksCommonModuleMocks } from './bugReportHooksTestHelpers';
import { BugReportSubmitOutputSchema, type BugReportDraftInput } from '@happier-dev/protocol/actions/specs/bugReport';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { clearPreRestartBugReportSnapshot, persistPreRestartBugReportSnapshot, peekPreRestartBugReportSnapshot } from '@/utils/system/preRestartBugReportSnapshot';
import { clearBugReportLogBuffer, installBugReportConsoleCapture } from '@/utils/system/bugReportLogBuffer';
import { clearBugReportUserActionTrail, recordBugReportUserAction } from '@/utils/system/bugReportActionTrail';
import type { BugReportDiagnosticsPreviewArtifact } from '../BugReportDiagnosticsPreviewModal';

vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/serverAccountConnectionHarness'))
  .createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary(socket => {
  configureConnectedServerSocketBoundary(socket);
  vi.spyOn(socket, 'timeout').mockReturnValue(socket);
  vi.spyOn(socket, 'emitWithAck').mockResolvedValue({ ok: true, result: {} });
});

const alerts = vi.fn(async () => {});
const confirms = vi.fn(async (..._args: unknown[]) => false);
const back = vi.fn();
installBugReportHooksCommonModuleMocks({
  modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { alert: alerts, confirm: confirms } }).module,
  router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { back, push: vi.fn() } }).module,
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

await import('@/sync/domains/state/storage');
// Loads the App's dialogs and text, so it follows the boundaries above.
const { Modal } = await import('@/modal');
const { holdNativeConfirmation } = await import('@/dev/testkit/harness/nativeConfirmation');
const { useBugReportComposerSubmit } = await import('./useBugReportComposerSubmit');
const { useBugReportComposerModel } = await import('./useBugReportComposerModel');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const feature = { enabled: true, providerUrl: 'https://reports.example.test', defaultIncludeDiagnostics: true,
  maxArtifactBytes: 128_000, acceptedArtifactKinds: ['user-note', 'ui-mobile', 'daemon'], uploadTimeoutMs: 10_000, contextWindowMs: 30_000 };
const draft: BugReportDraftInput = { currentBehavior: 'Edited exception after review', title: 'Crash in private-project-q7z4', summary: 'Confidential steps n3k8.', reproductionStepsText: '1. Open app',
  whatChangedRecently: '', environment: { appVersion: '0.3', platform: 'web', deploymentType: 'self-hosted' },
  includeDiagnostics: false, acceptedPrivacyNotice: false };
const snapshot = {
  v: 1, createdAtMs: Date.now(), reason: 'crash', platform: 'web', origin: 'https://reports-home.example.test',
  isSecureContext: true, errorDetails: 'Private crash details', appLogs: 'Private log line', userActions: [{ timestamp: '2026-02-23T00:00:00.000Z', action: 'saved-crash-action' }],
} as const;
let serverId: string;
let locks: ReturnType<typeof installWebLockManagerMock>;
let serviceUnavailable = false;
const reportRequests: { path: string; body: unknown }[] = [];
const fetchReport = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin !== feature.providerUrl) return homes.request(input, init);
  reportRequests.push({ path: url.pathname, body: url.pathname.startsWith('/uploads/') ? String(init?.body ?? '') : init?.body ? JSON.parse(String(init.body)) : null });
  if (url.pathname.startsWith('/uploads/')) return new Response('', { status: 200 });
  if (url.pathname === '/v1/issues/similar') return new Response(JSON.stringify({ issues: [] }), { status: 200 });
  if (serviceUnavailable) return new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 });
  return new Response(JSON.stringify(url.pathname === '/v1/reports/session'
    ? { reportId: 'report-1', uploadTargets: (JSON.parse(String(init?.body)).artifacts ?? []).map((_artifact: unknown, index: number) => ({ artifactId: `artifact-${index}`, objectKey: `object-${index}`, uploadUrl: `${feature.providerUrl}/uploads/${index}` })) }
    : { reportId: 'report-1', issueNumber: 123, issueUrl: 'https://github.com/happier-dev/happier/issues/123' }),
  { status: 200, headers: { 'content-type': 'application/json' } });
});

function Composer({ value = draft, providerEnabled = true, collectDiagnosticsArtifacts, sessionTarget }: {
  value?: BugReportDraftInput; providerEnabled?: boolean;
  sessionTarget?: { sessionId: string; serverId: string; accountId: string | null };
  collectDiagnosticsArtifacts?: () => Promise<{ artifacts: Array<{ filename: string; sourceKind: string; contentType: string; content: string }>; environment: BugReportDraftInput['environment'] }>;
}) {
  const { handleSubmit, submitting } = useBugReportComposerSubmit({
    feature: { ...feature, enabled: providerEnabled }, route: '/settings/report-issue', includeDiagnostics: value.includeDiagnostics, diagnosticsKinds: ['user-note'],
    issueOwner: 'happier-dev', issueRepo: 'happier', existingIssueNumber: null,
    openFallbackIssue: async () => { throw new Error('Unexpected fallback'); }, buildDraftInput: () => value,
    collectDiagnosticsArtifacts, sessionTarget,
  });
  return React.createElement('Text', { testID: 'submit', onPress: handleSubmit, submitting });
}

function ModelComposer({ providerEnabled = true }: { providerEnabled?: boolean }) {
  const model = useBugReportComposerModel({
    feature: providerEnabled ? feature : disabledFeature, machines: [], profile: null,
    serverUrlDefault: 'https://reports-home.example.test', route: '/settings/report-issue',
  });
  return React.createElement('Text', { testID: 'submit', onPress: model.handleSubmit, submitting: model.submitting },
    React.createElement('Text', { testID: 'model', model }));
}

const disabledFeature = { ...feature, enabled: false };

function modelFrom(screen: Awaited<ReturnType<typeof renderScreen>>) {
  return () => screen.findByTestId('model')!.props.model as ReturnType<typeof useBugReportComposerModel>;
}

function latestPreview(): BugReportDiagnosticsPreviewArtifact[] {
  const preview = vi.mocked(Modal.show).mock.calls
    .filter(([config]) => config.chrome?.testID === 'bug-report-diagnostics-preview-modal')
    .at(-1);
  if (!preview) throw new Error('Expected the diagnostic preview');
  return (preview[0].props as { artifacts: BugReportDiagnosticsPreviewArtifact[] }).artifacts;
}

const liveConsoleLine = 'Retain this live console line';
const liveAction = 'retain-this-live-action';

function captureLiveEvidence() {
  installBugReportConsoleCapture();
  console.info(liveConsoleLine);
  recordBugReportUserAction(liveAction);
}

function expectLiveEvidence(artifacts: BugReportDiagnosticsPreviewArtifact[]) {
  expect(artifacts.find(({ filename }) => filename === 'app-console.log')?.content).toContain(liveConsoleLine);
  expect(artifacts.find(({ filename }) => filename === 'user-action-trail.json')?.content).toContain(liveAction);
}

function expectManualDraft(url: string) {
  const opened = new URL(url);
  expect(opened.pathname).toBe('/happier-dev/happier/issues/new');
  expect(opened.searchParams.get('body')).toContain('- Diagnostics: not included');
  expect(opened.searchParams.get('body')).not.toContain(liveConsoleLine);
}

async function presentSubmit(screen: Awaited<ReturnType<typeof renderScreen>>) {
  const confirmation = holdNativeConfirmation();
  let pending: Promise<void> = Promise.resolve();
  await act(async () => { pending = screen.findByTestId('submit')!.props.onPress(); });
  await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
  // The person's own Ask is answered where they pressed Submit; it leaves nothing in the Inbox.
  expect(homes.artifacts(serverId).list()).toEqual([]);
  return async (approved: boolean) => {
    await act(async () => { confirmation.settle(approved); await pending; });
  };
}

async function approveSubmit(screen: Awaited<ReturnType<typeof renderScreen>>) {
  const settle = await presentSubmit(screen);
  await settle(true);
}

describe('bug report Submit form through Action admission', () => {
  beforeEach(async () => {
    locks = installWebLockManagerMock();
    await homes.reset();
    const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
    await loadSyncSingletonForTests();
    alerts.mockClear(); confirms.mockClear(); back.mockClear(); fetchReport.mockClear();
    vi.mocked(Modal.show).mockClear();
    clearBugReportLogBuffer();
    clearBugReportUserActionTrail();
    await clearPreRestartBugReportSnapshot();
    reportRequests.length = 0;
    serviceUnavailable = false;
    vi.stubGlobal('fetch', fetchReport);
    // The report checkbox does not alter the independently opted-out crash
    // reporting boundary. Its separate consent owner is exercised unchanged.
    globalThis.__HAPPIER_CRASH_REPORTS_OPTOUT__ = true;
    serverId = await homes.addHome({ name: 'Reports Home', serverUrl: 'https://reports-home.example.test',
      accountId: 'reporter', serverIdentityId: 'srv_reports_home', currentAccount: true });
    const features = createRootLayoutFeaturesResponse({ capabilities: { bugReports: feature,
      serverIdentity: { serverIdentityId: 'srv_reports_home' } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    await homes.requireUiApproval(serverId, 'bugreport.submit');
    homes.answer(serverId, '/v2/cursor', { body: { cursor: '0' } });
    const token = homes.findByServerUrl('https://reports-home.example.test')?.token;
    if (!token) throw new Error('Expected reporter credential fixture');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await restoreConnectionToActiveServer({ token });
  });
  afterEach(async () => {
    const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    await disconnectActiveServerConnection();
    await homes.reset();
    delete globalThis.__HAPPIER_CRASH_REPORTS_OPTOUT__;
    vi.unstubAllGlobals();
    locks.restore();
  });

  it.each(['approve', 'reject'] as const)('keeps Submit pending without service writes and respects %s', async decision => {
    await persistPreRestartBugReportSnapshot(snapshot);
    await expect(peekPreRestartBugReportSnapshot()).resolves.toEqual(snapshot);
    const screen = await renderScreen(React.createElement(Composer));
    const settle = await presentSubmit(screen);
    expect(alerts).not.toHaveBeenCalled();
    expect(reportRequests).toEqual([]);
    expect(back).not.toHaveBeenCalled();
    await expect(peekPreRestartBugReportSnapshot()).resolves.toEqual(snapshot);
    expect(screen.findByTestId('submit')!.props.submitting).toBe(true);
    await settle(decision === 'approve');
    expect(homes.artifacts(serverId).list()).toEqual([]);
    if (decision === 'approve') {
      expect(reportRequests).toEqual([
        { path: '/v1/reports/session', body: expect.objectContaining({ form: expect.objectContaining({ title: draft.title,
          reproductionSteps: ['Open app'], consent: { includeDiagnostics: false, acceptedPrivacyNotice: true } }), artifacts: [] }) },
        { path: '/v1/reports/submit', body: expect.objectContaining({ reportId: 'report-1', issue: { owner: 'happier-dev', repo: 'happier' } }) },
      ]);
      expect(reportRequests[0]).toMatchObject({ body: { form: { currentBehavior: draft.currentBehavior } } });
      expect(JSON.stringify(reportRequests)).not.toContain(snapshot.errorDetails);
      await expect(peekPreRestartBugReportSnapshot()).resolves.toBeNull();
      expect(back).toHaveBeenCalledOnce();
    } else {
      expect(reportRequests).toEqual([]);
      expect(alerts).not.toHaveBeenCalled();
      expect(confirms).toHaveBeenCalledOnce();
      expect(back).not.toHaveBeenCalled();
      expect(screen.findByTestId('submit')!.props.submitting).toBe(false);
      await expect(peekPreRestartBugReportSnapshot()).resolves.toEqual(snapshot);
    }
    await screen.unmount();
  });

  it('explains that Submit is turned off without contacting the report service', async () => {
    await homes.setActionPolicy(serverId, 'bugreport.submit', 'ui', 'off');
    const screen = await renderScreen(<Composer />);
    try {
      await act(async () => { await screen.findByTestId('submit')!.props.onPress(); });
      expect(alerts).toHaveBeenCalledWith('bugReports.composer.alerts.submitFailedTitle', 'actionConfirmations.turnedOffUnnamedMessage');
      expect(reportRequests).toEqual([]);
      expect(homes.artifacts(serverId).list()).toEqual([]);
      expect(confirms).not.toHaveBeenCalled();
      expect(back).not.toHaveBeenCalled();
    } finally { await screen.unmount(); }
  });

  it('uses the default Action review for diagnostics without imposing a second acknowledgement floor', async () => {
    await persistPreRestartBugReportSnapshot(snapshot);
    await expect(peekPreRestartBugReportSnapshot()).resolves.toEqual(snapshot);
    const screen = await renderScreen(React.createElement(Composer, { value: { ...draft, includeDiagnostics: true, acceptedPrivacyNotice: false } }));
    try {
      const settle = await presentSubmit(screen);
      expect(reportRequests).toEqual([]);
      await settle(false);
      expect(confirms).toHaveBeenCalledOnce();
      expect(alerts).not.toHaveBeenCalled();
      expect(reportRequests).toEqual([]);
      expect(back).not.toHaveBeenCalled();
      await expect(peekPreRestartBugReportSnapshot()).resolves.toEqual(snapshot);
    } finally { await screen.unmount(); }
  });

  it('submits the reviewed diagnostic bytes through approval without collecting again or persisting private content', async () => {
    const artifact = { filename: 'reviewed-note.txt', sourceKind: 'user-note', contentType: 'text/plain', content: 'Reviewed private bytes q72' };
    const collectDiagnosticsArtifacts = vi.fn(async () => ({ artifacts: [artifact], environment: draft.environment }));
    const screen = await renderScreen(<Composer value={{ ...draft, includeDiagnostics: true }} collectDiagnosticsArtifacts={collectDiagnosticsArtifacts} />);
    try {
      expect(collectDiagnosticsArtifacts).not.toHaveBeenCalled();
      await approveSubmit(screen);
      expect(reportRequests).toContainEqual({ path: '/uploads/0', body: artifact.content });
      expect(reportRequests.filter(request => request.path.startsWith('/uploads/'))).toHaveLength(1);
      expect(collectDiagnosticsArtifacts).toHaveBeenCalledOnce();
      expect(homes.artifacts(serverId).list()).toEqual([]);
      expect(back).toHaveBeenCalledOnce();
    } finally { await screen.unmount(); }
  });

  it('submits available reviewed evidence through the current report Account when the related Session account is unknown', async () => {
    const artifact = { filename: 'safe-context.txt', sourceKind: 'user-note', contentType: 'text/plain', content: 'Available context with target diagnostics unavailable' };
    const screen = await renderScreen(<Composer value={{ ...draft, includeDiagnostics: true }}
      sessionTarget={{ sessionId: 'unavailable-session', serverId: 'unavailable-home', accountId: null }}
      collectDiagnosticsArtifacts={async () => ({ artifacts: [artifact], environment: draft.environment })} />);
    try {
      await approveSubmit(screen);
      expect(reportRequests).toContainEqual({ path: '/uploads/0', body: artifact.content });
      expect(back).toHaveBeenCalledOnce();
      expect(fetchReport.mock.calls.some(([input]) => String(input).includes('unavailable-home'))).toBe(false);
    } finally { await screen.unmount(); }
  });

  it('keeps scope failure private without offering a public fallback or submitting another Account', async () => {
    const collectDiagnosticsArtifacts = async () => { throw new Error('bug_report_diagnostics_scope_changed'); };
    const screen = await renderScreen(<Composer value={{ ...draft, includeDiagnostics: true }} collectDiagnosticsArtifacts={collectDiagnosticsArtifacts} />);
    try {
      await act(async () => screen.findByTestId('submit')!.props.onPress());
      expect(reportRequests).toEqual([]);
      expect(homes.artifacts(serverId).list()).toEqual([]);
      expect(confirms).not.toHaveBeenCalled();
      expect(alerts).toHaveBeenCalledWith('bugReports.composer.alerts.submitFailedTitle', 'bugReports.composer.scopeChanged');
      expect(screen.findByTestId('submit')!.props.submitting).toBe(false);
    } finally { await screen.unmount(); }
  });

  it('honors a diagnostic submission waiver at the real submission owner', async () => {
    const { storage } = await import('@/sync/domains/state/storage');
    const { loadAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'reporter' };
    const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'bugreport.submit': ['agent'] } });
    const accountSettings = { ...storage.getState().settings, actionsSettingsV1: settings };
    const version = (loadAccountSettings(scope).version ?? 0) + 1;
    storage.getState().applySettingsForScope(scope, accountSettings, version);
    homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: accountSettings }, version } });
    const produced = await createDefaultActionExecutor().execute('bugreport.submit', {
      draft: { ...draft, includeDiagnostics: true, diagnosticsKinds: ['user-note'], acceptedPrivacyNotice: false },
      destination: { providerUrl: feature.providerUrl, issueOwner: 'happier-dev', issueRepo: 'happier' },
    }, { surface: 'agent', authority: 'account_automation', serverId });
    expect(produced.ok).toBe(true);
    if (!produced.ok) throw new Error(produced.error);
    expect(BugReportSubmitOutputSchema.parse(produced.result)).toEqual({
      mode: 'submitted', reportId: 'report-1', issueNumber: 123,
      issueUrl: 'https://github.com/happier-dev/happier/issues/123', artifactCount: 0,
    });
    expect(homes.artifacts(serverId).list()).toHaveLength(0);
    expect(reportRequests[0]).toMatchObject({ path: '/v1/reports/session', body: {
      form: { consent: { includeDiagnostics: true, acceptedPrivacyNotice: true } },
    } });
  });

  it.each(['cancel', 'open and abandon'] as const)('retains diagnostics after a provider failure and %s', async decision => {
    const { Linking } = await import('react-native');
    const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await persistPreRestartBugReportSnapshot(snapshot);
    serviceUnavailable = true;
    const screen = await renderScreen(<ModelComposer />);
    const model = modelFrom(screen);
    try {
      captureLiveEvidence();
      await act(async () => model().handlePreviewDiagnostics());
      const settle = await presentSubmit(screen);
      confirms.mockResolvedValueOnce(decision === 'open and abandon');
      await settle(true);
      expect(reportRequests).toHaveLength(1);
      expect(reportRequests[0].path).toBe('/v1/reports/session');
      expect(confirms).toHaveBeenLastCalledWith('bugReports.composer.alerts.submitFailedTitle', expect.any(String), expect.anything());
      expect(open).toHaveBeenCalledTimes(decision === 'open and abandon' ? 1 : 0);
      await expect(peekPreRestartBugReportSnapshot()).resolves.toEqual(snapshot);
      expect(back).not.toHaveBeenCalled();
      expect(model().submitting).toBe(false);

      await act(async () => model().setLogSelection({ ...model().logSelection, daemon: true }));
      await act(async () => model().handlePreviewDiagnostics());
      const preview = latestPreview();
      expectLiveEvidence(preview);
      if (decision === 'open and abandon') expectManualDraft(String(open.mock.calls[0]?.[0]));

      serviceUnavailable = false;
      await approveSubmit(screen);
      expect(reportRequests.filter(({ path }) => path.startsWith('/uploads/')).map(({ body }) => body))
        .toEqual(preview.map(({ content }) => content));
      expect(back).toHaveBeenCalledOnce();
    } finally { open.mockRestore(); await screen.unmount(); }
  });

  it('retains the original crash and live buffers when the approved provider-disabled fallback opens a manual draft', async () => {
    const { Linking } = await import('react-native');
    const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const features = createRootLayoutFeaturesResponse({
      features: { bugReports: { enabled: false } },
      capabilities: { bugReports: feature, serverIdentity: { serverIdentityId: 'srv_reports_home' } },
    });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    await persistPreRestartBugReportSnapshot(snapshot);
    const screen = await renderScreen(<ModelComposer providerEnabled={false} />);
    const model = modelFrom(screen);
    try {
      captureLiveEvidence();
      await approveSubmit(screen);
      expect(reportRequests).toEqual([]);
      expect(open).toHaveBeenCalledOnce();
      await expect(peekPreRestartBugReportSnapshot()).resolves.toEqual(snapshot);
      expect(back).not.toHaveBeenCalled();
      expect(model().submitting).toBe(false);

      await act(async () => model().setLogSelection({ ...model().logSelection, daemon: true }));
      await act(async () => model().handlePreviewDiagnostics());
      expectLiveEvidence(latestPreview());
      expectManualDraft(String(open.mock.calls[0]?.[0]));
    } finally { open.mockRestore(); await screen.unmount(); }
  });

  it('drops both saved crash files from the next preview and submits those exact reviewed bytes after text changes', async () => {
    await persistPreRestartBugReportSnapshot(snapshot);
    const screen = await renderScreen(<ModelComposer />);
    const model = modelFrom(screen);
    const crashFiles = ['pre-restart-app-console.log', 'pre-restart-user-action-trail.json'];
    try {
      await act(async () => model().setLogSelection({ ...model().logSelection, daemon: true }));
      await act(async () => model().handlePreviewDiagnostics());
      expect(latestPreview().map(({ filename }) => filename)).toEqual(expect.arrayContaining(crashFiles));
      await act(async () => model().discardSavedCrash());
      await act(async () => model().handlePreviewDiagnostics());
      const preview = latestPreview();
      for (const filename of crashFiles) expect(preview.map(artifact => artifact.filename)).not.toContain(filename);

      captureLiveEvidence();
      await act(async () => model().setSummary('Edited crash report summary'));
      await approveSubmit(screen);
      expect(reportRequests.filter(({ path }) => path.startsWith('/uploads/')).map(({ body }) => body))
        .toEqual(preview.map(({ content }) => content));
    } finally { await screen.unmount(); }
  });

  it('previews the pasted doctor report and sends those bytes with default log settings', async () => {
    const screen = await renderScreen(<ModelComposer />);
    const model = modelFrom(screen);
    try {
      await act(async () => {
        model().setTitle('Doctor report');
        model().setSummary('Details about the CLI.');
        model().setPastedCliDoctorSnapshotJson(JSON.stringify({
          capturedAt: '2026-02-23T00:00:00.000Z',
          server: {
            activeServerId: 'cloud',
            serverUrl: 'https://api.happier.dev',
            publicServerUrl: 'https://api.happier.dev',
            webappUrl: 'https://app.happier.dev',
          },
          accountId: 'doctor-account',
          settings: { activeServerId: 'cloud', servers: [], knownAccountIds: ['doctor-account'] },
        }));
      });

      await act(async () => model().handlePreviewDiagnostics());
      const preview = latestPreview();
      expect(preview.find(({ filename }) => filename === 'pasted-cli-doctor-snapshot.json')).toMatchObject({
        content: expect.stringContaining('doctor-account'),
      });
      expect(preview.map(({ filename }) => filename)).not.toContain('app-console.log');

      await approveSubmit(screen);
      expect(reportRequests.filter(({ path }) => path.startsWith('/uploads/')).map(({ body }) => body))
        .toEqual(preview.map(({ content }) => content));
    } finally { await screen.unmount(); }
  });

  it('submits freshly collected diagnostics without requiring a preview', async () => {
    const screen = await renderScreen(<ModelComposer />);
    const model = modelFrom(screen);
    try {
      await act(async () => {
        model().setTitle('Diagnostic report');
        model().setSummary('Details about the app.');
      });

      await approveSubmit(screen);
      expect(reportRequests.find(({ path }) => path === '/v1/reports/session')).toMatchObject({
        body: { artifacts: expect.arrayContaining([expect.objectContaining({ filename: 'app-context.json' })]) },
      });
      expect(reportRequests.some(({ path }) => path.startsWith('/uploads/'))).toBe(true);
      expect(vi.mocked(Modal.show).mock.calls.some(([config]) =>
        config.chrome?.testID === 'bug-report-diagnostics-preview-modal')).toBe(false);
      expect(back).toHaveBeenCalledOnce();
    } finally { await screen.unmount(); }
  });

  it('submits without either discarded crash file when the previous preview included both', async () => {
    await persistPreRestartBugReportSnapshot(snapshot);
    const screen = await renderScreen(<ModelComposer />);
    const model = modelFrom(screen);
    const crashFiles = ['pre-restart-app-console.log', 'pre-restart-user-action-trail.json'];
    try {
      await act(async () => model().setLogSelection({ ...model().logSelection, daemon: true }));
      await act(async () => model().handlePreviewDiagnostics());
      const preview = latestPreview();
      expect(preview.map(({ filename }) => filename)).toEqual(expect.arrayContaining(crashFiles));
      await act(async () => model().discardSavedCrash());

      await approveSubmit(screen);
      const session = reportRequests.find(({ path }) => path === '/v1/reports/session');
      expect(session).toMatchObject({
        body: { artifacts: expect.arrayContaining([expect.objectContaining({ filename: 'app-context.json' })]) },
      });
      for (const filename of crashFiles) expect(JSON.stringify(session?.body)).not.toContain(filename);
      const uploaded = reportRequests.filter(({ path }) => path.startsWith('/uploads/')).map(({ body }) => body);
      expect(uploaded.length).toBeGreaterThan(0);
      for (const artifact of preview.filter(({ filename }) => crashFiles.includes(filename))) {
        expect(uploaded).not.toContain(artifact.content);
      }
      expect(latestPreview()).toBe(preview);
      expect(back).toHaveBeenCalledOnce();
    } finally { await screen.unmount(); }
  });

  it('keeps captured and discarded crash text off automatic similar-issue requests while ordinary search still works', async () => {
    await persistPreRestartBugReportSnapshot(snapshot);
    const screen = await renderScreen(React.createElement(ModelComposer));
    const model = () => screen.findByTestId('model')!.props.model as ReturnType<typeof useBugReportComposerModel>;
    try {
      expect(model().crashReportStatus).toBe('saved');
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 650)); });
      expect(reportRequests).toEqual([]);
      await act(async () => model().setCurrentBehavior('Exception reviewed for a private project'));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 650)); });
      expect(reportRequests).toEqual([]);
      await act(async () => model().discardSavedCrash());
      expect(model().crashReportStatus).toBe('discarded');
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 650)); });
      expect(reportRequests).toEqual([]);
    } finally { await screen.unmount(); }

    const ordinary = await renderScreen(React.createElement(ModelComposer));
    try {
      const getModel = () => ordinary.findByTestId('model')!.props.model as ReturnType<typeof useBugReportComposerModel>;
      expect(getModel().crashReportStatus).toBe('none');
      await act(async () => getModel().setTitle('Ordinary independently written report'));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 650)); });
      expect(reportRequests.map(request => request.path)).toEqual(['/v1/issues/similar']);
    } finally { await ordinary.unmount(); }
  });

});
