// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { createPluginTestkit, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { Button, Text, defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
  TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 } from '@happier-dev/triage-protocol/v1';
import { encodeGithubTriageConfiguration } from '../../../scm-github/src/triage/configuration.js';
import { GITHUB_ISSUE_RESPONSE, GITHUB_REPOSITORY_RESPONSE } from '../../../scm-github/src/triage/__fixtures__/githubResponses.js';
import { createStubGithubTransport, GITHUB_TEST_ACCOUNT } from '../../../scm-github/src/triage/testkit/githubTriage.test-support.js';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE, GITHUB_PLUGIN_ID } from '../../../scm-github/src/observations/githubProviderContracts.js';
import { activate, activateAccount } from '../../../scm-github/src/activate.js';
import { PLUGIN_MANIFEST as GITHUB_MANIFEST } from '../../../scm-github/src/manifest.js';
import { GITHUB_TRIAGE_ACTION_IDS_V1, GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1 } from '../../../scm-github/src/triage/contribution.js';
import type { TriageDataActionContext } from '../actions/dataContext.js';
import { createTriageReobserveEntryActionHandler } from '../actions/reobserveEntry.js';
import { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1, TriageReobserveEntryInputV1Schema } from '../actions/reobserveEntryProtocol.js';
import { createTriageResolveResourceActionHandler } from '../actions/resolveResource.js';
import { TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, TriageResolveResourceActionInputV1Schema } from '../actions/resolveResourceProtocol.js';
import { administerConfiguredSourceInstance } from '../corpus/configuration/administerConfiguredSourceInstance.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { useTriagePostMutationRow } from '../ui/detail/useTriagePostMutationRow.js';
import { createTriageEphemeralSharedScopeFixture } from '../ui/window/ephemeralSharedScope.test-support.js';
import { InternalTaskLinks } from './taskLinks.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const route = 'octo-org/example-app';
const repository = [`/repos/${route}`, `/repositories/${GITHUB_REPOSITORY_RESPONSE.id}`];

it.each([true, false])('names a linked issue from a small read, keeps an unreadable one, and opens the issue in full afterwards (source answers small reads: %s)', async (small) => {
  const source = { pluginId: GITHUB_PLUGIN_ID, localId: 'github-forge' };
  const issue = (number: number) => ({ ...GITHUB_ISSUE_RESPONSE, number, title: `Issue ${number} at the source`, assignees: [],
    repository_url: `https://api.github.com/repos/${route}`, html_url: `https://github.com/${route}/issues/${number}` });
  const transport = createStubGithubTransport({ respond: request => {
    const path = new URL(request.url).pathname;
    if (path.endsWith('/issues/7')) return { status: 200, body: issue(7) };
    if (path.endsWith('/issues/9')) return { status: 404, body: { message: 'Not Found' } };
    if (path.endsWith('/parent')) return { status: 200, body: issue(6) };
    if (path.endsWith('/sub_issues')) return { status: 200, body: [issue(8)] };
    if (path.endsWith('/blocked_by')) return { status: 200, body: [issue(5)] };
    if (path.endsWith('/labels')) return { status: 200, body: [{ name: 'checkout' }] };
    if (path.endsWith('/assignees')) return { status: 200, body: [{ login: 'octocat' }] };
    if (repository.includes(path)) return { status: 200, body: GITHUB_REPOSITORY_RESPONSE };
    return undefined;
  } });
  const github = await createPluginTestkit({ manifest: GITHUB_MANIFEST, module: { activate, activateAccount },
    services: { http: transport.context.services.http, connectedAccounts: transport.context.services.connectedAccounts } });
  const original = createTriageSourceV1Fixture().configuredInstance;
  const instance = { ...original, instance: { ...original.instance, source },
    binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: GITHUB_TEST_ACCOUNT },
    configuration: { v: 1 as const, token: encodeGithubTriageConfiguration({ v: 1, scope: { kind: 'repository', repositoryKey: route } })! } };
  const corpus = createTestkitCorpusCollections();
  const { instance: _instanceRef, ...draft } = instance;
  await administerConfiguredSourceInstance({ collections: corpus.collections, source,
    declaredPurpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, request: { kind: 'create', draft }, nowMs: 1,
    mintSourceInstanceId: () => instance.instance.sourceInstanceId });
  const protocol = { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 };
  const target = { pluginId: 'happier.triage', occurrenceId: 'triage-links', sourceCustody: { kind: 'development' as const, registeredRootId: 'triage-root' } };
  const contributor = { pluginId: source.pluginId, contributionId: source.localId, occurrenceId: 'github-links',
    sourceCustody: { kind: 'development' as const, registeredRootId: 'github-root' } };
  const point = { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol };
  const operations = (['get', 'resolveResource'] as const).map(role => ({ point, contributor, role,
    action: { pluginId: source.pluginId, localId: GITHUB_TRIAGE_ACTION_IDS_V1[role] } }));
  const descriptor = small ? GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1 : { ...GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1,
    kinds: GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1.kinds.map(({ summaryRead: _summaryRead, ...kind }: { summaryRead?: true; id: string }) => kind) };
  const admitted = [{ contributor, descriptor, operations: { get: operations[0], resolveResource: operations[1] } }];
  const links = [
    { url: `https://github.com/${route}/issues/7`, title: `${route}#7` },
    { url: `https://github.com/${route}/issues/9`, title: `${route}#9` },
    { url: 'https://home.example/artifacts/doc-123', title: 'Release checklist' },
  ];
  const entryRef = { source, kindId: 'issue', collisionScope: `github:${GITHUB_REPOSITORY_RESPONSE.id}`, entryId: '7' };
  const selection = { sectionId: null, entryRef, sourceInstanceId: instance.instance.sourceInstanceId };
  const lanes = Object.freeze([]);
  function OpenedIssue() {
    const { row, exactRead } = useTriagePostMutationRow(null, lanes, selection);
    const relations = row?.content?.outcome.snapshot.relations;
    return <Text value={row === null ? 'opening' : `parent ${relations?.parent?.entryId} · child ${relations?.children?.entries?.[0]?.entryId
    } · blocker ${relations?.blockedBy?.[0]?.entryId} · choices ${exactRead?.taskFieldChoices === undefined ? 'missing' : 'known'}`} />;
  }
  const lifetime = new AbortController();
  const surface = defineUiSurface(() => {
    const [issueOpen, setIssueOpen] = React.useState(false);
    return issueOpen ? <OpenedIssue /> : <>
      <InternalTaskLinks links={links} signal={lifetime.signal} />
      <Button title="Open the issue page" onPress={() => setIssueOpen(true)} /></>;
  });
  const requested = () => transport.requests.map(request => new URL(request.url).pathname);
  let shell: Awaited<ReturnType<typeof createPluginUiTestkit>> | undefined;
  try {
    await act(async () => {
      shell = await createPluginUiTestkit({ identity: { instanceId: 'task-links', mountNonce: 'task-links' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' }, surface,
        surfaceContext: createSurfaceContextFixture({ targetedContributions: { target, points: [{ pointId: point.pointId,
          protocols: [{ protocol, contributions: [{ contributor, protocol, descriptor, operations, surfaces: [] }] }] }] } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
        handlers: { executeAction: async request => {
          // Account storage and the admitted-operation dispatcher are host boundaries; both Actions and GitHub's source are real.
          const context = { signal: request.signal, invokedAtMs: 3, surface: 'ui', services: {
            storage: { account: { collection: () => corpus.collections.sourceInstances } },
            targetedContributions: { observeForSelf: () => ({ readCurrent: async () => ({ contributions: admitted }), dispose() {} }) },
            actions: { executeAdmittedTargetedOperation: (operation: unknown, input: Parameters<typeof github.invokeAction>[1], options?: { signal?: AbortSignal }) =>
              github.invokeAction((operation as typeof operations[number]).action.localId, input, { surface: 'ui', signal: options?.signal }) },
          } } as unknown as TriageDataActionContext;
          if (request.action === TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1) {
            return createTriageResolveResourceActionHandler()(TriageResolveResourceActionInputV1Schema.parse(request.input), context);
          }
          if (request.action === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) {
            return createTriageReobserveEntryActionHandler()(TriageReobserveEntryInputV1Schema.parse(request.input), context);
          }
          throw new Error(`Unexpected Action: ${String(request.action)}`);
        } } });
    });
    await vi.waitFor(() => expect(document.body.textContent).toContain('Issue 7 at the source'));
    await vi.waitFor(() => expect(requested().filter(path => path.endsWith('/issues/9'))).toHaveLength(1));
    await act(async () => { await Promise.resolve(); });
    expect(document.body.textContent).toContain(`${route}#7 · Open`);
    await expect(shell!.getByRole('button', { name: `${route}#9` })).resolves.toBeDefined();
    await expect(shell!.getByRole('button', { name: 'Release checklist' })).resolves.toBeDefined();
    const whole = [`/repos/${route}/issues/7/parent`, `/repos/${route}/issues/7/sub_issues`, `/repos/${route}/issues/7/dependencies/blocked_by`, '/user'];
    if (small) {
      // One address and one issue each, beside the repository both of them name; nothing for the document.
      expect(requested().filter(path => !repository.includes(path)).sort()).toEqual([`/repos/${route}/issues/7`, `/repos/${route}/issues/9`]);
      expect(requested().filter(path => path.endsWith('/issues/7') || repository.includes(path)).length).toBeLessThanOrEqual(6);
    } else expect(requested()).toEqual(expect.arrayContaining(whole));

    const before = requested().length;
    await act(async () => { await shell!.press(await shell!.getByRole('button', { name: 'Open the issue page' })); });
    await vi.waitFor(() => expect(document.body.textContent).toContain('parent 6 · child 8 · blocker 5 · choices known'));
    expect(requested().slice(before)).toEqual(expect.arrayContaining([...whole, `/repos/${route}/issues/7`, `/repos/${route}/labels`]));
  } finally { lifetime.abort(); await act(async () => { await shell?.dispose(); }); await github.dispose(); }
});
