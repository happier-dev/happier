import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  MACHINE_POOL_ACTION_IDS_V1,
  type MachinePoolActionIdV1,
  type MachinePoolActionInputV1,
  type MachinePoolActionOutputV1,
} from '../machines/pools/actionsV1.js';
import {
  bindHomeDomainActionHttpRequestV1,
  isHomeDomainActionIdV1,
  readHomeDomainActionErrorV1,
} from './homeDomainActionFamily.js';
import { ACTION_IDS } from './actionIds.js';
import {
  doesExternalActionConsumeRequesterAccountContentV1,
  PLUGIN_INVOCABLE_ACTION_IDS,
  PUBLIC_ACTION_IDS,
  getActionSpec,
  listActionCliCommandDeclarations,
  type PluginActionInputById,
  type PluginActionResultById,
  type PublicActionInputById,
  type PublicActionResultById,
} from './actionSpecs.js';

describe('Machine Pool Action specs', () => {
  it('asks for the requester Account content that opens a group name on a computer', () => {
    const poolId = '99d55938-f860-4af8-8023-01fecec86f35';
    const consumes = (actionId: MachinePoolActionIdV1, input: unknown, target?: { kind: 'machine'; machineId: string }) =>
      doesExternalActionConsumeRequesterAccountContentV1({ actionId, input, ...(target ? { target } : {}) });
    const cases = [
      ['machines.pools.list', {}, true],
      ['machines.pools.get', { poolId }, true],
      ['machines.pools.create', { poolId, name: 'Workers', members: [] }, true],
      ['machines.pools.update', { poolId, expectedRevision: 0, name: 'Workers', members: [] }, true],
      ['machines.pools.delete', { poolId, expectedRevision: 0 }, false],
    ] as const;
    for (const [actionId, input, opensName] of cases) {
      expect(consumes(actionId, input, { kind: 'machine', machineId: 'worker' }), actionId).toBe(opensName);
      expect(consumes(actionId, input), actionId).toBe(false);
    }
  });

  it('registers the complete Account-scoped family for UI and CLI', () => {
    for (const actionId of MACHINE_POOL_ACTION_IDS_V1) {
      expect(ACTION_IDS).toContain(actionId);
      expect(getActionSpec(actionId)).toMatchObject({
        id: actionId,
        executionPlacement: 'account',
        surfaces: { ui: true, cli: true, api: true, plugin: true },
        serverTransport: {
          method: 'POST',
          path: `/v1/machines/pools/${actionId.slice('machines.pools.'.length)}`,
        },
      });
    }
  });

  it('gives public API and trusted plugin callers the same exact family types', () => {
    expect(PUBLIC_ACTION_IDS).toEqual(expect.arrayContaining(MACHINE_POOL_ACTION_IDS_V1));
    expect(PLUGIN_INVOCABLE_ACTION_IDS).toEqual(expect.arrayContaining(MACHINE_POOL_ACTION_IDS_V1));

    type PoolPublicInputs = Pick<PublicActionInputById, MachinePoolActionIdV1>;
    type PoolPluginInputs = Pick<PluginActionInputById, MachinePoolActionIdV1>;
    type PoolPublicResults = Pick<PublicActionResultById, MachinePoolActionIdV1>;
    type PoolPluginResults = Pick<PluginActionResultById, MachinePoolActionIdV1>;
    type CanonicalInputs = Readonly<{
      [TActionId in MachinePoolActionIdV1]: MachinePoolActionInputV1<TActionId>;
    }>;
    type CanonicalResults = Readonly<{
      [TActionId in MachinePoolActionIdV1]: MachinePoolActionOutputV1<TActionId>;
    }>;

    expectTypeOf<PoolPublicInputs>().toEqualTypeOf<CanonicalInputs>();
    expectTypeOf<PoolPluginInputs>().toEqualTypeOf<CanonicalInputs>();
    expectTypeOf<PoolPublicResults>().toEqualTypeOf<CanonicalResults>();
    expectTypeOf<PoolPluginResults>().toEqualTypeOf<CanonicalResults>();
  });

  it('projects every intent through the generated exact-Home CLI command tree', () => {
    const declarations = new Map(
      listActionCliCommandDeclarations().map(({ spec, binding }) => [
        spec.id,
        { path: binding.path, acceptsServerId: spec.cli?.acceptsServerId },
      ]),
    );

    expect(Object.fromEntries(MACHINE_POOL_ACTION_IDS_V1.map((actionId) => [actionId, declarations.get(actionId)])))
      .toEqual({
        'machines.pools.list': { path: ['machines', 'pools', 'list'], acceptsServerId: true },
        'machines.pools.get': { path: ['machines', 'pools', 'get'], acceptsServerId: true },
        'machines.pools.create': { path: ['machines', 'pools', 'create'], acceptsServerId: true },
        'machines.pools.update': { path: ['machines', 'pools', 'update'], acceptsServerId: true },
        'machines.pools.delete': { path: ['machines', 'pools', 'delete'], acceptsServerId: true },
        'machines.pools.resolve': { path: ['machines', 'pools', 'resolve'], acceptsServerId: true },
      });
  });

  it('registers the family in the canonical Home-domain transport with typed errors and sealed write wire schemas', () => {
    for (const actionId of MACHINE_POOL_ACTION_IDS_V1) {
      expect(isHomeDomainActionIdV1(actionId), actionId).toBe(true);
    }
    expect(readHomeDomainActionErrorV1({ code: 'pool_not_found' })).toEqual({
      code: 'pool_not_found',
      details: { code: 'pool_not_found' },
    });
    const poolId = '72ca3a14-59d7-4aef-bcd3-589a84605545';
    expect(() => bindHomeDomainActionHttpRequestV1('machines.pools.create', {
      poolId,
      name: 'Unsealed Pool Name',
      members: [],
    })).toThrow();
    expect(bindHomeDomainActionHttpRequestV1('machines.pools.create', {
      poolId,
      name: { content: { t: 'plain', v: 'Sealed Pool Name' }, recipients: [] },
      members: [],
    })).toEqual({
      method: 'POST',
      path: '/v1/machines/pools/create',
      body: { poolId, name: { content: { t: 'plain', v: 'Sealed Pool Name' }, recipients: [] }, members: [] },
    });
  });
});
