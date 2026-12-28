// @vitest-environment jsdom
import React, { act, useState } from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { TriageActivityAgentProvider, TriagePostMutationCompletionProvider } from '@happier-dev/triage-sources/ui';
import { afterEach, describe, expect, it } from 'vitest';

import {
  GITLAB_CONNECTED_ACCOUNT_PURPOSE,
  GITLAB_PLUGIN_ID,
  GITLAB_TRIAGE_DETAIL_ACTION_IDS,
} from '../../triage/contribution.js';
import { renderSurface } from '../renderSurface.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE = Object.freeze({ pluginId: GITLAB_PLUGIN_ID, localId: 'gitlab-forge' });
const INSTANCE = Object.freeze({
  v: 1,
  instance: Object.freeze({ source: SOURCE, sourceInstanceId: '9d2a6b1e-6c1a-4b7d-9f31-1d4a6c8b2e70' }),
  binding: Object.freeze({
    purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE,
    account: Object.freeze({
      service: Object.freeze({ pluginId: GITLAB_PLUGIN_ID, localId: 'gitlab-account' }),
      accountId: 'account-1',
    }),
  }),
  localInstanceKey: 'gitlab-com',
  configuration: Object.freeze({ v: 1, token: 'gitlab-configuration-token-v1' }),
});

const LAUNCH_INPUT = {
  v: 1,
  instance: INSTANCE,
  observation: {
    entryRef: {
      source: SOURCE,
      kindId: 'merge-request',
      collisionScope: 'gitlab.com:group/project',
      entryId: '412',
    },
    observedAtMs: 1_760_000_700_000,
    locator: {
      v: 1,
      webUrl: 'https://gitlab.com/group/project/-/merge_requests/412',
      displayPath: 'group/project !412',
      routingToken: 'group/project',
    },
    snapshot: {
      v: 1,
      title: 'Review the raw evidence',
      scopeLabel: 'group/project',
      state: { presentation: 'active', nativeLabel: 'Opened' },
      facts: [],
    },
    viewer: { involvement: ['reviewRequested'] },
  },
  linkedSessions: [],
} as unknown as JsonValue;

const mounted: PluginUiTestkit[] = [];

afterEach(async () => {
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

const RAW_DIFF = [
  'diff --git a/src/provider.ts b/src/provider.ts',
  '--- a/src/provider.ts',
  '+++ b/src/provider.ts',
  '@@ -1,2 +1,2 @@',
  ' export const provider = 1;',
  '-export const before = 1;',
  '+export const providerAfter = 2;',
  'diff --git a/src/other.ts b/src/other.ts',
  '--- a/src/other.ts',
  '+++ b/src/other.ts',
  '@@ -1 +1 @@',
  '-export const other = 1;',
  '+export const otherAfter = 2;',
  '',
].join('\n');

const FILES_LIST = 'ul[aria-label="Files this GitLab merge request changes"]';

/** A read settles over a few host turns; wait for what it draws rather than for a fixed count of turns. */
async function settle(drawn: () => boolean): Promise<void> {
  for (let turn = 0; turn < 20 && !drawn(); turn += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
}
const settleFiles = () => settle(() => document.querySelector(FILES_LIST) !== null);
const bodyText = () => document.body.textContent ?? '';

async function pressFile(detail: PluginUiTestkit, path: string): Promise<void> {
  const file = (await detail.queryAllByRole('button')).find(button => button.name?.startsWith(path));
  expect(file, path).toBeDefined();
  await act(async () => { await detail.press(file!); });
}

async function mountFiles(
  dispatched: string[],
  holdOldDiff?: (signal: AbortSignal) => Promise<string>,
  refresh?: { current: () => void },
  changesAtVersion?: (version: number) => JsonValue,
): Promise<PluginUiTestkit> {
  let version = 0;
  function RefreshableFiles({ children }: Readonly<{ children: React.ReactNode }>) {
    const [refreshGeneration, setRefreshGeneration] = useState(0);
    if (refresh !== undefined) refresh.current = () => { version += 1; setRefreshGeneration(version); };
    return <TriageActivityAgentProvider value={{ events: [], tail: null, refreshGeneration }}>
      {children}
    </TriageActivityAgentProvider>;
  }
  let detail!: PluginUiTestkit;
  await act(async () => {
    detail = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-193', mountNonce: 'fixture-mount-193' },
      authorPlugin: { id: GITLAB_PLUGIN_ID, version: '0.0.0' },
      surface: (context) => (
        <TriagePostMutationCompletionProvider onComplete={async () => {}}>
          <RefreshableFiles>{renderSurface(context) as React.ReactNode}</RefreshableFiles>
        </TriagePostMutationCompletionProvider>
      ),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      launchInput: LAUNCH_INPUT,
      handlers: {
        executeAction: async ({ action, signal }) => {
          const localId = (action as Readonly<{ localId?: string }>).localId ?? '';
          dispatched.push(localId);
          if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listChanges) {
            if (changesAtVersion !== undefined) return changesAtVersion(version);
            return {
              kind: 'changes',
              rows: [
                { path: 'src/provider.ts', newFile: false, renamedFile: false, deletedFile: false, lines: { additions: version === 0 ? 1 : 2, deletions: 1 } },
                { path: 'src/other.ts', newFile: true, renamedFile: false, deletedFile: false },
              ],
              // A deployment that does not state its diff limits is GitLab's normal answer, not a warning.
              diffLimitStatus: 'unknown',
              omittedRowCount: 0,
              projectionTruncated: false,
            } as unknown as JsonValue;
          }
          if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.readRawDiff) {
            const text = version > 0 ? RAW_DIFF.replace('providerAfter', 'providerAfterPush').replace('otherAfter', 'otherAfterPush')
              : holdOldDiff === undefined ? RAW_DIFF : await holdOldDiff(signal!);
            return { kind: 'rawDiff', text, truncated: false } as unknown as JsonValue;
          }
          return { kind: 'unavailable', failure: { class: 'transient', code: 'unset' } } as unknown as JsonValue;
        },
      },
    });
  });
  mounted.push(detail);
  return detail;
}

describe('the mounted GitLab Files panel', () => {
  it('draws the shared Files rows, with line counts and no warning for a deployment that states no diff limits', async () => {
    const dispatched: string[] = [];
    const detail = await mountFiles(dispatched);
    await detail.press(await detail.getByRole('tab', { name: 'Changes' }));
    await settleFiles();
    const list = document.querySelector(FILES_LIST);
    expect(list).not.toBeNull();
    const content = list!.textContent ?? '';
    expect(content).toContain('src/provider.ts');
    expect(content).toContain('+1');
    expect(content).toContain('Added');
    // The tab counts the files; its normal state carries no caveat banner and no evidence button.
    expect(document.body.textContent).not.toContain('Changed files');
    expect(document.body.textContent).not.toContain('Diff-limit status unknown');
    expect(document.body.textContent).not.toContain('Load raw diff evidence');
    // Each file keeps the shared row menu.
    expect(list!.querySelectorAll('[aria-label="More actions"]')).toHaveLength(2);
  });

  it('shows a throttled refresh over the retained empty Files result and clears it after recovery', async () => {
    const refresh = { current: () => {} };
    const detail = await mountFiles([], undefined, refresh, version => version === 1 ? {
      kind: 'unavailable', failure: { class: 'rateLimit', code: 'too-many-requests' },
    } : {
      kind: 'changes', rows: [], diffLimitStatus: 'unknown', omittedRowCount: 0, projectionTruncated: false,
    });
    await detail.press(await detail.getByRole('tab', { name: 'Changes' }));
    await settle(() => bodyText().includes('No changed files'));
    expect(bodyText()).toContain('No changed files');

    await act(async () => refresh.current());
    await settle(() => bodyText().includes('Showing what was read so far'));
    expect(bodyText()).toContain('Showing what was read so far');
    expect(bodyText()).toContain('No changed files');

    await act(async () => refresh.current());
    await settle(() => !bodyText().includes('Showing what was read so far'));
    expect(bodyText()).not.toContain('Showing what was read so far');
    expect(bodyText()).toContain('No changed files');
  });

  it.each([false, true])('refreshes open patches and file counts together (old request pending: %s)', async pending => {
    const dispatched: string[] = [];
    let oldSignal: AbortSignal | undefined;
    let release!: (text: string) => void;
    const old = new Promise<string>(resolve => { release = resolve; });
    const refresh = { current: () => {} };
    const detail = await mountFiles(dispatched, pending ? signal => { oldSignal = signal; return old; } : undefined, refresh);
    await detail.press(await detail.getByRole('tab', { name: 'Changes' }));
    await settleFiles();
    await pressFile(detail, 'src/provider.ts');
    try {
      if (pending) {
        await settle(() => oldSignal !== undefined);
        expect(oldSignal?.aborted).toBe(false);
      } else {
        await settle(() => bodyText().includes('providerAfter'));
        expect(bodyText()).toContain('providerAfter');
      }
      await act(async () => { refresh.current(); });
      await settle(() => bodyText().includes('providerAfterPush'));
      expect.soft(document.querySelector(FILES_LIST)?.textContent).toContain('+2');
      if (pending) expect.soft(oldSignal?.aborted).toBe(true);
      await act(async () => { release(RAW_DIFF); });
      expect.soft(bodyText()).toContain('providerAfterPush');
      await pressFile(detail, 'src/other.ts');
      await settle(() => bodyText().includes('otherAfterPush'));
      expect(bodyText()).toContain('otherAfterPush');
      expect(dispatched.filter(id => id === GITLAB_TRIAGE_DETAIL_ACTION_IDS.readRawDiff)).toHaveLength(2);
    } finally {
      release(RAW_DIFF);
    }
  });

  it('preserves the trailing spaces of whitespace-only changes in both files', async () => {
    const patch = RAW_DIFF.replace('-export const before = 1;\n+export const providerAfter = 2;',
      '-export const before = 1;\n+export const before = 1;  ')
      .replace('+export const otherAfter = 2;', '+export const other = 1;   ');
    const detail = await mountFiles([], async () => patch);
    await detail.press(await detail.getByRole('tab', { name: 'Changes' }));
    await settleFiles();

    await pressFile(detail, 'src/provider.ts');
    await settle(() => bodyText().includes('export const provider = 1;'));
    expect.soft(bodyText()).toContain('export const before = 1;  ');

    await pressFile(detail, 'src/other.ts');
    await settle(() => bodyText().includes('export const other = 1;'));
    expect(bodyText()).toContain('export const other = 1;   ');
  });

  it('opens one file in place from one diff read, and reads nothing until a file opens', async () => {
    const dispatched: string[] = [];
    const detail = await mountFiles(dispatched);
    await detail.press(await detail.getByRole('tab', { name: 'Changes' }));
    await settleFiles();
    expect(dispatched).not.toContain(GITLAB_TRIAGE_DETAIL_ACTION_IDS.readRawDiff);

    await pressFile(detail, 'src/provider.ts');
    await settle(() => bodyText().includes('providerAfter'));
    expect(bodyText()).toContain('providerAfter');
    expect(bodyText()).not.toContain('otherAfter');

    await pressFile(detail, 'src/other.ts');
    await settle(() => bodyText().includes('otherAfter'));
    expect(bodyText()).toContain('otherAfter');
    expect(dispatched.filter((id) => id === GITLAB_TRIAGE_DETAIL_ACTION_IDS.readRawDiff)).toHaveLength(1);
  });
});
