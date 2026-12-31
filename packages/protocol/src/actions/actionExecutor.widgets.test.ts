import { describe, expect, it } from 'vitest';

import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from './actionExecutor.js';
import { getActionSpec, resolveActionExecutionPlacementForInput } from './index.js';
import { ActionIdSchema, type ActionId } from './actionIds.js';
import { isApprovalRequiredByActionsSettings } from './actionApprovalPolicy.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';
import { createHomeHubArtifactPortV1 } from '../home/homeHubArtifactV1.js';
import { createWorkBoardArtifactBoundary } from '../boards/workBoardArtifactV1.testkit.js';
import { createWorkBoardArtifactPortV1 } from '../boards/workBoardArtifactV1.js';
import { createWorkBoardV1 } from '../boards/workBoardV1.js';
import { createWorkBoardWidgetActionPortV1 } from '../widgets/workBoardWidgetActionPortV1.js';
import { createWidgetDefinitionArtifactPortV1 } from '../widgets/widgetDefinitionArtifactV1.js';
import { resolveWidgetBindingsV1, WidgetSurfaceRefV1Schema, type WidgetInstanceV1 } from '../widgets/widgetInstanceV1.js';
import { ApiTokenGrantV1Schema } from '../auth/apiTokenGrant.js';
import { createWidgetActionInputResolverV1 } from '../widgets/widgetActionInputResolverV1.js';
import { buildWidgetSurfaceArtifactIdV1, buildWidgetSurfaceArtifactHeaderV1, createWidgetAreaActionPortV1, createWidgetAreaLayoutArtifactPortV1, createWidgetSurfaceArtifactPortV1 } from '../widgets/widgetSurfaceArtifactV1.js';
import { WIDGET_INSTANCE_ACTION_IDS_V1 } from '../widgets/actionIdsV1.js';
import { flattenWidgetLayoutWidgetsV1 } from '../widgets/widgetLayoutItemV1.js';
import { WidgetInstanceActionOutputSchemasV1 } from '../widgets/actionsV1.js';
import { readBuiltinWidgetDescriptorV1 } from '../widgets/builtinWidgetDescriptorV1.js';
import { createUsageWidgetPresets, readUsagePageWidgetFollowBindingsV1 } from '../widgets/usageWidgetPresetsV1.js';
import { readUsagePeriodOptions } from '../inputs/usageQuery.js';

const surface = { serverId: 'home', accountId: 'account', owner: { kind: 'home' } } as const;

describe('configured widget Actions', () => {
  it.each([
    { operation: 'add', fault: 'none' }, { operation: 'move', fault: 'none' },
    { operation: 'add', fault: 'explicit-name' }, { operation: 'move', fault: 'lost-source-ack' },
    { operation: 'move', fault: 'source-refusal' }, { operation: 'move', fault: 'renamed-destination' },
  ] as const)('acknowledges $operation when the shared layout writer materializes a title ($fault)', async ({ operation, fault }) => {
    const boundary = createWorkBoardArtifactBoundary();
    const baseTransport = boundary.forAccount(surface.accountId);
    const source = { ...surface, owner: { kind: 'project', projectId: 'project', layoutId: 'source' } } as const;
    const destination = { ...surface, owner: { kind: 'project', projectId: 'project', layoutId: 'destination' } } as const;
    let armed = false;
    // Lost responses, denial and concurrent writes occur at the real Artifact persistence boundary.
    const transport: typeof baseTransport = { ...baseTransport, update: async request => {
      if (!armed || request.artifactId !== buildWidgetSurfaceArtifactIdV1(source)) return baseTransport.update(request);
      if (fault === 'source-refusal') return { ok: false as const, errorCode: 'artifact_access_forbidden', error: 'artifact_access_forbidden' };
      const result = await baseTransport.update(request);
      if (fault === 'renamed-destination') await store(destination).apply({ kind: 'rename', instanceId: instance.id, displayName: 'Concurrent name' });
      if (fault === 'lost-source-ack' || fault === 'renamed-destination') throw new Error('Lost source response');
      return result;
    } };
    const definition = { v: 1 as const, id: 'definition', name: 'Release health',
      body: { kind: 'declarative' as const, document: { version: 1 as const, root: { kind: 'text' as const, text: 'Health' } } },
      inputs: { fields: [] }, inputSchema: { type: 'object' as const, additionalProperties: false },
      sizeDeclaration: { sizes: ['medium' as const], defaultSize: 'medium' as const }, provenance: { source: { kind: 'authored' as const } } };
    const instance: WidgetInstanceV1 = { v: 1, id: 'move', definition: { kind: 'inline', definition }, bindings: {},
      ...(fault === 'explicit-name' ? { displayName: 'My name' } : {}) };
    const store = (target: typeof source | typeof destination) => createWidgetSurfaceArtifactPortV1(transport, { surface: target,
      isCurrent: () => true, readTitles: async instances => new Map(instances.flatMap(instance =>
        instance.definition.kind === 'inline' ? [[instance.id, instance.definition.definition.name] as const] : [])) });
    const sourceLayout = { v: 1 as const, surface: source, items: [] };
    await transport.create({ artifactId: buildWidgetSurfaceArtifactIdV1(source),
      header: buildWidgetSurfaceArtifactHeaderV1(sourceLayout), body: JSON.stringify(sourceLayout) });
    await store(source).apply({ kind: 'add', instance });
    const empty = { v: 1 as const, surface: destination, items: [] };
    await transport.create({ artifactId: buildWidgetSurfaceArtifactIdV1(destination),
      header: buildWidgetSurfaceArtifactHeaderV1(empty), body: JSON.stringify(empty) });
    const destinationId = buildWidgetSurfaceArtifactIdV1(destination);
    boundary.rows.set(destinationId, { ...boundary.rows.get(destinationId)!, shared: true });
    const executor = createActionExecutor({ widgetAccountScope: () => surface,
      widgetSurfaceActions: { project: createWidgetAreaActionPortV1(target => store(target.owner.kind === 'project'
        && target.owner.layoutId === source.owner.layoutId ? source : destination)) },
      widgetInputs: createWidgetActionInputResolverV1({ readDescriptor: async () => definition,
        readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
        validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [] }) });
    const context = { surface: 'ui', authority: 'present_user', bypassApprovals: true } as const;
    armed = true;
    const result = operation === 'add'
      ? await executor.execute('widgets.item.add', { surface: destination, instance }, context)
      : await executor.execute('widgets.item.move', { ref: { surface: source, instanceId: instance.id },
        to: { surface: destination, index: 0 } }, context);
    const sourceInstances = flattenWidgetLayoutWidgetsV1((await store(source).read()).items);
    const destinationInstances = flattenWidgetLayoutWidgetsV1((await store(destination).read()).items);
    if (fault === 'source-refusal') {
      expect(result).toMatchObject({ ok: false, errorCode: 'widget_transfer_refused', details: { source: 'present', destination: 'absent' } });
      expect(sourceInstances.map(entry => entry.instance)).toEqual([instance]);
      expect(destinationInstances).toHaveLength(0);
      return;
    }
    if (fault === 'renamed-destination') {
      expect(result).toMatchObject({ ok: false, errorCode: 'widget_transfer_unknown', details: { source: 'absent', destination: 'present' } });
      expect(sourceInstances).toHaveLength(0);
      expect(destinationInstances.map(entry => entry.instance.displayName)).toEqual(['Concurrent name']);
      return;
    }
    expect(result).toMatchObject({ ok: true, result: { instance: { ...instance, displayName: instance.displayName ?? definition.name },
      ...(operation === 'move' ? { status: 'moved' } : {}) } });
    expect(sourceInstances).toHaveLength(operation === 'move' ? 0 : 1);
    expect(destinationInstances.map(entry => entry.instance.displayName)).toEqual([instance.displayName ?? definition.name]);
  });

  it('returns the admitted Project observation without awaiting a duplicate read and observes later edits afresh', async () => {
    const boundary = createWorkBoardArtifactBoundary();
    const target = { ...surface, owner: { kind: 'project', projectId: 'project' } } as const;
    const transport = boundary.forAccount(surface.accountId);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    let holdDuplicate = true;
    const artifact = createWidgetSurfaceArtifactPortV1({ ...transport, read: async (...args) => {
      // The Artifact network boundary answers admission, then withholds a redundant fetch.
      if (holdDuplicate && ++reads > 1) await held;
      return transport.read(...args);
    } }, { surface: target, isCurrent: () => true });
    const executor = createActionExecutor({ widgetAccountScope: () => surface,
      widgetSurfaceActions: { project: createWidgetAreaActionPortV1(() => artifact) } });
    let outcome: Awaited<ReturnType<typeof executor.execute>> | undefined;
    const pending = executor.execute('widgets.item.list', { surface: target }, { surface: 'ui' })
      .then(result => { outcome = result; });
    try {
      await expect.poll(() => outcome).toMatchObject({ ok: true, result: { state: 'missing' } });
    } finally { holdDuplicate = false; release(); await pending; }
    const instance: WidgetInstanceV1 = { v: 1, id: 'later', definition: { kind: 'builtin', id: 'count' }, bindings: {} };
    await artifact.apply({ kind: 'add', instance });
    expect(await executor.execute('widgets.item.list', { surface: target }, { surface: 'ui' }))
      .toMatchObject({ ok: true, result: { state: 'present', instances: expect.arrayContaining([expect.objectContaining({ instance })]) } });
    const row = [...boundary.rows.values()][0]!;
    boundary.rows.set(row.artifactId, { ...row, access: 'view' });
    expect(await executor.execute('widgets.item.remove', { ref: { surface: target, instanceId: instance.id } },
      { surface: 'ui', bypassApprovals: true })).toMatchObject({ ok: false, errorCode: 'widget_edit_denied' });
  });

  it('denies group placement review and execution on a view-only Project even with destination inputs', async () => {
    const boundary = createWorkBoardArtifactBoundary();
    const ownerSurface = { ...surface, accountId: 'project-owner', owner: { kind: 'project', projectId: 'shared-project' } } as const;
    const artifactId = buildWidgetSurfaceArtifactIdV1(ownerSurface);
    const target = { ...ownerSurface, artifactId };
    const layout = { v: 1 as const, surface: ownerSurface, items: [] };
    const created = await boundary.forAccount(ownerSurface.accountId).create({
      artifactId, header: buildWidgetSurfaceArtifactHeaderV1(layout), body: JSON.stringify(layout),
    });
    boundary.rows.set(artifactId, { ...created, access: 'view', shared: true });
    const viewer = boundary.forAccount(surface.accountId);
    const artifact = createWidgetSurfaceArtifactPortV1(viewer, { surface: target, isCurrent: () => true });
    const executor = createActionExecutor({
      widgetAccountScope: () => surface,
      widgetSurfaceActions: { project: createWidgetAreaActionPortV1(() => artifact) },
      widgetInputs: createWidgetActionInputResolverV1({
        readDescriptor: async ({ instance }) => readBuiltinWidgetDescriptorV1(instance.definition),
        readContext: async ({ context }) => context.widgetAreaContext?.values ?? {},
        readViewerValues: async () => ({ values: {} }),
        validateValue: async () => ({ status: 'valid' }),
        resolveOptions: async (field, input) => field.path === 'period' ? readUsagePeriodOptions(input.period) : [],
      }),
    });
    const definition = { kind: 'builtin', id: 'usage_daily' } as const;
    const child: WidgetInstanceV1 = {
      v: 1, id: 'daily', definition,
      bindings: { ...readUsagePageWidgetFollowBindingsV1(readBuiltinWidgetDescriptorV1(definition)!), metric: { kind: 'value', value: 'tokens' } },
    };
    const input = { surface: target, group: {
      kind: 'group', id: 'daily-group', width: 'full', frameStyle: 'card', dividers: 'hairline',
      children: [{ kind: 'widget', instance: child }],
    } };
    const context = {
      surface: 'ui', authority: 'present_user', bypassApprovals: true,
      widgetAreaContext: { surface: target, values: {
        period: [{ relative: '7days' }], agents: [[]], machines: [[]], projects: [[]],
        sources: [[]], session: [null], costBasis: ['auto'],
      } },
    } satisfies ActionExecutorContext;
    const refused = { ok: false, errorCode: 'widget_edit_denied' };
    expect(await executor.execute('widgets.group.add', input, context)).toMatchObject(refused);
    expect((await viewer.read(artifactId))?.revision).toEqual(created.revision);
    expect(await executor.prepare('widgets.group.add', input, context, { reviewOnly: true }))
      .toMatchObject({ kind: 'settled', result: refused });
    expect((await viewer.read(artifactId))?.revision).toEqual(created.revision);
  });

  it.each(['project', 'pluginArea', 'corePage'] as const)('removes a personal referenced widget directly on %s while confirming sole content, groups and explicit Ask', async kind => {
    const boundary = createWorkBoardArtifactBoundary();
    const target = { ...surface, owner: kind === 'project' ? { kind, projectId: 'project' }
      : kind === 'pluginArea' ? { kind, pluginId: 'example', pageId: 'overview', area: 'pinned' }
      : { kind, pageId: 'usage', area: 'main', layoutId: 'overview' } };
    const store = createWidgetSurfaceArtifactPortV1(boundary.forAccount(surface.accountId), { surface: target, isCurrent: () => true });
    const port = createWidgetAreaActionPortV1(() => store);
    const executor = createActionExecutor({ widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }),
      widgetSurfaceActions: { [kind]: port } });
    const context = { surface: 'ui', authority: 'present_user' } as const;
    const remove = (instanceId: string, extra: Partial<ActionExecutorContext> = {}) => executor.execute('widgets.item.remove', { ref: { surface: target, instanceId } }, { ...context, ...extra });
    const instance: WidgetInstanceV1 = { v: 1, id: 'reference', definition: { kind: 'builtin', id: 'count' }, bindings: {} };
    await store.apply({ kind: 'add', instance });
    expect(await remove(instance.id)).toMatchObject({ ok: true, result: { instance: null } });
    await store.apply({ kind: 'add', instance });
    const approvalContexts: readonly Partial<ActionExecutorContext>[] = [
      { actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: { 'widgets.item.remove': { approvalRequiredSurfaces: ['ui'] } } }) },
      { surface: 'agent', authority: 'account_automation' },
    ];
    for (const extra of approvalContexts) expect(await remove(instance.id, extra)).toMatchObject({
      ok: false, errorCode: extra.surface === 'agent' ? 'approvals_not_supported' : 'action_interactive_review_required',
    });
    expect(flattenWidgetLayoutWidgetsV1((await store.read()).items).filter(entry => entry.instance.id === instance.id)).toHaveLength(1);
    const inline: WidgetInstanceV1 = { ...instance, id: 'inline', definition: { kind: 'inline', definition: {
      v: 1, id: 'inline-definition', name: 'Only copy', provenance: { source: { kind: 'authored' } }, sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
      inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false },
      body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Only saved content' } } },
    } } };
    await store.apply({ kind: 'add', instance: inline });
    expect(await remove(inline.id)).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
    await store.apply({ kind: 'group_create', groupId: 'group', instanceIds: [instance.id] });
    expect(await remove('group')).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
    expect((await store.read()).items).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'group', id: 'group' }), expect.objectContaining({ kind: 'widget', instance: inline }),
    ]));
    const row = [...boundary.rows.values()][0]!;
    boundary.rows.set(row.artifactId, { ...row, shared: true });
    expect(await remove(instance.id)).toMatchObject({ ok: true, result: { instance: null } });
  });

  it.each(['home', 'workBoard'] as const)('uses the same reference-removal rule on %s and the native Home alias', async kind => {
    const boundary = createWorkBoardArtifactBoundary(kind === 'workBoard' ? [createWorkBoardV1({ id: 'board', name: 'Board' })] : []);
    const target = { ...surface, owner: kind === 'home' ? { kind } : { kind, boardId: 'board' } };
    const homeHubArtifacts = kind === 'home' ? createHomeHubArtifactPortV1(boundary.forAccount(surface.accountId), { accountId: surface.accountId }) : undefined;
    const workBoardArtifacts = kind === 'workBoard' ? createWorkBoardArtifactPortV1(boundary.transport) : undefined;
    const port = kind === 'workBoard' ? createWorkBoardWidgetActionPortV1(workBoardArtifacts!) : null;
    const instance: WidgetInstanceV1 = { v: 1, id: 'copy', definition: { kind: 'builtin', id: 'count' }, bindings: {} };
    const add = async () => homeHubArtifacts
      ? homeHubArtifacts.apply({ kind: 'widget_add', instance })
      : port!.apply(target, { kind: 'add', instance }, { surface: 'ui' });
    const executor = createActionExecutor({ widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }),
      homeHubArtifacts, workBoardArtifacts });
    const context = { surface: 'ui', authority: 'present_user' } as const;
    await add();
    expect(await executor.execute('widgets.item.remove', { ref: { surface: target, instanceId: instance.id } }, context))
      .toMatchObject({ ok: true, result: { instance: null } });
    if (homeHubArtifacts) {
      await add();
      expect(await executor.execute('home.hub.layout.update', { intent: { kind: 'widget_remove', instanceId: instance.id } }, context)).toMatchObject({ ok: true });
      expect(flattenWidgetLayoutWidgetsV1((await homeHubArtifacts.read()).items).filter(entry => entry.instance.id === instance.id)).toHaveLength(0);
      await add();
      expect(await executor.execute('home.hub.layout.update', { intent: { kind: 'remove', instanceId: instance.id } }, context)).toMatchObject({ ok: true });
      await add();
      const actionsSettings = normalizeActionsSettingsV1({ v: 1, actions: { 'home.hub.layout.update': { approvalRequiredSurfaces: ['ui'] } } });
      expect(await executor.execute('home.hub.layout.update', { intent: { kind: 'widget_remove', instanceId: instance.id } }, { ...context, actionsSettings }))
        .toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
      expect(await executor.execute('home.hub.layout.update', { intent: { kind: 'widget_remove', instanceId: instance.id } }, { surface: 'agent', authority: 'account_automation' }))
        .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    }
  });

  it('refuses a Session-target credential for Account fragments before opening the Artifact port', async () => {
    const executor = createActionExecutor({ widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }) });
    const grant = ApiTokenGrantV1Schema.parse({ v: 1, actions: { families: ['widgets'], ids: [] },
      targets: { sessions: ['session'], machines: [] }, approve: false, origins: [], models: null, permissionModes: null, create: null });
    expect(await executor.execute('widgets.fragment.list', { account: { serverId: surface.serverId, accountId: surface.accountId } },
      { surface: 'mcp', defaultSessionId: 'session', serverId: surface.serverId,
        externalActionCredential: { accountId: surface.accountId, principalId: 'principal', credentialId: 'credential', grant } }))
      .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
  });
  it('advertises closed group mutations with the existing consequential approval policy', () => {
    for (const operation of ['create', 'ungroup', 'set', 'inputs.set']) {
      const name = `widgets.group.${operation}`;
      const admitted = ActionIdSchema.safeParse(name);
      expect(admitted.success, name).toBe(true);
      if (!admitted.success) continue;
      const spec = getActionSpec(admitted.data);
      expect(spec.surfaces).toMatchObject({ ui: true, agent: true, mcp: true, cli: true });
      expect(spec.inputSchema.safeParse({ surface, unexpected: true }).success).toBe(false);
      expect(isApprovalRequiredByActionsSettings(admitted.data, normalizeActionsSettingsV1({ v: 1 }),
        { surface: 'agent', authority: 'account_automation' })).toBe(true);
    }
  });
  it('creates and edits groups through the real area Artifact while preserving child placement options', async () => {
    const boundary = createWorkBoardArtifactBoundary();
    const area = { ...surface, owner: { kind: 'pluginArea', pluginId: 'example', pageId: 'page', area: 'main' } } as const;
    const artifact = createWidgetSurfaceArtifactPortV1(boundary.forAccount(surface.accountId), { surface: area, isCurrent: () => true });
    for (const id of ['a', 'b']) await artifact.apply({ kind: 'add', instance: { v: 1, id,
      definition: { kind: 'builtin', id: 'session_summary' }, bindings: {} }, size: 'small', frameStyle: 'plain' });
    const executor = createActionExecutor({ widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }),
      widgetSurfaceActions: { pluginArea: createWidgetAreaActionPortV1(() => artifact) } });
    const context = { surface: 'mcp', bypassApprovals: true } as const;
    const groupRef = { surface: area, instanceId: 'group' };
    expect(await executor.execute('widgets.group.create', { surface: area, groupId: 'group', instanceIds: ['a', 'b'] }, context))
      .toMatchObject({ ok: true, result: { ref: groupRef, instance: null, item: { kind: 'group', id: 'group', frameStyle: 'card', dividers: 'hairline' } } });
    expect(await executor.execute('widgets.item.rename', { ref: groupRef, displayName: 'Checks' }, context)).toMatchObject({ ok: true });
    expect(await executor.execute('widgets.item.size.set', { ref: groupRef, width: 'half' }, context)).toMatchObject({ ok: true });
    expect(await executor.execute('widgets.group.inputs.set', { ref: groupRef, bindings: { project: { kind: 'context', slot: 'project' } } }, context)).toMatchObject({ ok: true });
    expect(await executor.execute('widgets.item.list', { surface: area }, context)).toMatchObject({ ok: true, result: {
      items: [{ kind: 'group', id: 'group', title: 'Checks', width: 'half', context: { project: { kind: 'context', slot: 'project' } } }],
    } });
    expect(await executor.execute('widgets.group.ungroup', { ref: groupRef }, context)).toMatchObject({ ok: true });
    expect(await executor.execute('widgets.item.list', { surface: area }, context)).toMatchObject({ ok: true, result: {
      items: [{ kind: 'widget', instance: { id: 'a' }, frameStyle: 'plain' }, { kind: 'widget', instance: { id: 'b' }, frameStyle: 'plain' }],
    } });
  });
  it.each(['main', 'session'])('adds, validates, and restores declared plugin followers through headless Usage %s Actions', async areaName => {
    const boundary = createWorkBoardArtifactBoundary();
    const baseArea = { ...surface, owner: { kind: 'corePage', pageId: 'usage', area: areaName } } as const;
    const area = { ...baseArea, owner: { ...baseArea.owner, layoutId: 'plugin-usage' } } as const;
    const transport = { ...boundary.forAccount(surface.accountId), list: boundary.transport.list, delete: boundary.transport.delete };
    await createWidgetAreaLayoutArtifactPortV1(transport, { surface: baseArea, isCurrent: () => true })
      .create({ layoutId: area.owner.layoutId, name: 'Plugin Usage' });
    const artifact = createWidgetSurfaceArtifactPortV1(transport, { surface: area, isCurrent: () => true });
    const definition = { kind: 'installed', surface: { pluginId: 'example.usage', localId: 'spend' } } as const;
    const descriptor = { inputs: { fields: [{ path: 'query.period', title: 'Period', widget: 'select', required: true,
      inputType: { hostType: 'usageQuery', field: 'period' }, contextMode: 'follow' },
      { path: 'query.agents', title: 'Agents', widget: 'text_list', listSeparator: 'newline', required: true, contextMode: 'follow' },
      { path: 'query.metric', title: 'Metric', widget: 'text', contextMode: 'own' }] },
      sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' } } as const;
    const executor = createActionExecutor({
      widgetAccountScope: () => surface,
      widgetSurfaceActions: { corePage: createWidgetAreaActionPortV1(() => artifact) },
      widgetInputs: createWidgetActionInputResolverV1({
        readDescriptor: async ({ instance }) => instance.definition.kind === 'installed' ? descriptor : null,
        readContext: async () => ({ period: [{ relative: '7days' }], agents: [[]] }), readViewerValues: async () => ({ values: {} }),
        validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [],
      }),
    });
    const context = { surface: 'mcp', bypassApprovals: true } as const;
    const follow = { 'query.period': { kind: 'context', slot: 'period' }, 'query.agents': { kind: 'context', slot: 'agents' } } as const;
    const instance = { v: 1, id: 'spend', definition, bindings: { ...follow,
      'query.metric': { kind: 'value', value: 'cost' } } } as const satisfies WidgetInstanceV1;
    const ref = { surface: area, instanceId: instance.id };
    expect(await executor.execute('widgets.item.add', { surface: area, instance }, context)).toMatchObject({ ok: true });
    expect(await executor.execute('widgets.item.inputs.validate', { ref, bindings: instance.bindings }, context))
      .toMatchObject({ ok: true, result: { status: 'ready' } });
    expect(await executor.execute('widgets.item.inputs.set', { ref,
      bindings: { 'query.period': { kind: 'value', value: { relative: 'today' } } }, paths: ['query.period'] }, context)).toMatchObject({ ok: true });
    expect(await executor.execute('widgets.item.inputs.reset', { ref, paths: ['query.period'] }, context)).toMatchObject({ ok: true });
    expect(await executor.execute('widgets.item.inputs.get', { ref }, context))
      .toMatchObject({ ok: true, result: { bindings: instance.bindings } });
    expect(await executor.execute('widgets.item.inputs.reset', { ref, paths: ['query.metric'] }, context)).toMatchObject({ ok: true });
    expect(await executor.execute('widgets.item.inputs.get', { ref }, context))
      .toEqual({ ok: true, result: { ref, bindings: follow } });
    expect(await executor.execute('widgets.item.inputs.set', { ref,
      bindings: { 'query.period': { kind: 'value', value: { relative: 'today' } } }, paths: ['query.period'] }, context)).toMatchObject({ ok: true });
    expect(await executor.execute('widgets.item.inputs.reset', { ref }, context)).toMatchObject({ ok: true });
    expect(await executor.execute('widgets.item.inputs.get', { ref }, context))
      .toEqual({ ok: true, result: { ref, bindings: follow } });
  });

  it('clears a Machine Session address without binding it to the Usage Session ID', async () => {
    const boundary = createWorkBoardArtifactBoundary();
    const baseArea = { ...surface, owner: { kind: 'corePage', pageId: 'usage', area: 'main' } } as const;
    const area = { ...baseArea, owner: { ...baseArea.owner, layoutId: 'machine-on-usage' } } as const;
    const transport = { ...boundary.forAccount(surface.accountId), list: boundary.transport.list, delete: boundary.transport.delete };
    await createWidgetAreaLayoutArtifactPortV1(transport, { surface: baseArea, isCurrent: () => true })
      .create({ layoutId: area.owner.layoutId, name: 'Machine on Usage' });
    const artifact = createWidgetSurfaceArtifactPortV1(transport, { surface: area, isCurrent: () => true });
    const scope = { kind: 'value', value: 'session' } as const;
    const instance = { v: 1, id: 'consumers', definition: { kind: 'builtin', id: 'machine_top_consumers' }, bindings: {
      scope, session: { kind: 'value', value: { serverId: surface.serverId, sessionId: 'machine-session' } },
    } } as const satisfies WidgetInstanceV1;
    await artifact.apply({ kind: 'add', instance });
    const executor = createActionExecutor({
      widgetAccountScope: () => surface,
      widgetSurfaceActions: { corePage: createWidgetAreaActionPortV1(() => artifact) },
    });
    const context = { surface: 'mcp', bypassApprovals: true } as const;
    const ref = { surface: area, instanceId: instance.id };
    expect(await executor.execute('widgets.item.inputs.reset', { ref, paths: ['session'] }, context)).toMatchObject({ ok: true });
    expect(await executor.execute('widgets.item.inputs.get', { ref }, context))
      .toEqual({ ok: true, result: { ref, bindings: { scope } } });
  });

  it('refuses to reset installed inputs when the Artifact has a different definition at the same instance ID', async () => {
    const boundary = createWorkBoardArtifactBoundary();
    const baseArea = { ...surface, owner: { kind: 'corePage', pageId: 'usage', area: 'main' } } as const;
    const area = { ...baseArea, owner: { ...baseArea.owner, layoutId: 'usage-replacement' } } as const;
    const transport = { ...boundary.forAccount(surface.accountId), list: boundary.transport.list, delete: boundary.transport.delete };
    await createWidgetAreaLayoutArtifactPortV1(transport, { surface: baseArea, isCurrent: () => true })
      .create({ layoutId: area.owner.layoutId, name: 'Usage replacement' });
    const artifact = createWidgetSurfaceArtifactPortV1(transport, { surface: area, isCurrent: () => true });
    const instance = { v: 1, id: 'same-id', definition: { kind: 'installed', surface: { pluginId: 'example.usage', localId: 'follower' } },
      bindings: { 'query.period': { kind: 'value', value: { relative: 'today' } } },
    } as const satisfies WidgetInstanceV1;
    const replacement = { ...instance, definition: { ...instance.definition, surface: { ...instance.definition.surface, localId: 'owned' } },
      bindings: { 'query.period': { kind: 'value', value: { relative: 'last7d' } } },
    } as const satisfies WidgetInstanceV1;
    await artifact.apply({ kind: 'add', instance });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const executor = createActionExecutor({
      widgetAccountScope: () => surface,
      widgetSurfaceActions: { corePage: createWidgetAreaActionPortV1(() => artifact) },
      widgetInputs: createWidgetActionInputResolverV1({
        readDescriptor: async () => {
          entered.resolve();
          await release.promise;
          return { inputs: { fields: [{ path: 'query.period', title: 'Period', widget: 'select',
            inputType: { hostType: 'usageQuery', field: 'period' }, contextMode: 'follow' }] } };
        },
        readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
        validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [],
      }),
    });
    const context = { surface: 'mcp', bypassApprovals: true } as const;
    const ref = { surface: area, instanceId: instance.id };
    const reset = executor.execute('widgets.item.inputs.reset', { ref, paths: ['query.period'] }, context);
    expect(await Promise.race([entered.promise.then(() => 'descriptor'), reset.then(() => 'settled')])).toBe('descriptor');
    try {
      await artifact.apply({ kind: 'remove', instanceId: instance.id });
      await artifact.apply({ kind: 'add', instance: replacement });
    } finally {
      release.resolve();
    }
    expect.soft(await reset).toMatchObject({ ok: false, errorCode: 'widget_instance_changed' });
    expect(await executor.execute('widgets.item.inputs.get', { ref }, context))
      .toEqual({ ok: true, result: { ref, bindings: replacement.bindings } });
  });

  it('only stores explicit group inputs and refuses a change that invalidates a following child', async () => {
    const boundary = createWorkBoardArtifactBoundary();
    const baseArea = { ...surface, owner: { kind: 'corePage', pageId: 'usage', area: 'main' } } as const;
    const area = { ...baseArea, owner: { ...baseArea.owner, layoutId: 'qa-copy' } } as const;
    const transport = { ...boundary.forAccount(surface.accountId), list: boundary.transport.list, delete: boundary.transport.delete };
    const layouts = createWidgetAreaLayoutArtifactPortV1(transport, { surface: baseArea, isCurrent: () => true });
    await layouts.create({ layoutId: area.owner.layoutId, name: 'QA copy' });
    const artifact = createWidgetSurfaceArtifactPortV1(transport, { surface: area, isCurrent: () => true });
    const definition = { kind: 'builtin', id: 'usage_daily' } as const;
    const child = {
      v: 1, id: 'daily', displayName: 'Daily', definition,
      bindings: { ...readUsagePageWidgetFollowBindingsV1(readBuiltinWidgetDescriptorV1(definition)!), metric: { kind: 'value', value: 'tokens' } },
    } as const satisfies WidgetInstanceV1;
    await artifact.apply({ kind: 'add', instance: child });

    const widgetInputs = createWidgetActionInputResolverV1({
      readDescriptor: async ({ instance }) => readBuiltinWidgetDescriptorV1(instance.definition),
      readContext: async () => ({ period: [{ relative: '7days' }], agents: [[]], machines: [[]], projects: [[]],
        sources: [[]], session: [null], costBasis: ['auto'] }),
      readViewerValues: async () => ({ values: {} }),
      validateValue: async () => ({ status: 'valid' }),
    });
    const executor = createActionExecutor({
      widgetAccountScope: () => surface,
      widgetSurfaceActions: { corePage: createWidgetAreaActionPortV1(() => artifact) },
      widgetInputs,
    });
    const context = { surface: 'mcp', bypassApprovals: true } as const;
    const ref = { surface: area, instanceId: 'usage-group' };
    expect(await executor.execute('widgets.group.create', { surface: area, groupId: ref.instanceId, instanceIds: [child.id] }, context))
      .toMatchObject({ ok: true });
    const bindings = { period: { kind: 'value', value: { relative: 'today' } } } as const;
    const invalid = { period: { kind: 'value', value: { relative: 'qa-invalid-period' } } } as const;
    const resolve = (groupBindings: typeof bindings | typeof invalid) => widgetInputs.resolve({
      ref: { surface: area, instanceId: child.id }, instance: child, context, groupBindings, admission: 'configuration',
    });
    expect(await resolve(bindings)).toMatchObject({ status: 'ready', input: { period: { relative: 'today' } } });
    expect(await resolve(invalid)).toMatchObject({ status: 'invalid' });
    expect(await executor.execute('widgets.group.inputs.set', { ref, bindings }, context)).toMatchObject({ ok: true });
    const readGroup = async () => {
      const read = await executor.execute('widgets.item.list', { surface: area }, context);
      const layout = WidgetInstanceActionOutputSchemasV1['widgets.item.list'].parse(read.ok ? read.result : null);
      return layout.items?.[0];
    };
    const saved = await readGroup();
    expect(saved).toMatchObject({ kind: 'group', children: [{ instance: child }] });
    expect(saved?.kind === 'group' && saved.context).toEqual(bindings);

    expect(await executor.execute('widgets.group.inputs.set', { ref, bindings: invalid }, context)).toMatchObject({
      ok: false, errorCode: 'widget_inputs_invalid', details: { blockingChildId: child.id, status: 'invalid' },
    });
    expect(await readGroup()).toEqual(saved);
  });

  it.each([false, true])('validates supplied inputs on a stock Overview copy (mounted: %s)', async mounted => {
    const boundary = createWorkBoardArtifactBoundary();
    const base = { ...surface, owner: { kind: 'corePage', pageId: 'usage', area: 'main' } } as const;
    const fromSurface = { ...base, owner: { ...base.owner, layoutId: 'overview' } } as const;
    const copy = { ...base, owner: { ...base.owner, layoutId: 'qa-overview-copy' } } as const;
    const transport = { ...boundary.forAccount(surface.accountId), list: boundary.transport.list, delete: boundary.transport.delete };
    const presets = createUsageWidgetPresets();
    const layouts = createWidgetAreaLayoutArtifactPortV1(transport, { surface: base, presets, isCurrent: () => true });
    await layouts.create({ layoutId: copy.owner.layoutId, name: 'QA Overview copy', fromSurface });
    const artifact = createWidgetSurfaceArtifactPortV1(transport, { surface: copy, presets, isCurrent: () => true });
    const [group] = (await artifact.read()).items;
    if (group?.kind !== 'group') throw new Error('Expected the stock Overview group');
    const child = group.children.find(({ instance }) => instance.definition.kind === 'builtin' && instance.definition.id === 'usage_daily')!.instance;
    const widgetInputs = createWidgetActionInputResolverV1({
      readDescriptor: async ({ instance }) => readBuiltinWidgetDescriptorV1(instance.definition),
      readContext: async () => mounted ? { period: [{ relative: '7days' }], agents: [[]], machines: [[]], projects: [[]],
        sources: [[]], session: [null], costBasis: ['auto'] } : {},
      readViewerValues: async () => ({ values: {} }),
      validateValue: async () => ({ status: 'valid' }),
      resolveOptions: async (field, input) => field.path === 'period' ? readUsagePeriodOptions(input.period) : [],
    });
    const executor = createActionExecutor({ widgetAccountScope: () => surface,
      widgetSurfaceActions: { corePage: createWidgetAreaActionPortV1(() => artifact) }, widgetInputs });
    const context = { surface: 'mcp', bypassApprovals: true } as const;
    const groupRef = { surface: copy, instanceId: group.id };
    const childRef = { surface: copy, instanceId: child.id };
    const validPeriod = { kind: 'value', value: { relative: 'today' } } as const;
    const invalidPeriod = { kind: 'value', value: { relative: 'qa-invalid-period' } } as const;
    const missingPeriod = { kind: 'context', slot: 'unprovided-period' } as const;
    const groupEdit = (period: typeof validPeriod | typeof invalidPeriod | typeof missingPeriod) =>
      executor.execute('widgets.group.inputs.set', { ref: groupRef, bindings: { period } }, context);

    const before = await artifact.read();
    const updatesBefore = boundary.updates.length;
    expect(await groupEdit(invalidPeriod)).toMatchObject({ ok: false, errorCode: 'widget_inputs_invalid',
      details: { blockingChildId: child.id, status: 'invalid' } });
    expect(await groupEdit(missingPeriod)).toMatchObject({ ok: false, errorCode: 'widget_inputs_invalid',
      details: { blockingChildId: child.id, status: 'selection_required' } });
    expect(boundary.updates).toHaveLength(updatesBefore);
    expect(await artifact.read()).toEqual(before);
    expect(await groupEdit(validPeriod)).toMatchObject({ ok: true });
    const [savedGroup] = (await artifact.read()).items;
    expect(savedGroup?.kind === 'group' && savedGroup.context).toEqual({ period: validPeriod });

    const singleEdit = (period: typeof validPeriod | typeof invalidPeriod | typeof missingPeriod) =>
      executor.execute('widgets.item.inputs.set', { ref: childRef, bindings: { ...child.bindings, period } }, context);
    const beforeSingle = await artifact.read();
    const updatesBeforeSingle = boundary.updates.length;
    expect(await singleEdit(invalidPeriod)).toMatchObject({ ok: false, errorCode: 'widget_inputs_invalid', details: { status: 'invalid' } });
    expect(await singleEdit(missingPeriod)).toMatchObject({ ok: false, errorCode: 'widget_inputs_invalid', details: { status: 'selection_required' } });
    expect(boundary.updates).toHaveLength(updatesBeforeSingle);
    expect(await artifact.read()).toEqual(beforeSingle);
    expect(await singleEdit(validPeriod)).toMatchObject({ ok: true });
    const after = await artifact.read();
    expect(flattenWidgetLayoutWidgetsV1(after.items).find(item => item.instance.id === child.id)?.instance.bindings.period).toEqual(validPeriod);

    const execution = { ref: childRef, context };
    const expectedExecution = mounted
      ? { status: 'ready', input: { period: validPeriod.value, agents: [] } }
      : { status: 'selection_required', fields: expect.arrayContaining([{ path: 'agents', status: 'selection_required', reasonCode: 'widget_context_missing' }]) };
    expect(await widgetInputs.resolve({ ...execution, instance: child, groupBindings: { period: validPeriod } })).toMatchObject(expectedExecution);
    expect(await widgetInputs.resolve({ ...execution, instance: { ...child, bindings: { ...child.bindings, period: validPeriod } } }))
      .toMatchObject(expectedExecution);
  });

  it.each(['group_inputs', 'group_create', 'group_add'] as const)('admits the same group inputs through Home and widget Actions (%s)', async kind => {
    const boundary = createWorkBoardArtifactBoundary();
    const homeHubArtifacts = createHomeHubArtifactPortV1(boundary.forAccount(surface.accountId), { accountId: surface.accountId });
    const definition = { kind: 'builtin', id: 'usage_daily' } as const;
    const child: WidgetInstanceV1 = {
      v: 1, id: 'home-daily', definition,
      bindings: { ...readUsagePageWidgetFollowBindingsV1(readBuiltinWidgetDescriptorV1(definition)!), metric: { kind: 'value', value: 'tokens' } },
    };
    const groupId = 'home-group';
    if (kind !== 'group_add') await homeHubArtifacts.apply({ kind: 'widget_add', instance: child });
    if (kind === 'group_inputs') await homeHubArtifacts.apply({ kind: 'group_create', groupId, instanceIds: [child.id] });
    const widgetInputs = createWidgetActionInputResolverV1({
      readDescriptor: async ({ instance }) => readBuiltinWidgetDescriptorV1(instance.definition),
      readContext: async () => ({ period: [{ relative: '7days' }], agents: [[]], machines: [[]], projects: [[]],
        sources: [[]], session: [null], costBasis: ['auto'] }),
      readViewerValues: async () => ({ values: {} }),
      validateValue: async () => ({ status: 'valid' }),
    });
    const executor = createActionExecutor({ widgetAccountScope: () => surface, homeHubArtifacts, widgetInputs });
    const context = { surface: 'mcp', bypassApprovals: true } as const;
    const groupBindings = (relative: string) => ({ period: { kind: 'value', value: { relative } } } as const);
    const buildGroup = (bindings: ReturnType<typeof groupBindings>) => ({
      kind: 'group', id: groupId, width: 'full', frameStyle: 'card', dividers: 'hairline', context: bindings,
      children: [{ kind: 'widget', instance: child }],
    });
    const attempts = (bindings: ReturnType<typeof groupBindings>) => {
      switch (kind) {
        case 'group_inputs': return [
          () => executor.execute('home.hub.layout.update', { intent: { kind, instanceId: groupId, bindings } }, context),
          () => executor.execute('widgets.group.inputs.set', { ref: { surface, instanceId: groupId }, bindings }, context),
        ];
        case 'group_create': return [
          () => executor.execute('home.hub.layout.update', { intent: { kind, groupId, instanceIds: [child.id], context: bindings } }, context),
          () => executor.execute('widgets.group.create', { surface, groupId, instanceIds: [child.id], context: bindings }, context),
        ];
        case 'group_add': return [
          () => executor.execute('home.hub.layout.update', { intent: { kind, group: buildGroup(bindings) } }, context),
          () => executor.execute('widgets.group.add', { surface, group: buildGroup(bindings) }, context),
        ];
      }
    };
    const before = await homeHubArtifacts.read();
    const persistedBefore = [...boundary.rows];
    const [homeInvalid, widgetInvalid] = attempts(groupBindings('qa-invalid-period'));
    const refused = {
      ok: false, errorCode: 'widget_inputs_invalid', details: { blockingChildId: child.id, status: 'invalid' },
    };
    expect(await homeInvalid!()).toMatchObject(refused);
    expect(await widgetInvalid!()).toMatchObject(refused);
    expect([...boundary.rows]).toEqual(persistedBefore);
    expect(await homeHubArtifacts.read()).toEqual(before);

    const valid = groupBindings('today');
    const [homeValid] = attempts(valid);
    expect(await homeValid!()).toMatchObject({ ok: true, result: { layout: { items: expect.arrayContaining([
      expect.objectContaining({ kind: 'group', id: groupId, context: valid, children: [expect.objectContaining({ instance: child })] }),
    ]) } } });
    expect(await executor.execute('home.hub.layout.update', { intent: { kind: 'visibility', sectionId: 'reviews', hidden: true } }, context))
      .toMatchObject({ ok: true });
    const after = await homeHubArtifacts.read();
    expect(after.hidden).toContain('reviews');
    expect(after.items.find(item => item.kind === 'group' && item.id === groupId)).toMatchObject({ context: valid });
  });

  it('identifies the new blocking field without dropping the pre-existing issue', async () => {
    const boundary = createWorkBoardArtifactBoundary();
    const homeHubArtifacts = createHomeHubArtifactPortV1(boundary.forAccount(surface.accountId), { accountId: surface.accountId });
    const child: WidgetInstanceV1 = {
      v: 1, id: 'multi-input-child', definition: { kind: 'builtin', id: 'count' },
      bindings: { first: { kind: 'context', slot: 'absent' }, second: { kind: 'context', slot: 'group-budget' } },
    };
    const groupId = 'repair-group';
    await homeHubArtifacts.apply({ kind: 'widget_add', instance: child });
    await homeHubArtifacts.apply({ kind: 'group_create', groupId, instanceIds: [child.id] });
    const widgetInputs = createWidgetActionInputResolverV1({
      readDescriptor: async () => ({
        inputs: { fields: [
          { path: 'first', title: 'First', widget: 'text', required: true },
          { path: 'second', title: 'Budget', widget: 'integer', required: true },
        ] },
        inputSchema: {
          type: 'object', properties: { first: { type: 'string' }, second: { type: 'integer' } },
          required: ['first', 'second'],
        },
      }),
      readContext: async () => ({ 'group-budget': [10] }),
      readViewerValues: async () => ({ values: {} }),
      validateValue: async () => ({ status: 'valid' }),
    });
    const executor = createActionExecutor({ widgetAccountScope: () => surface, homeHubArtifacts, widgetInputs });
    const before = await homeHubArtifacts.read();
    const result = await executor.execute('widgets.group.inputs.set', {
      ref: { surface, instanceId: groupId }, bindings: { 'group-budget': { kind: 'context', slot: 'unavailable-budget' } },
    }, { surface: 'mcp', bypassApprovals: true });
    expect(result).toMatchObject({ ok: false, errorCode: 'widget_inputs_invalid', details: {
      blockingChildId: child.id, fields: [
        { path: 'first', status: 'selection_required' },
        { path: 'second', status: 'selection_required' },
      ],
    } });
    expect(await homeHubArtifacts.read()).toEqual(before);
    expect(result).toMatchObject({ details: { blockingFieldPath: 'second' } });
  });

  it('restores a saved group unchanged when its option has left the inventory', async () => {
    const boundary = createWorkBoardArtifactBoundary();
    const baseArea = { ...surface, owner: { kind: 'corePage', pageId: 'usage', area: 'main' } } as const;
    const area = { ...baseArea, owner: { ...baseArea.owner, layoutId: 'overview' } } as const;
    const transport = { ...boundary.forAccount(surface.accountId), list: boundary.transport.list, delete: boundary.transport.delete };
    const presets = [{ id: 'overview', name: 'Overview', items: [] }];
    const layouts = createWidgetAreaLayoutArtifactPortV1(transport, { surface: baseArea, presets, isCurrent: () => true });
    const artifact = createWidgetSurfaceArtifactPortV1(transport, { surface: area, presets, isCurrent: () => true });
    const definition = { kind: 'builtin', id: 'usage_daily' } as const;
    const child: WidgetInstanceV1 = {
      v: 1, id: 'undo-daily', definition,
      bindings: { ...readUsagePageWidgetFollowBindingsV1(readBuiltinWidgetDescriptorV1(definition)!), metric: { kind: 'value', value: 'tokens' } },
    };
    await artifact.apply({ kind: 'add', instance: child });
    await artifact.apply({ kind: 'group_create', groupId: 'undo-group', instanceIds: [child.id] });
    let todayAvailable = true;
    const widgetInputs = createWidgetActionInputResolverV1({
      readDescriptor: async ({ instance }) => readBuiltinWidgetDescriptorV1(instance.definition),
      readContext: async () => ({ period: [{ relative: '7days' }], agents: [[]], machines: [[]], projects: [[]],
        sources: [[]], session: [null], costBasis: ['auto'] }),
      readViewerValues: async () => ({ values: {} }),
      validateValue: async (field, value) =>
        field.path === 'period' && !todayAvailable && typeof value === 'object' && value !== null &&
          'relative' in value && value.relative === 'today'
          ? { status: 'invalid', reasonCode: 'widget_input_option_unavailable' } : { status: 'valid' },
    });
    const executor = createActionExecutor({
      widgetAccountScope: () => surface, widgetSurfaceActions: { corePage: createWidgetAreaActionPortV1(() => artifact) }, widgetInputs,
      widgetAreaLayouts: {
        list: () => layouts.list(), create: args => layouts.create(args), rename: args => layouts.rename(args),
        delete: args => layouts.delete(args), reorder: args => layouts.reorder(args),
        reset: args => artifact.resetPreset(args.expectedRevision), undo: capture => artifact.undoReset(capture),
      },
    });
    const context = { surface: 'mcp', bypassApprovals: true } as const;
    const period = { kind: 'value', value: { relative: 'today' } } as const;
    expect(await executor.execute('widgets.group.inputs.set', {
      ref: { surface: area, instanceId: 'undo-group' }, bindings: { period },
    }, context)).toMatchObject({ ok: true });
    const saved = await artifact.read();
    const undo = (await artifact.resetPreset()).undo!;
    expect(undo.previousLayout).toEqual(saved);

    todayAvailable = false;
    const writesBeforeUndo = boundary.updates.length;
    expect(await executor.execute('widgets.area.layout.undo', { capture: undo }, context)).toMatchObject({
      ok: true, result: { layout: saved },
    });
    expect(boundary.updates.length - writesBeforeUndo).toBe(1);
    expect(await artifact.read()).toEqual(saved);
  });

  it('retains a WorkBoard private-input refusal on Add without reporting an unknown commit', async () => {
    const boundary = createWorkBoardArtifactBoundary([createWorkBoardV1({ id: 'shared', name: 'Shared' })]);
    const row = boundary.rows.get('shared')!;
    boundary.rows.set('shared', { ...row, ownerAccountId: surface.accountId, access: 'edit', shared: true });
    const board = { ...surface, owner: { kind: 'workBoard', boardId: 'shared' } } as const;
    const executor = createActionExecutor({ widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }),
      workBoardArtifacts: createWorkBoardArtifactPortV1(boundary.transport),
      widgetInputs: createWidgetActionInputResolverV1({ readDescriptor: async () => ({ sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
        inputs: { fields: [{ path: 'connection', title: 'Connection', widget: 'json' }] }, inputSchema: { type: 'object', properties: { connection: { type: 'object' } } } }),
        readContext: async () => ({}), readViewerValues: async () => ({ values: {} }), validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [] }) });
    expect(await executor.execute('widgets.item.add', { surface: board, instance: { v: 1, id: 'private', definition: { kind: 'builtin', id: 'count' },
      bindings: { connection: { kind: 'value', value: { service: { pluginId: 'acme.cloud', localId: 'service' }, accountId: 'private' } } } } },
      { surface: 'mcp', bypassApprovals: true })).toMatchObject({ ok: false, errorCode: 'widget_private_connection_selection' });
    expect(boundary.rows.get('shared')).toEqual({ ...row, ownerAccountId: surface.accountId, access: 'edit', shared: true });
  });
  it('retains a known shared-content refusal on Add without reporting an unknown commit', async () => {
    const boundary = createWorkBoardArtifactBoundary();
    const project = { ...surface, owner: { kind: 'project', projectId: 'shared' } } as const;
    const accountTransport = boundary.forAccount(surface.accountId);
    const transport = { ...accountTransport, read: async (...args: Parameters<typeof accountTransport.read>) => {
      const row = await accountTransport.read(...args); return row ? { ...row, access: 'edit' as const, shared: true } : null;
    } };
    const artifact = createWidgetSurfaceArtifactPortV1(transport, { surface: project, isCurrent: () => true });
    await artifact.apply({ kind: 'add', instance: { v: 1, id: 'public', definition: { kind: 'builtin', id: 'count' }, bindings: {} } });
    const before = [...boundary.rows.values()][0]!;
    const executor = createActionExecutor({ widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }),
      widgetSurfaceActions: { project: createWidgetAreaActionPortV1(() => artifact) },
      widgetInputs: createWidgetActionInputResolverV1({ readDescriptor: async () => ({ sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
        inputs: { fields: [{ path: 'connection', title: 'Connection', widget: 'json' }] }, inputSchema: { type: 'object', properties: { connection: { type: 'object' } } } }), readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
        validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [] }) });
    expect(await executor.execute('widgets.item.add', { surface: project,
      instance: { v: 1, id: 'private', definition: { kind: 'builtin', id: 'count' }, bindings: { connection: { kind: 'value',
        value: { service: { pluginId: 'acme.cloud', localId: 'service' }, accountId: 'private' } } } } },
      { surface: 'mcp', bypassApprovals: true })).toMatchObject({ ok: false, errorCode: 'widget_shared_input_forbidden' });
    expect([...boundary.rows.values()][0]).toEqual(before);
  });
  it('creates, renames, reorders and deletes exact dashboard documents through real Artifact CAS', async () => {
    const boundary = createWorkBoardArtifactBoundary();
    const project = { ...surface, owner: { kind: 'project', projectId: 'source-free' } } as const;
    const transport = { ...boundary.forAccount(surface.accountId), delete: boundary.transport.delete,
      list: async (options: Parameters<typeof boundary.transport.list>[0]) => {
        const page = await boundary.transport.list(options);
        return { ...page, items: page.items.map(item => ({ ...item, bodyVersion: boundary.rows.get(item.artifactId)!.revision.bodyVersion })) };
      } };
    const resolve = (target: typeof project | import('../widgets/widgetInstanceV1.js').WidgetSurfaceRefV1) => createWidgetAreaLayoutArtifactPortV1(transport, { surface: target, isCurrent: () => true });
    const executor = createActionExecutor({ widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }),
      widgetSurfaceActions: { project: createWidgetAreaActionPortV1(target => createWidgetSurfaceArtifactPortV1(transport, { surface: target, isCurrent: () => true })) },
      widgetAreaLayouts: {
        reset: (args, _context, signal) => createWidgetSurfaceArtifactPortV1(transport, { surface: args.surface, isCurrent: () => true }).resetPreset(args.expectedRevision, signal),
        undo: (capture, _context, signal) => createWidgetSurfaceArtifactPortV1(transport, { surface: capture.surface, isCurrent: () => true }).undoReset(capture, signal),
        list: (args, _context, signal) => resolve(args.surface).list(signal),
        create: (args, _context, signal) => resolve(args.surface).create(args, signal),
        rename: (args, _context, signal) => resolve(args.surface).rename(args, signal),
        delete: (args, _context, signal) => resolve(args.surface).delete(args, signal),
        reorder: (args, _context, signal) => resolve(args.surface).reorder(args, signal),
      } });
    const context = { surface: 'mcp', bypassApprovals: true } as const;
    const execute = (operation: string, input: unknown) => executor.execute(`widgets.area.layout.${operation}` as ActionId, input, context);
    expect(await execute('list', { surface: project })).toMatchObject({ ok: true, result: { layouts: [{ isDefault: true, revision: null }] } });
    expect(boundary.rows.size).toBe(0);
    expect(await execute('create', { surface: project, layoutId: 'release', name: 'Release' })).toMatchObject({ ok: true, result: { name: 'Release', isDefault: false } });
    const named = { ...project, owner: { ...project.owner, layoutId: 'release' } };
    const port = resolve(project);
    const first = (await port.list()).find(item => !item.isDefault)!;
    expect(await execute('rename', { surface: named, name: 'Shipping', expectedRevision: first.revision })).toMatchObject({ ok: true, result: { artifactId: first.artifactId, name: 'Shipping' } });
    expect(await execute('delete', { surface: named, expectedRevision: first.revision })).toMatchObject({ ok: false, errorCode: 'version_mismatch' });
    const inventory = await port.list();
    const current = inventory.find(item => !item.isDefault)!;
    expect(await execute('reorder', { surface: named, expectedRevision: current.revision,
      position: { anchorId: inventory.find(item => item.isDefault)!.artifactId, placement: 'before' } })).toMatchObject({ ok: true });
    const reordered = (await port.list()).find(item => !item.isDefault)!;
    expect(await execute('delete', { surface: named, expectedRevision: reordered.revision })).toMatchObject({ ok: true, result: { artifactId: first.artifactId } });
    expect(boundary.rows.size).toBe(0);
  });
  it('removes only explicitly selected widget input choices while retaining unrelated bindings', async () => {
    const boundary = createWorkBoardArtifactBoundary();
    const homeHubArtifacts = createHomeHubArtifactPortV1(boundary.forAccount(surface.accountId), { accountId: surface.accountId });
    const instance: WidgetInstanceV1 = { v: 1, id: 'private-pin', definition: { kind: 'builtin', id: 'count' },
      bindings: { connection: { kind: 'value', value: { accountId: 'private' } }, count: { kind: 'value', value: 3 } } };
    await homeHubArtifacts.apply({ kind: 'widget_add', instance });
    const executor = createActionExecutor({ homeHubArtifacts,
      widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }) });
    const ref = { surface, instanceId: instance.id };
    expect(await executor.execute('widgets.item.inputs.reset', { ref, paths: ['connection'] },
      { surface: 'mcp', bypassApprovals: true })).toMatchObject({ ok: true });
    expect(flattenWidgetLayoutWidgetsV1((await homeHubArtifacts.read()).items).find(entry => entry.instance.id === instance.id)?.instance.bindings).toEqual({ count: { kind: 'value', value: 3 } });
  });
  it('selectively resets against the current Home winner without overwriting an unrelated concurrent edit', async () => {
    const boundary = createWorkBoardArtifactBoundary();
    const transport = boundary.forAccount(surface.accountId);
    const concurrent = createHomeHubArtifactPortV1(transport, { accountId: surface.accountId });
    let race = false;
    const homeHubArtifacts = createHomeHubArtifactPortV1({ ...transport, update: async request => {
      if (race) {
        race = false;
        await concurrent.apply({ kind: 'widget_inputs', instanceId: 'private-pin', bindings: {
          connection: { kind: 'value', value: { accountId: 'private' } }, count: { kind: 'value', value: 9 },
        } });
      }
      return transport.update(request);
    } }, { accountId: surface.accountId });
    await homeHubArtifacts.apply({ kind: 'widget_add', instance: { v: 1, id: 'private-pin', definition: { kind: 'builtin', id: 'count' },
      bindings: { connection: { kind: 'value', value: { accountId: 'private' } }, count: { kind: 'value', value: 3 } } } });
    const executor = createActionExecutor({ homeHubArtifacts, widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }) });
    race = true;
    expect(await executor.execute('widgets.item.inputs.reset', { ref: { surface, instanceId: 'private-pin' }, paths: ['connection'] },
      { surface: 'mcp', bypassApprovals: true })).toMatchObject({ ok: true });
    expect(flattenWidgetLayoutWidgetsV1((await homeHubArtifacts.read()).items).find(entry => entry.instance.id === 'private-pin')?.instance.bindings).toEqual({ count: { kind: 'value', value: 9 } });
  });
  it.each([false, true])('merges selected inputs of a grouped widget into the current Home winner after complete validation (native=%s)', async native => {
    const boundary = createWorkBoardArtifactBoundary();
    const transport = boundary.forAccount(surface.accountId);
    const concurrent = createHomeHubArtifactPortV1(transport, { accountId: surface.accountId });
    let race = false;
    const homeHubArtifacts = createHomeHubArtifactPortV1({ ...transport, update: async request => {
      if (race) {
        race = false;
        await concurrent.apply({ kind: 'widget_inputs', instanceId: 'copy', bindings: {
          selected: { kind: 'value', value: 1 }, count: { kind: 'value', value: 9 },
        } });
      }
      return transport.update(request);
    } }, { accountId: surface.accountId });
    await homeHubArtifacts.apply({ kind: 'widget_add', instance: { v: 1, id: 'copy', definition: { kind: 'builtin', id: 'count' },
      bindings: { selected: { kind: 'value', value: 1 }, count: { kind: 'value', value: 3 } } } });
    await homeHubArtifacts.apply({ kind: 'group_create', groupId: 'checks', instanceIds: ['copy'] });
    const executor = createActionExecutor({ homeHubArtifacts, widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId,
      isSameServerId: serverId => serverId === surface.serverId }),
      widgetInputs: createWidgetActionInputResolverV1({ readDescriptor: async request => {
        // The host's descriptor boundary consumes a wire reference, not its Account alias helpers.
        WidgetSurfaceRefV1Schema.parse(request.ref.surface);
        return { sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
        inputs: { fields: [{ path: 'count', title: 'Count', widget: 'integer' }, { path: 'selected', title: 'Selected', widget: 'integer' }] },
        inputSchema: { type: 'object', properties: { count: { type: 'integer' }, selected: { type: 'integer' } }, required: ['count', 'selected'] } }; },
        readContext: async () => ({}), readViewerValues: async () => ({ values: {} }), validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [] }) });
    race = true;
    const bindings = { selected: { kind: 'value' as const, value: 2 } };
    expect(await executor.execute(native ? 'home.hub.layout.update' : 'widgets.item.inputs.set', native
      ? { intent: { kind: 'widget_inputs', instanceId: 'copy', bindings, paths: ['selected'] } }
      : { ref: { surface, instanceId: 'copy' }, bindings, paths: ['selected'] }, { surface: 'mcp', bypassApprovals: true })).toMatchObject({ ok: true });
    expect(flattenWidgetLayoutWidgetsV1((await homeHubArtifacts.read()).items).find(entry => entry.instance.id === 'copy')?.instance.bindings).toEqual({ selected: { kind: 'value', value: 2 }, count: { kind: 'value', value: 9 } });
  });
  it('discovers strict Project dashboard Actions and refuses default deletion before transport', async () => {
    const project = { ...surface, owner: { kind: 'project', projectId: 'project' } } as const;
    for (const id of WIDGET_INSTANCE_ACTION_IDS_V1) expect(getActionSpec(id).surfaces.voice, id).toBe(true);
    for (const operation of ['list', 'create', 'select', 'rename', 'delete', 'reorder', 'reset', 'undo']) {
      const id = `widgets.area.layout.${operation}` as ActionId;
      expect(ActionIdSchema.safeParse(id).success, id).toBe(true);
      const spec = getActionSpec(id);
      expect(spec.executionPlacement).toBe(operation === 'select' ? 'client' : 'account');
      expect(isApprovalRequiredByActionsSettings(id, normalizeActionsSettingsV1({ v: 1 }), { surface: 'mcp' })).toBe(operation !== 'list' && operation !== 'select');
      expect(spec.inputSchema.safeParse({ surface: project, unexpected: true }).success).toBe(false);
    }
    for (const id of ['widgets.area.dashboard.list', 'widgets.area.preset.reset', 'widgets.area.layout.get', 'widgets.area.layout.update']) {
      expect(ActionIdSchema.safeParse(id).success, id).toBe(false);
    }
    const boundary = createWorkBoardArtifactBoundary();
    const executor = createActionExecutor({ widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }),
      widgetSurfaceActions: { project: createWidgetAreaActionPortV1(target => createWidgetSurfaceArtifactPortV1(boundary.forAccount(surface.accountId), { surface: target, isCurrent: () => true })) } });
    expect(await executor.execute('widgets.area.layout.delete' as ActionId, {
      surface: project, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
    }, { surface: 'mcp', bypassApprovals: true })).toMatchObject({ ok: false, errorCode: 'widget_layouts_unavailable' });
  });
  it('resizes projected default Home widgets through native and universal Actions before materialization', async () => {
    for (const native of [true, false]) {
      const boundary = createWorkBoardArtifactBoundary();
      const widget = { key: 'com.acme.sizes/checks', homeDefault: 'shown' as const,
        surface: { pluginId: 'com.acme.sizes', localId: 'checks' } };
      const homeHubArtifacts = createHomeHubArtifactPortV1(boundary.forAccount(surface.accountId), {
        accountId: surface.accountId, readWidgets: () => [widget],
      });
      const executor = createActionExecutor({ homeHubArtifacts, widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }),
        widgetInputs: createWidgetActionInputResolverV1({ readDescriptor: async () => ({ sizeDeclaration: { sizes: ['medium', 'tall'], defaultSize: 'medium' },
          inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false } }),
          readContext: async () => ({}), readViewerValues: async () => ({ values: {} }), validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [] }),
      });
      const instanceId = `default:${widget.key}`;
      expect(flattenWidgetLayoutWidgetsV1((await homeHubArtifacts.read()).items).find(entry => entry.instance.id === instanceId)).toBeUndefined();
      expect(boundary.rows.size).toBe(0);
      const result = native
        ? await executor.execute('home.hub.layout.update', { intent: { kind: 'widget_size', instanceId, size: 'tall' } }, { surface: 'mcp', bypassApprovals: true })
        : await executor.execute('widgets.item.size.set', { ref: { surface, instanceId }, size: 'tall' }, { surface: 'mcp', bypassApprovals: true });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
      expect(flattenWidgetLayoutWidgetsV1((await homeHubArtifacts.read()).items).find(entry => entry.instance.id === instanceId)).toMatchObject({ instance: { id: instanceId }, size: 'tall' });
    }
  });
  it('uses the exact declared size set for catalog, atomic Add and resize with the existing Artifact owner', async () => {
    const boundary = createWorkBoardArtifactBoundary();
    const homeHubArtifacts = createHomeHubArtifactPortV1(boundary.forAccount(surface.accountId), { accountId: surface.accountId });
    const sizeDeclaration = { sizes: ['medium', 'tall'], defaultSize: 'tall' } satisfies import('../widgets/widgetPresentationV1.js').WidgetSizeDeclarationV1;
    const descriptor = { sizeDeclaration, inputs: { fields: [] }, inputSchema: { type: 'object' as const, additionalProperties: false } };
    const instance = { v: 1 as const, id: 'sized-copy', definition: { kind: 'installed' as const, surface: { pluginId: 'com.acme.sizes', localId: 'checks' } }, bindings: {} };
    const executor = createActionExecutor({ homeHubArtifacts,
      widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }),
      widgetCatalog: { list: async () => [{ definition: instance.definition, title: 'Checks', fields: [], sizeDeclaration,
        availability: 'available', instanceCount: 0 }] },
      widgetInputs: createWidgetActionInputResolverV1({ readDescriptor: async () => descriptor,
        readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
        validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [] }),
    });
    const context = { surface: 'mcp' as const, serverId: surface.serverId, bypassApprovals: true };
    expect(await executor.execute('widgets.catalog.list', { surface }, context)).toMatchObject({ ok: true,
      result: { entries: [{ presentation: { sizes: ['medium', 'tall'], defaultSize: 'tall' } }] } });
    const execute = (id: string, input: unknown) => executor.execute(id as ActionId, input, context);
    expect(await execute('widgets.item.add', { surface, instance, size: 'medium' })).toMatchObject({ ok: true });
    expect(flattenWidgetLayoutWidgetsV1((await homeHubArtifacts.read()).items).find(entry => entry.instance.id === 'sized-copy')?.size).toBe('medium');
    expect(await execute('widgets.item.size.set', { ref: { surface, instanceId: instance.id }, size: 'tall' })).toMatchObject({ ok: true });
    const before = await homeHubArtifacts.read();
    expect(await execute('widgets.item.size.set', { ref: { surface, instanceId: instance.id }, size: 'full' }))
      .toMatchObject({ ok: false, errorCode: 'widget_size_unsupported' });
    expect(await execute('widgets.item.add', { surface, instance: { ...instance, id: 'refused' }, size: 'full' }))
      .toMatchObject({ ok: false, errorCode: 'widget_size_unsupported' });
    expect(await execute('home.hub.layout.update', { intent: { kind: 'widget_size', instanceId: instance.id, size: 'full' } }))
      .toMatchObject({ ok: false, errorCode: 'widget_size_unsupported' });
    expect(await execute('home.hub.layout.update', { intent: { kind: 'widget_add', instance: { ...instance, id: 'native-refused' }, size: 'full' } }))
      .toMatchObject({ ok: false, errorCode: 'widget_size_unsupported' });
    expect(await homeHubArtifacts.read()).toEqual(before);
    expect(ActionIdSchema.safeParse('widgets.item.width.set').success).toBe(false);
    const spec = getActionSpec('widgets.item.size.set' as ActionId);
    expect(spec.bindings?.mcpToolName).toBe('widgets_item_size_set');
    expect(isApprovalRequiredByActionsSettings(spec.id, normalizeActionsSettingsV1({ v: 1 }), { surface: 'mcp' })).toBe(true);
    expect(isApprovalRequiredByActionsSettings(spec.id, normalizeActionsSettingsV1({ v: 1,
      approvalWaivedSurfaces: { [spec.id]: ['mcp'] } }), { surface: 'mcp' })).toBe(false);
  });
  it.each([['widget_add', 'widget_inputs', 'widget_size'], ['add', 'inputs', 'size']] as const)(
    'checks %s, %s and %s before the Home Artifact write', async (add, inputs, size) => {
      const boundary = createWorkBoardArtifactBoundary();
      const homeHubArtifacts = createHomeHubArtifactPortV1(boundary.forAccount(surface.accountId), { accountId: surface.accountId });
      const descriptor = { sizeDeclaration: { sizes: ['medium', 'tall'] as const, defaultSize: 'medium' as const },
        inputs: { fields: [{ path: 'count', title: 'Count', widget: 'integer' as const }] },
        inputSchema: { type: 'object' as const, properties: { count: { type: 'integer' as const } }, required: ['count'] } };
      const executor = createActionExecutor({ homeHubArtifacts,
        widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }),
        widgetInputs: createWidgetActionInputResolverV1({ readDescriptor: async () => ({ ...descriptor,
          sizeDeclaration: { ...descriptor.sizeDeclaration, sizes: [...descriptor.sizeDeclaration.sizes] } }),
          readContext: async () => ({}), readViewerValues: async () => ({ values: {} }), resolveOptions: async () => [], validateValue: async () => ({ status: 'valid' }),
        }),
      });
      const bindings = { count: { kind: 'value' as const, value: 1 } };
      const invalid = { count: { kind: 'value' as const, value: 'wrong type' } };
      const instance = { v: 1 as const, id: 'added', definition: { kind: 'installed' as const,
        surface: { pluginId: 'com.acme.sizes', localId: 'checks' } }, bindings };
      const run = (intent: unknown) => executor.execute('home.hub.layout.update', { intent }, { surface: 'mcp', bypassApprovals: true });
      await homeHubArtifacts.apply({ kind: 'group_add', group: { kind: 'group', id: 'checks', width: 'half',
        frameStyle: 'plain', dividers: 'none', children: [{ kind: 'widget', instance: { ...instance, id: 'seed' } }] } });
      await homeHubArtifacts.apply({ kind: 'widget_add', instance: { ...instance, id: 'edit' }, groupId: 'checks' });
      const before = await homeHubArtifacts.read();
      const writesBefore = boundary.updates.length;
      const placement = add === 'add' ? { toIndex: 0 } : { position: { nativeIndex: 0 } };
      expect.soft(await run({ kind: add, instance: { ...instance, id: 'invalid-add', bindings: invalid }, groupId: 'checks', ...placement }))
        .toMatchObject({ ok: false, errorCode: 'widget_inputs_invalid' });
      expect.soft(await run({ kind: inputs, instanceId: 'edit', bindings: invalid }))
        .toMatchObject({ ok: false, errorCode: 'widget_inputs_invalid' });
      expect.soft(await run({ kind: size, instanceId: 'edit', size: 'full' }))
        .toMatchObject({ ok: false, errorCode: 'widget_size_unsupported' });
      expect.soft(boundary.updates).toHaveLength(writesBefore);
      expect.soft(await homeHubArtifacts.read()).toEqual(before);
      const revised = { count: { kind: 'value' as const, value: 2 } };
      expect(await run({ kind: add, instance, groupId: 'checks', ...placement })).toMatchObject({ ok: true });
      expect(await run({ kind: inputs, instanceId: instance.id, bindings: revised })).toMatchObject({ ok: true });
      expect(await run({ kind: size, instanceId: instance.id, size: 'tall' })).toMatchObject({ ok: true });
      const reopened = (await homeHubArtifacts.read()).items.find(item => item.kind === 'group' && item.id === 'checks');
      expect(reopened).toMatchObject({ children: [{ instance: { ...instance, bindings: revised }, size: 'tall' },
        { instance: { id: 'seed' } }, { instance: { id: 'edit' } }] });
    });
  it('discovers the target size choices and default through the catalog Action', async () => {
    // The catalog port is supplied by the answering UI/daemon's installed projection.
    const boundary = createWorkBoardArtifactBoundary();
    const executor = createActionExecutor({
      widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }),
      widgetSurfaceActions: { project: createWidgetAreaActionPortV1(target => createWidgetSurfaceArtifactPortV1(boundary.forAccount(surface.accountId), { surface: target, isCurrent: () => true })) },
      widgetCatalog: { list: async () => [] },
    });
    for (const [owner, presentation] of [
      [{ kind: 'home' }, { sizes: ['small', 'medium', 'wide', 'full', 'tall', 'large'], defaultSize: 'medium' }],
      [{ kind: 'sessionBoard', sessionId: 'shared' }, { sizes: ['small', 'medium', 'wide', 'full', 'tall', 'large'], defaultSize: 'medium' }],
      [{ kind: 'project', projectId: 'project' }, { sizes: [] }],
    ] as const) {
      const result = await executor.execute('widgets.catalog.list', { surface: { ...surface, owner } },
        { surface: 'mcp', serverId: surface.serverId, bypassApprovals: true });
      expect(result, JSON.stringify(result))
        .toMatchObject({ ok: true, result: { presentation } });
    }
  });
  it('keeps definition deletion behind default approval and credential admission, with an explicit policy waiver reaching the Artifact owner', async () => {
    const boundary = createWorkBoardArtifactBoundary();
    const definitions = createWidgetDefinitionArtifactPortV1({ ...boundary.transport,
      read: async (id, options) => { const row = await boundary.transport.read(id, options); return row ? { ...row, ownerAccountId: surface.accountId } : null; },
      list: async options => { const page = await boundary.transport.list(options); return { ...page,
        items: page.items.map(row => ({ ...row, ownerAccountId: surface.accountId })) }; },
    }, { accountId: surface.accountId });
    const definition = await definitions.create({ sizeDeclaration: { sizes: ['small', 'medium', 'wide', 'full', 'tall', 'large'], defaultSize: 'medium' }, v: 1, id: 'checks', name: 'Checks', inputs: { fields: [] },
      inputSchema: { type: 'object', additionalProperties: false },
      body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Saved checks' } } },
      provenance: { source: { kind: 'authored' } },
    });
    const executor = createActionExecutor({ widgetDefinitionArtifacts: definitions,
      widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }),
      readActionsSettings: context => context.actionsSettings ?? normalizeActionsSettingsV1({ v: 1 }),
    });
    const input = { account: { serverId: surface.serverId, accountId: surface.accountId }, artifactId: definition.id };
    const context = { surface: 'mcp' as const, authority: 'account_automation' as const, serverId: surface.serverId };
    expect(await executor.execute('widgets.definition.delete', input, context))
      .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    expect(await definitions.get(definition.id)).toEqual(definition);
    const grant = ApiTokenGrantV1Schema.parse({ v: 1, actions: { families: [], ids: ['widgets.definition.get'] },
      targets: null, approve: false, origins: [], models: null, permissionModes: null, create: null });
    const waived = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'widgets.definition.delete': ['mcp'] } });
    expect(await executor.execute('widgets.definition.delete', input, { ...context, actionsSettings: waived,
      externalActionCredential: { accountId: surface.accountId, principalId: 'principal', credentialId: 'credential', grant },
    })).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    expect(await definitions.get(definition.id)).toEqual(definition);
    expect(await executor.execute('widgets.definition.delete', input, { ...context, actionsSettings: waived }))
      .toMatchObject({ ok: true });
    expect(await definitions.get(definition.id)).toBeNull();
  });

  it('returns typed unavailable results without a mounted client and no longer admits viewer override Actions', async () => {
    const executor = createActionExecutor({ widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }) });
    const ref = { surface, instanceId: 'checks' };
    const context = { surface: 'mcp' as const, serverId: surface.serverId };
    expect(await executor.execute('widgets.item.refresh', { ref }, context))
      .toMatchObject({ ok: false, errorCode: 'widget_refresh_unavailable' });
    expect(await executor.execute('widgets.item.list', { surface: { ...surface,
      owner: { kind: 'companion', sessionId: 'session' } } }, context))
      .toMatchObject({ ok: false, errorCode: 'unavailable', error: 'noClient' });
    for (const id of ['widgets.item.viewerInputs.get', 'widgets.item.viewerInputs.set', 'widgets.item.viewerInputs.reset'] as const) {
      expect(ActionIdSchema.safeParse(id).success, id).toBe(false);
    }
  });

  it('delivers safe personal additions to the answering client while shared additions still need approval', async () => {
    const companion = { ...surface, owner: { kind: 'companion', sessionId: 'session' } } as const;
    // Only the connected-client transport is replaced; parsed inputs, policy and placement stay real.
    const executor = createActionExecutor({
      widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }),
      clientActionExecute: async () => ({ ok: false, errorCode: 'answering_client', error: 'Reached the personal placement owner' }),
    });
    const instance = { v: 1, id: 'summary', definition: { kind: 'builtin', id: 'session_summary' }, bindings: {} };
    const context = { surface: 'agent', authority: 'account_automation', serverId: surface.serverId, defaultSessionId: 'session' } as const;
    expect(await executor.execute('widgets.item.add', { surface: companion, instance }, context))
      .toMatchObject({ ok: false, errorCode: 'answering_client' });
    expect(await executor.execute('widgets.item.add', {
      surface: { ...surface, owner: { kind: 'sessionBoard', sessionId: 'session' } }, instance,
    }, context)).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    expect(await executor.execute('widgets.item.add', { surface: companion, instance }, {
      ...context, actionsSettings: normalizeActionsSettingsV1({ v: 1,
        actions: { 'widgets.item.add': { approvalRequiredSurfaces: ['agent'] } } }),
    })).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
  });

  it('delivers Companion reads and transfers through the answering client while Home stays Account-owned', async () => {
    const companion = { ...surface, owner: { kind: 'companion', sessionId: 'session' } } as const;
    const readSpec = getActionSpec('widgets.item.inputs.get');
    expect(resolveActionExecutionPlacementForInput(readSpec, readSpec.inputSchema.parse({ ref: { surface: companion, instanceId: 'checks' } }), undefined, 'ui')).toBe('client');
    expect(resolveActionExecutionPlacementForInput(readSpec, readSpec.inputSchema.parse({ ref: { surface, instanceId: 'checks' } }), undefined, 'ui')).toBe('account');
    const bindings = { count: { kind: 'value', value: 7 } } as const;
    // The connected-client hop is a transport boundary; admission/placement are real.
    const executor = createActionExecutor({
      widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }),
      clientActionExecute: async ({ actionId, input }) => actionId === 'widgets.item.inputs.get'
        ? { ok: true, result: { ref: { surface: companion, instanceId: 'checks' }, bindings } }
        : { ok: false, errorCode: 'answering_client', error: JSON.stringify(input) },
    });
    const context = { surface: 'mcp', serverId: surface.serverId, bypassApprovals: true } as const;
    expect(await executor.execute('widgets.item.inputs.get', { ref: { surface: companion, instanceId: 'checks' } }, context))
      .toEqual({ ok: true, result: { ref: { surface: companion, instanceId: 'checks' }, bindings } });
    for (const [from, to] of [[surface, companion], [companion, surface]] as const) {
      const input = { ref: { surface: from, instanceId: 'checks' }, to: { surface: to, index: 0 } };
      expect(await executor.execute('widgets.item.move', input, context))
        .toEqual({ ok: false, errorCode: 'answering_client', error: JSON.stringify(input) });
    }
    expect(await executor.execute('widgets.item.inputs.get', { ref: { surface, instanceId: 'checks' } }, context))
      .toMatchObject({ ok: false, errorCode: 'unsupported_widget_surface' });
  });

  it('defaults reversible Board content edits to direct with configurable approval', () => {
    const context = { surface: 'agent' as const, authority: 'account_automation' as const };
    const id = 'session.board.item.upsert';
    expect(isApprovalRequiredByActionsSettings(id, normalizeActionsSettingsV1({ v: 1 }), context)).toBe(false);
    expect(isApprovalRequiredByActionsSettings(id, normalizeActionsSettingsV1({ v: 1,
      actions: { [id]: { approvalRequiredSurfaces: ['agent'] } } }), context)).toBe(true);
    expect(isApprovalRequiredByActionsSettings(id, normalizeActionsSettingsV1({ v: 1,
      approvalWaivedSurfaces: { [id]: ['agent'] } }), context)).toBe(false);
  });
  it('advertises reusable definition and snapshot operations with consequential approval defaults and configurable waivers', () => {
    for (const name of ['widgets.definition.list', 'widgets.definition.get', 'widgets.definition.create',
      'widgets.definition.update', 'widgets.definition.duplicate', 'widgets.definition.delete',
      'widgets.definition.saveFromSession', 'widgets.snapshot.post']) {
      const admitted = ActionIdSchema.safeParse(name);
      expect(admitted.success, name).toBe(true);
      if (!admitted.success) continue;
      const id = admitted.data;
      const spec = getActionSpec(id);
      expect(spec.surfaces).toMatchObject({ ui: true, agent: true, mcp: true, cli: true });
      expect(spec.bindings?.mcpToolName, name).toBe(name.replaceAll('.', '_'));
      if (name === 'widgets.definition.update' || name === 'widgets.definition.delete' || name === 'widgets.snapshot.post') {
        const context = { surface: 'agent' as const, authority: 'account_automation' as const };
        expect(isApprovalRequiredByActionsSettings(id, normalizeActionsSettingsV1({ v: 1 }), context), name).toBe(true);
        const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [name]: ['agent'] } });
        expect(isApprovalRequiredByActionsSettings(id, settings, context), name).toBe(false);
      }
    }
  });
  it('advertises item edits and admits their strict qualified inputs through the real executor', async () => {
    const executor = createActionExecutor({} as unknown as ActionExecutorDeps);
    const id = 'widgets.item.add' as ActionId;
    expect(getActionSpec(id).surfaces).toMatchObject({ agent: true, mcp: true, cli: true });
    const result = await executor.execute(id, {
      surface, instance: { v: 1, id: 'copy', definition: { kind: 'builtin', id: 'session_summary' }, bindings: {} },
      forgedAuthority: true,
    }, { surface: 'mcp', bypassApprovals: true });
    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
  });

  it('defaults consequential edits to the existing approval policy', async () => {
    const executor = createActionExecutor({} as unknown as ActionExecutorDeps);
    const result = await executor.execute('widgets.item.inputs.set' as ActionId, {
      ref: { surface: { ...surface, owner: { kind: 'sessionBoard', sessionId: 'shared' } }, instanceId: 'copy' }, bindings: {},
    }, { surface: 'agent', defaultSessionId: 'shared', serverId: 'home' });
    expect(result).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    expect(await executor.execute('widgets.item.move', {
      ref: { surface, instanceId: 'copy' }, to: { surface: { ...surface, owner: { kind: 'sessionBoard', sessionId: 'shared' } }, tabId: 'metrics', index: 0 },
    }, { surface: 'agent', defaultSessionId: 'shared', serverId: 'home' })).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
  });

  it('admits snapshot and promotion against their exact Session and Account before approval custody', async () => {
    // This admission-only fixture deliberately has no external effect adapters.
    const executor = createActionExecutor({ widgetAccountScope: () => ({ serverId: 'home', accountId: 'account' }) } as unknown as ActionExecutorDeps);
    const snapshot = {
      surface: { ...surface, owner: { kind: 'sessionBoard' as const, sessionId: 'shared' } },
      itemId: 'frozen', title: 'Checks', placement: {},
      preview: { v: 1, asOf: '2026-10-05T01:00:00.000Z', provenance: [],
        document: { version: 1, root: { kind: 'text', text: '7 checks' } } },
    };
    const context = { surface: 'agent' as const, defaultSessionId: 'shared', serverId: 'home' };
    expect(await executor.execute('widgets.snapshot.post', snapshot, context))
      .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    expect(await executor.execute('widgets.snapshot.post', { ...snapshot,
      surface: { ...snapshot.surface, accountId: 'another' } }, context))
      .toMatchObject({ ok: false, errorCode: 'account_target_mismatch' });
    expect(await executor.execute('widgets.snapshot.post', snapshot, { ...context, defaultSessionId: 'origin', sessionListAccess: 'current_session' }))
      .toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    const grant = ApiTokenGrantV1Schema.parse({ v: 1, actions: null, targets: { sessions: ['origin'], machines: ['origin-machine'] },
      approve: false, origins: [], models: null, permissionModes: null, create: null });
    const credentialContext = { surface: 'mcp' as const, defaultSessionId: 'origin', defaultSessionMachineId: 'origin-machine',
      externalActionCredential: { accountId: 'account', principalId: 'principal', credentialId: 'credential', grant } };
    expect(await executor.execute('widgets.snapshot.post', snapshot, credentialContext))
      .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    expect(await executor.execute('widgets.definition.saveFromSession', {
      account: { serverId: 'home', accountId: 'account' }, session: { serverId: 'home', sessionId: 'shared' },
      itemId: 'source', artifactId: '790957d3-606b-40fa-9526-9fc2d18265bd',
    }, credentialContext)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    // Account-level definition reads cannot borrow a restricted default Session grant.
    expect(await executor.execute('widgets.definition.list', { account: { serverId: 'home', accountId: 'account' } }, credentialContext))
      .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
  });

  it('uses the nested surface Session for current-Session and credential admission', async () => {
    const executor = createActionExecutor({} as unknown as ActionExecutorDeps);
    const another = { ...surface, owner: { kind: 'sessionBoard' as const, sessionId: 'another' } };
    expect(await executor.execute('widgets.item.list', { surface: another }, {
      surface: 'agent', defaultSessionId: 'origin', serverId: 'home', sessionListAccess: 'current_session', bypassApprovals: true,
    })).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    const grant = ApiTokenGrantV1Schema.parse({ v: 1, actions: null, targets: { sessions: ['origin'], machines: ['origin-machine'] },
      approve: false, origins: [], models: null, permissionModes: null, create: null });
    const context = { surface: 'mcp' as const, defaultSessionId: 'origin', defaultSessionMachineId: 'origin-machine',
      externalActionCredential: { accountId: 'account', principalId: 'principal', credentialId: 'credential', grant } };
    expect(await executor.execute('widgets.item.list', { surface: another }, context))
      .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    expect(await executor.execute('widgets.item.list', { surface }, context))
      .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    const physicalOrigin = { ...surface, owner: { kind: 'sessionBoard' as const, sessionId: 'origin' } };
    expect(await executor.execute('widgets.catalog.list', { surface: physicalOrigin, boundSession: { serverId: 'home', sessionId: 'another' } }, context))
      .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    expect(await executor.execute('widgets.catalog.list', { surface: physicalOrigin, boundSession: { serverId: 'home', sessionId: 'another' } },
      { surface: 'agent', defaultSessionId: 'origin', serverId: 'home', sessionListAccess: 'current_session' }))
      .toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    expect(await executor.execute('widgets.item.move', {
      ref: { surface: physicalOrigin, instanceId: 'copy' }, to: { surface: another, tabId: 'metrics', index: 0 },
    }, context)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    expect(await executor.execute('widgets.item.move', {
      ref: { surface: physicalOrigin, instanceId: 'copy' }, to: { surface: another, tabId: 'metrics', index: 0 },
    }, { surface: 'agent', defaultSessionId: 'origin', serverId: 'home', sessionListAccess: 'current_session', bypassApprovals: true }))
      .toMatchObject({ ok: false, errorCode: 'unsupported_action' });
  });

  it('round-trips independent Home copies through the existing Artifact writer and refuses another Account', async () => {
    const boundary = createWorkBoardArtifactBoundary();
    const homeHubArtifacts = createHomeHubArtifactPortV1({ ...boundary.forAccount(surface.accountId),
      read: async (id, options) => { const row = await boundary.transport.read(id, options); return row ? { ...row, ownerAccountId: surface.accountId } : null; },
    }, { accountId: surface.accountId });
    const executor = createActionExecutor({
      homeHubArtifacts, widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }),
      widgetInputs: createWidgetActionInputResolverV1({
        readDescriptor: async () => ({ sizeDeclaration: { sizes: ['medium', 'full'], defaultSize: 'medium' },
          inputs: { fields: [{ path: 'count', title: 'Count', widget: 'integer' }] }, inputSchema: { type: 'object', properties: { count: { type: 'integer' } }, additionalProperties: false } }),
        readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
        validateValue: async (_field, value) => typeof value === 'number' && Number.isSafeInteger(value)
          ? { status: 'valid' } : { status: 'invalid', reasonCode: 'invalid_count' }, resolveOptions: async () => [],
      }),
    } as unknown as ActionExecutorDeps);
    const execute = (id: string, input: unknown) => executor.execute(id as ActionId, input, { surface: 'mcp', bypassApprovals: true });
    const instance = (id: string, value: number): WidgetInstanceV1 => ({ v: 1, id, definition: { kind: 'builtin', id: 'count' }, bindings: { count: { kind: 'value', value } } });
    expect(await execute('widgets.item.add', { surface, instance: instance('one', 1) })).toMatchObject({ ok: true });
    expect(await execute('widgets.item.add', { surface, instance: instance('two', 2) })).toMatchObject({ ok: true });
    const ref = { surface, instanceId: 'one' };
    expect(await execute('widgets.item.inputs.set', { ref, bindings: { count: { kind: 'value', value: 3 } } })).toMatchObject({ ok: true });
    expect(await execute('widgets.item.size.set', { ref, size: 'full' })).toMatchObject({ ok: true });
    expect(await execute('widgets.item.frame.set', { ref, frameStyle: 'plain' })).toMatchObject({ ok: true });
    expect(await execute('widgets.item.rename', { ref, displayName: 'First' })).toMatchObject({ ok: true });
    const secondIndex = flattenWidgetLayoutWidgetsV1((await homeHubArtifacts.read()).items).findIndex(entry => entry.instance.id === 'two');
    expect(secondIndex).toBeGreaterThanOrEqual(0);
    expect(await execute('widgets.item.move', { ref, toIndex: secondIndex })).toMatchObject({ ok: true });
    const result = await execute('widgets.item.list', { surface });
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) throw new Error('Home widget list must succeed');
    const listed = WidgetInstanceActionOutputSchemasV1['widgets.item.list'].parse(result.result);
    expect(listed.instances.filter(entry => entry.instance.id === 'one' || entry.instance.id === 'two')).toMatchObject([
      { instance: instance('two', 2), size: 'medium' },
      { instance: { ...instance('one', 3), displayName: 'First' }, size: 'full', frameStyle: 'plain' },
    ]);
    const before = await homeHubArtifacts.read();
    expect(await execute('widgets.item.move', { ref, toIndex: 0, to: { surface, index: 1 } })).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(await execute('widgets.item.move', { ref, to: { surface: { ...surface, accountId: 'other' }, index: 0 } })).toMatchObject({ ok: false, errorCode: 'account_target_mismatch' });
    expect(await execute('widgets.item.size.set', { ref, size: 'small' })).toMatchObject({ ok: false, errorCode: 'widget_size_unsupported' });
    expect(await homeHubArtifacts.read()).toEqual(before);
    expect(await execute('widgets.item.remove', { ref: { surface: { ...surface, accountId: 'other' }, instanceId: 'one' } })).toMatchObject({ ok: false, errorCode: 'account_target_mismatch' });
    expect(await homeHubArtifacts.read()).toEqual(before);
    expect(await execute('widgets.item.inputs.set', { ref, bindings: { count: { kind: 'value', value: 'invalid' } } })).toMatchObject({ ok: false, errorCode: 'widget_inputs_invalid' });
    expect(await execute('home.hub.layout.update', { intent: { kind: 'widget_inputs', instanceId: ref.instanceId,
      bindings: { count: { kind: 'value', value: 'invalid' } }, paths: ['count'] } }))
      .toMatchObject({ ok: false, errorCode: 'widget_inputs_invalid' });
    expect(await homeHubArtifacts.read()).toEqual(before);
    expect(await execute('widgets.item.remove', { ref })).toMatchObject({ ok: true, result: { instance: null } });
    expect(flattenWidgetLayoutWidgetsV1((await homeHubArtifacts.read()).items).filter(entry => entry.instance.id === 'one' || entry.instance.id === 'two').map(entry => entry.instance)).toEqual([instance('two', 2)]);
  });
  it('fails closed before Artifact disclosure when the captured Account retires or the caller cancels', async () => {
    const boundary = createWorkBoardArtifactBoundary(); let reads = 0; let retired = false;
    const homeHubArtifacts = createHomeHubArtifactPortV1({ ...boundary.forAccount(surface.accountId),
      read: async (id, options) => { reads++; const row = await boundary.transport.read(id, options); return row ? { ...row, ownerAccountId: surface.accountId } : null; },
    }, { accountId: surface.accountId });
    const executor = createActionExecutor({ homeHubArtifacts,
      // The host Account-lifetime boundary throws after retirement, as the UI authority does.
      widgetAccountScope: () => { if (retired) throw new Error('Account context retired'); return { serverId: surface.serverId, accountId: surface.accountId }; },
    } as unknown as ActionExecutorDeps);
    const context = { surface: 'mcp' as const, bypassApprovals: true };
    expect(await executor.execute('widgets.item.list', { surface }, context)).toMatchObject({ ok: true });
    const admittedReads = reads;
    expect(await executor.execute('widgets.item.list', { surface: { ...surface, accountId: 'other' } }, context))
      .toMatchObject({ ok: false, errorCode: 'account_target_mismatch' });
    retired = true;
    expect(await executor.execute('widgets.item.list', { surface }, context)).toMatchObject({ ok: false, errorCode: 'widget_scope_unavailable' });
    const abort = new AbortController(); abort.abort();
    expect(await executor.execute('widgets.item.list', { surface }, { ...context, signal: abort.signal })).toMatchObject({ ok: false, errorCode: 'cancelled' });
    expect(reads).toBe(admittedReads);
  });
  it('admits reversible shared widget edits directly while honoring explicit Ask at the canonical owner', async () => {
    for (const kind of ['project', 'workBoard'] as const) {
      const boundary = createWorkBoardArtifactBoundary(kind === 'workBoard'
        ? [createWorkBoardV1({ id: 'board', name: 'Shared' })] : []);
      const target = { ...surface, owner: kind === 'project'
        ? { kind, projectId: 'source-free' } : { kind, boardId: 'board' } };
      const workBoardArtifacts = kind === 'workBoard' ? createWorkBoardArtifactPortV1(boundary.transport) : undefined;
      const port = kind === 'project'
        ? createWidgetAreaActionPortV1(() => createWidgetSurfaceArtifactPortV1(boundary.forAccount(surface.accountId),
          { surface: target, isCurrent: () => true }))
        : createWorkBoardWidgetActionPortV1(workBoardArtifacts!);
      const instance: WidgetInstanceV1 = { v: 1, id: 'copy', definition: { kind: 'builtin', id: 'count' }, bindings: {} };
      await port.apply(target, { kind: 'add', instance }, { surface: 'ui' });
      const executor = createActionExecutor({ widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId }),
        widgetSurfaceActions: { [kind]: port }, workBoardArtifacts });
      const ref = { surface: target, instanceId: instance.id };
      const personal = await executor.execute('widgets.item.rename', { ref, displayName: 'Personal' }, { surface: 'ui', authority: 'present_user' });
      expect(personal, JSON.stringify(personal))
        .toMatchObject({ ok: true });
      const row = [...boundary.rows.values()][0]!;
      boundary.rows.set(row.artifactId, { ...row, shared: true });
      expect(await executor.execute('widgets.item.rename', { ref, displayName: 'Shared' }, { surface: 'ui', authority: 'present_user' }))
        .toMatchObject({ ok: true });
      const before = boundary.rows.get(row.artifactId);
      const ask = normalizeActionsSettingsV1({ v: 1, actions: { 'widgets.item.rename': { approvalRequiredSurfaces: ['ui'] } } });
      expect(await executor.execute('widgets.item.rename', { ref, displayName: 'Await approval' },
        { surface: 'ui', authority: 'present_user', actionsSettings: ask }))
        .toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
      const nativeRename = { intent: { kind: 'widget_rename', boardId: 'board', ref, displayName: 'Native' } } as const;
      if (kind === 'workBoard') {
        const askBoard = normalizeActionsSettingsV1({ v: 1, actions: { 'boards.apply': { approvalRequiredSurfaces: ['ui'] } } });
        expect(await executor.execute('boards.apply', nativeRename, { surface: 'ui', authority: 'present_user', actionsSettings: askBoard }))
          .toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
      }
      expect(boundary.rows.get(row.artifactId)).toBe(before);
      const actionsSettings = normalizeActionsSettingsV1({ v: 1,
        approvalWaivedSurfaces: { 'widgets.item.rename': ['ui'] } });
      expect(await executor.execute('widgets.item.rename', { ref, displayName: 'Shared' }, { surface: 'ui', authority: 'present_user', actionsSettings }))
        .toMatchObject({ ok: true });
      // The Board's own Action admits the same reversible edit with no confirmation.
      if (kind === 'workBoard') {
        expect(await executor.execute('boards.apply', nativeRename, { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
      }
    }
  });
});
