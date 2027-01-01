import * as React from 'react';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { WidgetDefinitionV1Schema } from '@happier-dev/protocol/widgets';
import { buildWidgetDefinitionArtifactHeaderV1 } from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';
import { standardCleanup } from '@/dev/testkit';
import { encodeBase64 } from '@/encryption/base64';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import {
  createSessionFilesViewFixture,
  installSessionFilesViewBoundaries,
  prepareSessionFilesViewTestkit,
} from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';

const navigation = vi.hoisted(() => ({ params: {} as Record<string, string>, pathname: '/' }));
// Hoisted: the testkit's own imports load the credential store, which must see the web platform to read browser storage.
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

installSessionFilesViewBoundaries({ platformOS: 'web' });
// The router is the navigation boundary: it hands the route its link's query.
vi.doMock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return { ...createExpoRouterMock({ pathname: () => navigation.pathname, router: { canGoBack: () => false } }).module, useLocalSearchParams: () => navigation.params };
});
await prepareSessionFilesViewTestkit();
// The pages load here, once, so no case spends its own time on a cold module graph.
await Promise.all([
  import('@/app/(app)/artifacts/[id]'),
  import('@/components/widgets/surface/WidgetSurface'),
  import('@/app/(app)/settings/prompts/docs/[id]'),
  import('@/components/workflows/screens/WorkflowEditorRoute'),
  import('@/components/workflows/screens/WorkflowEditorHostScreen'),
  import('@/app/(app)/inbox/approvals/[id]'),
  import('@/app/(app)/bot-template'),
  import('@/app/(app)/settings/skills/[skillId]'),
]);

const ID = '10000000-0000-4000-8000-000000000001';
const WAIT = { timeout: 10_000 };
const EMPTY_CONTEXT = Object.freeze({});
/** Alice has a different Account on each Home; both Homes hold their own Artifact under the same id. */
const ACCOUNT: Readonly<Record<string, string>> = { 'other-home': 'alice-on-other', 'current-home': 'alice-on-current' };

type Read = Readonly<{ path: string; accountId: string | null }>;
type Gate = { until?: Promise<void> };
type Home = Readonly<{ fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>; reads: Read[]; url: string; gate: Gate;
  store: (content: Content, version: number) => DecryptedArtifact }>;
type Content = Readonly<{ header: Record<string, unknown>; body: DecryptedArtifact['body']; bytes?: Uint8Array }>;
type ContentOf = (home: string, serverId: string) => Content;

let homes: Home[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  standardCleanup();
  for (const home of homes.reverse()) await home.fixture.dispose();
  homes = [];
  navigation.params = {};
  navigation.pathname = '/';
  vi.unstubAllGlobals();
});

const document: ContentOf = home => ({ header: { kind: 'markdown', title: `Notes on ${home}` }, body: `Written on ${home}` });
const prompt: ContentOf = home => ({ header: { v: 1, kind: 'prompt_doc.v2', title: `Prompt on ${home}` },
  body: JSON.stringify({ v: 1, markdown: `Written on ${home}`, createdAtMs: 1, updatedAtMs: 1 }) });
const skill: ContentOf = home => ({ header: { v: 1, kind: 'prompt_bundle.v2', title: `Skill on ${home}`, bundleSchemaId: 'skills' },
  body: JSON.stringify({ v: 1, createdAtMs: 1, updatedAtMs: 1, entries: [
    { path: 'SKILL.md', contentBase64: encodeBase64(new TextEncoder().encode(`Written on ${home}`)), contentKind: 'utf8' }] }) });
const workflow: ContentOf = home => ({ header: { kind: 'workflow-definition.v1', title: `Workflow on ${home}` },
  body: JSON.stringify(createWorkflowDefinitionFixture()) });
const APPROVAL_BODY_TITLE = 'Private session title in the approval body';
const approval: ContentOf = (home, serverId) => {
  const request = ApprovalRequestV2Schema.parse({
    v: 2,
    status: 'open',
    createdAtMs: 1,
    updatedAtMs: 1,
    createdBy: { surface: 'system', sessionId: 's1' },
    requestedSurface: 'ui',
    actionId: 'session.title.set',
    actionArgs: { sessionId: 's1', title: APPROVAL_BODY_TITLE },
    summary: `Approval on ${home}`,
    executionOriginV1: {
      v: 1,
      authority: 'present_user',
      surface: 'ui',
      caller: { kind: 'host' },
      serverId,
      sessionId: 's1',
      machineId: 'm1',
      target: { kind: 'session', sessionId: 's1' },
      actionId: 'session.title.set',
      requestId: ID,
    },
  });
  return { header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
};
// A released template: a draft has no page of its own.
const botTemplate: ContentOf = home => ({ header: { v: 1, kind: 'bot_template.v1', title: `Bot on ${home}`, description: '',
  state: 'released', version: '1.0.0', changelog: '' }, body: '{}' });
const archive: ContentOf = home => {
  const bytes = new TextEncoder().encode(`Bytes on ${home}`);
  return { header: { kind: 'artifact.legacy', title: 'bundle.zip' }, bytes, body: { blobId: 'e704b26f-9c31-4728-9590-858378e34ed9',
    mime: 'application/zip', sizeBytes: bytes.length, sha256: hashArtifactBinaryContent(bytes) } };
};
/** A file whose name says its Home. */
const namedFile: ContentOf = (home, serverId) => {
  const { header, ...content } = archive(home, serverId);
  return { ...content, header: { ...header, title: `Written on ${home}.zip` } };
};
function widget(body: (home: string) => unknown): ContentOf {
  return home => {
    const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: ID, name: `Widget on ${home}`,
      sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, inputs: { fields: [] },
      inputSchema: { type: 'object', additionalProperties: false }, provenance: { source: { kind: 'authored' } }, body: body(home) });
    return { header: buildWidgetDefinitionArtifactHeaderV1(definition), body: JSON.stringify(definition) };
  };
}

function accountOf(init: RequestInit | undefined): string | null {
  const payload = new Headers(init?.headers).get('Authorization')?.split('.')[1];
  return payload ? (JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { sub?: string }).sub ?? null : null;
}

async function createHome(name: string, contentOf: ContentOf, owner = ACCOUNT[name]!): Promise<Home> {
  const reads: Read[] = [];
  const gate: Gate = {};
  let content: Content | undefined;
  const url = `https://${name}.test`;
  const fixture = await createSessionFilesViewFixture({ serverUrl: url, accountId: ACCOUNT[name], request: async (requestUrl, init) => {
    const { pathname } = new URL(String(requestUrl));
    if (pathname.startsWith('/v1/artifacts') && `${pathname} ${typeof init?.body === 'string' ? init.body : ''}`.includes(ID)) {
      reads.push({ path: pathname, accountId: accountOf(init) });
      if (!pathname.includes('/blobs/')) await gate.until;
    }
    if (content?.bytes && pathname.startsWith(`/v1/artifacts/${ID}/blobs/`)) {
      return Response.json({ blobId: pathname.split('/').at(-1), content: { t: 'plain', v: encodeBase64(content.bytes) } });
    }
    return Response.json({}, { status: 404 });
  } });
  const store = (next: Content, version: number): DecryptedArtifact => {
    const title = String(next.header.title);
    const artifact = { id: ID, sourceServerId: fixture.scope.serverId, title, isDecrypted: true,
      header: { ...next.header, title }, rawHeader: next.header, body: next.body, ownerAccountId: owner, access: 'owner', storageMode: 'plain',
      headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version } satisfies DecryptedArtifact;
    fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, owner));
    return artifact;
  };
  content = contentOf(name, fixture.scope.serverId);
  const artifact = store(content, 1);
  fixture.storage.getState().addArtifact(artifact);
  const home = { fixture, reads, url, store, gate };
  homes.push(home);
  return home;
}

/** The person is currently on `current-home`. */
async function createHomes(contentOf: ContentOf, otherOwner?: string) {
  const other = await createHome('other-home', contentOf, otherOwner);
  const current = await createHome('current-home', contentOf);
  expect(other.fixture.scope.serverId).not.toBe(current.fixture.scope.serverId);
  await current.fixture.settleAccountChanges();
  other.reads.length = 0;
  current.reads.length = 0;
  return { other, current, serverId: other.fixture.scope.serverId };
}

async function openLink(current: Home, serverId?: string) {
  const { artifactViewRoute } = await import('./artifactViewRoute');
  const url = new URL(artifactViewRoute(ID, { serverId }), 'https://app.test');
  navigation.params = { id: ID, ...Object.fromEntries(url.searchParams) };
  const { ArtifactDetailScreen } = await import('@/app/(app)/artifacts/[id]');
  return await current.fixture.render(<ArtifactDetailScreen />);
}
type Page = Awaited<ReturnType<typeof openLink>>;

const bodyReads = (home: Home) => home.reads.filter(read => read.path === `/v1/artifacts/${ID}`);

/** What the page says once it stops loading. */
async function settledText(page: Page): Promise<string> {
  const { t } = await import('@/text');
  await vi.waitFor(() => {
    expect(page.getTextContent()).not.toBe('');
    expect(page.getTextContent()).not.toContain(t('common.loading'));
  }, WAIT);
  return page.getTextContent();
}

describe('A link naming a Home', () => {
  it.each([
    ['without a Home', () => undefined],
    ['naming the current Home', (current: Home) => current.fixture.scope.serverId],
  ] as const)('opens the stored document at once, without reading it again, for a link %s', async (_name, serverIdOf) => {
    const { current } = await createHomes(document);
    const page = await openLink(current, serverIdOf(current));
    await vi.waitFor(() => expect(page.getTextContent()).toContain('Written on current-home'), WAIT);
    expect(bodyReads(current)).toEqual([]);
    await page.unmount();
  });

  it('opens and reopens the document of the Home it names, as that Home’s Account, and leaves the current Home’s alone', async () => {
    const { other, current, serverId } = await createHomes(document);
    const first = await openLink(current, serverId);
    await vi.waitFor(() => expect(first.getTextContent()).toContain('Written on other-home'), WAIT);
    await first.unmount();

    other.store({ header: { kind: 'markdown', title: 'Notes on other-home' }, body: 'Rewritten on other-home' }, 2);
    const second = await openLink(current, serverId);
    await vi.waitFor(() => expect(second.getTextContent()).toContain('Rewritten on other-home'), WAIT);
    expect(second.getTextContent()).not.toContain('current-home');
    expect(new Set(bodyReads(other).map(read => read.accountId))).toEqual(new Set(['alice-on-other']));
    expect(bodyReads(current)).toEqual([]);
    expect(current.fixture.storage.getState().artifacts[ID]?.title).toBe('Notes on current-home');
    await second.unmount();
  });

  it.each([['document', document], ['file', namedFile]] as const)('never shows one Home’s %s under another Home’s link while the same page stays open', async (_name, contentOf) => {
    const { current, serverId } = await createHomes(contentOf);
    const stored = current.fixture.storage.getState().artifacts[ID]?.title;
    const { ArtifactDetailScreen } = await import('@/app/(app)/artifacts/[id]');
    const currentId = current.fixture.scope.serverId;
    const committed: { serverId: string; text: string }[] = [];
    let page: Page | null = null;
    // Every commit is read, so a single frame of the previous Home's document counts.
    const route = () => <React.Profiler id="route" onRender={() => {
      if (page) committed.push({ serverId: navigation.params.serverId!, text: page.getTextContent() });
    }}><ArtifactDetailScreen /></React.Profiler>;
    navigation.params = { id: ID, serverId };
    page = await current.fixture.render(route());
    for (const [next, name] of [[serverId, 'other-home'], [currentId, 'current-home'], [serverId, 'other-home']] as const) {
      navigation.params = { id: ID, serverId: next };
      await page.update(current.fixture.wrap(route()));
      await vi.waitFor(() => expect(page?.getTextContent()).toContain(`Written on ${name}`), WAIT);
    }
    expect(new Set(committed.map(frame => frame.serverId))).toEqual(new Set([serverId, currentId]));
    expect(committed.filter(frame => frame.text.includes(frame.serverId === serverId ? 'on current-home' : 'on other-home'))).toEqual([]);
    expect(current.fixture.storage.getState().artifacts[ID]?.title).toBe(stored);
    await page.unmount();
  });

  it('says a Home this device does not know, and never shows the current Home’s document', async () => {
    const { current } = await createHomes(document);
    const page = await openLink(current, 'srv_not_added_here');
    const { t } = await import('@/text');
    expect(await settledText(page)).toContain(t('teams.join.unknownHomeTitle'));
    expect(page.getTextContent()).not.toContain('on current-home');
    await page.unmount();
  });

  it('says the person is signed out of the Home, and opens the document once they sign in there', async () => {
    const { other, current, serverId } = await createHomes(document);
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    await TokenStorage.removeCredentialsForServerUrl(other.url, { serverId });
    const page = await openLink(current, serverId);
    const { t } = await import('@/text');
    expect(await settledText(page)).toContain(t('homeGovernance.signedOutTitle'));
    expect(page.getTextContent()).not.toContain('on current-home');
    // The way back in starts at this very Home, whose address the device already has.
    const { Modal } = await import('@/modal');
    const show = vi.spyOn(Modal, 'show').mockReturnValue('add-home');
    await page.pressByTestIdAsync('addressed-artifact-signed-out-action');
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({ initialAddress: other.url }) }));
    show.mockRestore();

    await act(async () => { await TokenStorage.setCredentialsForServerUrl(other.url, { serverId }, other.fixture.credentials); });
    await vi.waitFor(() => expect(page.getTextContent()).toContain('Written on other-home'), WAIT);
    await page.unmount();
  });

  it('takes a file off the screen when the person signs out of its Home while its next version is being read', async () => {
    const { other, current, serverId } = await createHomes(namedFile);
    const page = await openLink(current, serverId);
    await vi.waitFor(() => expect(page.findByTestId('artifact:download')).not.toBeNull(), WAIT);
    const answer = createDeferred<void>();
    other.gate.until = answer.promise;
    const before = bodyReads(other).length;
    other.store(namedFile('other-home', serverId), 2);
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    await act(async () => { publishHomeAccountChange(serverId, [ID], { changeKinds: ['artifact'] }); });
    await vi.waitFor(() => expect(bodyReads(other).length).toBeGreaterThan(before), WAIT);
    expect(page.findByTestId('artifact:download'), 'the page stands while the next version is read').not.toBeNull();
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    await act(async () => { await TokenStorage.removeCredentialsForServerUrl(other.url, { serverId }); });
    const { t } = await import('@/text');
    await vi.waitFor(() => expect(page.getTextContent()).toContain(t('homeGovernance.signedOutTitle')), WAIT);
    expect(page.getTextContent()).not.toContain('Written on other-home');
    await act(async () => { answer.resolve(); });
    expect(page.getTextContent()).not.toContain('Written on other-home');
    await page.unmount();
  });

  it('names the phone header and the tab by its kind once a signed-out Home settles its link, never blank (G3b)', async () => {
    const { other, current, serverId } = await createHomes(document);
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    await TokenStorage.removeCredentialsForServerUrl(other.url, { serverId });
    const { NavigationTitleChromeProvider } = await import('@/components/ui/layout/navigationTitleChrome');
    const { artifactViewRoute } = await import('./artifactViewRoute');
    const { ArtifactDetailScreen } = await import('@/app/(app)/artifacts/[id]');
    const { t } = await import('@/text');
    const chromeTitles: (string | null | undefined)[] = [];
    const pageTitles: (string | null | undefined)[] = [];
    const publisher = {
      setTitle: (value: string | null | undefined) => { chromeTitles.push(value); },
      setPageTitle: (value: string | null | undefined) => { pageTitles.push(value); },
    };
    const url = new URL(artifactViewRoute(ID, { serverId }), 'https://app.test');
    navigation.params = { id: ID, ...Object.fromEntries(url.searchParams) };
    const page = await current.fixture.render(<NavigationTitleChromeProvider showsTitle publisher={publisher}>
      <ArtifactDetailScreen />
    </NavigationTitleChromeProvider>);
    expect(await settledText(page)).toContain(t('homeGovernance.signedOutTitle'));
    await vi.waitFor(() => expect(chromeTitles.at(-1)).toBe(t('artifacts.kind')), WAIT);
    // The desktop tab has no row to name it either; the settled refusal names it by its kind.
    expect(pageTitles.at(-1)).toBe(t('artifacts.kind'));
    await page.unmount();
  });

  it('says this device could not read its saved sign-in, and opens the document on Retry', async () => {
    const { current, serverId } = await createHomes(document);
    // Browser storage is the credential custody boundary on web; a throwing read is a locked store.
    const read = globalThis.localStorage.getItem.bind(globalThis.localStorage);
    const storageRead = vi.spyOn(globalThis.localStorage, 'getItem').mockImplementation(key => {
      if (key.includes('auth_credentials')) throw new Error('The operation is insecure.');
      return read(key);
    });
    const page = await openLink(current, serverId);
    const { t } = await import('@/text');
    expect(await settledText(page)).toContain(t('homeGovernance.credentialUnreadableTitle'));
    expect(page.getTextContent()).not.toContain('on current-home');

    storageRead.mockImplementation(read);
    await page.pressByTestIdAsync('addressed-artifact-home-unavailable-action');
    await vi.waitFor(() => expect(page.getTextContent()).toContain('Written on other-home'), WAIT);
    await page.unmount();
  });
});

/** The page a link settles on: its kind's own page, or whatever the Artifact page says instead. */
async function settledRedirect(page: Page): Promise<URL> {
  await vi.waitFor(() => expect(page.findAllByType('Redirect' as never).length
    + ['artifact:page', 'artifact:bodyFailed', 'artifact:notFound'].filter(id => page.findByTestId(id)).length).toBeGreaterThan(0), WAIT);
  expect(page.findAllByType('Redirect' as never).map(node => String(node.props.href))).toHaveLength(1);
  return new URL(String(page.findAllByType('Redirect' as never)[0]!.props.href), 'https://app.test');
}

describe('A link to a kind with its own page', () => {
  it.each([
    ['a prompt', prompt, async (serverId: string) => {
      const { promptCollectionItemHref } = await import('@/components/settings/prompts/collection/promptCollectionRoutes');
      return { href: promptCollectionItemHref('doc', ID, { serverId }), page: { id: ID, serverId },
        Page: (await import('@/app/(app)/settings/prompts/docs/[id]')).EditPromptDocPage };
    }],
    ['a workflow', workflow, async (serverId: string) => {
      const { createWorkflowDefinitionRoute } = await import('@/sync/domains/workflows/workflowRunRoute');
      return { href: createWorkflowDefinitionRoute(ID, serverId), page: { id: ID, serverId },
        Page: (await import('@/components/workflows/screens/WorkflowEditorRoute')).WorkflowEditorRoute };
    }],
    ['an approval', approval, async (serverId: string) => {
      const { createInboxItemRoute } = await import('@/components/inbox/inboxItemFocus');
      const route = createInboxItemRoute({ kind: 'approval', id: ID, serverId });
      return { href: `${route.pathname}?${new URLSearchParams(route.params)}`, page: { id: ID, serverId },
        Page: (await import('@/app/(app)/inbox/approvals/[id]')).ApprovalDetailPage };
    }],
    ['a bot template', botTemplate, async (serverId: string) => {
      const { buildBotTemplateRecipientRoute } = await import('@/components/sessions/bots/templates/botTemplateRecipientDestination');
      const route = buildBotTemplateRecipientRoute({ kind: 'artifact', serverId, artifactId: ID }, serverId);
      return { href: `${route.pathname}?${new URLSearchParams(route.params)}`, page: route.params,
        Page: (await import('@/app/(app)/bot-template')).WorkspaceRouteBody };
    }],
  ] as const)('opens %s on the Home it names, and again on a second open', async (_name, contentOf, ownPage) => {
    const { other, current, serverId } = await createHomes(contentOf);
    const expected = await ownPage(serverId);
    for (let open = 0; open < 2; open += 1) {
      const page = await openLink(current, serverId);
      const href = await settledRedirect(page);
      expect(`${href.pathname}${href.search}`).toBe(expected.href);
      await page.unmount();
    }

    // Its own page reads the named Home, never the current one's Artifact under the same id.
    navigation.params = { ...expected.page };
    other.reads.length = 0;
    current.reads.length = 0;
    const target = await current.fixture.render(<expected.Page />);
    await vi.waitFor(() => expect(other.reads.length).toBeGreaterThan(0), WAIT);
    expect(new Set(other.reads.map(read => read.accountId))).toEqual(new Set(['alice-on-other']));
    expect(current.reads).toEqual([]);
    await target.unmount();
  });

  it('reads the new Home when the same approval pane is retargeted', async () => {
    const { other, current, serverId } = await createHomes(approval);
    const { ApprovalDetailPage } = await import('@/app/(app)/inbox/approvals/[id]');
    navigation.params = { id: ID, serverId: current.fixture.scope.serverId };
    const page = await current.fixture.render(<ApprovalDetailPage />);
    await vi.waitFor(() => expect(bodyReads(current).map(read => read.accountId)).toContain('alice-on-current'), WAIT);
    expect(bodyReads(other)).toEqual([]);

    current.reads.length = 0;
    navigation.params = { id: ID, serverId };
    await page.update(current.fixture.wrap(<ApprovalDetailPage />));
    await vi.waitFor(() => expect(bodyReads(other).map(read => read.accountId)).toContain('alice-on-other'), WAIT);
    expect(bodyReads(current)).toEqual([]);
    await page.unmount();
  });

  it('reads a skill on the Home it names, also from the link of its own page', async () => {
    const { current, serverId } = await createHomes(skill);
    const { artifactViewRoute } = await import('./artifactViewRoute');
    const { SkillDetailPage } = await import('@/app/(app)/settings/skills/[skillId]');
    navigation.params = { skillId: ID, serverId };
    const own = await current.fixture.render(<SkillDetailPage />);
    const href = await settledRedirect(own);
    expect(`${href.pathname}${href.search}`).toBe(artifactViewRoute(ID, { serverId }));
    await own.unmount();

    const page = await openLink(current, serverId);
    await vi.waitFor(() => expect(page.getTextContent()).toContain('Written on other-home'), WAIT);
    expect(page.getTextContent()).not.toContain('contentBase64');
    await page.unmount();
  });

  it('returns from a missing mobile approval to Inbox or the previous page', async () => {
    const { current, serverId } = await createHomes(approval, 'someone-else');
    const { Dimensions } = await import('react-native');
    const { router } = await import('expo-router');
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const { ApprovalDetailPage } = await import('@/app/(app)/inbox/approvals/[id]');
    const { t } = await import('@/text');
    vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
    vi.mocked(router.replace).mockClear();
    vi.mocked(router.back).mockClear();
    const history = vi.spyOn(router, 'canGoBack').mockReturnValue(false);
    navigation.pathname = `/inbox/approvals/${ID}`;
    navigation.params = { id: ID, serverId };
    const page = await current.fixture.render(<ApprovalDetailPage />);
    await vi.waitFor(() => expect(page.findByTestId('approvals.loadError')).not.toBeNull(), WAIT);

    const goBack = async () => {
      const button = page.findAllByType(RoundButton).find(node => node.props.title === t('common.back'));
      expect(button).toBeDefined();
      await act(async () => button?.props.onPress());
    };
    await goBack();
    expect(router.replace).toHaveBeenCalledWith('/inbox');
    expect(router.back).not.toHaveBeenCalled();

    history.mockReturnValue(true);
    await goBack();
    expect(router.back).toHaveBeenCalledOnce();
    await page.unmount();
  });

  it.each([390, 1440])('returns from a missing approval linked in a Session at %i px', async width => {
    const { current, serverId } = await createHomes(approval);
    const { Dimensions, ScrollView } = await import('react-native');
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const { ApprovalDetailPage } = await import('@/app/(app)/inbox/approvals/[id]');
    const { t } = await import('@/text');
    const { WorkspaceProvider } = await import('@/components/appShell/workspace/WorkspaceProvider');
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const { hrefForDestinationRef, resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
    const { MarkdownSpansView } = await import('@/components/markdown/MarkdownSpansView');
    const phone = width === 390;
    vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: phone ? 844 : 900, scale: 1, fontScale: 1 });
    const sessionPath = `/session/${current.fixture.session.id}`;
    const initialHref = `${sessionPath}?serverId=${current.fixture.scope.serverId}`;
    navigation.pathname = sessionPath;
    navigation.params = { id: current.fixture.session.id, serverId: current.fixture.scope.serverId };
    const browser = new EventTarget();
    const location = new URL(initialHref, 'https://app.test');
    const entries: Array<{ state: unknown; href: string }> = [{ state: null, href: initialHref }];
    let index = 0;
    Object.assign(browser, {
      location,
      sessionStorage: { getItem: () => 'main' },
      history: {
        get state() { return entries[index]!.state; },
        replaceState(state: unknown, _unused: string, href = entries[index]!.href) {
          entries[index] = { state, href };
          location.href = new URL(href, location).href;
        },
        pushState(state: unknown, _unused: string, href: string) {
          entries.splice(++index, entries.length, { state, href });
          location.href = new URL(href, location).href;
        },
        go(delta: number) {
          index += delta;
          const entry = entries[index]!;
          location.href = new URL(entry.href, location).href;
          browser.dispatchEvent(Object.assign(new Event('popstate'), { state: entry.state }));
        },
      },
    });
    vi.stubGlobal('window', browser);

    const missing = '10000000-0000-4000-8000-000000000002';
    const linkTitle = 'Open linked approval';
    function Transcript() {
      const [offset, setOffset] = React.useState(0);
      return <ScrollView testID="transcript"
        onScroll={event => setOffset(event.nativeEvent.contentOffset.y)}
        contentOffset={{ x: 0, y: offset }}>
        <MarkdownSpansView spans={[{ text: linkTitle, styles: [], url: `happier://inbox/approvals/${missing}?serverId=${serverId}` }]} />
      </ScrollView>;
    }
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
    const page = await current.fixture.render(<WorkspaceProvider enabled={!phone} phone={phone} catalog={catalog}>
      {workspace => {
        const { state } = workspace;
        const selected = state.groups[state.focusedGroupId].activeTabId;
        return Object.values(state.tabs).map(tab => {
          const href = hrefForDestinationRef(catalog, tab.target);
          if (!href || (tab.target.kind !== 'session' && tab.id !== selected)) return null;
          return <DestinationInstanceHost key={tab.id} tabId={tab.id} ref={tab.target} pathname={href.split('?')[0]!}
            focused={tab.id === selected} visible={tab.id === selected} navigation={workspace.navigationForTab(tab.id)}>
            {tab.target.kind === 'session' ? <Transcript /> : <ApprovalDetailPage />}
          </DestinationInstanceHost>;
        });
      }}
    </WorkspaceProvider>);
    await vi.waitFor(() => expect(page.findByTestId('transcript')).not.toBeNull(), WAIT);
    if (phone) {
      await act(async () => page.findByTestId('transcript')!.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 430 } } }));
      expect(page.findByTestId('transcript')?.props.contentOffset.y).toBe(430);
    }
    const link = page.root.findAll(node => node.props.accessibilityRole === 'link' && node.props.children === linkTitle)[0];
    expect(link).toBeDefined();
    await act(async () => link!.props.onPress());
    await vi.waitFor(() => expect(page.findByTestId('approvals.loadError')).not.toBeNull(), WAIT);
    expect(location.pathname).toBe(`/inbox/approvals/${missing}`);
    const back = page.findAllByType(RoundButton).find(button => button.props.title === t('common.back'));
    expect(back).toBeDefined();
    await act(async () => back!.props.onPress());
    expect(location.pathname).toBe(sessionPath);
    expect(page.findByTestId('approvals.loadError')).toBeNull();
    expect(page.findByTestId('transcript')).not.toBeNull();
    // The phone opens a separate tab and keeps this Scroller mounted. Desktop reuses its pane.
    if (phone) expect(page.findByTestId('transcript')?.props.contentOffset.y).toBe(430);
    await page.unmount();
  });

  it('hands the page only the header of an approval its Home opened for this person', async () => {
    const { serverId } = await createHomes(approval);
    const { readArtifactViewThroughAction } = await import('@/sync/ops/actions/defaultActionExecutor');
    const refusal = await readArtifactViewThroughAction(ID, { serverId, accountId: 'alice-on-other' }, new AbortController().signal)
      .then(() => null, (error: unknown) => error as Readonly<Record<string, unknown>>);
    expect(refusal).toMatchObject({ code: 'artifact_kind_internal', kindHeader: { kind: 'approval_request.v1', title: 'Approval on other-home' } });
    expect(JSON.stringify({ ...refusal })).not.toContain(APPROVAL_BODY_TITLE);
  });

  it('leads to the Team’s sign-in when only that keeps this person from the Team’s document', async () => {
    const { other, current, serverId } = await createHomes(document);
    other.fixture.artifacts.requireTeamSignIn(ID, 'team-acme');
    const { t } = await import('@/text');
    const page = await openLink(current, serverId);
    await vi.waitFor(() => expect(page.findByTestId('artifact:teamSignInRequired')).not.toBeNull(), WAIT);
    expect(page.getTextContent()).toContain(t('teams.entry.ssoRequiredTitle'));
    expect(page.getTextContent()).not.toContain('Written on');
    await page.pressByTestIdAsync('artifact:teamSignInRequired-action');
    const { router } = await import('expo-router');
    const target = new URL(String(vi.mocked(router.push).mock.calls.at(-1)?.[0]), 'https://app.test');
    expect(target.pathname).toBe('/teams/team-acme/sign-in');
    expect(target.searchParams.get('serverId')).toBe(serverId);
    await page.unmount();
  });

  it('takes an addressed editor to the Team sign-in and returns to that editor', async () => {
    const { other, current, serverId } = await createHomes(document);
    other.fixture.artifacts.requireTeamSignIn(ID, 'team-acme');
    const { EditArtifactScreen } = await import('@/app/(app)/artifacts/edit/[id]');
    navigation.params = { id: ID, serverId };
    const page = await current.fixture.render(<EditArtifactScreen />);
    await vi.waitFor(() => expect(page.findByTestId('artifact-editor:failed-action')).not.toBeNull(), WAIT);
    await page.pressByTestIdAsync('artifact-editor:failed-action');
    const { router } = await import('expo-router');
    const target = new URL(String(vi.mocked(router.push).mock.calls.at(-1)?.[0]), 'https://app.test');
    expect(target.pathname).toBe('/teams/team-acme/sign-in');
    expect(target.searchParams.get('serverId')).toBe(serverId);
    expect(target.searchParams.get('returnTo')).toBe(`/artifacts/edit/${ID}?serverId=${encodeURIComponent(serverId)}`);
    expect(new Set(bodyReads(other).map(read => read.accountId))).toEqual(new Set(['alice-on-other']));
    await page.unmount();
  });

  it('says another person’s approval there is not found, with nothing that names its kind', async () => {
    // Bob's approval, never shared with Alice: that Home withholds the row itself.
    const { current, serverId } = await createHomes(approval, 'bob');
    const { readArtifactViewThroughAction } = await import('@/sync/ops/actions/defaultActionExecutor');
    await expect(readArtifactViewThroughAction(ID, { serverId, accountId: 'alice-on-other' }, new AbortController().signal)).resolves.toBeNull();
    const page = await openLink(current, serverId);
    await vi.waitFor(() => expect(page.findByTestId('artifact:notFound')).not.toBeNull(), WAIT);
    expect(page.findAllByType('Redirect' as never)).toHaveLength(0);
    expect(page.getTextContent()).not.toContain('Approval on');
    await page.unmount();
  });
});

describe('The body of a document on another Home', () => {
  it('downloads that Home’s file through its own Account', async () => {
    const { other, current, serverId } = await createHomes(archive);
    const page = await openLink(current, serverId);
    await vi.waitFor(() => expect(page.findByTestId('artifact:download')).not.toBeNull(), WAIT);
    // The browser's download is the platform boundary.
    const saved: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { saved.push(blob as Blob); return 'blob:saved'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const anchor = { href: '', download: '', rel: '', style: {}, click: vi.fn(), remove: vi.fn() };
    vi.stubGlobal('document', { getElementById: () => null, createElement: (tag: string) => tag === 'a' ? anchor : { id: '', textContent: '' },
      head: { appendChild: () => {} }, body: { appendChild: () => {} } });
    await page.pressByTestIdAsync('artifact:download');
    const blobReaders = () => [...other.reads, ...current.reads].filter(read => read.path.includes('/blobs/')).map(read => read.accountId);
    await vi.waitFor(() => expect(blobReaders()).not.toEqual([]), WAIT);
    expect(blobReaders()).toEqual(['alice-on-other']);
    await vi.waitFor(() => expect(anchor.click).toHaveBeenCalledOnce(), WAIT);
    expect(await saved[0]!.text()).toBe('Bytes on other-home');
    await page.unmount();
  });

  it('draws that Home’s saved widget, and its new version on a second open', async () => {
    const drawn = widget(home => ({ kind: 'declarative', document: { version: 1, root: { kind: 'text', text: `Drawn on ${home}` } } }));
    const { other, current, serverId } = await createHomes(drawn);
    const first = await openLink(current, serverId);
    await vi.waitFor(() => expect(first.getTextContent()).toContain('Drawn on other-home'), WAIT);
    expect(first.getTextContent()).not.toContain('current-home');
    await first.unmount();

    other.store(widget(home => ({ kind: 'declarative', document: { version: 1, root: { kind: 'text', text: `Redrawn on ${home}` } } }))('other-home', serverId), 2);
    const second = await openLink(current, serverId);
    await vi.waitFor(() => expect(second.getTextContent()).toContain('Redrawn on other-home'), WAIT);
    // The page's own read opened the definition; the widget reads no second copy, on either Home.
    expect(bodyReads(other)).toHaveLength(2);
    expect(bodyReads(current)).toEqual([]);
    await second.unmount();
  });

  it('draws a saved widget in another Home’s widget area from that Home, and asks the current Home nothing', async () => {
    const drawn = widget(home => ({ kind: 'declarative', document: { version: 1, root: { kind: 'text', text: `Drawn on ${home}` } } }));
    const { other, current, serverId } = await createHomes(drawn);
    const { WidgetSurface } = await import('@/components/widgets/surface/WidgetSurface');
    const { useScopedPluginUiProjection } = await import('@/components/plugins/projection/useScopedPluginUiProjection');
    const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
    // A widget area of another Home, as Session Usage is: its surfaces carry that Home's Account and no opened row.
    function Surface(props: Readonly<{ lifetime: NonNullable<ReturnType<typeof useServerCredentialAccountScopeBinding>['binding']> }>) {
      const runtime = useScopedPluginUiProjection({ serverId: props.lifetime.scope.serverId, accountLifetime: props.lifetime });
      const { serverId: home, accountId } = props.lifetime.scope;
      const scope = React.useMemo(() => ({ serverId: home, accountId, owner: { kind: 'home' as const } }), [home, accountId]);
      const instance = React.useMemo(() => ({ v: 1 as const, id: 'other-home-area', definition: { kind: 'artifact' as const, artifactId: ID },
        bindings: {} }), []);
      return <WidgetSurface scope={scope} instance={instance} descriptor={null} providedContext={EMPTY_CONTEXT}
        presentation="content" appRuntime={runtime} accountLifetime={props.lifetime}
        recordRevision={stableJsonStringify(instance)} testID="other-home-area" />;
    }
    function Area() {
      const { binding } = useServerCredentialAccountScopeBinding(serverId);
      return binding ? <Surface lifetime={binding} /> : null;
    }
    const area = await current.fixture.render(<Area />);
    await vi.waitFor(() => expect(area.getTextContent()).toContain('Drawn on other-home'), WAIT);
    expect(area.getTextContent()).not.toContain('current-home');
    expect(new Set(other.reads.map(read => read.accountId))).toEqual(new Set(['alice-on-other']));
    expect(current.reads).toEqual([]);
    await area.unmount();
  });

  it('asks that Home who can change a saved HTML widget before running it', async () => {
    const html = widget(home => ({ kind: 'html', source: artifactHtmlBundleFromBodyV1(`<main>${home}</main>`) }));
    const { other, current, serverId } = await createHomes(html);
    const page = await openLink(current, serverId);
    const roster = (home: Home) => home.reads.filter(read => read.path === `/v1/artifacts/${ID}/access/grants`).map(read => read.accountId);
    await vi.waitFor(() => expect(roster(other)).toContain('alice-on-other'), WAIT);
    expect(roster(current)).toEqual([]);
    await page.unmount();
  });
});
