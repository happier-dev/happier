import { describe, expect, it } from 'vitest';
import { BILLING_CHECKOUT_OPEN_ACTION_ID_V1, BILLING_PLAN_CANCEL_ACTION_ID_V1, BILLING_PLAN_CHANGE_ACTION_ID_V1, BILLING_RESTORE_ACTION_ID_V1, SUPPORTER_CODE_APPLY_ACTION_ID_V1 } from './actionIds.js';

describe('Usage and visual Action approval parity', () => {
  it('keeps retained mutations discoverable and approval-default with explicit user waivers', async () => {
    const [
      { getActionSpec }, { resolveActionSurfaceAvailability },
      { isApprovalRequiredByActionsSettings }, { ActionsSettingsV1Schema }, { isHappierToolAutoApprovedByAgentLayerV1 },
    ] = await Promise.all([
      import('./actionSpecs.js'), import('./actionSurfaceAvailability.js'),
      import('./actionApprovalPolicy.js'), import('./actionSettings.js'), import('../tools/happierToolAutoApprovalV1.js'),
    ]);
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {} });
    for (const id of [
      'settings.set', 'widgets.item.add', 'widgets.item.remove', 'widgets.item.inputs.set',
      'widgets.area.layout.create', 'widgets.area.layout.rename', 'widgets.area.layout.delete',
      'usage.coach.apply',
      'usage.sources.history.delete',
      'connectedServices.subscription.price.set', 'widgets.definition.saveFromSession',
      'widgets.item.network.set',
    ] as const) {
      const spec = getActionSpec(id);
      expect(spec.safety, id).toBe('danger');
      for (const surface of ['agent', 'mcp'] as const) {
        expect(resolveActionSurfaceAvailability({ actionId: id, surface, requireToolBinding: true }).available, id).toBe(true);
        expect(isApprovalRequiredByActionsSettings(id, settings, { surface }), id).toBe(true);
        const waived = ActionsSettingsV1Schema.parse({ v: 1, actions: {}, approvalWaivedSurfaces: { [id]: [surface] } });
        expect(isApprovalRequiredByActionsSettings(id, waived, { surface }), id).toBe(false);
      }
    }
    expect(getActionSpec('usage.query').approval).toMatchObject({ result: 'none' });
    expect(isApprovalRequiredByActionsSettings('usage.coach.apply', settings, { surface: 'cli' })).toBe(true);
    expect(isHappierToolAutoApprovedByAgentLayerV1(getActionSpec('usage.coach.apply').bindings!.mcpToolName!)).toBe(false);
  }, 60_000);
});

describe('Widget approval names', () => {
  it('asks about the exact name that will be saved', async () => {
    const { getActionSpec } = await import('./actionSpecs.js');
    const surface = { serverId: 'home', accountId: 'account', owner: { kind: 'corePage', pageId: 'usage', area: 'main', layoutId: 'main' } };
    const inputs = {
      'widgets.item.rename': { ref: { surface, instanceId: 'one' }, displayName: ' ops_run-v2 ' },
      'widgets.group.create': { surface, groupId: 'group', instanceIds: ['one'], title: ' ops_run-v2 ' },
      'widgets.area.layout.create': { surface, layoutId: 'new', name: ' ops_run-v2 ' },
      'widgets.area.layout.rename': { surface, name: ' ops_run-v2 ' },
    } as const;
    for (const [id, input] of Object.entries(inputs)) {
      expect(getActionSpec(id as keyof typeof inputs).approvalPresentation?.summary?.(input), id).toContain('“ops_run-v2”');
    }
  }, 60_000);
});

describe('Plans and Support checkout', () => {
  it('excludes the supporter bearer code from observed Action input', async () => {
    const { projectActionObservationInput } = await import('./executor/approvalResults.js');
    expect(projectActionObservationInput(SUPPORTER_CODE_APPLY_ACTION_ID_V1, { code: 'ab12'.repeat(8) })).toEqual({});
  }, 60_000);

  it('requires approval for a store restore from an agent, MCP, or CLI', async () => {
    const [{ isApprovalRequiredByActionsSettings }, { ActionsSettingsV1Schema }] = await Promise.all([
      import('./actionApprovalPolicy.js'), import('./actionSettings.js'),
    ]);
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {} });
    for (const surface of ['agent', 'mcp', 'cli'] as const) {
      expect(isApprovalRequiredByActionsSettings(BILLING_RESTORE_ACTION_ID_V1, settings, { surface })).toBe(true);
    }
  }, 60_000);

  it('projects the existing billing management and restore success payloads', async () => {
    const { PUBLIC_ACTION_OUTPUT_SCHEMAS } = await import('./actionSpecs.js');
    expect(PUBLIC_ACTION_OUTPUT_SCHEMAS['billing.manage.open']?.safeParse({ opened: true }).success).toBe(true);
    expect(PUBLIC_ACTION_OUTPUT_SCHEMAS['billing.restore']?.safeParse({ restored: true }).success).toBe(true);
    expect(PUBLIC_ACTION_OUTPUT_SCHEMAS['billing.manage.open']?.safeParse({ opened: true, url: 'https://example.test/portal' }).success).toBe(false);
  }, 60_000);

  it('opens an offer in the connected app after an approval from MCP and at once for a typed command', async () => {
    const [{ getActionSpec }, { resolveActionSurfaceAvailability }, { isApprovalRequiredByActionsSettings },
      { ActionsSettingsV1Schema }] = await Promise.all([
      import('./actionSpecs.js'), import('./actionSurfaceAvailability.js'), import('./actionApprovalPolicy.js'),
      import('./actionSettings.js'),
    ]);
    const spec = getActionSpec(BILLING_CHECKOUT_OPEN_ACTION_ID_V1);
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {} });
    for (const surface of ['cli', 'mcp'] as const) {
      expect(resolveActionSurfaceAvailability({ actionId: spec.id, surface, requireToolBinding: surface === 'mcp' }).available)
        .toBe(true);
      // Opening an offer buys nothing; a typed command is the person's yes.
      expect(isApprovalRequiredByActionsSettings(spec.id, settings, { surface }), surface).toBe(surface === 'mcp');
    }
    expect(spec.inputSchema?.safeParse({ offerId: 'supporter', interval: 'once', storeProductId: 'supporter_once_us' }).success).toBe(true);
    expect(spec.outputSchema?.safeParse({ opened: true, url: 'https://buy.polar.sh/session' }).success).toBe(false);
  }, 60_000);

  it('requires an approval for subscription changes initiated by an agent, CLI or MCP', async () => {
    const [{ isApprovalRequiredByActionsSettings }, { ActionsSettingsV1Schema }] = await Promise.all([
      import('./actionApprovalPolicy.js'), import('./actionSettings.js'),
    ]);
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {} });
    for (const surface of ['agent', 'cli', 'mcp'] as const) {
      for (const id of [BILLING_PLAN_CHANGE_ACTION_ID_V1, BILLING_PLAN_CANCEL_ACTION_ID_V1]) {
        expect(isApprovalRequiredByActionsSettings(id, settings, { surface }), id).toBe(true);
      }
    }
  }, 60_000);
});
