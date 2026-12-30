// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { describe, expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { defineUiSurface, Text } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { createPluginTestkit, createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { GITHUB_CI_ACTION_IDS_V1 } from '../../actions/actionIds.js';
import { activate, activateAccount } from '../../activate.js';
import { PLUGIN_MANIFEST } from '../../manifest.js';
import { createStubGithubTransport } from '../../triage/testkit/githubTriage.test-support.js';
import { readGithubOverviewCiContextV1 } from './overviewContext.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const repository = { kind: 'github', deployment: 'https://github.com', repository: 'octo-org/example-app' } as const;
const headSha = 'b'.repeat(40);

describe('Overview through the ordinary mounted Action transport', () => {
  it.each([false, true])('reads and retires exact Overview CI context (repository renamed: %s)', async renamed => {
    // Only HTTP/materialization and the UI transport are external boundaries.
    let authenticated = true;
    let credentialRefused = false;
    const currentRepository = renamed ? { ...repository, repository: 'octo-org/renamed-app' } : repository;
    const savedPath = `/repos/${repository.repository}`;
    const currentPath = `/repos/${currentRepository.repository}`;
    const transport = createStubGithubTransport({ nativeMaterialization: { kind: 'httpHeaders', headers: { Authorization: 'Bearer synthetic' } },
      respond: request => {
        if (credentialRefused) throw new PluginError({ code: 'plugin_connected_account_native_unavailable' });
        if (!authenticated) return { status: 401, body: { message: 'Bad credentials' } };
        const path = new URL(request.url).pathname;
        if (renamed && path === savedPath) return { status: 301, headers: { location: 'https://api.github.com/repositories/412' } };
        if (path === savedPath || (renamed && path === '/repositories/412')) return { status: 200,
          body: { id: 412, full_name: currentRepository.repository, default_branch: 'release/current' } };
        if (path === `${currentPath}/commits/release%2Fcurrent`) return { status: 200, body: { sha: headSha } };
        if (path === `${currentPath}/actions/runs`) return { status: 200, body: { total_count: 1, workflow_runs: [{
          id: 81, run_attempt: 1, workflow_id: 12, head_sha: headSha, head_branch: 'release/current',
          status: 'completed', conclusion: 'success', repository: { full_name: currentRepository.repository },
        }] } };
        throw new Error(`Unexpected GitHub request ${request.url}`);
      } });
    const native = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate, activateAccount } });
    let fixture: PluginUiTestkit | undefined;
    try {
      await act(async () => {
        fixture = await createPluginUiTestkit({ identity: { instanceId: 'overview-context', mountNonce: 'overview-context' },
          authorPlugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
          surface: defineUiSurface(() => <Text value="Overview" />), surfaceContext: createSurfaceContextFixture(),
          adapter: createPluginUiRnwSemanticSurfaceAdapter(), launchInput: null,
          handlers: { executeAction: async request => {
            if (typeof request.action !== 'object') throw new Error('Expected qualified Action');
            const handler = native.registration('actions', request.action.localId);
            if (typeof handler !== 'function') throw new Error('Missing registered native Action');
            const result = await handler(request.input ?? null, { ...transport.context, signal: request.signal });
            if (result === undefined) throw new Error('Expected a native Action result');
            return result;
          } } });
      });
      const result = await readGithubOverviewCiContextV1(fixture!.context.hostApi, repository);
      expect(result).toEqual({ context: { kind: 'ready', scope: 'overview', input: {
        repository: currentRepository, filters: { branch: 'release/current', headSha },
      } }, failure: null });
      const targetReads = renamed ? [savedPath, '/repositories/412'] : [savedPath];
      expect(transport.requests.map(request => new URL(request.url).pathname)).toEqual([
        ...targetReads, `${currentPath}/commits/release%2Fcurrent`,
      ]);
      if (result.context.kind !== 'ready') throw new Error('Expected Overview CI context');
      const page = await fixture!.context.hostApi.executeAction(
        { pluginId: PLUGIN_MANIFEST.id, localId: GITHUB_CI_ACTION_IDS_V1.listRuns }, result.context.input,
      );
      expect(page).toMatchObject({ kind: 'value', value: { rows: [{ ref: { repository: currentRepository, runId: '81' } }] } });
      const runRequest = new URL(transport.requests.at(-1)!.url);
      expect(runRequest.pathname).toBe(`${currentPath}/actions/runs`);
      expect(Object.fromEntries(runRequest.searchParams)).toMatchObject({ branch: 'release/current', head_sha: headSha });
      const readyRequestCount = transport.requests.length;
      authenticated = false;
      expect(await readGithubOverviewCiContextV1(fixture!.context.hostApi, repository, undefined, result.context)).toEqual({
        context: { kind: 'unknown' }, failure: { class: 'authentication', code: 'github_unauthorized' },
      });
      expect(transport.requests).toHaveLength(readyRequestCount + 1);
      credentialRefused = true;
      expect(await readGithubOverviewCiContextV1(fixture!.context.hostApi, repository, undefined, result.context)).toEqual({
        context: { kind: 'unknown' }, failure: { class: 'authentication', code: 'plugin_connected_account_native_unavailable' },
      });
      expect(transport.requests).toHaveLength(readyRequestCount + 2);
      const cancelled = new AbortController(); cancelled.abort();
      expect(await readGithubOverviewCiContextV1(fixture!.context.hostApi, repository, { signal: cancelled.signal }, result.context)).toEqual({ context: { kind: 'unknown' }, failure: null });
      expect(transport.requests).toHaveLength(readyRequestCount + 2);
      await fixture!.retire();
      expect(await readGithubOverviewCiContextV1(fixture!.context.hostApi, repository, undefined, result.context)).toEqual({ context: { kind: 'unknown' }, failure: null });
      expect(transport.requests).toHaveLength(readyRequestCount + 2);
    } finally { await act(async () => { await fixture?.dispose(); }); await native.dispose(); }
  });
});
