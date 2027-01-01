// @vitest-environment jsdom
import * as React from 'react';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineUiSurface, Text } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import {
  createPluginUiActionControlTestHost,
  createPluginUiTestkit,
  createSurfaceContextFixture,
  type PluginUiTestkit,
  type PluginUiTestkitHostHandlers,
} from '@happier-dev/plugin-sdk/testing';
import type { JsonValue, PluginContributionRef } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginUiPageNavigationV1 } from '@happier-dev/plugin-sdk/ui';
import {
  ForgeCiActionInputSchemasV1,
  ForgeCiJobV1Schema,
  type ForgeCiOperationIdV1,
  type ForgeCiRunV1,
  type ForgeCiJobV1,
} from '@happier-dev/triage-protocol/ci/v1';
import { createForgeCiConformanceVectorsV1 } from '@happier-dev/triage-protocol/ci/testing/v1';
import { createForgeCiAdapterV1 } from '../../runtime/adapter.js';
import { createForgeCiReadsV1 } from '../../runtime/reads.js';
import type { ForgeCiBindingV1 } from './binding.js';
import { presentForgeCiStatusV1 } from './ciStatus.js';
import { formatForgeCiDurationV1 } from './format.js';
import { ForgeCiRunDetailView } from './ForgeCiRunDetailView.js';
import { ForgeCiRailPanel } from './ForgeCiRailPanel.js';
import { ForgeCiStateNotice } from './ForgeCiStateNotice.js';
import { ForgeCiRunWorkflowForm } from './ForgeCiRunWorkflowForm.js';
import { createForgeCiMountedViewV1 } from '../mountedCiIntent.js';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: PluginUiTestkit[] = [];
const boundControls = new WeakMap<ForgeCiBindingV1, ReturnType<typeof createPluginUiActionControlTestHost>>();
afterEach(async () => {
  await act(async () => {
    for (const fixture of mounted.splice(0)) await fixture.dispose();
  });
});

const PASSED = {
  phase: 'completed',
  outcome: 'success',
  nativeLabel: 'success',
  outcomeBucket: 'passed',
} as const;
const RUNNING = {
  phase: 'running',
  outcome: null,
  nativeLabel: 'in_progress',
  outcomeBucket: 'pending',
} as const;

/** The real adapter and read owner over a boundary invoker; only the host Action transport is a fixture. */
function boundary(
  options: Readonly<{
    run?: Partial<ForgeCiRunV1>;
    job?: Partial<ForgeCiJobV1>;
    cancel?: 'accepted' | 'lost';
    paged?: boolean;
    failFirstTriggerRead?: boolean;
    rejectSelectedRef?: string;
    logText?: string;
    rerunToAttempt?: NonNullable<ForgeCiRunV1['currentAttempt']>;
    declined?: 'forceCancelRun' | 'approveForkRun';
  }> = {},
) {
  const native = createForgeCiConformanceVectorsV1().github;
  let run: ForgeCiRunV1 = {
    ...native.run,
    title: 'feat(protocol): project source schema',
    ...options.run,
  };
  const job = {
    ...native.job,
    state: run.state.phase === 'completed' ? native.job.state : run.state,
    ...options.job,
  };
  const calls: string[] = [];
  const inputs: unknown[] = [];
  const actionRefs = Object.fromEntries(
    Object.keys(ForgeCiActionInputSchemasV1).map((key) => [
      key,
      { pluginId: 'fixture.forge', localId: key.toLowerCase() },
    ]),
  ) as Record<ForgeCiOperationIdV1, PluginContributionRef>;
  const operationOf = (action: PluginContributionRef) => (Object.keys(actionRefs) as ForgeCiOperationIdV1[]).find(key => actionRefs[key].localId === action.localId)!;
  const invoke = async (action: PluginContributionRef, input: JsonValue) => {
      const operation = operationOf(action);
      calls.push(operation);
      inputs.push(input);
      if (operation === options.declined) throw new PluginError({ code: 'denied', diagnostics: [
        { severity: 'error', code: 'plugin_action_current_intent_rejected' },
      ] });
      if (operation === 'readTrigger' && options.failFirstTriggerRead) {
        const { workflowId, ref } = ForgeCiActionInputSchemasV1.readTrigger.parse(input);
        if (calls.filter(call => call === 'readTrigger').length === 1) {
          return { kind: 'unavailable', failure: { class: 'transient', code: 'definition_unavailable' } };
        }
        return { kind: 'value', value: { workflowId, ref, revision: 'abc123', dispatchable: true, inputs: [{ name: 'count', type: 'number' }] } };
      }
      if (operation === 'readTrigger' && options.rejectSelectedRef) {
        const { workflowId, ref } = ForgeCiActionInputSchemasV1.readTrigger.parse(input);
        return ref === options.rejectSelectedRef
          ? { kind: 'unavailable', failure: { class: 'unknown', code: 'ci_workflow_not_at_ref' } }
          : { kind: 'value', value: { workflowId, ref, revision: 'abc123', dispatchable: true, inputs: [] } };
      }
      if (operation === 'dispatchWorkflow' && options.rejectSelectedRef) return { kind: 'accepted', affected: { repository: run.ref.repository } };
      if (operation === 'readJob' && options.logText) return { kind: 'value', value: job };
      if (operation === 'readJobLog' && options.logText) return { kind: 'value', value: {
        kind: 'available', job: job.ref, logId: 'two-steps', text: options.logText, startLine: 1, startByte: 0, complete: true, continuation: null,
      } };
      if (operation === 'approveForkRun') return { kind: 'accepted', affected: { repository: run.ref.repository, run: run.ref } };
      if (operation === 'cancelRun') {
        if (options.cancel === 'lost')
          throw new Error('transport closed before the answer');
        return {
          kind: 'accepted',
          affected: { repository: run.ref.repository, run: run.ref,
            ...(run.currentAttempt ? { selection: { kind: 'attempt', attempt: run.currentAttempt } } : {}) },
        };
      }
      if (operation === 'rerunAll' && options.rerunToAttempt) {
        run = { ...run, currentAttempt: options.rerunToAttempt, attemptCount: 2, state: RUNNING };
        return { kind: 'accepted', affected: { repository: run.ref.repository, run: run.ref } };
      }
      if (options.paged && ['listJobs', 'listAnnotations', 'listArtifacts', 'readJobLog'].includes(operation)) {
        const second = typeof input === 'object' && input !== null && 'cursor' in input;
        const continuation = second ? null : `${operation}-next`;
        const requestedJob = operation === 'readJobLog' ? ForgeCiActionInputSchemasV1.readJobLog.parse(input) : null;
        const jobRef = { ...job.ref, jobId: requestedJob?.jobId ?? 'later-job' };
        const value = operation === 'readJobLog'
          ? { kind: 'available', job: jobRef, logId: jobRef.jobId, text: second ? 'later output\n' : 'first output\n',
              startLine: second ? 2 : 1, startByte: second ? 13 : 0, complete: second, continuation }
          : { rows: operation === 'listJobs' ? [second ? { ...job, name: 'Later job', ref: jobRef } : job]
              : operation === 'listArtifacts'
                ? [{ id: second ? 'later-artifact' : 'first-artifact', run: run.ref, name: second ? 'Later artifact' : 'First artifact', availability: 'available' }]
                : [{ id: second ? 'later-note' : 'first-note', job: jobRef, checkRunId: job.checkRunId, level: 'error', message: second ? 'Later annotation' : 'First annotation' }],
              omittedRowCount: 0, projectionTruncated: false, continuation, incomplete: null };
        return { kind: 'value', value };
      }
      const value =
        operation === 'readRun'
          ? run
          : {
              rows: operation === 'listJobs' ? [job] : [],
              omittedRowCount: 0,
              projectionTruncated: false,
              continuation: null,
              incomplete: null,
            };
      return { kind: 'value', value };
  };
  const adapter = createForgeCiAdapterV1({ actionRefs, invoke });
  const hostOperations: ForgeCiOperationIdV1[] = [];
  const controls = createPluginUiActionControlTestHost(async ({ action, input }) => {
    if (typeof action === "string") throw new Error("Expected contributed CI Action");
    ForgeCiActionInputSchemasV1[operationOf(action)].parse(input);
    hostOperations.push(operationOf(action));
    try { return { ok: true, result: await invoke(action, input) }; }
    catch (error) { return { ok: false, error: "Host invocation failed", errorCode: error instanceof PluginError ? "plugin_action_current_intent_rejected" : "outcome_unknown", effectAttempted: !(error instanceof PluginError) }; }
  });
  const reads = createForgeCiReadsV1({
    adapter,
    scopeKey: 'account/credential/origin',
  });
  const ci: ForgeCiBindingV1 = {
    reads,
    adapter,
    actionRefs,
    account: null,
    about: {
      forgeName: 'GitHub',
      accountLabel: 'leeroybrun',
      machineLabel: null,
    },
    fix: () => undefined,
  };
  boundControls.set(ci, controls);
  return { run, job, calls, inputs, reads, ci, controls, hostOperations };
}

async function mount(element: React.ReactElement, navigation?: Array<PluginUiPageNavigationV1 | null>, offeredControls?: ReturnType<typeof createPluginUiActionControlTestHost>, handlers?: PluginUiTestkitHostHandlers) {
  const ci = (element.props as { ci?: ForgeCiBindingV1 }).ci;
  const controls = offeredControls ?? (ci ? boundControls.get(ci) : undefined);
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'ci-views', mountNonce: 'ci-views-mount' },
      authorPlugin: { id: 'fixture.forge', version: '0.0.0' },
      surface: defineUiSurface(() => element),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({}),
      launchInput: null,
      handlers: { ...handlers, ...(controls ? { actionControl: controls.handler } : {}), ...(navigation ? { setPageNavigation: ({ navigation: value }: { navigation: PluginUiPageNavigationV1 | null }) => { navigation.push(value); } } : {}) },
    });
  });
  mounted.push(fixture);
  return fixture;
}

describe('shared CI status presentation', () => {
  it('keeps a healthy job visible and discloses its unavailable step diagnostic', async () => {
    const requestId = 'issued-inline-steps-request';
    const failure = { class: 'unsupportedContract' as const, code: 'github_job_steps_missing', requestId };
    const native = createForgeCiConformanceVectorsV1().github;
    const job = ForgeCiJobV1Schema.parse({ ...native.job, state: RUNNING, steps: { kind: 'unavailable', failure } });
    const b = boundary({ run: { state: RUNNING }, job });
    const view = createForgeCiMountedViewV1({ mountId: 'steps-failure', phone: false });
    try {
      const fixture = await mount(<ForgeCiRunDetailView ci={b.ci} view={view} selection={b.job.ref.selection}
        presentation="embedded" selectedJobId={b.job.ref.jobId} onOpenJob={() => undefined} />);
      await expect(fixture.getByText(job.name)).resolves.toBeDefined();
      const details = await fixture.getByRole('button', { name: 'Details' });
      await act(async () => { await fixture.press(details); });
      await expect(fixture.getByText(failure.code)).resolves.toBeDefined();
      await expect(fixture.getByText(requestId)).resolves.toBeDefined();
      expect(b.calls.filter(id => id === 'readJobLog')).toEqual([]);
    } finally { await act(async () => { view.dispose(); b.reads.retire(); }); }
  });

  it('sends the displayed full fork provenance through the one declared approval Action', async () => {
    const headSha = 'f'.repeat(40);
    const contributor = 'fork-contributor';
    const sourceRepository = { ...createForgeCiConformanceVectorsV1().github.repository, repository: 'fork-contributor/project' };
    const b = boundary({ run: { headSha, forkApproval: { required: true, contributor, sourceRepository },
      state: { phase: 'waiting', outcome: null, nativeLabel: 'action_required', outcomeBucket: 'pending' } } });
    try {
      const fixture = await mount(<ForgeCiRunDetailView ci={b.ci} selection={b.job.ref.selection} presentation="embedded" onOpenJob={() => undefined} />);
      await fixture.getByText(b.run.title ?? '');
      await act(async () => { await b.controls.press('Approve fork run'); });
      const index = b.calls.indexOf('approveForkRun');
      expect(index).toBeGreaterThanOrEqual(0);
      expect(b.inputs[index]).toMatchObject({ repository: b.run.ref.repository, runId: b.run.ref.runId,
        attempt: '2', headSha, contributor, sourceRepository });
      expect(b.calls.filter(call => call === 'approveForkRun')).toHaveLength(1);
    } finally { b.reads.retire(); }
  });

  it('never draws an unknown or stale outcome as a pass, and keeps waiting distinct from running', () => {
    expect(
      presentForgeCiStatusV1({
        phase: 'unknown',
        outcome: 'unknown',
        nativeLabel: 'x',
        outcomeBucket: 'unknown',
      }).kind,
    ).toBe('unknown');
    expect(
      presentForgeCiStatusV1({
        phase: 'completed',
        outcome: 'stale',
        nativeLabel: 'stale',
        outcomeBucket: 'neutral',
      }).kind,
    ).toBe('neutral');
    expect(
      presentForgeCiStatusV1({
        phase: 'completed',
        outcome: 'timed_out',
        nativeLabel: 'timed_out',
        outcomeBucket: 'failed',
      }),
    ).toMatchObject({ kind: 'failed', word: 'Timed out' });
    expect(
      presentForgeCiStatusV1({
        phase: 'waiting',
        outcome: null,
        nativeLabel: 'waiting',
        outcomeBucket: 'pending',
      }),
    ).toMatchObject({ kind: 'waiting', word: 'Waiting' });
  });
});

describe('rate-limit read recovery', () => {
  it('attributes a refused execution to the project Machine instead of a GitHub request', async () => {
    const fixture = await mount(<ForgeCiStateNotice presentation="surface"
      about={{ forgeName: 'GitHub', subject: 'runs' }}
      state={{ kind: 'failure', failure: { class: 'transient', code: 'ci_execution_unavailable' }, stale: false, recovery: 'none' }} />);
    await fixture.getByText('This project’s Machine can’t run GitHub Actions right now. Nothing on GitHub was changed.');
    expect(await fixture.queryByText('GitHub didn’t answer. Nothing on GitHub was changed.')).toBeUndefined();
  });

  it('does not blame GitHub when the answer was lost between the computer and the App', async () => {
    const fixture = await mount(<ForgeCiStateNotice presentation="surface" about={{ forgeName: 'GitHub', subject: 'runs' }}
      state={{ kind: 'failure', failure: { class: 'transient', code: 'plugin_ui_action_read_failed' }, stale: false, recovery: 'none' }} />);
    await fixture.getByText('The connection was lost before the answer arrived. Nothing on GitHub was changed.');
    expect(await fixture.queryByText('GitHub didn’t answer. Nothing on GitHub was changed.')).toBeUndefined();
  });

  it('says a workflow is not on the chosen branch instead of a GitHub error', async () => {
    const fixture = await mount(<ForgeCiStateNotice presentation="banner" about={{ forgeName: 'GitHub', subject: 'this workflow' }}
      state={{ kind: 'failure', failure: { class: 'unknown', code: 'ci_workflow_not_at_ref' }, stale: false, recovery: 'none' }} />);
    await fixture.getByText('This workflow isn’t on the branch or tag you chose. Choose one that has it.');
  });

  it('names the login a refusal was answered for', async () => {
    const fixture = await mount(<ForgeCiStateNotice presentation="banner" about={{ forgeName: 'GitHub', subject: 'runs' }}
      state={{ kind: 'failure', failure: { class: 'permission', code: 'refused', signIn: { kind: 'machine', login: 'octo' } }, stale: false, recovery: 'none' }} />);
    await fixture.getByText('The sign-in for GitHub has no access to runs here. Add access to it on GitHub, or use another sign-in. Happier used the GitHub CLI sign-in on this Machine: octo.');
  });

  it.each([
    ['surface', 'permission', 'Choose account'], ['line', 'permission', 'Choose account'], ['banner', 'permission', 'Choose account'],
    ['surface', 'authentication', 'Sign in again'],
  ] as const)('offers the account choice beside a refused sign-in (%s, %s) and reads again only after a choice', async (presentation, failureClass, label) => {
    let refreshes = 0;
    let chosen = false;
    const fixture = await mount(<ForgeCiStateNotice presentation={presentation}
      about={{ forgeName: 'GitHub', subject: 'runs', accountChoice: { label: 'Choose account', choose: async () => chosen } }}
      state={{ kind: 'failure', failure: { class: failureClass, code: 'refused' }, stale: presentation === 'line', recovery: 'none' }}
      onRetry={() => { refreshes++; }} />);
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: label })); });
    expect(refreshes).toBe(0);
    chosen = true;
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: label })); });
    expect(refreshes).toBe(1);
  });

  it('says a refused chosen account was not the CLI sign-in when nothing names it', async () => {
    const fixture = await mount(<ForgeCiStateNotice presentation="banner" about={{ forgeName: 'GitHub', subject: 'runs' }}
      state={{ kind: 'failure', failure: { class: 'authentication', code: 'gone', signIn: { kind: 'account' } }, stale: false, recovery: 'none' }} />);
    await fixture.getByText('The GitHub sign-in expired. Everything here stays; sign in again to refresh it. Happier used the GitHub account you chose, not the CLI sign-in on this Machine.');
  });

  it('offers no account choice for a declined confirmation', async () => {
    const fixture = await mount(<ForgeCiStateNotice presentation="banner"
      about={{ forgeName: 'GitHub', subject: 'runs', accountChoice: { label: 'Choose account', choose: async () => true } }}
      state={{ kind: 'failure', failure: { class: 'permission', code: 'plugin_action_current_intent_rejected' }, stale: false, recovery: 'none' }} />);
    await fixture.getByText('Not done');
    expect(await fixture.queryByRole('button', { name: 'Choose account' })).toBeUndefined();
  });

  it.each(['surface', 'line'] as const)('keeps explicit recovery reachable in the %s notice without a provider deadline', async presentation => {
    let refreshes = 0;
    const fixture = await mount(<ForgeCiStateNotice
      state={{ kind: 'failure', failure: { class: 'rateLimit', code: 'provider_throttled' }, stale: presentation === 'line', recovery: 'none' }}
      about={{ forgeName: 'GitHub', subject: 'this run' }}
      presentation={presentation}
      onRetry={() => { refreshes++; }}
    />);
    const retry = await fixture.getByRole('button', { name: presentation === 'line' ? 'Retry' : 'Try again' });
    await fixture.press(retry);
    expect(refreshes).toBe(1);
  });
});

describe('ForgeCiRunWorkflowForm', () => {
  it('shows a ref read failure and retry beside an earlier accepted dispatch', async () => {
    const b = boundary({ rejectSelectedRef: 'release/missing' });
    try {
      const fixture = await mount(<ForgeCiRunWorkflowForm ci={b.ci} repository={b.run.ref.repository}
        workflowId="42" initialRef="release/current" onStarted={() => undefined} />);
      const receipt = 'GitHub accepted the run on release/current. It appears in the runs list when GitHub starts it.';
      await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Run workflow' })); });
      await fixture.getByText(receipt);
      const ref = document.querySelector<HTMLInputElement>('input[aria-label="Use workflow from"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(ref, 'release/missing');
        ref.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await fixture.getByText(receipt);
      expect((await fixture.getByRole('button', { name: 'Run workflow' })).state?.disabled).toBe(true);
      await fixture.getByText('This workflow isn’t on the branch or tag you chose. Choose one that has it.');
      await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Retry' })); });
      expect(b.inputs.filter(input => ForgeCiActionInputSchemasV1.readTrigger.safeParse(input).data?.ref === 'release/missing')).toHaveLength(2);
    } finally { b.reads.retire(); }
  });

  it('retries the first failed definition on the same ref without reopening', async () => {
    const b = boundary({ failFirstTriggerRead: true });
    const repository = b.run.ref.repository;
    try {
      const fixture = await mount(<ForgeCiRunWorkflowForm ci={b.ci} repository={repository}
        workflowId="42" initialRef="release/current" onStarted={() => undefined} />);
      await fixture.getByRole('textbox', { label: 'Use workflow from', value: 'release/current' });
      expect(await fixture.queryByRole('textbox', { label: 'count' })).toBeUndefined();
      await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Try again' })); });
      expect((await fixture.getByRole('textbox', { label: 'count' })).state?.disabled).not.toBe(true);
      expect(b.calls).toEqual(['readTrigger', 'readTrigger']);
      expect(b.inputs).toEqual(Array(2).fill({ repository, workflowId: '42', ref: 'release/current' }));
    } finally { b.reads.retire(); }
  });
});

describe('ForgeCiRunDetailView', () => {
  it('shows why an artifact download failed and clears the failure after cancellation', async () => {
    const b = boundary({ paged: true });
    const view = createForgeCiMountedViewV1({ mountId: 'artifact-download-failure', phone: false });
    const reason = 'A file already exists at the selected destination';
    const downloadFile = vi.fn<NonNullable<PluginUiTestkitHostHandlers['downloadFile']>>()
      .mockResolvedValueOnce({ success: false, status: 'failed', error: reason, errorCode: 'destination_exists' })
      .mockResolvedValueOnce({ success: false, status: 'cancelled' });
    try {
      const fixture = await mount(<ForgeCiRunDetailView ci={b.ci} selection={b.job.ref.selection} view={view}
        presentation="pane" selectedJobId={null} onOpenJob={() => undefined} onOpenSummary={() => undefined} />,
      undefined, b.controls, { downloadFile });
      await fixture.getByText('First artifact');
      const pressDownload = async () => {
        await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Download' })); });
      };
      await pressDownload();
      expect(await fixture.queryByText(reason)).toBeDefined();
      await pressDownload();
      expect(await fixture.queryByText(reason)).toBeUndefined();
      expect(downloadFile).toHaveBeenCalledTimes(2);
    } finally { b.reads.retire(); }
  });

  it.each(['page', 'pane'] as const)('loads additional CI detail pages in the %s on demand', async presentation => {
    const b = boundary({ paged: true, job: { annotationsCount: 2, checkRunId: 'check-202' } });
    const view = createForgeCiMountedViewV1({ mountId: 'paged-ci-details', phone: false });
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
    const clipboard: string[] = [];
    const downloads: unknown[] = [];
    function PagedRun() {
      const [jobId, selectJob] = React.useState<string | null>(presentation === 'page' ? b.job.ref.jobId : null);
      return <ForgeCiRunDetailView ci={b.ci} selection={b.job.ref.selection} view={view}
        {...(presentation === 'page' ? { presentation, pageKind: { pluginId: 'fixture.forge', localId: 'ci-run' } } : { presentation })}
        selectedJobId={jobId} onOpenJob={job => selectJob(job.jobId)} onOpenSummary={() => selectJob(null)} />;
    }
    try {
      const fixture = await mount(<PagedRun />, undefined, b.controls, {
        writeClipboard: ({ value }) => { clipboard.push(value); },
        downloadFile: ({ request }) => { downloads.push(request.input); return { success: false, status: 'cancelled' }; },
      });
      const press = async (label: string) => {
        const button = await fixture.queryByRole('button', { name: label });
        if (!button) throw new Error(`Missing ${label}. Buttons: ${(await fixture.queryAllByRole('button')).map(button => button.name).join(', ')}`);
        await act(async () => { await fixture.press(button); });
      };
      const paginate = async (label: string, operation: string) => {
        const before = b.calls.length;
        await press(label);
        expect(b.calls.slice(before)).toEqual([operation]);
        expect(b.inputs.at(-1)).toMatchObject({ cursor: `${operation}-next` });
      };
      if (presentation === 'pane') {
        await fixture.getByText('First artifact');
        await paginate('Load more artifacts', 'listArtifacts');
        await fixture.getByText('Later artifact');
        const download = (await fixture.getAllByRole('button', { name: 'Download' })).at(-1)!;
        await act(async () => { await fixture.press(download); });
        expect(downloads).toEqual([expect.objectContaining({ artifactId: 'later-artifact' })]);
        const jobs = (await fixture.getAllByRole('tab')).find(tab => tab.name?.startsWith('Jobs'))!;
        await act(async () => { await fixture.press(jobs); });
      }
      await paginate('Load more jobs', 'listJobs');
      const later = (await fixture.queryAllByRole('button')).find(button => button.name?.includes('Later job'));
      expect(later).toBeDefined();
      await act(async () => { await fixture.press(later!); });
      await press('Annotations 2');
      await paginate('Load more annotations', 'listAnnotations');
      await fixture.getByText('Later annotation');
      await fixture.getByRole('button', { name: 'Copy loaded log' });
      await paginate('Load more log', 'readJobLog');
      await press('Jump to the end');
      await press('Find in this job’s log');
      await fixture.getByRole('textbox', { name: 'Find in this job’s log' });
      const findInput = document.querySelector<HTMLInputElement>('input[aria-label="Find in this job’s log"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(findInput, 'later output');
        findInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await fixture.getByRole('button', { name: '“later output” · 1 of 1' });
      await press('Copy log');
      expect(clipboard).toEqual(['first output\nlater output']);
    } finally { width.mockRestore(); await act(async () => { view.dispose(); b.reads.retire(); }); }
  });
  it.each([{ query: 'passing needle', filter: 'all' }, { query: 'failing needle', filter: 'failed' }] as const)(
    'reveals $query in Find when only failed steps are shown', async ({ query, filter }) => {
      const start = Date.parse('2026-03-08T12:00:00Z');
      const b = boundary({ job: { steps: { kind: 'available', values: [
        { id: '1', name: 'Compile', state: PASSED, startedAtMs: start, completedAtMs: start + 5000 },
        { id: '2', name: 'Test', state: { phase: 'completed', outcome: 'failure', nativeLabel: 'failure', outcomeBucket: 'failed' },
          startedAtMs: start + 5000, completedAtMs: start + 10000 },
      ] } }, logText: '2026-03-08T12:00:01.000Z passing needle\n2026-03-08T12:00:06.000Z failing needle\n' });
      const view = createForgeCiMountedViewV1({ mountId: 'find-failed-log', phone: false });
      try {
        const fixture = await mount(<ForgeCiRunDetailView ci={b.ci} view={view} selection={b.job.ref.selection}
          presentation="pane" selectedJobId={b.job.ref.jobId} onOpenJob={() => undefined} />);
        const press = async (target: Parameters<typeof fixture.press>[0]) => { await act(async () => { await fixture.press(target); }); };
        await press(await fixture.getByRole('tab', { name: 'Failed only' }));
        expect(view.getSnapshot()?.logFilter).toBe('failed');
        expect(await fixture.queryByText('passing needle')).toBeUndefined();
        await press(await fixture.getByRole('button', { name: 'Find in this job’s log' }));
        const input = document.querySelector<HTMLInputElement>('input[aria-label="Find in this job’s log"]')!;
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, query);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(view.getSnapshot()?.logFilter).toBe(filter);
        await fixture.getByText(query);
      } finally { await act(async () => { view.dispose(); b.reads.retire(); }); }
    },
  );

  it.each([
    { running: true, operation: 'cancelRun', title: 'Cancel run' },
    { running: false, operation: 'rerunFailed', title: 'Re-run failed jobs' },
  ])('binds $operation to the host physical control and sends one exact attempt', async ({ running, operation, title }) => {
    const b = boundary({ ...(running ? { run: { state: RUNNING } } : {}) });
    try {
      const fixture = await mount(<ForgeCiRunDetailView ci={b.ci} selection={b.job.ref.selection} presentation="embedded" onOpenJob={() => undefined} />, undefined, b.controls);
      await fixture.getByText(b.run.title ?? "");
      expect(b.controls.presentation(title)).toBeDefined();
      await act(async () => { await b.controls.press(title); });
      const index = b.calls.indexOf(operation);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(b.inputs[index]).toEqual({ repository: b.run.ref.repository, runId: b.run.ref.runId, attempt: '2' });
      expect(b.calls.filter(id => id === operation)).toHaveLength(1);
      expect(b.hostOperations).toEqual([operation]);
    } finally { b.reads.retire(); }
  });

  it('opens a routed job on Jobs and returns to the real Summary through the same controlled page Tabs', async () => {
    const b = boundary();
    const navigation: Array<PluginUiPageNavigationV1 | null> = [];
    const pageKind = { pluginId: 'fixture.forge', localId: 'ci-run' };
    function RoutedRun() {
      const [jobId, setJobId] = React.useState<string | null>(b.job.ref.jobId);
      return <ForgeCiRunDetailView ci={b.ci} selection={b.job.ref.selection} presentation="page" pageKind={pageKind}
        selectedJobId={jobId} jobView={<Text value="Selected CI output" />}
        onOpenJob={job => setJobId(job.jobId)} onOpenSummary={() => setJobId(null)} />;
    }
    try {
      const fixture = await mount(<RoutedRun />, navigation);
      expect(navigation.at(-1)).toMatchObject({ value: 'jobs' });
      await expect(fixture.getByText('Selected CI output')).resolves.toBeDefined();
      await act(async () => { await fixture.updateSurface(createSurfaceContextFixture({ page: { columnVisible: true,
        navigation: { pageKind, presentation: 'top', tabIds: ['jobs', 'summary'], request: 'summary' },
      } })); });
      expect(navigation.at(-1)).toMatchObject({ value: 'summary' });
      const tabs = await fixture.getAllByRole('tab');
      expect(tabs).toHaveLength(2);
      expect(tabs[0]?.name).toMatch(/^Jobs\b/u);
      expect(tabs[1]?.name).toBe('Summary');
      expect(await fixture.queryByText('Selected CI output')).toBeUndefined();
      await expect(fixture.getByText(b.run.title ?? '')).resolves.toBeDefined();
      expect(b.calls).not.toContain('readJobLog');
    } finally { b.reads.retire(); }
  });

  it('publishes Summary and Jobs for a page, selects the real Jobs view from the phone host, and keeps pane tabs local', async () => {
    const b = boundary();
    const navigation: Array<PluginUiPageNavigationV1 | null> = [];
    const pageKind = { pluginId: 'fixture.forge', localId: 'ci-run' };
    try {
      const fixture = await mount(<ForgeCiRunDetailView ci={b.ci} selection={b.job.ref.selection}
        presentation="page" pageKind={pageKind} onOpenJob={() => undefined} />, navigation);
      expect(navigation.at(-1)).toMatchObject({ pageKind, value: 'summary', items: [
        { value: 'summary', title: 'Summary' }, { value: 'jobs', title: 'Jobs' },
      ] });
      await act(async () => { await fixture.updateSurface(createSurfaceContextFixture({ platform: 'ios', page: { columnVisible: true,
        navigation: { pageKind, presentation: 'bottom', tabIds: [], request: 'jobs' },
      } })); });
      expect(navigation.at(-1)).toMatchObject({ value: 'jobs' });
      expect(await fixture.queryAllByRole('tab')).toHaveLength(0);
      await expect(fixture.getByText(b.job.name)).resolves.toBeDefined();
      expect(b.calls.filter(id => id === 'readRun')).toHaveLength(1);
      expect(b.calls.filter(id => id === 'listJobs')).toHaveLength(1);
      expect(b.calls.some(id => ['readJobLog', 'listAnnotations', 'readWorkflow'].includes(id))).toBe(false);
      const paneNavigation: Array<PluginUiPageNavigationV1 | null> = [];
      const pane = await mount(<ForgeCiRunDetailView ci={b.ci} selection={b.job.ref.selection}
        presentation="pane" onOpenJob={() => undefined} />, paneNavigation);
      expect(paneNavigation).toEqual([]);
      const paneTabs = await pane.getAllByRole('tab');
      expect(paneTabs).toHaveLength(2);
      expect(paneTabs[0]?.name).toBe('Summary');
      expect(paneTabs[1]?.name).toMatch(/^Jobs\b/u);
    } finally { b.reads.retire(); }
  });

  it.each(['page', 'pane'] as const)('opens a passed run in a %s on its Jobs, because its Summary has nothing to read', async presentation => {
    const b = boundary({ run: { state: PASSED }, job: { state: PASSED } });
    try {
      const fixture = await mount(<ForgeCiRunDetailView ci={b.ci} selection={b.job.ref.selection}
        presentation={presentation} {...(presentation === 'page' ? { pageKind: { pluginId: 'fixture.forge', localId: 'ci-run' } } : {})}
        onOpenJob={() => undefined} />);
      await expect(fixture.getByText(b.job.name)).resolves.toBeDefined();
    } finally { b.reads.retire(); }
  });

  it('leads a failed run with what failed from the jobs projection, reading no logs, annotations or workflow files', async () => {
    const { ci, calls, reads, job, controls } = boundary();
    try {
      const fixture = await mount(
        <ForgeCiRunDetailView
          ci={ci}
          selection={job.ref.selection}
          presentation="embedded"
          onOpenJob={() => undefined}
        />,
      );
      await fixture.getByText('feat(protocol): project source schema');
      expect(controls.presentation('Re-run failed jobs')).toBeDefined();
      await fixture.getByRole('button', { name: 'Fix in a session' });
      await fixture.getByText('failed in “Test”');
      expect(calls).not.toContain('readJobLog');
      expect(calls).not.toContain('listAnnotations');
      expect(calls).not.toContain('readFailureContext');
      expect(calls).not.toContain('readTrigger');
      expect(calls).not.toContain('readJob');
    } finally {
      await act(async () => {
        reads.retire();
      });
    }
  });

  it('offers Force-cancel only once a normal cancel was accepted and the run is still going', async () => {
    const { ci, reads, job, controls } = boundary({
      run: { state: RUNNING, webUrl: 'https://github.com/example/project/actions/runs/101' },
      cancel: 'accepted',
    });
    try {
      const fixture = await mount(
        <ForgeCiRunDetailView
          ci={ci}
          selection={job.ref.selection}
          presentation="embedded"
          onOpenJob={() => undefined}
        />,
      );
      await fixture.getByText('feat(protocol): project source schema');
      expect(controls.presentation('Force-cancel…')).toBeUndefined();
      await act(async () => { await controls.press('Cancel run'); });
      expect(controls.presentation('Cancelling…')?.disabled).toBe(true);
      expect(controls.presentation('Force-cancel…')).toBeDefined();
    } finally {
      await act(async () => {
        reads.retire();
      });
    }
  });

  it('restores Cancel when the same run starts a new attempt', async () => {
    const { run } = createForgeCiConformanceVectorsV1().github;
    const first = { run: run.ref, attemptId: '1', number: 1 };
    const next = { run: run.ref, attemptId: '2', number: 2 };
    const b = boundary({ run: { state: RUNNING, currentAttempt: first }, cancel: 'accepted', rerunToAttempt: next, declined: 'forceCancelRun' });
    try {
      const fixture = await mount(<ForgeCiRunDetailView ci={b.ci} selection={{ kind: 'run', run: run.ref }}
        presentation="embedded" onOpenJob={() => undefined} />);
      await fixture.getByText(b.run.title ?? '');
      await act(async () => { await b.controls.press('Cancel run'); });
      expect(b.controls.presentation('Force-cancel…')).toBeDefined();
      await act(async () => {
        b.run.state = PASSED;
        b.reads.invalidate('readRun');
      });
      // The forge changes the current attempt in the rerun Action response/readback.
      await act(async () => { await b.controls.press('Re-run'); });
      await fixture.getByText('Attempt 2 of 2');
      expect(b.controls.presentation('Cancel run')?.disabled).toBe(false);
      expect(b.controls.presentation('Force-cancel…')).toBeUndefined();
      await act(async () => { await b.controls.press('Cancel run'); });
      await act(async () => { await b.controls.press('Force-cancel…'); });
      expect(b.inputs.at(-1)).toMatchObject({ runId: run.ref.runId, attempt: '2' });
    } finally { await act(async () => { b.reads.retire(); }); }
  });

  it.each(['forceCancelRun', 'approveForkRun'] as const)('shows a declined %s as not done with its cause and no reread', async operation => {
    const native = createForgeCiConformanceVectorsV1().github;
    const b = boundary({ declined: operation, run: { state: RUNNING,
      ...(operation === 'approveForkRun' ? { headSha: 'f'.repeat(40), forkApproval: {
        required: true, contributor: 'fixture-contributor', sourceRepository: native.repository,
      } } : {}),
    } });
    try {
      const fixture = await mount(<ForgeCiRunDetailView ci={b.ci} selection={b.job.ref.selection}
        presentation="embedded" onOpenJob={() => undefined} />);
      await fixture.getByText(b.run.title ?? '');
      if (operation === 'forceCancelRun') await act(async () => { await b.controls.press('Cancel run'); });
      const readsBefore = b.calls.filter(call => call === 'readRun' || call === 'listJobs').length;
      await act(async () => { await b.controls.press(operation === 'forceCancelRun' ? 'Force-cancel…' : 'Approve fork run'); });
      await fixture.getByText('You declined the confirmation. Nothing on GitHub was changed.');
      expect(await fixture.queryByText('Result unknown — check on GitHub')).toBeUndefined();
      expect(b.calls.filter(call => call === 'readRun' || call === 'listJobs')).toHaveLength(readsBefore);
    } finally { await act(async () => { b.reads.retire(); }); }
  });

  it('says a lost cancel answer is unknown and never sends it again', async () => {
    const { ci, calls, reads, job, controls } = boundary({
      run: { state: RUNNING },
      cancel: 'lost',
    });
    try {
      const fixture = await mount(
        <ForgeCiRunDetailView
          ci={ci}
          selection={job.ref.selection}
          presentation="embedded"
          onOpenJob={() => undefined}
        />,
      );
      await fixture.getByText('feat(protocol): project source schema');
      await act(async () => { await controls.press('Cancel run'); });
      await fixture.getByText('Result unknown — check on GitHub');
      expect(calls.filter((call) => call === 'cancelRun')).toHaveLength(1);
      expect(controls.presentation('Force-cancel…')).toBeUndefined();
    } finally {
      await act(async () => {
        reads.retire();
      });
    }
  });
});

describe('live durations', () => {
  it.each([
    // The captured job (four steps in one whole second) and its real log: every line fits all four steps.
    { name: 'opens output GitHub cannot pin to one step under the failed step it may belong to, keeping its uncertainty', straddling: false },
    // The failed step runs on into the next second, so one group starts in the shared second and ends in that step's own.
    { name: 'shows a group that reaches from shared output into the failed step in both places', straddling: true },
  ])('$name', async ({ straddling }) => {
    const captured = ForgeCiJobV1Schema.parse(JSON.parse(readFileSync('src/runtime/logs/github-failed-job.fixture.json', 'utf8')));
    // GitHub's step times are whole seconds; the native mapper declares that, as the live job carries it.
    const job = captured.steps.kind === 'available'
      ? { ...captured, steps: { ...captured.steps, values: captured.steps.values.map((step) => ({ ...step, timestampPrecision: 'second' as const,
        ...(straddling && step.id === '2' ? { completedAtMs: step.completedAtMs! + 1000 } : {}) })) } }
      : captured;
    const text = straddling
      ? ['19.9000000Z ##[group]Run the tests', '19.9500000Z npm test', '20.1000000Z 1 failed', '20.2000000Z ##[endgroup]', '20.3000000Z ##[error]Process completed with exit code 1.']
        .map((line) => `2026-10-24T19:38:${line}`).join('\n')
      : readFileSync('../plugins/scm-github/src/ui/forge/actions/ActionsPage.failed-job.fixture.txt', 'utf8');
    const native = createForgeCiConformanceVectorsV1().github;
    const run = { ...native.run, ref: job.ref.selection.kind === 'attempt' ? job.ref.selection.attempt.run : native.run.ref } as ForgeCiRunV1;
    const actionRefs = Object.fromEntries(Object.keys(ForgeCiActionInputSchemasV1).map((key) => [key, { pluginId: 'fixture.forge', localId: key }])) as Record<ForgeCiOperationIdV1, PluginContributionRef>;
    const adapter = createForgeCiAdapterV1({
      actionRefs,
      invoke: async (action) => {
        const id = action.localId;
        const value = id === 'readRun' ? run
          : id === 'readJob' ? job
            : id === 'readJobLog' ? { kind: 'available', job: job.ref, logId: 'captured', text, startLine: 1, startByte: 0, complete: true, continuation: null }
              : { rows: id === 'listJobs' ? [job] : [], omittedRowCount: 0, projectionTruncated: false, continuation: null, incomplete: null };
        return { kind: 'value', value };
      },
    });
    const reads = createForgeCiReadsV1({ adapter, scopeKey: 'account/credential/origin' });
    const ci: ForgeCiBindingV1 = { reads, adapter, actionRefs, account: null, about: { forgeName: 'GitHub', accountLabel: null, machineLabel: null } };
    // The log needs the mounted view a real host mount supplies; the bare fixture context carries no mount id.
    const view = createForgeCiMountedViewV1({ mountId: 'log-placement', phone: false });
    try {
      const fixture = await mount(
        <ForgeCiRunDetailView ci={ci} view={view} selection={job.ref.selection} presentation="pane" selectedJobId={job.ref.jobId} onOpenJob={() => undefined} />,
      );
      await fixture.findByRole('button', { name: 'Copy log' });
      const buttons = await fixture.getAllByRole('button');
      const names = buttons.map((target) => target.name);
      const failed = names.indexOf('forge-qa matrix test');
      expect(failed, JSON.stringify(names)).toBeGreaterThanOrEqual(0);
      // It sits right under the failed step and still says it is shared, never relabelled as that step's output.
      const shared = straddling ? buttons.find((target) => target.name?.startsWith('Output between')) : buttons[failed + 1];
      expect(shared?.name, JSON.stringify(names)).toBe('Output between Set up job and Complete job');
      // It opens with the log, so the failure's lines are there to read without hunting for them.
      expect(shared?.state?.expanded).toBe(true);
      if (straddling) expect(names.filter((name) => name === 'Run the tests'), JSON.stringify(names)).toHaveLength(2);
    } finally {
      await act(async () => { view.dispose(); reads.retire(); });
    }
  });

  it('shows Took from the admitted completed run update without another timing read', async () => {
    const { ci, reads, calls, job } = boundary({ run: { startedAtMs: 1000, updatedAtMs: 19000 } });
    try {
      const fixture = await mount(<ForgeCiRunDetailView ci={ci} selection={job.ref.selection} presentation="embedded" onOpenJob={() => undefined} />);
      await fixture.getByText('Took');
      await fixture.getByText('18s');
      expect(calls.filter(call => call === 'readRun')).toHaveLength(1);
      expect(calls).not.toContain('readJob');
      expect(calls).not.toContain('readJobLog');
    } finally {
      await act(async () => { reads.retire(); });
    }
  });

  it('ticks only the running duration leaf: the panel and its rows are not re-projected each second', async () => {
    const native = createForgeCiConformanceVectorsV1().github;
    const startedAtMs = Date.now() - 65_000;
    const run = (index: number, running: boolean): ForgeCiRunV1 => ({
      ...native.run,
      ref: { ...native.run.ref, runId: String(500 + index) },
      number: 500 + index,
      headSha: 'a'.repeat(40),
      headRef: 'main',
      workflow: { id: `wf-${index}` },
      startedAtMs: running ? startedAtMs : startedAtMs - 600_000,
      // Completed rows must not match the running leaf's one-minute text query.
      ...(running ? { state: RUNNING } : { completedAtMs: startedAtMs - 420_000, state: { phase: 'completed', outcome: 'success', nativeLabel: 'success', outcomeBucket: 'passed' } }),
    }) as ForgeCiRunV1;
    let projections = 0;
    // Every row asks this map for its workflow name while the panel renders, so its reads count re-projections.
    class CountingNames extends Map<string, string> {
      override get(key: string) { projections++; return super.get(key); }
    }
    const names = new CountingNames(Array.from({ length: 12 }, (_, index) => [`wf-${index}`, `Workflow ${index}`]));
    const ci: ForgeCiBindingV1 = {
      reads: null, adapter: null, account: null, actionRefs: {} as ForgeCiBindingV1['actionRefs'],
      about: { forgeName: 'GitHub', accountLabel: null, machineLabel: null },
    };
    const fixture = await mount(
      <ForgeCiRailPanel ci={ci} context={{ kind: 'ready', branch: 'main', headSha: 'a'.repeat(40) }}
        headRuns={[run(0, true), ...Array.from({ length: 11 }, (_, index) => run(index + 1, false))]}
        branchRuns={null} failure={null} checkedAtMs={null} onRetry={() => undefined} onOpenRun={() => undefined}
        workflowNames={names} />,
    );
    const durationShown = async () => {
      for (let second = 0; second < 60; second++) {
        const text = formatForgeCiDurationV1((60 + second) * 1000, 'en-GB');
        if (await fixture.queryByText(text)) return text;
      }
      return null;
    };
    let before: string | null = null;
    await vi.waitFor(async () => { before = await durationShown(); expect(before).not.toBeNull(); }, { timeout: 2_000, interval: 100 });
    const settled = projections;
    await vi.waitFor(async () => { expect(await durationShown()).not.toBe(before); }, { timeout: 3_000, interval: 250 });
    expect(projections).toBe(settled);
  });
});
