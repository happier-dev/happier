// @vitest-environment jsdom
import * as React from 'react';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineUiSurface, formatHappierAsOfTime, Text } from '@happier-dev/plugin-ui';
import { useForgeCiQueryV1, useForgeCiQueryValueV1 } from '@happier-dev/forge-ci/ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { createPluginUiActionControlTestHost, createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { PluginError, type JsonValue, type PluginClientApi, type PluginEphemeralSharedScope } from '@happier-dev/plugin-sdk';
import type { PluginClientActionHandler } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiContextEnrichmentV1, PluginUiPageNavigationV1 } from '@happier-dev/plugin-sdk/ui';
import { ForgeCiMountedIntentInputV1Schema } from '@happier-dev/triage-protocol/ci/v1';
import { createForgeCiConformanceVectorsV1 } from '@happier-dev/triage-protocol/ci/testing/v1';
import { buildForgeCiFailureSummaryV1, forgeCiSelectionKeyV1 } from '@happier-dev/forge-ci/runtime';
import { ForgeCiActionInputSchemasV1 } from '@happier-dev/triage-protocol/ci/v1';
import { formatTriageTimestampV1, TriageSessionHandoffInputV1Schema } from '@happier-dev/triage-protocol/v1';
import { GITHUB_PLUGIN_ID } from '../../../observations/githubProviderContracts.js';
import { useGithubCiBindingV1 } from '../../actions/useGithubCiBinding.js';
import { activate, GITHUB_CI_MOUNTED_ACTION_ID_V1 } from '../../../actions/mounted.js';
import { GITHUB_CI_ACTION_IDS_V1 } from '../../../actions/actionIds.js';
import { LOCAL_ACT_ACTION_IDS, LocalActRunFormInputV1Schema } from '../../../actions/local/contracts.js';
import { mapGithubRun } from '../../../actions/mapping.js';
import { GithubActionsPage } from './ActionsPage.js';
import { GithubSessionCiPanel } from '../session/SessionCiPanel.js';
import { GithubChecksRunDrilldown } from '../../detail/checksRunDrilldown.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const native = createForgeCiConformanceVectorsV1().github;
const repository = native.run.ref.repository;
const page = { rows: [], omittedRowCount: 0, projectionTruncated: false, continuation: null, incomplete: null };
const mounted: PluginUiTestkit[] = [];
afterEach(async () => { await act(async () => { for (const fixture of mounted.splice(0)) await fixture.dispose(); }); });

// The renderer scope and host Action transport are the system boundaries; page, hook, binder and schema stay real.
function scope(): PluginEphemeralSharedScope {
  const values = new Map<string, { value: unknown; dispose(): void }>();
  function acquire<T>(key: string, create: () => { value: T; dispose(): void }) {
    if (!values.has(key)) values.set(key, create());
    const entry = values.get(key)!;
    return { value: entry.value as T, release() {}, retire() {
      if (values.get(key) !== entry) return;
      values.delete(key); entry.dispose();
    } };
  }
  return { acquire, acquireExecutionBound: acquire };
}

describe('the mounted Actions page through public Action transport', () => {
  it.each(['same-source', 'changed-source', 'unscoped'] as const)('opens receipt CI against the %s Project binding', async kind => {
    const sha = '1'.repeat(40);
    const subPath = kind === 'unscoped' ? '' : `commits/${sha}/source/2`;
    const locations: string[] = [];
    const reads: unknown[] = [];
    const source = { serverId: 'home', source: { id: 'source', revision: kind === 'changed-source' ? 3 : 2,
      name: 'App', owner: { kind: 'account' as const, accountId: 'owner' }, audience: [], createdByAccountId: 'owner' } };
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: kind, mountNonce: kind },
        authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
        surface: defineUiSurface(context => <GithubActionsPage context={context} />), subPath,
        surfaceContext: createSurfaceContextFixture({ mountId: kind, target: { kind: 'project', projectKey: 'project', repository, source } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope() }),
        handlers: {
          watchResource: async () => ({}),
          replacePageLocation: async ({ subPath: next }) => { locations.push(next); return next; },
          executeAction: async ({ action, input }): Promise<JsonValue> => {
            const id = typeof action === 'string' ? action : action.localId;
            if (id === GITHUB_CI_ACTION_IDS_V1.listWorkflows) {
              return { kind: 'value', value: { ...page, rows: [{ id: '90', name: 'Release CI', nativeState: 'active' }] } };
            }
            if (id !== GITHUB_CI_ACTION_IDS_V1.listRuns) return { kind: 'value', value: page };
            const operands = ForgeCiActionInputSchemasV1.listRuns.parse(input);
            reads.push(operands.filters);
            const rows = ['42', '43'].map((runId, index) => {
              const ref = { ...native.run.ref, runId };
              const title = index === 0 ? 'Build for deployed commit' : 'Build for newer commit';
              return { ...native.run, ref, title, workflow: { id: '90' }, headSha: index === 0 ? sha : '2'.repeat(40),
                currentAttempt: { run: ref, attemptId: '1' } };
            }).filter(run => operands.filters.headSha === undefined || operands.filters.headSha === run.headSha);
            return { kind: 'value', value: { ...page, rows } } as JsonValue;
          },
        },
      });
    });
    mounted.push(fixture);
    if (kind === 'changed-source') {
      await fixture.getByText('GitHub Actions unavailable for this commit');
      expect(reads).toEqual([]);
      return;
    }
    const filters = kind === 'same-source' ? { headSha: sha } : {};
    expect(reads).toEqual([filters]);
    await fixture.getByText('Build for deployed commit');
    await act(async () => { await fixture.press(await fixture.getByRole('radio', { name: 'Workflows' })); });
    await fixture.getByText('Release CI');
    await act(async () => {
      const row = document.querySelector<HTMLElement>('[data-testid="github.actions.workflow.90"]');
      expect(row).not.toBeNull();
      row!.click();
    });
    await fixture.getByText('Build for deployed commit');
    expect(reads.at(-1)).toEqual(filters);
    if (kind === 'same-source') {
      expect(await fixture.queryByText('Build for newer commit')).toBeUndefined();
      await act(async () => {
        const row = document.querySelector<HTMLElement>('[data-testid="forge-ci.run.42"]');
        expect(row).not.toBeNull();
        row!.click();
      });
      expect(locations.at(-1)).toBe(`${subPath}/runs/42/attempts/1`);
    } else {
      await fixture.getByText('Build for newer commit');
    }
  });

  it.each([['permission', 'Choose account'], ['authentication', 'Sign in again']] as const)(
    'chooses the GitHub account beside a refused read (%s) and from the menu, and reads again with it', async (refusal, action) => {
    const opened: unknown[] = [];
    let accountChosen = false;
    let reads = 0;
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'account-choice', mountNonce: 'account-choice' },
        authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
        surface: defineUiSurface(context => <GithubActionsPage context={{ ...context, subPath: '' }} />),
        surfaceContext: createSurfaceContextFixture({ mountId: 'account-choice', target: { kind: 'project', projectKey: 'project', repository } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true, ephemeralSharedScope: scope() }),
        handlers: {
          watchResource: async () => ({}),
          openConnectedAccounts: async ({ request }) => {
            opened.push(request);
            accountChosen = true;
            return { kind: 'selected', account: { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: 'work' } };
          },
          executeAction: async ({ action }): Promise<JsonValue> => {
            const id = typeof action === 'string' ? action : action.localId;
            if (id !== GITHUB_CI_ACTION_IDS_V1.listRuns) return { kind: 'value', value: page };
            reads += 1;
            return accountChosen ? { kind: 'value', value: { ...page, rows: [{ ...native.run, title: 'Read with the chosen account' }] } } as JsonValue
              : { kind: 'unavailable', failure: { class: refusal, code: 'github_refused', signIn: { kind: 'machine', login: 'octo' } } };
          },
        },
      });
    });
    mounted.push(fixture);
    await act(async () => { await fixture.press(await fixture.findByRole('button', { name: action })); });
    await fixture.getByText('Read with the chosen account');
    const before = reads;
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'More Actions options' })); });
    await act(async () => { await fixture.press(await fixture.findByRole('menuitem', { name: 'Choose account' })); });
    expect(reads).toBeGreaterThan(before);
    // The same choice as Repository access in PRs & Issues, for the person's own Account.
    expect(opened).toEqual([1, 2].map(() => ({
      service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' },
      purpose: { consumer: { pluginId: 'happier.scm.forge.github', localId: 'github' }, purpose: 'authentication' },
    })));
  });

  it.each([['runs', false], ['runs', true], ['workflows', false]] as const)('shows the %s read time without claiming live updates (active: %s)', async (view, active) => {
    const at = new Date(2026, 10, 16, 10, 42).getTime();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(at);
    try {
      const value = active ? { ...page, rows: [{ ...native.run, state: { phase: 'running', outcome: null, outcomeBucket: 'pending', nativeLabel: 'in_progress' } }] } : page;
      const asOf = (time: number) => `As of ${formatHappierAsOfTime(time, Date.now(), createSurfaceContextFixture().locale)}`;
      const readId = view === 'runs' ? GITHUB_CI_ACTION_IDS_V1.listRuns : GITHUB_CI_ACTION_IDS_V1.listWorkflows;
      let settle!: (response: JsonValue) => void;
      let fixture!: PluginUiTestkit;
      await act(async () => {
        fixture = await createPluginUiTestkit({
          identity: { instanceId: `freshness-${view}`, mountNonce: `freshness-${view}` },
          authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
          surface: defineUiSurface(context => <GithubActionsPage context={{ ...context, subPath: view === 'workflows' ? 'workflows' : '' }} />),
          surfaceContext: createSurfaceContextFixture({ mountId: `freshness-${view}`,
            target: { kind: 'project', projectKey: 'project', repository } }),
          adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope() }),
          handlers: {
            watchResource: async () => ({}),
            executeAction: async ({ action }): Promise<JsonValue> => {
              const id = typeof action === 'string' ? action : action.localId;
              return id === readId ? new Promise(resolve => { settle = resolve; }) : { kind: 'value', value: page };
            },
          },
        });
      });
      mounted.push(fixture);
      const expectNoFreshness = async () => {
        expect(await fixture.queryByText('Up to date')).toBeUndefined();
        expect(await fixture.queryByText('Live')).toBeUndefined();
      };
      // A held provider read has no answer yet; settled empty and active pages both have a read time.
      await expectNoFreshness();
      expect(await fixture.queryByText(asOf(at))).toBeUndefined();
      await act(async () => { settle({ kind: 'value', value }); });
      await expectNoFreshness();
      await fixture.getByText(asOf(at));
      await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Refresh' })); });
      await expectNoFreshness();
      await fixture.getByText(asOf(at));
      await act(async () => { settle({ kind: 'unavailable', failure: { class: 'transient', code: 'ci_read_failed' } }); });
      await expectNoFreshness();
      // The existing failure notice owns its As-of clause; the toolbar does not repeat it.
      expect(await fixture.queryByText(asOf(at))).toBeUndefined();
      await fixture.getByRole('button', { name: 'Retry' });
      await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Refresh' })); });
      await expectNoFreshness();
      clock.mockReturnValue(at + 60 * 60 * 1000);
      await act(async () => { settle({ kind: 'value', value }); });
      await fixture.getByText(asOf(Date.now()));
      expect(await fixture.queryByText(asOf(at))).toBeUndefined();
      await expectNoFreshness();
    } finally { clock.mockRestore(); }
  });

  it('opens a selected failed-job log without replaying navigation or aborting its read', async () => {
    const text = readFileSync('src/ui/forge/actions/ActionsPage.failed-job.fixture.txt', 'utf8');
    const selection = native.job.ref.selection;
    if (selection.kind !== 'attempt') throw new Error('Fixture must pin one attempt');
    const subPath = `runs/${native.run.ref.runId}/attempts/${selection.attempt.attemptId}/jobs/${native.job.ref.jobId}`;
    const locations: string[] = [];
    const calls: string[] = [];
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'job-log-selection', mountNonce: 'job-log-selection' },
        authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
        surface: defineUiSurface(context => <GithubActionsPage context={{ ...context, subPath }} />),
        surfaceContext: createSurfaceContextFixture({ mountId: 'job-log-selection',
          target: { kind: 'project', projectKey: 'project', repository } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope() }),
        handlers: {
          watchResource: async () => ({}),
          replacePageLocation: async ({ subPath: next }) => {
            locations.push(next);
            // Bound the defective host navigation loop in the test boundary;
            // a rejected navigation never produces the expected loaded log.
            return locations.length > 4 ? subPath : next;
          },
          executeAction: async ({ action }): Promise<JsonValue> => {
            const id = typeof action === 'string' ? action : action.localId;
            calls.push(id);
            const value: JsonValue = id === GITHUB_CI_ACTION_IDS_V1.readRun ? native.run
              : id === GITHUB_CI_ACTION_IDS_V1.readJob ? native.job
                : id === GITHUB_CI_ACTION_IDS_V1.readJobLog
                  ? { kind: 'available', job: native.job.ref, logId: 'failed-job-capture', text,
                    startLine: 1, startByte: 0, complete: true, continuation: null }
                  : { ...page, rows: id === GITHUB_CI_ACTION_IDS_V1.listJobs ? [native.job]
                    : id === GITHUB_CI_ACTION_IDS_V1.listRuns ? [native.run] : [] };
            return { kind: 'value', value };
          },
        },
      });
    });
    mounted.push(fixture);
    expect(locations).toEqual([]);
    expect(calls.filter(id => id === GITHUB_CI_ACTION_IDS_V1.readJobLog)).toHaveLength(1);
    expect(calls).not.toContain(GITHUB_CI_ACTION_IDS_V1.readJob);
    await fixture.getByRole('button', { name: 'Copy log' });
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Find in this job’s log' })); });
    await fixture.getByRole('textbox', { label: 'Find in this job’s log' });
    // The captured real log passes through the real read/index/ANSI/view path.
    expect(text).toContain('Fake test failure for QA');
  });

  it('opens with 25 runs and reads the next 25 only when the reader reaches the end of the list', async () => {
    // The browser viewport is the system boundary: a fake IntersectionObserver reports what is on screen.
    const observers: { callback: IntersectionObserverCallback; nodes: Element[] }[] = [];
    const original = (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
      readonly entry: { callback: IntersectionObserverCallback; nodes: Element[] };
      constructor(callback: IntersectionObserverCallback) { this.entry = { callback, nodes: [] }; observers.push(this.entry); }
      observe(node: Element) { this.entry.nodes.push(node); }
      disconnect() { this.entry.nodes = []; }
      unobserve() {}
    };
    const reach = (isIntersecting: boolean) => { for (const observer of observers) for (const target of observer.nodes) {
      observer.callback([{ target, isIntersecting } as unknown as IntersectionObserverEntry], observer as unknown as IntersectionObserver);
    } };
    const runs = (offset: number) => Array.from({ length: 25 }, (_, index) => ({ ...native.run,
      ref: { ...native.run.ref, runId: String(5000 + offset + index) }, title: `Run ${offset + index}` }));
    const reads: Readonly<Record<string, unknown>>[] = [];
    try {
      let fixture!: PluginUiTestkit;
      await act(async () => {
        fixture = await createPluginUiTestkit({
          identity: { instanceId: 'ci-runs-paging', mountNonce: 'ci-runs-paging' },
          authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
          surface: defineUiSurface(context => <GithubActionsPage context={context} />),
          surfaceContext: createSurfaceContextFixture({ mountId: 'ci-runs-paging',
            target: { kind: 'project', projectKey: 'project', repository } }),
          adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope() }),
          handlers: {
            watchResource: async () => ({}),
            executeAction: async ({ action, input }): Promise<JsonValue> => {
              const id = typeof action === 'string' ? action : action.localId;
              if (id !== GITHUB_CI_ACTION_IDS_V1.listRuns) return { kind: 'value', value: page };
              const operands = input as Readonly<Record<string, unknown>>;
              reads.push(operands);
              return { kind: 'value', value: operands.cursor === undefined
                ? { ...page, rows: runs(0), continuation: 'older-runs' } : { ...page, rows: runs(25) } } as JsonValue;
            },
          },
        });
      });
      mounted.push(fixture);
      await fixture.getByText('Run 0');
      expect({ requests: reads.length, pageSize: reads[0]?.pageSize, cursor: reads[0]?.cursor }).toEqual({ requests: 1, pageSize: 25, cursor: undefined });
      // Still above the end: no further read.
      await act(async () => { reach(false); });
      expect(reads).toHaveLength(1);
      await act(async () => { reach(true); });
      await fixture.getByText('Run 49');
      expect(reads.map(read => [read.pageSize, read.cursor])).toEqual([[25, undefined], [25, 'older-runs']]);
    } finally {
      (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = original;
    }
  });

  it('waits for host execution admission and loads runs on the same mounted page when it becomes ready', async () => {
    const run = { ...native.run, title: 'Admitted workflow run' };
    const calls: string[] = [];
    const initial = createSurfaceContextFixture({
      mountId: 'ci-host-readiness',
      target: { kind: 'project', projectKey: 'project', repository },
      machineConnectionPending: true, machineExecutionReady: false,
    });
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'ci-host-readiness', mountNonce: 'ci-host-readiness' },
        authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
        surface: defineUiSurface(context => <GithubActionsPage context={context} />),
        surfaceContext: initial,
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope() }),
        handlers: {
          executeAction: async ({ action }) => {
            const id = typeof action === 'string' ? action : action.localId;
            calls.push(id);
            return { kind: 'value', value: { ...page, rows: id === GITHUB_CI_ACTION_IDS_V1.listRuns ? [run] : [] } };
          },
        },
      });
    });
    mounted.push(fixture);
    expect(calls).toEqual([]);
    const ready = { ...initial, machineConnectionPending: false, machineExecutionReady: true };
    await act(async () => { await fixture.updateSurface(ready); });
    await fixture.getByText(run.title);
    expect(calls.filter(id => id === GITHUB_CI_ACTION_IDS_V1.listRuns)).toHaveLength(1);
    await act(async () => {
      for (let n = 0; n < 100; n++) await fixture.updateSurface({ ...ready, textScale: n % 2 === 0 ? 1.1 : 1 });
    });
    expect(calls.filter(id => id === GITHUB_CI_ACTION_IDS_V1.listRuns)).toHaveLength(1);
  });

  it('keeps two Session purpose bindings isolated on the same Machine and repository', async () => {
    const shared = scope();
    const calls: string[] = [];
    function Probe() {
      const ci = useGithubCiBindingV1(repository);
      const query = useForgeCiQueryV1(ci.reads, 'readRun', { repository, runId: native.run.ref.runId });
      const value = useForgeCiQueryValueV1(query);
      return <Text value={value?.title ?? 'authority unavailable'} />;
    }
    async function mountSession(sessionId: string) {
      let fixture!: PluginUiTestkit;
      await act(async () => {
        fixture = await createPluginUiTestkit({
          identity: { instanceId: sessionId, mountNonce: sessionId },
          authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
          surface: defineUiSurface(() => <Probe />),
          surfaceContext: createSurfaceContextFixture({ target: { kind: 'session', sessionId, repository } }),
          adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: shared }),
          handlers: { watchResource: async () => ({}), executeAction: async () => {
            calls.push(sessionId);
            return { kind: 'value', value: { ...native.run, title: sessionId } };
          } },
        });
      });
      mounted.push(fixture);
      return fixture;
    }
    const first = await mountSession('purpose-a');
    await first.getByText('purpose-a');
    const second = await mountSession('purpose-b');
    expect(calls).toEqual(['purpose-a', 'purpose-b']);
    await second.getByText('purpose-b');
  });

  it('reads through the Action alone, without a separate permission check on the computer', async () => {
    let reads = 0;
    function Probe() {
      const ci = useGithubCiBindingV1(repository);
      const query = useForgeCiQueryV1(ci.reads, 'readRun', { repository, runId: native.run.ref.runId });
      const value = useForgeCiQueryValueV1(query);
      return <Text value={value?.title ?? 'pending'} />;
    }
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'ci-single-admission', mountNonce: 'ci-single-admission' },
        authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
        surface: defineUiSurface(() => <Probe />), surfaceContext: createSurfaceContextFixture(),
        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        handlers: {
          // The computer's registry cannot run the Account's CI Actions, so it refuses to watch one.
          watchResource: async () => { throw new Error('plugin_action_execution_placement_unavailable'); },
          executeAction: async () => { reads++; return { kind: 'value', value: { ...native.run, title: 'loaded run' } }; },
        },
      });
    });
    mounted.push(fixture);
    await fixture.getByText('loaded run');
    expect(reads).toBe(1);
  });

  it.each(['pane', 'page'] as const)('opens the local form from the actual %s job panel when its run is outside the loaded list', async (presentation) => {
    const selection = native.job.ref.selection;
    const attempt = selection.kind === 'attempt' ? selection.attempt.attemptId : '1';
    const run = { ...native.run, workflow: { id: '42', path: '.github/workflows/detail.yml' }, headSha: 'a'.repeat(40) };
    const checkout = { id: 'checkout', serverId: 'home', machineId: 'primary', rootPath: '/repo', label: null, createdAtMs: 1, lastOpenedAtMs: null };
    const calls: string[] = [];
    const navigation: Array<PluginUiPageNavigationV1 | null> = [];
    const opened: unknown[] = [];
    let refuses = false;
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: `local-job-${presentation}`, mountNonce: `local-job-${presentation}` },
        authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
        surface: defineUiSurface(context => <GithubActionsPage context={{ ...context, subPath: `runs/${run.ref.runId}/attempts/${attempt}/jobs/${native.job.ref.jobId}${presentation === 'page' ? '/page' : ''}` }} />),
        surfaceContext: createSurfaceContextFixture({ mountId: `local-job-${presentation}`, target: { kind: 'project', projectKey: 'project', repository, checkout } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope() }),
        handlers: { setPageNavigation: ({ navigation: value }) => { navigation.push(value); },
          watchResource: async () => ({}), executeAction: async ({ action, input }): Promise<JsonValue> => {
          const id = typeof action === 'string' ? action : action.localId;
          calls.push(id);
          if (id === LOCAL_ACT_ACTION_IDS.form) {
            if (refuses) throw new PluginError({ code: 'unavailable', retryable: false, message: 'No place for the form here.' });
            opened.push(LocalActRunFormInputV1Schema.parse(input));
            return { kind: 'opened', mountId: 'local-form' };
          }
          if (id === GITHUB_CI_ACTION_IDS_V1.readRun) return { kind: 'value', value: run };
          if (id === GITHUB_CI_ACTION_IDS_V1.readJob) return { kind: 'value', value: native.job };
          if (id === GITHUB_CI_ACTION_IDS_V1.listJobs) return { kind: 'value', value: { ...page, rows: [native.job] } };
          if (id === GITHUB_CI_ACTION_IDS_V1.listRuns) return { kind: 'value', value: { ...page, rows: [{ ...native.run, ref: { ...native.run.ref, runId: '999' }, workflow: { id: '43', path: '.github/workflows/other.yml' }, headSha: 'b'.repeat(40) }] } };
          return { kind: 'unsupported', reason: 'Not requested by this fixture' };
        } },
      });
    });
    mounted.push(fixture);
    await fixture.getByText(native.job.name);
    if (presentation === 'page') expect(navigation.at(-1)).toMatchObject({
      pageKind: { pluginId: GITHUB_PLUGIN_ID, localId: 'actions/run' }, value: 'jobs',
    });
    else expect(navigation).toEqual([]);
    const reproduce = await fixture.getByRole('button', { name: 'Reproduce locally' });
    expect(opened).toEqual([]);
    const readsBeforeOpen = calls.filter(id => id !== LOCAL_ACT_ACTION_IDS.form);
    await act(async () => { await fixture.press(reproduce); });
    expect(opened).toEqual([{ operation: { kind: 'open', seed: {
      target: { kind: 'project', projectId: 'project' },
      workspace: { serverId: 'home', workspaceId: 'checkout', machineId: 'primary', rootPath: '/repo' },
      workflowPath: '.github/workflows/detail.yml', sourceHeadSha: 'a'.repeat(40),
    } } }]);
    expect(calls.filter(id => id === LOCAL_ACT_ACTION_IDS.form)).toHaveLength(1);
    expect(calls.filter(id => id !== LOCAL_ACT_ACTION_IDS.form)).toEqual(readsBeforeOpen);
    expect(calls).not.toContain(LOCAL_ACT_ACTION_IDS.run);
    expect(calls).not.toContain('projects.compute.exec');
    refuses = true;
    const again = await fixture.getByRole('button', { name: 'Reproduce locally' });
    await act(async () => { await fixture.press(again); });
    await fixture.getByText('No place for the form here.');
  });

  it('hands the selected failed run through the offered configured Fix without acquiring evidence on mount', async () => {
    const selection = native.job.ref.selection;
    const attempt = selection.kind === 'attempt' ? selection.attempt.attemptId : '1';
    const calls: string[] = [];
    const controls = createPluginUiActionControlTestHost(async () => {
      throw new Error('This read-only handoff must not invoke a CI write');
    });
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'run-fix', mountNonce: 'run-fix' },
        authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
        surface: defineUiSurface(context => <GithubActionsPage context={{ ...context, subPath: `runs/${native.run.ref.runId}/attempts/${attempt}/page` }} />),
        surfaceContext: createSurfaceContextFixture({ mountId: 'run-fix', target: { kind: 'project', projectKey: 'project', repository } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope() }),
        handlers: { actionControl: controls.handler, watchResource: async () => ({}), executeAction: async ({ action, input }): Promise<JsonValue> => {
          const id = typeof action === 'string' ? action : action.localId;
          calls.push(id);
          if (id === 'actions/read-v1') return { v: 1, kind: 'choices', defaultActionId: 'repair-ci', actions: [{ label: 'Repair CI', selection: { configuredActionId: 'repair-ci', sessionChoice: { kind: 'configured' }, agentChoice: { kind: 'configured' }, delivery: 'compose' } }] };
          if (id === GITHUB_CI_ACTION_IDS_V1.readFailureContext) {
            const request = ForgeCiActionInputSchemasV1.readFailureContext.parse(input);
            expect(forgeCiSelectionKeyV1(request.selection)).toBe(forgeCiSelectionKeyV1(selection));
            return buildForgeCiFailureSummaryV1({ run: native.run, selection, jobs: [native.job], logs: [], excerpt: request.excerpt, maxSerializedBytes: request.maxSerializedBytes });
          }
          if (id === 'sessions/run-configured-v1') {
            const handoff = TriageSessionHandoffInputV1Schema.parse((input as { handoff: unknown }).handoff);
            expect(handoff).toMatchObject({ task: 'fix', configuredActionId: 'repair-ci', delivery: 'compose', evidence: [{ kind: 'hostedCi', summary: { selection } }] });
            return { v: 1, handoff: { kind: 'composed', destination: { kind: 'newSessionDraft' } } };
          }
          if (id === GITHUB_CI_ACTION_IDS_V1.readRun) return { kind: 'value', value: native.run };
          return { kind: 'value', value: { ...page, rows: id === GITHUB_CI_ACTION_IDS_V1.listRuns ? [native.run] : id === GITHUB_CI_ACTION_IDS_V1.listJobs ? [native.job] : [] } };
        } },
      });
    });
    mounted.push(fixture);
    expect(controls.presentation('Re-run failed jobs')).toBeDefined();
    const fix = await fixture.getByRole('button', { name: 'Fix in a session' });
    expect(calls).not.toContain(GITHUB_CI_ACTION_IDS_V1.readFailureContext);
    expect(calls.filter(id => id === 'actions/read-v1')).toHaveLength(1);
    await act(async () => { await fixture.press(fix); });
    expect(calls.filter(id => id === 'actions/read-v1' || id === GITHUB_CI_ACTION_IDS_V1.readFailureContext || id === 'sessions/run-configured-v1')).toEqual(['actions/read-v1', GITHUB_CI_ACTION_IDS_V1.readFailureContext, 'sessions/run-configured-v1']);
  });

  it('reads the Fix agent once when a run fails on the open page', async () => {
    const attempt = native.run.currentAttempt?.attemptId ?? '1';
    const initial = createSurfaceContextFixture({ mountId: 'live-run-fix',
      target: { kind: 'project', projectKey: 'project', repository } });
    const running = { ...native.run, title: 'Run still in progress',
      state: { phase: 'running', outcome: null, outcomeBucket: 'pending', nativeLabel: 'in_progress' } };
    const calls: string[] = [];
    let failed = false;
    let fixture!: PluginUiTestkit;
    vi.useFakeTimers();
    try {
      await act(async () => {
        fixture = await createPluginUiTestkit({
          identity: { instanceId: 'live-run-fix', mountNonce: 'live-run-fix' },
          authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
          surface: defineUiSurface(context => <GithubActionsPage context={{ ...context, subPath: `runs/${native.run.ref.runId}/attempts/${attempt}/page` }} />),
          surfaceContext: initial,
          adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope() }),
          handlers: { executeAction: async ({ action, input }): Promise<JsonValue> => {
            const id = typeof action === 'string' ? action : action.localId;
            calls.push(id);
            if (id === GITHUB_CI_ACTION_IDS_V1.readRun) return failed ? { kind: 'value', value: native.run }
              : { kind: 'value', value: running, refreshAfterMs: 1_000 };
            if (id === 'actions/read-v1') {
              expect(input).toMatchObject({ button: true });
              return { v: 1, kind: 'choices', defaultActionId: 'repair-ci', actions: [{ label: 'Repair CI',
                agentLabel: 'Claude', selection: { configuredActionId: 'repair-ci', sessionChoice: { kind: 'configured' },
                  agentChoice: { kind: 'configured' }, delivery: 'send' } }] };
            }
            return { kind: 'value', value: page };
          } },
        });
      });
      mounted.push(fixture);
      await fixture.getByText(running.title);
      expect(await fixture.queryByRole('button', { name: 'Fix in a session' })).toBeUndefined();
      expect(calls).not.toContain('actions/read-v1');

      failed = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      await fixture.getByRole('button', { name: 'Fix with Claude' });
      await act(async () => { await fixture.updateSurface({ ...initial, textScale: 1.1 }); });
      expect(calls.filter(id => id === 'actions/read-v1')).toHaveLength(1);
      expect(calls).not.toContain(GITHUB_CI_ACTION_IDS_V1.readFailureContext);
    } finally { vi.useRealTimers(); }
  });

  it('reads back the workflow itself after enable/disable and updates the selected workflow state', async () => {
    let enabled = true;
    let writable = false;
    const calls: string[] = [];
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'workflow-state', mountNonce: 'workflow-state' },
        authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
        surface: defineUiSurface(context => <GithubActionsPage context={{ ...context, subPath: 'workflows/42' }} />),
        surfaceContext: createSurfaceContextFixture({ mountId: 'workflow-state', target: { kind: 'project', projectKey: 'project', repository } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope() }),
        handlers: { watchResource: async () => ({}), executeAction: async ({ action }): Promise<JsonValue> => {
          const id = typeof action === 'string' ? action : action.localId;
          calls.push(id);
          if (id === GITHUB_CI_ACTION_IDS_V1.disableWorkflow || id === GITHUB_CI_ACTION_IDS_V1.enableWorkflow) {
            if (!writable) return { kind: 'rejected', failure: { class: 'permission', code: 'github_forbidden' } };
            enabled = id === GITHUB_CI_ACTION_IDS_V1.enableWorkflow;
            return { kind: 'confirmed', affected: { repository }, receipt: { id: '42' } };
          }
          return { kind: 'value', value: { ...page, rows: id === GITHUB_CI_ACTION_IDS_V1.listWorkflows ? [{ id: '42', name: 'CI', nativeState: enabled ? 'active' : 'disabled_manually' }] : [] } };
        } },
      });
    });
    mounted.push(fixture);
    const toggle = await fixture.getByRole('switch', { name: 'Status' });
    expect(toggle.state?.checked).toBe(true);
    await act(async () => { await fixture.press(toggle); });
    expect((await fixture.getByRole('switch', { name: 'Status' })).state?.checked).toBe(true);
    const denial = 'The sign-in for GitHub has no access to CI here. Add access to it on GitHub, or use another sign-in.';
    await fixture.getByText(denial);
    writable = true;
    await act(async () => { await fixture.press(await fixture.getByRole('switch', { name: 'Status' })); });
    expect((await fixture.getByRole('switch', { name: 'Status' })).state?.checked).toBe(false);
    expect(await fixture.queryByText(denial)).toBeUndefined();
    await act(async () => { await fixture.press(await fixture.getByRole('switch', { name: 'Status' })); });
    expect((await fixture.getByRole('switch', { name: 'Status' })).state?.checked).toBe(true);
    expect(calls.filter(id => id === GITHUB_CI_ACTION_IDS_V1.listWorkflows)).toHaveLength(3);
    expect(calls.filter(id => id === GITHUB_CI_ACTION_IDS_V1.listRuns)).toHaveLength(2);
  });

  it('does not invent deployment review from a generic waiting run or crawl its pending environments', async () => {
    const calls: string[] = [];
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'waiting-run', mountNonce: 'waiting-run' },
        authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
        surface: defineUiSurface(context => <GithubActionsPage context={context} />),
        surfaceContext: createSurfaceContextFixture({ mountId: 'waiting-run', target: { kind: 'project', projectKey: 'project', repository } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope() }),
        handlers: { watchResource: async () => ({}), executeAction: async ({ action }) => {
          const id = typeof action === 'string' ? action : action.localId;
          calls.push(id);
          return { kind: 'value', value: { ...page, rows: id === GITHUB_CI_ACTION_IDS_V1.listRuns ? [{ ...native.run, title: 'Runner unavailable', state: { phase: 'waiting', outcome: null, outcomeBucket: 'pending', nativeLabel: 'waiting' } }] : [] } };
        } },
      });
    });
    mounted.push(fixture);
    await fixture.getByText('Runner unavailable');
    expect(await fixture.queryByRole('button', { name: 'Review' })).toBeUndefined();
    // The presented waiting run asks its own pending environments once (F14); nothing else is crawled.
    expect(calls.filter(id => id === GITHUB_CI_ACTION_IDS_V1.listDeployments)).toHaveLength(1);
    expect(calls.every(id => id === GITHUB_CI_ACTION_IDS_V1.listRuns || id === GITHUB_CI_ACTION_IDS_V1.listWorkflows
      || id === GITHUB_CI_ACTION_IDS_V1.listDeployments)).toBe(true);
  });

  it('keeps fork approval in Active without requesting deployment review', async () => {
    const fork = mapGithubRun({ id: 81, name: 'Build from fork', display_title: 'Build from fork', run_attempt: 1,
      event: 'pull_request', status: 'action_required', repository: { full_name: repository.repository },
      head_repository: { full_name: 'contributor/example' } }, repository);
    const calls: string[] = [];
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'fork-approval', mountNonce: 'fork-approval' },
        authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
        surface: defineUiSurface(context => <GithubActionsPage context={context} />),
        surfaceContext: createSurfaceContextFixture({ mountId: 'fork-approval', target: { kind: 'project', projectKey: 'project', repository } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope() }),
        handlers: { watchResource: async () => ({}), replacePageLocation: async ({ subPath }) => subPath,
          executeAction: async ({ action }): Promise<JsonValue> => {
            const id = typeof action === 'string' ? action : action.localId;
            calls.push(id);
            if (id === GITHUB_CI_ACTION_IDS_V1.readRun) return { kind: 'value', value: fork } as JsonValue;
            return { kind: 'value', value: { ...page, rows: id === GITHUB_CI_ACTION_IDS_V1.listRuns ? [fork] : [] } } as JsonValue;
          } },
      });
    });
    mounted.push(fixture);
    await fixture.getByText('Build from fork');
    await act(async () => { await fixture.press(await fixture.getByRole('radio', { name: 'Active' })); });
    await fixture.getByText('Build from fork');
    await act(async () => {
      const row = document.querySelector<HTMLElement>('[data-testid="forge-ci.run.81"]');
      expect(row).not.toBeNull();
      row!.click();
    });
    expect(calls).toContain(GITHUB_CI_ACTION_IDS_V1.readRun);
    expect(calls).not.toContain(GITHUB_CI_ACTION_IDS_V1.listDeployments);
  });

  it('raises the pending-environment banner only for an environment GitHub says the person may answer', async () => {
    const waiting = { ...native.run, title: 'Deploy docs', number: 1207, headRef: 'main', state: { phase: 'waiting', outcome: null, outcomeBucket: 'pending', nativeLabel: 'waiting' } } as const;
    const approval = (id: string, name: string, eligible: boolean) => ({ id, selection: { kind: 'run', run: waiting.ref }, environment: { id, name }, eligible });
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'eligible-run', mountNonce: 'eligible-run' },
        authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
        surface: defineUiSurface(context => <GithubActionsPage context={context} />),
        surfaceContext: createSurfaceContextFixture({ mountId: 'eligible-run', target: { kind: 'project', projectKey: 'project', repository } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope() }),
        handlers: { watchResource: async () => ({}), executeAction: async ({ action }) => {
          const id = typeof action === 'string' ? action : action.localId;
          const rows = id === GITHUB_CI_ACTION_IDS_V1.listRuns ? [waiting]
            : id === GITHUB_CI_ACTION_IDS_V1.listDeployments ? [approval('42', 'docs-production', true), approval('43', 'restricted', false)] : [];
          return { kind: 'value', value: { ...page, rows } };
        } },
      });
    });
    mounted.push(fixture);
    await fixture.getByText('A deployment is waiting for you');
    await fixture.getByText('Deploy docs #1207 on main wants to deploy to docs-production');
    await fixture.getByRole('button', { name: 'Review' });
  });

  it('says a run waits for the person only where GitHub lets them answer it, in its row and in its detail', async () => {
    const waiting = (runId: string, title: string) => ({ ...native.run, title, ref: { ...native.run.ref, runId },
      state: { phase: 'waiting', outcome: null, outcomeBucket: 'pending', nativeLabel: 'waiting' } }) as const;
    const runs = [waiting('81', 'Mine to answer'), waiting('82', 'Started by me')];
    const open = async (subPath: string) => {
      const asked: string[] = [];
      let fixture!: PluginUiTestkit;
      await act(async () => {
        fixture = await createPluginUiTestkit({
          identity: { instanceId: `waits-${subPath}`, mountNonce: `waits-${subPath}` },
          authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
          surface: defineUiSurface(context => <GithubActionsPage context={{ ...context, subPath }} />),
          surfaceContext: createSurfaceContextFixture({ mountId: `waits-${subPath}`, target: { kind: 'project', projectKey: 'project', repository } }),
          adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope() }),
          handlers: { watchResource: async () => ({}), executeAction: async ({ action, input }) => {
            const id = typeof action === 'string' ? action : action.localId;
            const runId = (input as { runId?: string }).runId;
            if (id === GITHUB_CI_ACTION_IDS_V1.readRun) return { kind: 'value', value: runs.find(run => run.ref.runId === runId)! } as unknown as JsonValue;
            if (id === GITHUB_CI_ACTION_IDS_V1.listDeployments) asked.push(runId!);
            const rows = id === GITHUB_CI_ACTION_IDS_V1.listRuns ? runs
              : id === GITHUB_CI_ACTION_IDS_V1.listDeployments ? [{ id: '42', selection: { kind: 'run', run: { ...native.run.ref, runId } },
                environment: { id: '42', name: 'production' }, eligible: runId === '81', reviewers: ['octo'] }] : [];
            return { kind: 'value', value: { ...page, rows } } as unknown as JsonValue;
          } },
        });
      });
      mounted.push(fixture);
      return asked;
    };
    const words = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent ?? '';
    await open('');
    await vi.waitFor(() => expect(words('forge-ci.run.81')).toContain('Waiting for you'));
    expect(words('forge-ci.run.82')).toContain('Waiting');
    expect(words('forge-ci.run.82')).not.toContain('Waiting for you');
    for (const [runId, mine] of [['81', true], ['82', false]] as const) {
      await act(async () => { for (const fixture of mounted.splice(0)) await fixture.dispose(); });
      const asked = await open(`runs/${runId}/attempts/${native.run.currentAttempt?.attemptId ?? '1'}/page`);
      await vi.waitFor(() => expect(words('forge-ci-run-facts')).toContain(mine ? 'Waiting for you' : 'Waiting'));
      await vi.waitFor(() => expect(asked).toEqual([runId]));
      if (!mine) expect(words('forge-ci-run-facts')).not.toContain('Waiting for you');
    }
  });

  it('names each run by its workflow from the repository workflow list (lab a2 "CI #4821 · branch")', async () => {
    const run = { ...native.run, title: 'fix(ui): key settings modal by route', number: 4821, headRef: 'fix-settings-modal', workflow: { id: '42' } } as const;
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'workflow-names', mountNonce: 'workflow-names' },
        authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
        surface: defineUiSurface(context => <GithubActionsPage context={context} />),
        surfaceContext: createSurfaceContextFixture({ mountId: 'workflow-names', target: { kind: 'project', projectKey: 'project', repository } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope() }),
        handlers: { watchResource: async () => ({}), executeAction: async ({ action }) => {
          const id = typeof action === 'string' ? action : action.localId;
          // The workflow list answers after the runs, as it does live: rows already drawn learn their workflow's name.
          if (id === GITHUB_CI_ACTION_IDS_V1.listWorkflows) await new Promise(resolve => setTimeout(resolve, 50));
          const rows = id === GITHUB_CI_ACTION_IDS_V1.listRuns ? [run]
            : id === GITHUB_CI_ACTION_IDS_V1.listWorkflows ? [{ id: '42', name: 'CI', nativeState: 'active' }] : [];
          return { kind: 'value', value: { ...page, rows } };
        } },
      });
    });
    mounted.push(fixture);
    await fixture.getByText('fix(ui): key settings modal by route');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
    await fixture.getByText('CI #4821 · fix-settings-modal');
  });

  it('says how each workflow last went rather than repeating its last run title (lab a3)', async () => {
    const failed = { ...native.run, title: 'fix(ui): key settings modal by route', number: 4821, headRef: 'main', workflow: { id: '42' },
      state: { phase: 'completed', outcome: 'failure', outcomeBucket: 'failed', nativeLabel: 'failure' } } as const;
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'workflow-byline', mountNonce: 'workflow-byline' },
        authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
        surface: defineUiSurface(context => <GithubActionsPage context={{ ...context, subPath: 'workflows' }} />),
        surfaceContext: createSurfaceContextFixture({ mountId: 'workflow-byline', target: { kind: 'project', projectKey: 'project', repository } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope() }),
        handlers: { watchResource: async () => ({}), executeAction: async ({ action }) => {
          const id = typeof action === 'string' ? action : action.localId;
          const rows = id === GITHUB_CI_ACTION_IDS_V1.listRuns ? [failed]
            : id === GITHUB_CI_ACTION_IDS_V1.listWorkflows ? [{ id: '42', name: 'CI', nativeState: 'active' }] : [];
          return { kind: 'value', value: { ...page, rows } };
        } },
      });
    });
    mounted.push(fixture);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
    const at = failed.completedAtMs ?? failed.createdAtMs;
    await fixture.getByText(at === undefined ? 'Failed' : `Failed · ${formatTriageTimestampV1(createSurfaceContextFixture().locale, at, 'relative', Date.now())}`);
    expect(await fixture.queryByText('fix(ui): key settings modal by route')).toBeUndefined();
  });

  it('drives the visible lens and exact query for one host mount and refuses a retired retained tree', async () => {
    const shared = scope();
    const registrations = new Map<string, PluginClientActionHandler>();
    // Client registration is the host boundary; the artifact's actual activation installs its real handler.
    const unusedRegistration = () => { throw new Error('Unexpected client registration family'); };
    const client: PluginClientApi = {
      // Host registration erases per-Action generics; the real handler parses its own input.
      actions: { register: (id, handler) => { registrations.set(id, handler as unknown as PluginClientActionHandler); } },
      workItems: { register: unusedRegistration }, dragSources: { register: unusedRegistration },
      dropTargets: { register: unusedRegistration }, voiceProviders: { register: unusedRegistration },
    };
    activate(client);
    const handler = registrations.get(GITHUB_CI_MOUNTED_ACTION_ID_V1)!;
    const calls: { id: string; input: unknown }[] = [];
    async function mount(mountId: string, entry: 'actions' | 'session' | 'checks' = 'actions') {
      const renderer = new AbortController();
      let published: PluginUiContextEnrichmentV1 | null = null;
      let settledOverride: string | null = null;
      let heldRun: { started(): void; released: Promise<void> } | null = null;
      const locations: string[] = [];
      let fixture!: PluginUiTestkit;
      await act(async () => {
        fixture = await createPluginUiTestkit({
          identity: { instanceId: mountId, mountNonce: mountId },
          authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
          surface: defineUiSurface(context => entry === 'actions' ? <GithubActionsPage context={{ ...context, signal: renderer.signal }} />
            : entry === 'session' ? <GithubSessionCiPanel context={{ ...context, signal: renderer.signal }} />
              : <GithubChecksRunDrilldown target={{ selection: native.job.ref.selection, checkRunId: 'check', headSha: 'b'.repeat(40) }} checksLabel="Checks" onBack={() => {}} signal={renderer.signal} />),
          surfaceContext: createSurfaceContextFixture({ mountId,
            mount: { kind: 'destination', destination: { pluginId: GITHUB_PLUGIN_ID, localId: entry === 'session' ? 'session-ci' : 'actions' },
              container: entry === 'actions' ? 'appPage' : entry === 'session' ? 'rightSidebarTab' : 'detailsTab' },
            target: entry === 'session'
            ? { kind: 'session', sessionId: 'session', repository, branch: 'main', headOid: 'b'.repeat(40) }
            : { kind: 'project', projectKey: 'project', repository } }),
          adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: shared }),
          handlers: {
            watchResource: async () => ({}),
            publishCurrentUiContext: async ({ enrichment }) => { published = enrichment; },
            replacePageLocation: async ({ subPath }) => { locations.push(subPath); return settledOverride ?? subPath; },
            executeAction: async ({ action, input, signal }): Promise<JsonValue> => {
              const localId = typeof action === 'string' ? action : action.localId;
              if (localId === GITHUB_CI_MOUNTED_ACTION_ID_V1) {
                const result = await handler(ForgeCiMountedIntentInputV1Schema.parse(input), {
                  plugin: fixture.context.plugin,
                  contribution: { id: localId, qualifiedId: `${GITHUB_PLUGIN_ID}/${localId}` },
                  invocationSurface: 'agent', signal,
                  ui: { ...fixture.context.hostApi, context: async options => ({
                    targetedContributions: (await fixture.context.hostApi.context(options)).targetedContributions ?? null,
                  }) },
                  ephemeralSharedScope: shared,
                });
                if (result === undefined) throw new Error('Mounted CI Action returned no result');
                return result;
              }
              calls.push({ id: localId, input });
              if (localId === GITHUB_CI_ACTION_IDS_V1.readRun) {
                const holding = heldRun;
                heldRun = null;
                if (holding) { holding.started(); await holding.released; }
                const runId = typeof input === 'object' && input !== null && 'runId' in input ? String(input.runId) : native.run.ref.runId;
                const run = { ...native.run.ref, runId };
                return { kind: 'value', value: { ...native.run, ref: run, currentAttempt: { run, attemptId: '2', number: 2 }, attemptCount: 2, title: `Observed run ${runId}` } };
              }
              return { kind: 'value', value: page };
            },
          },
        });
      });
      mounted.push(fixture);
      return { fixture, renderer, locations, currentContext: () => published, settleAt: (value: string | null) => { settledOverride = value; },
        holdNextRun() {
          let started!: () => void;
          let release!: () => void;
          const ready = new Promise<void>(resolve => { started = resolve; });
          const released = new Promise<void>(resolve => { release = resolve; });
          heldRun = { started, released };
          return { started: ready, release };
        } };
    }
    const first = await mount('host-ci-one');
    const second = await mount('host-ci-two');
    const control = (fixture: PluginUiTestkit, mountId: string, operation: unknown) => fixture.context.hostApi.executeAction(
      { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_CI_MOUNTED_ACTION_ID_V1 },
      ForgeCiMountedIntentInputV1Schema.parse({ mountId, operation }),
    );
    let result: unknown;
    await act(async () => { result = await control(first.fixture, 'host-ci-one', { kind: 'selectView', view: 'workflows' }); });
    expect(result).toEqual({ status: 'applied' });
    expect((await first.fixture.getByRole('radio', { name: 'Workflows' })).state?.checked).toBe(true);
    expect((await second.fixture.getByRole('radio', { name: 'Runs' })).state?.checked).toBe(true);
    const beforeEqualLens = calls.length;
    await act(async () => { for (let i = 0; i < 30; i++) await control(first.fixture, 'host-ci-one', { kind: 'selectView', view: 'workflows' }); });
    expect(calls).toHaveLength(beforeEqualLens);
    const command = first.currentContext()?.commands?.find(entry => entry.title === 'Runs');
    if (!command || command.command.kind !== 'executeAction') throw new Error('Missing parameterless current-context command');
    const semanticCommand = command.command;
    await act(async () => { await first.fixture.context.hostApi.executeAction(semanticCommand.action, semanticCommand.input); });
    expect((await first.fixture.getByRole('radio', { name: 'Runs' })).state?.checked).toBe(true);
    first.settleAt('runs');
    await act(async () => { expect(await control(first.fixture, 'host-ci-one', { kind: 'selectView', view: 'workflows' })).toEqual({ status: 'unavailable' }); });
    expect((await first.fixture.getByRole('radio', { name: 'Runs' })).state?.checked).toBe(true);
    first.settleAt(null);
    await act(async () => { await control(first.fixture, 'host-ci-one', { kind: 'setFilters', filters: { branch: 'release/current', excludePullRequests: false } }); });
    expect(calls.filter(call => call.id === GITHUB_CI_ACTION_IDS_V1.listRuns).at(-1)?.input).toMatchObject({ filters: { branch: 'release/current', excludePullRequests: false } });
    const beforeEqualFilters = calls.length;
    await act(async () => { for (let i = 0; i < 30; i++) await control(first.fixture, 'host-ci-one', { kind: 'setFilters', filters: { branch: 'release/current', excludePullRequests: false } }); });
    expect(calls).toHaveLength(beforeEqualFilters);
    const beforeRetirement = calls.length;
    await act(async () => { first.renderer.abort(); });
    expect(await control(first.fixture, 'host-ci-one', { kind: 'selectView', view: 'runs' })).toEqual({ status: 'unavailable' });
    expect(calls).toHaveLength(beforeRetirement);
    expect(first.currentContext()).toBeNull();
    expect(calls.every(call => call.id === GITHUB_CI_ACTION_IDS_V1.listRuns || call.id === GITHUB_CI_ACTION_IDS_V1.listWorkflows)).toBe(true);
    const arbitraryRun = { ...native.run.ref, runId: '98765' };
    await act(async () => { expect(await control(second.fixture, 'host-ci-two', { kind: 'selectRun', run: arbitraryRun })).toEqual({ status: 'applied' }); });
    expect(second.locations.at(-1)).toBe('runs/98765/attempts/2');
    await second.fixture.getByText('Observed run 98765');
    const retiring = await mount('host-ci-retiring');
    const held = retiring.holdNextRun();
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = control(retiring.fixture, 'host-ci-retiring', { kind: 'selectRun', run: { ...arbitraryRun, runId: '98766' } });
      await held.started;
    });
    await act(async () => { retiring.renderer.abort(); held.release(); expect(await pending).toEqual({ status: 'unavailable' }); });
    expect(retiring.locations).toEqual([]);
    expect((await retiring.fixture.getByRole('radio', { name: 'Runs' })).state?.checked).toBe(true);
    for (const entry of ['session', 'checks'] as const) {
      const surface = await mount(`host-ci-${entry}`, entry);
      const selection = { kind: 'attempt', attempt: { run: { ...native.run.ref, runId: '98765' }, attemptId: '2' } } as const;
      await act(async () => { expect(await control(surface.fixture, `host-ci-${entry}`, { kind: 'selectAttempt', selection })).toEqual({ status: 'applied' }); });
      await surface.fixture.getByText('Observed run 98765');
      await act(async () => { surface.renderer.abort(); });
      expect(await control(surface.fixture, `host-ci-${entry}`, { kind: 'selectAttempt', selection })).toEqual({ status: 'unavailable' });
    }
  });
});
