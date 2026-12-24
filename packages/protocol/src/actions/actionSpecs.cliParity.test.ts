import { describe, expect, it } from 'vitest';
import { getSerializedActionSpecForSurface } from './actionCatalog.js';
import type { ActionId } from './actionIds.js';
import { isApprovalRequiredByActionsSettings } from './actionApprovalPolicy.js';
import { listActionSpecs } from './actionSpecs.js';
import { MACHINE_ADD_SSH_ACTION_IDS } from './specs/machineConnectionActionIdsV1.js';
import { asksAfterTypedCommandV1 } from './typedCommandActionIds.js';

const clientOperations = [
  'machines.add.local.start', 'machines.add.local.cancel',
  'machines.pairing.create', 'machines.managed.bootstrap.respond', 'homes.connect', 'homes.reconnect',
  'machines.local.service.status', 'machines.local.service.start', 'machines.local.service.stop',
  'machines.local.service.restart', 'machines.local.service.autostart.set', 'machines.local.service.update',
  'machines.local.service.disconnect', 'plugins.permissions.grants.list',
  'plugins.sessionHooks.status.get',
] as const satisfies readonly ActionId[];

describe('CLI parity for existing UI operations', () => {
  it.each([
    'billing.refresh', 'supporter.profile.get', 'supporter.profile.update', 'supporter.credits.list',
    'supporter.ring.set', 'session.retention.leaving.list', 'session.retention.leaving.dismiss',
    'session.retention.summary.get',
  ] as const)('exposes %s to the CLI, agent and MCP', id => {
    for (const surface of ['cli', 'agent', 'mcp'] as const) {
      expect(getSerializedActionSpecForSurface({ id, surface })?.id).toBe(id);
    }
  });

  it.each(['supporter.profile.update', 'supporter.ring.set', 'billing.checkout.open'] as const)(
    'takes the typed command as the yes for %s and still asks for an agent', id => {
      const asks = (context: Parameters<typeof isApprovalRequiredByActionsSettings>[2]) =>
        isApprovalRequiredByActionsSettings(id, { v: 1, actions: {} }, context);
      expect(asks({ surface: 'cli', authority: 'present_user' })).toBe(false);
      expect(asks({ surface: 'agent', authority: 'account_automation' })).toBe(true);
      expect(asks({ surface: 'mcp', authority: 'account_automation' })).toBe(true);
    },
  );

  it('tells a help page the same about every command as the approval policy', () => {
    const commands = listActionSpecs().filter(spec => spec.surfaces.cli);
    const byPolicy = commands.filter(({ id }) => isApprovalRequiredByActionsSettings(id, { v: 1, actions: {} },
      { surface: 'cli', authority: 'present_user' }, undefined, undefined, {}));
    expect(commands.filter(asksAfterTypedCommandV1).map(({ id }) => id)).toEqual(byPolicy.map(({ id }) => id));
  });

  it.each([
    ['session.export', 'cli'],
    ['supporter.ask.close', 'agent'],
  ] as const)('exposes %s on its approved non-UI surface', (id, allowed) => {
    for (const surface of ['cli', 'agent', 'mcp'] as const) {
      expect(getSerializedActionSpecForSurface({ id, surface })?.id).toBe(surface === allowed ? id : undefined);
      expect(getSerializedActionSpecForSurface({ id: 'github.star', surface })).toBeNull();
    }
  });

  it.each(clientOperations)('advertises %s through its canonical CLI projection', id => {
    expect(getSerializedActionSpecForSurface({ id, surface: 'cli' })).toMatchObject({ id, surfaces: { cli: true } });
  });

  it('keeps host-stamped plugin self-revocation out of the standalone CLI catalog', () => {
    expect(getSerializedActionSpecForSurface({ id: 'plugins.permissions.grants.revoke', surface: 'cli' })).toBeNull();
  });

  // 58d §D3: these operations need the answering App's SSH/setup owner;
  // the standalone CLI adds Machines through its native installer.
  it.each([...MACHINE_ADD_SSH_ACTION_IDS, 'machines.add.command'] as const)(
    'keeps answering-App operation %s out of the standalone CLI catalog', id => {
      expect(getSerializedActionSpecForSurface({ id, surface: 'cli' })).toBeNull();
    },
  );
});
