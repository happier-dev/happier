import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { McpServerCatalogEntryV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { encodeMcpServerInstallLinkV1 } from '@happier-dev/protocol/mcp/servers/import/parseMcpServerImportV1';
import { installBrowserClipboardBoundary, installPressBoundClipboardBoundary, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { resolveSavedSecretReference } from '@/sync/store/settings/savedSecretCatalogSnapshot';

const boundary = vi.hoisted(() => ({ copy: vi.fn(async (_value: string) => true) }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// HTTP and clipboard are boundaries; mounted Action admission/currentness and link production stay real.
vi.mock('expo-clipboard', () => ({ setStringAsync: boundary.copy }));
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { McpServerDetailPage } = await import('./McpServerDetailPage');
const { PageHeaderMenu } = await import('@/components/ui/layout/PageHeaderEntityParts');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');

const server = McpServerCatalogEntryV1Schema.parse({ id: 'linear', name: 'linear', transport: 'http', env: {}, createdAt: 1, updatedAt: 1,
  remote: { url: 'https://mcp.linear.app/mcp', headers: {} } });
const availability = { resolveReference: (ref: string) => resolveSavedSecretReference(null, [], ref) };
const HOME_URL = 'https://mcp-detail-menu.test';
const LINK = encodeMcpServerInstallLinkV1(server, HOME_URL);
let catalogHasServer = true;
let disposeActionLoader: (() => void) | undefined;

async function page(onDuplicate = vi.fn(), saved = server) {
  const tree = await renderScreen(<McpServerDetailPage server={saved} draftServer={saved} catalogRevision={3} secrets={[]}
    secretAvailability={availability} scope={getStorage().getState().settingsScope} configurationSaveState="idle" onCommitConfiguration={() => {}}
    onRemove={() => {}} onDuplicate={onDuplicate} approvalNotice={null} onChangeServer={() => {}} />);
  return { tree, onDuplicate, actions: () => tree.findByType(PageHeaderMenu).props.actions as readonly { id: string; onSelect: () => unknown }[] };
}
beforeEach(async () => {
  await harness.reset();
  const { resetScopedHomeActionExecutorsForTests } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
  resetScopedHomeActionExecutorsForTests();
  disposeActionLoader = await installRealActionExecutorModuleLoader();
  boundary.copy.mockClear();
  boundary.copy.mockResolvedValue(true);
  installBrowserClipboardBoundary(async text => { await boundary.copy(text); });
  retirePresentationNotice();
  catalogHasServer = true;
  const serverId = await harness.addHome({ name: 'MCP menu', serverUrl: HOME_URL,
    serverIdentityId: 'srv_mcp_detail_menu', accountId: 'owner', currentAccount: true });
  const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' };
  getStorage().setState({ settingsScope: scope, profileScope: scope, isDataReady: true });
  harness.answer(serverId, '/v1/account/entity-rows/mcp', { select: () => ({ body: {
    status: 'present', revision: 3, content: { t: 'plain', v: { v: 1, servers: catalogHasServer ? [server] : [], bindings: [] } },
  } }) });
});
afterEach(async () => { await standardCleanup(); disposeActionLoader?.(); disposeActionLoader = undefined; });

describe('saved MCP server header menu', () => {
  it('defers mcp.servers.read until Copy install link is pressed, copies once, and reuses the cached link', async () => {
    const current = await page();
    await waitForHomeGovernance(() => expect(current.actions().map((action) => action.id)).toEqual(['duplicate', 'copyInstallLink']));
    // Opening the detail page with a closed ⋯ menu issues only the tools.list catalog read (1), never an eager mcp.servers.read (was 2).
    const mcpReads = () => harness.requests.filter(request => request.path === '/v1/account/entity-rows/mcp').length;
    await waitForHomeGovernance(() => expect(mcpReads()).toBe(1));
    await current.actions()[1]!.onSelect();
    expect(mcpReads()).toBe(2);
    expect(boundary.copy).toHaveBeenCalledExactlyOnceWith(LINK);
    expect(readPresentationNotice()).toMatchObject({ severity: 'info' });
    // A repeat copy at the same catalog revision reuses the fetched link and replaces the notice.
    const key = readPresentationNotice()!.key;
    await current.actions()[1]!.onSelect();
    expect(mcpReads()).toBe(2);
    expect(readPresentationNotice()!.key).toBe(key);
    await current.actions()[0]!.onSelect();
    expect(current.onDuplicate).toHaveBeenCalledOnce();
  });

  it('explains why a server with a working folder cannot be shared as an install link', async () => {
    const saved = McpServerCatalogEntryV1Schema.parse({
      id: 'local', name: 'local', transport: 'stdio', env: {}, createdAt: 1, updatedAt: 1,
      stdio: { command: 'true', args: [], cwd: { t: 'session' } },
    });
    const current = await page(vi.fn(), saved);
    const copy = current.actions().find(action => action.id === 'copyInstallLink');
    expect(copy).toMatchObject({
      disabled: true,
      subtitle: 'capabilities.mcp.detail.installLinkWorkingFolder',
    });
    expect(boundary.copy).not.toHaveBeenCalled();
  });

  it('leaves an install link out of the menu for an address with setup values', async () => {
    const saved = McpServerCatalogEntryV1Schema.parse({ ...server, remote: {
      ...server.remote, urlTemplate: { t: 'template', template: 'https://mcp.linear.app/{tenant}/mcp',
        vars: { tenant: { t: 'literal', v: 'example' } } },
    } });
    const current = await page(vi.fn(), saved);
    const mcpReads = () => harness.requests.filter(request => request.path === '/v1/account/entity-rows/mcp').length;
    await waitForHomeGovernance(() => expect(mcpReads()).toBe(1));
    expect(current.actions().map(action => action.id)).toEqual(['duplicate']);
  });

  it('reports an error without copying when the lazy read has no link, and retries cleanly at the same revision', async () => {
    // A withdrawn HTTP catalog entry gives the real read no link; never fabricate an Action receipt or cache the miss.
    catalogHasServer = false;
    const current = await page();
    await waitForHomeGovernance(() => expect(current.actions().map((action) => action.id)).toEqual(['duplicate', 'copyInstallLink']));
    const mcpReads = () => harness.requests.filter(request => request.path === '/v1/account/entity-rows/mcp').length;
    await waitForHomeGovernance(() => expect(mcpReads()).toBe(1));
    await current.actions()[1]!.onSelect();
    expect(mcpReads()).toBe(2);
    expect(boundary.copy).not.toHaveBeenCalled();
    expect(readPresentationNotice()).toMatchObject({ severity: 'error' });
    // Once the server is present again at the same catalog revision, pressing Copy install link retries and succeeds.
    catalogHasServer = true;
    await current.actions()[1]!.onSelect();
    expect(mcpReads()).toBe(3);
    expect(boundary.copy).toHaveBeenCalledExactlyOnceWith(LINK);
    expect(readPresentationNotice()).toMatchObject({ severity: 'info' });
  });

  it('fences cached and in-flight install-link reads to the originating execution binding', async () => {
    const { useMcpServerInstallLink } = await import('./useMcpServerInstallLink');
    const bindingA = { id: 'binding-a' } as any;
    const bindingB = { id: 'binding-b' } as any;
    let resolveInFlight: ((value: any) => void) | null = null;
    let execution = {
      binding: bindingA,
      ready: true,
      isCurrent: () => true,
      execute: vi.fn(async () => await new Promise<any>((resolve) => { resolveInFlight = resolve; })),
    };
    let readLink!: () => Promise<string | undefined>;
    function Probe({ exec }: { exec: typeof execution }) {
      readLink = useMcpServerInstallLink(exec, 'linear', 3);
      return null;
    }
    const screen = await renderScreen(<Probe exec={execution} />);
    const linkA = encodeMcpServerInstallLinkV1(server, 'https://home-a.test');
    const linkB = encodeMcpServerInstallLinkV1(server, 'https://home-b.test');
    const presentRead = (installLink: string) => ({
      ok: true,
      result: {
        status: 'present',
        server,
        bindings: [],
        revision: 3,
        loading: 'on_demand',
        effectivePromptTokens: 0,
        installLink,
        authority: 'active',
        complete: true,
        diagnostics: [],
      },
    });
    // Start a read under bindingA, then switch to bindingB with the same serverId and catalogRevision before it resolves.
    const inFlight = readLink();
    const executeB = vi.fn(async () => presentRead(linkB));
    execution = { binding: bindingB, ready: true, isCurrent: () => true, execute: executeB };
    await screen.update(<Probe exec={execution} />);
    resolveInFlight!(presentRead(linkA));
    // Originating read from bindingA must be fenced out and never cached for bindingB.
    expect(await inFlight).toBeUndefined();
    expect(await readLink()).toBe(linkB);
    expect(executeB).toHaveBeenCalledTimes(1);
    // Repeat call for bindingB hits bindingB's cache without re-reading.
    expect(await readLink()).toBe(linkB);
    expect(executeB).toHaveBeenCalledTimes(1);
  });

  it('copies the link although its read outlasts the press', async () => {
    const clipboard = installPressBoundClipboardBoundary();
    const current = await page();
    await waitForHomeGovernance(() => expect(current.actions()).toHaveLength(2));
    await clipboard.press(() => current.actions()[1]!.onSelect());
    expect(clipboard.copied).toEqual([LINK]);
    expect(readPresentationNotice()).toMatchObject({ severity: 'info' });
  });

  it('says so when the clipboard refuses the link', async () => {
    boundary.copy.mockRejectedValue(new DOMException('', 'NotAllowedError'));
    const current = await page();
    await waitForHomeGovernance(() => expect(current.actions()).toHaveLength(2));
    await current.actions()[1]!.onSelect();
    expect(boundary.copy).toHaveBeenCalledExactlyOnceWith(LINK);
    expect(readPresentationNotice()).toMatchObject({ severity: 'error' });
  });
});
