import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, createDeferred, createMachineFixture, invokeTestInstanceHandler, renderScreen, standardCleanup } from '@/dev/testkit';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { saveFoundWarmCacheEntry } from '@/sync/domains/state/warmCachePersistence';
import { prepareWarmCacheEncryptionKey } from '@/sync/domains/state/warmCacheEncryptionKey';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createSeededSkillsHome } from '@/dev/testkit/harness/skillsSurfaceHarness';
import { McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { t } from '@/text';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

// Load the real UI graph during collection, not inside the behavior timeout budget.
installDisconnectedServerSocketBoundary();
await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { ScopeSheet } = await import('./CapabilityScopeSection');
const { MachineCapabilitiesSection } = await import('@/components/machines/page/MachineCapabilitiesSection');
const { ProjectCapabilitiesSection } = await import('@/components/projects/context/ProjectCapabilitiesSection');
const { HappierBrandMark } = await import('@/components/ui/media/HappierBrandMark');
const { applyMcpServerCatalogSnapshot, getMcpServerCatalogSnapshot, resetMcpServerCatalogSnapshotsForTests } = await import('@/sync/store/settings/mcpServerCatalogSnapshot');
const { refreshPromptLibraryCatalog, resetPromptLibraryCatalogEngineForTests } = await import('@/sync/engine/settings/promptLibraryCatalogEngine');
const { resetPromptLibraryCatalogSnapshotsForTests } = await import('@/sync/store/settings/promptLibraryCatalogSnapshot');

afterEach(() => { standardCleanup(); resetPromptLibraryCatalogEngineForTests(); resetPromptLibraryCatalogSnapshotsForTests(); resetMcpServerCatalogSnapshotsForTests(); });

function renderUnavailableSheet(offlineMachine: { name: string; announced: boolean } | null, retry = vi.fn(), state: 'unavailable' | 'loading' = 'unavailable', kind: 'skill' | 'mcp_server' = 'skill') {
  return renderScreen(
    <ScopeSheet
      testID="scope.skills"
      kind={kind}
      title="Skills"
      list={{ state, total: 0, matched: 0, rows: [], retry }}
      place={{ place: { t: 'project', projectKey: 'invoice-client' }, label: 'invoice-client' }}
      data={{ machines: [], names: {} as never, open: () => {} }}
      offlineMachine={offlineMachine}
    />,
  );
}

describe('capability scope sheet when its list could not be read', () => {
  it.each(['machine', 'project'] as const)('retains the real %s consumer switch and writes only that place through Actions', async (kind) => {
    const home = await createSeededSkillsHome(`https://scope-${kind}-consumer.test`, {
      skills: [{ id: 'review' }],
    });
    const scope = home.storage.getState().settingsScope!;
    const machine = createMachineFixture({ id: 'studio', active: true, activeAt: Date.now() });
    // The Machine is in the scoped inventory with a fresh presence answer before the lists ask for it.
    await publishMachineInventoryForTest(scope, [machine]);
    const prefix = kind === 'machine' ? 'machine-page-capabilities' : 'project-capabilities';
    const screen = await renderScreen(kind === 'machine'
      ? <MachineCapabilitiesSection machineId="studio" machineName="Studio" />
      : <ProjectCapabilitiesSection serverId={scope.serverId} projectKey="invoice-client" projectName="Invoice client" teamName={null} testID={prefix} />);
    try {
      const switchId = `${prefix}.skills.row.review.switch`;
      await vi.waitFor(() => expect(screen.findByTestId(switchId)?.props.value).toBe(false), { timeout: 20000 });
      await act(async () => { invokeTestInstanceHandler(screen.findByTestId(switchId), 'onValueChange', true); });
      await vi.waitFor(() => expect(screen.findByTestId(switchId)?.props.value).toBe(true), { timeout: 20000 });
      const target = kind === 'machine' ? { t: 'machine', machineId: 'studio' } : { t: 'project', projectKey: 'invoice-client' };
      await vi.waitFor(() => {
        const record = home.catalog.read('skill-rules');
        if (record.key !== 'skill-rules') throw new Error('Expected Skill rules');
        expect(record.value.rules.filter(rule => rule.skillId === 'review'))
          .toEqual([expect.objectContaining({ target, enabled: true })]);
      });
      expect(home.catalog.requests.filter(request => request.key === 'skill-rules')).toHaveLength(1);
    } finally { await screen.unmount(); await home.dispose(); }
  });

  it('cannot read or change the focused Home’s skill rules from an addressed Project on another Home', async () => {
    const target = await createSeededSkillsHome('https://scope-target-project.test', { skills: [{ id: 'review', header: { title: 'Target review' } }] });
    const targetScope = target.storage.getState().settingsScope!;
    const machine = createMachineFixture({ id: 'studio', active: true, activeAt: Date.now() });
    const view = <ProjectCapabilitiesSection serverId={targetScope.serverId} projectKey="invoice-client"
      projectName="Invoice client" teamName={null} testID="project-capabilities" />;
    const switchId = 'project-capabilities.skills.row.review.switch';

    try {
      await publishMachineInventoryForTest(targetScope, [machine]);
      const activeScreen = await renderScreen(view);
      try {
        await vi.waitFor(() => expect(activeScreen.findByTestId(switchId)?.props.value).toBe(false), { timeout: 20000 });
        await act(async () => { invokeTestInstanceHandler(activeScreen.findByTestId(switchId), 'onValueChange', true); });
        await vi.waitFor(() => expect(target.catalog.read('skill-rules').value).toMatchObject({
          rules: [expect.objectContaining({ skillId: 'review', enabled: true, target: { t: 'project', projectKey: 'invoice-client' } })],
        }));
      } finally { await activeScreen.unmount(); }

      const focused = await createSeededSkillsHome('https://scope-focused-project.test', { skills: [{ id: 'review', header: { title: 'Focused review' } }] });
      try {
        await publishMachineInventoryForTest(focused.storage.getState().settingsScope!, [machine]);
        const offFocusScreen = await renderScreen(view);
        try {
          await vi.waitFor(() => {
            expect(offFocusScreen.findByTestId('project-capabilities.unavailable') ?? offFocusScreen.findByTestId(switchId)).toBeTruthy();
          });
          const offered = offFocusScreen.findByTestId(switchId);
          if (offered) {
            await act(async () => { invokeTestInstanceHandler(offered, 'onValueChange', true); });
            await vi.waitFor(() => expect(focused.catalog.requests.filter(request => request.key === 'skill-rules')).toHaveLength(1));
          }
          expect(focused.catalog.requests.filter(request => request.key === 'skill-rules')).toEqual([]);
          expect(focused.requests.filter(request => request.path.startsWith('/v1/account/entity-rows/prompt-library'))).toEqual([]);
          expect(offFocusScreen.findByTestId('project-capabilities.skills.row.review')).toBeNull();
          expect(offFocusScreen.findByTestId('project-capabilities.unavailable')).toBeTruthy();
        } finally { await offFocusScreen.unmount(); }
      } finally { await focused.dispose(); }
    } finally { await target.dispose(); }
  });


  it('keeps the Project switch and Compare when one checkout masks the Skill', async () => {
    const { resolveSessionCapabilitiesV1 } = await import('@happier-dev/protocol/reach/resolveSessionCapabilitiesV1');
    const home = await createSeededSkillsHome('https://scope-masked-project.test', { skills: [{ id: 'review' }] });
    const scope = home.storage.getState().settingsScope!;
    await publishMachineInventoryForTest(scope, ['studio', 'remote'].map(id =>
      createMachineFixture({ id, active: true, activeAt: Date.now() })));
    applyProjectAccountRowsFixture(home.storage, { workspaceRefs: ['studio', 'remote'].map(machineId => ({
      id: machineId, machineId, projectKey: 'invoice-client', serverId: scope.serverId,
      rootPath: '/invoice', label: null, createdAtMs: 1,
    })) });
    await prepareWarmCacheEncryptionKey();
    saveFoundWarmCacheEntry(scope.serverId, scope.accountId, {
      kind: 'skill', machineId: 'studio', observedAt: 123,
      result: { scannedAt: 123, roots: [], items: [{ name: 'review', description: null, path: '/skills/review',
        digest: 'review', agents: ['codex'], scope: 'user', inLibrary: null, masksLibrary: true,
        happierInstalled: false, managedSkillId: null, pluginOwned: null }] },
    });
    const screen = await renderScreen(<>
      <ProjectCapabilitiesSection serverId={scope.serverId} projectKey="invoice-client" projectName="Invoice client" teamName={null} testID="project-capabilities" />
      <MachineCapabilitiesSection machineId="studio" machineName="Studio" />
    </>);
    try {
      const row = 'project-capabilities.skills.row.review';
      await vi.waitFor(() => expect(screen.findByTestId(`${row}:status:fix`)).not.toBeNull(), { timeout: 20000 });
      const localRow = 'machine-page-capabilities.skills.row.review';
      await vi.waitFor(() => expect(screen.findByTestId(`${localRow}:status:fix`)).not.toBeNull());
      expect(screen.findByTestId(`${localRow}.switch`)).toBeNull();
      const switchId = `${row}.switch`;
      expect(screen.findByTestId(switchId)?.props.value).toBe(false);
      await act(async () => { invokeTestInstanceHandler(screen.findByTestId(switchId), 'onValueChange', true); });
      await vi.waitFor(() => expect(screen.findByTestId(switchId)?.props.value).toBe(true), { timeout: 20000 });
      const record = home.catalog.read('skill-rules');
      if (record.key !== 'skill-rules') throw new Error('Expected Skill rules');
      expect(record.value.rules).toEqual([expect.objectContaining({
        skillId: 'review', target: { t: 'project', projectKey: 'invoice-client' }, enabled: true,
      })]);
      const remote = resolveSessionCapabilitiesV1({
        context: { projectKey: 'invoice-client', machineId: 'remote', machinePlatform: 'posix', directory: '/invoice', agentId: 'codex' },
        skills: { items: [{ skillId: 'review', name: 'review' }], rules: record.value.rules },
        mcp: null, selection: {}, agentAcceptsUserMcp: true,
      });
      expect(remote.skills.items[0]?.selected).toBe(true);
      expect(screen.findByTestId(`${localRow}:status:fix`)).not.toBeNull();
      expect(screen.findByTestId(`${localRow}.switch`)).toBeNull();
    } finally { await screen.unmount(); await home.dispose(); }
  });

  it('draws a registry server with the logo its catalog holds', async () => {
    const home = await createSeededSkillsHome('https://scope-server-logo.test', { skills: [] });
    const scope = home.storage.getState().settingsScope!;
    await publishMachineInventoryForTest(scope, [createMachineFixture({ id: 'studio', active: true, activeAt: Date.now() })]);
    const publish = () => applyMcpServerCatalogSnapshot(scope, { status: 'ready', authority: 'active', revision: 5, diagnostics: [], catalog: McpServerCatalogV1Schema.parse({
      v: 1, bindings: [], servers: [{ id: 'docs', name: 'docs', title: 'Docs', transport: 'http', createdAt: 1, updatedAt: 1,
        remote: { url: 'https://docs.example.test/mcp', headers: {} }, env: {},
        origin: { kind: 'registry', provenance: { sourceId: 'official', sourceUrl: 'https://registry.example.test', format: 'mcp-registry',
          itemId: 'docs', ref: { kind: 'version', version: '1.0.0' }, importedAt: 1 }, iconUrl: 'https://logos.example.test/docs.png' } }] }) }, true);
    publish();
    const screen = await renderScreen(<MachineCapabilitiesSection machineId="studio" machineName="Studio" />);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('machine-page-capabilities.mcp.row.docs')).not.toBeNull(), { timeout: 20000 });
      const held = getMcpServerCatalogSnapshot(scope).brandMarks?.docs;
      expect(held).toBeDefined();
      expect(screen.findAllByType(HappierBrandMark).map(mark => mark.props.brand)).toContain(held);
    } finally { await screen.unmount(); await home.dispose(); }
  });

  it('announces effective Skill reach in agreement with the Machine switch', async () => {
    const home = await createSeededSkillsHome('https://scope-effective-words.test', { skills: [{ id: 'review' }],
      records: [{ key: 'skill-rules', value: { v: 1, rules: [
        { id: 'off', skillId: 'happier:hatch-pet', target: { t: 'allMachines' }, enabled: false, createdAt: 1, updatedAt: 1 },
      ] } }],
    });
    try {
      await publishMachineInventoryForTest(home.storage.getState().settingsScope!, [
        createMachineFixture({ id: 'studio', active: true, activeAt: Date.now() }),
      ]);
      const screen = await renderScreen(<MachineCapabilitiesSection machineId="studio" machineName="Studio" />);
      try {
        for (const [id, enabled] of [['happier:happier', true], ['happier:hatch-pet', false], ['review', false]] as const) {
          const testID = `machine-page-capabilities.skills.row.${id}`;
          await vi.waitFor(() => expect(screen.findByTestId(`${testID}.switch`)?.props.value).toBe(enabled));
          const row = screen.findHostByTestId(testID)!;
          expect.soft(row.props.accessibilityLabel ?? row.props['aria-label']).toContain(
            t(enabled ? 'capabilities.where.everywhere' : 'capabilities.where.off'),
          );
        }
      } finally { await screen.unmount(); }
    } finally { await home.dispose(); }
  });

  it('speaks its status on the row while keeping the fix and scope switch independent', async () => {
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'skill-rules', value: { v: 1, rules: [
      { id: 'all', skillId: 'review', target: { t: 'allMachines' }, enabled: true, createdAt: 1, updatedAt: 1 },
    ] } }] });
    const home = await createPlainArtifactHomeFixture('https://scope-row-status.test', { handleRequest: async (path, init) => {
      if (path === '/v2/account/settings/history') return Response.json({ snapshots: [] });
      return catalog.handle(path, init);
    } });
    const onFix = vi.fn();
    const onOpen = vi.fn();
    const screen = await renderScreen(<ScopeSheet testID="scope.skills" kind="skill" title="Skills"
      list={{ state: 'ready', total: 1, matched: 1, rows: [{ id: 'review', kind: 'skill', name: 'Review', rules: [],
        hasRuleHere: false, status: { kind: 'signin', fix: { kind: 'sign_in', onPress: onFix } }, masked: false }], retry: () => {} }}
      place={{ place: { t: 'machine', machineId: 'studio' }, label: 'studio' }}
      data={{ machines: [{ machineId: 'studio', platform: 'posix', agentIds: [] }], names: {} as never, open: onOpen }} offlineMachine={null} />);
    try {
      await act(async () => refreshPromptLibraryCatalog({ serverId: home.home.id, accountId: 'artifact-account' }));
      await vi.waitFor(() => expect(screen.findByTestId('scope.skills.row.review.switch')?.props.value).toBe(true));
      const row = screen.findHostByTestId('scope.skills.row.review')!;
      expect(row.props.accessibilityLabel ?? row.props['aria-label']).toContain(t('capabilities.status.signin'));
      await screen.pressByTestIdAsync('scope.skills.row.review:status:fix');
      expect(onFix).toHaveBeenCalledOnce();
      expect(onOpen).not.toHaveBeenCalled();
      expect(screen.findByTestId('scope.skills.row.review.switch')?.props.value).toBe(true);
    } finally { await screen.unmount(); await home.dispose(); }
  });

  it('keeps a known skill row waiting until its Account rules arrive, then shows the resolved switch', async () => {
    const held = createDeferred<void>();
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'skill-rules', value: { v: 1, rules: [
      { id: 'all', skillId: 'review', target: { t: 'allMachines' }, enabled: true, createdAt: 1, updatedAt: 1 },
    ] } }] });
    const home = await createPlainArtifactHomeFixture('https://scope-unread-rules.test', { handleRequest: async (path, init) => {
      if (path === '/v1/account/entity-rows/prompt-library') await held.promise;
      if (path === '/v2/account/settings/history') return Response.json({ snapshots: [] });
      return catalog.handle(path, init);
    } });
    const screen = await renderScreen(<ScopeSheet testID="scope.skills" kind="skill" title="Skills"
      list={{ state: 'ready', total: 1, matched: 1, rows: [{ id: 'review', kind: 'skill', name: 'Review', rules: [],
        hasRuleHere: false, status: null, masked: false }], retry: () => {} }}
      place={{ place: { t: 'machine', machineId: 'studio' }, label: 'studio' }}
      data={{ machines: [{ machineId: 'studio', platform: 'posix', agentIds: [] }], names: {} as never, open: () => {} }} offlineMachine={null} />);
    try {
      expect(screen.findByTestId('scope.skills.row.review.switch')).toBeNull();
      expect(screen.findByTestId('scope.skills.row.review.loading')).not.toBeNull();
      await act(async () => {
        held.resolve();
        await refreshPromptLibraryCatalog({ serverId: home.home.id, accountId: 'artifact-account' });
      });
      await vi.waitFor(() => expect(screen.findByTestId('scope.skills.row.review.switch')?.props.value).toBe(true));
      expect(screen.findByTestId('scope.skills.row.review.loading')).toBeNull();
    } finally { held.resolve(); await screen.unmount(); await home.dispose(); }
  });
  it.each(['skill', 'mcp_server'] as const)('offers Retry for the offline %s Account list', async (kind) => {
    const retry = vi.fn();
    const screen = await renderUnavailableSheet({ name: 'studio', announced: false }, retry, 'unavailable', kind);
    try {
      expect(screen.findByTestId('scope.skills.offline')).not.toBeNull();
      await screen.pressByTestIdAsync('scope.skills.unavailable-action');
      expect(retry).toHaveBeenCalledOnce();
    } finally { await screen.unmount(); }
  });

  it('recovers both Account catalogs while the Machine stays offline', async () => {
    const { PROMPT_LIBRARY_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
    const { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/mcp/servers/serverRowsV1');
    let skillReadUnavailable = true;
    let mcpReadUnavailable = true;
    const home = await createSeededSkillsHome('https://scope-offline-account-retry.test', {
      skills: [{ id: 'review' }],
      handleRequest: async (path, init) => {
        if ((init?.method ?? 'GET') !== 'GET') return null;
        if (skillReadUnavailable && (path === PROMPT_LIBRARY_ROWS_ROUTE_V1 || path.startsWith(`${PROMPT_LIBRARY_ROWS_ROUTE_V1}/`))) {
          return new Response(null, { status: 503 });
        }
        if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
          return mcpReadUnavailable ? new Response(null, { status: 503 }) : Response.json({ status: 'deleted', revision: 1 });
        }
        return null;
      },
    });
    try {
      const scope = home.storage.getState().settingsScope!;
      await publishMachineInventoryForTest(scope, [createMachineFixture({ id: 'studio', active: false, activeAt: 1 })]);
      const screen = await renderScreen(<MachineCapabilitiesSection machineId="studio" machineName="Studio" />);
      const machine = 'machine-page-capabilities';
      const skillsRetry = `${machine}.skills.unavailable-action`;
      const mcpRetry = `${machine}.mcp.unavailable-action`;
      await vi.waitFor(() => {
        expect(screen.findByTestId(`${machine}.skills.offline`)).not.toBeNull();
        expect(screen.findByTestId(skillsRetry)).not.toBeNull();
        expect(screen.findByTestId(mcpRetry)).not.toBeNull();
      });
      skillReadUnavailable = false;
      await screen.pressByTestIdAsync(skillsRetry);
      await vi.waitFor(() => expect(screen.findByTestId(`${machine}.skills.row.review`)).not.toBeNull());
      expect(screen.findByTestId(mcpRetry)).not.toBeNull();
      mcpReadUnavailable = false;
      await screen.pressByTestIdAsync(mcpRetry);
      await vi.waitFor(() => expect(screen.findByTestId(`${machine}.mcp.empty`)).not.toBeNull());
      expect(screen.findByTestId(`${machine}.offline`)).not.toBeNull();
    } finally { await standardCleanup(); await home.dispose(); }
  });

  it('leaves the cause to the page when it already says the machine is not answering', async () => {
    const screen = await renderUnavailableSheet({ name: 'studio', announced: true }, vi.fn(), 'loading');
    const text = screen.getTextContent();
    // One cause, said once by the page: the sheet neither repeats it nor claims the machine "is running".
    expect(text).not.toContain(t('capabilities.scopeSection.whenRunning', { machine: 'studio' }));
    expect(text).not.toContain(t('capabilities.scopeSection.loadFailed'));
    expect(screen.findByTestId('scope.skills.unavailable')).toBeNull();
    // It says only what it waits for, on the reachability owner's one line.
    expect(screen.findByTestId('scope.skills.offline')).not.toBeNull();
    expect(text).toContain(t('projects.checkouts.waiting', { machine: 'studio' }));
    await screen.unmount();
  });

  it('keeps a failed read of a running machine an error with its Retry', async () => {
    const retry = vi.fn();
    const screen = await renderUnavailableSheet(null, retry);
    expect(screen.findByTestId('scope.skills.offline')).toBeNull();
    expect(screen.getTextContent()).toContain(
      t('capabilities.scopeSection.loadFailed'),
    );
    expect(screen.getTextContent()).toContain(t('common.retry'));
    await screen.unmount();
  });

  it('never holds a skeleton for a list its unreachable machine has not answered', async () => {
    const screen = await renderUnavailableSheet({ name: 'studio', announced: false }, vi.fn(), 'loading');
    expect(screen.getTextContent()).toContain(
      t('capabilities.scopeSection.whenRunning', { machine: 'studio' }),
    );
    await screen.unmount();
  });
});
