import { describe, expect, it } from 'vitest';

import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';

import {
  createDeploymentEnvironmentHeaderV1,
  createDeploymentReceiptHeaderV1,
} from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import {
  changesDeploymentEnvironmentAccessV1,
  prepareDeploymentEnvironmentRecipientsV1,
  prepareProjectSourceDeploymentRecipientsV1,
  withDeploymentEnvironmentRecipientDeliveryV1,
  type DeploymentContentRecipientPortsV1,
} from './contentRecipients.js';

const context = {
  surface: 'cli',
  authority: 'present_user',
} as ActionExecutorContext;
const reference = (id: string) => ({
  contentArtifactId: id,
  contentHeaderVersion: 1,
  contentBodyVersion: 1,
});

// Home answers are the boundary here: the stored rows' read projections, built by the canonical fixtures.
function domain(id: string) {
  return {
    v: 1, id: `${id}-domain`, environmentId: id, targetLinkId: `${id}-runtime`,
    revision: 1, state: 'active', createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1,
    ...reference(`${id}-domain-content`),
  };
}
function home(options: Readonly<{ domainsFail?: boolean; receiptFails?: boolean; inventory?: 'complete' | 'partial' }> = {}) {
  const prepared: string[][] = [];
  const calls: string[] = [];
  const ports = {
    async deploymentAction(
      actionId: string,
      input: Readonly<Record<string, unknown>>,
    ) {
      calls.push(actionId);
      if (actionId === 'deployments.environments.list')
        return {
          ok: true,
          nextCursor: null,
          items: ['env-a', 'env-b'].map(id => createDeploymentEnvironmentHeaderV1({ id, ...reference(`${id}-content`) })),
          ...(options.inventory ? {
            coverage: options.inventory,
            runtimeTargetLinks: ['env-a', 'env-b'].flatMap(id => [
              createDeploymentTargetLinkHeaderV1({ id: `${id}-runtime`, environmentId: id,
                activeDeploymentId: `${id}-deploy`, ...reference(`${id}-runtime-content`) }),
              createDeploymentTargetLinkHeaderV1({ id: `${id}-retained`, environmentId: id,
                ...reference(`${id}-retained-content`) }),
            ]),
            liveAddressDomains: options.inventory === 'complete' ? [domain('env-a'), domain('env-b')] : [domain('env-a')],
          } : {}),
        };
      const id = String(input.environmentId);
      if (actionId === 'deployments.environments.get')
        return {
          ok: true,
          environment: createDeploymentEnvironmentHeaderV1({
            id,
            ...reference(`${id}-content`),
          }),
          targetLinks: [
            createDeploymentTargetLinkHeaderV1({
              id: `${id}-runtime`,
              environmentId: id,
              activeDeploymentId: `${id}-deploy`,
              ...reference(`${id}-runtime-content`),
            }),
            createDeploymentTargetLinkHeaderV1({
              id: `${id}-retained`,
              environmentId: id,
              // No active deployment: no receipt to deliver for this link.
              activeDeploymentId: undefined,
              ...reference(`${id}-retained-content`),
            }),
          ],
        };
      if (actionId === 'deployments.domains.list') {
        if (options.domainsFail)
          return {
            ok: false,
            errorCode: 'unsupported_action',
            error: 'unsupported_action',
          };
        return {
          ok: true,
          environmentId: id,
          revision: 1,
          nextCursor: null,
          domains: [domain(id)],
        };
      }
      if (actionId === 'deployments.receipts.get') {
        if (options.receiptFails)
          return { ok: false, errorCode: 'deployment_unavailable', error: 'deployment_unavailable' };
        const deploymentId = String(input.deploymentId);
        return {
          ok: true,
          deployment: createDeploymentReceiptHeaderV1({
            id: deploymentId,
            environmentId: id,
            targetLinkId: `${id}-runtime`,
            ...reference(`${deploymentId}-receipt-content`),
          }),
        };
      }
      throw new Error(`unexpected ${actionId}`);
    },
    async readDefaults() {
      return {
        ok: true,
        projectSourceId: 'source',
        sourceRevision: 1,
        revision: 1,
        content: reference('defaults-content'),
      };
    },
    async prepareArtifactRecipients(ids: readonly string[]) {
      prepared.push([...ids]);
    },
  };
  return {
    ports: ports as unknown as DeploymentContentRecipientPortsV1,
    prepared,
    calls,
  };
}

describe('deployment content recipient delivery', () => {
  it('delivers one Environment content, every target link, each link\'s active receipt and its Domains in one preparation', async () => {
    const { ports, prepared } = home();
    await expect(
      prepareDeploymentEnvironmentRecipientsV1(
        ports,
        { serverId: 'home', environmentId: 'env-a' },
        context,
      ),
    ).resolves.toBeUndefined();
    expect(prepared).toEqual([
      [
        'env-a-content',
        'env-a-runtime-content',
        'env-a-retained-content',
        'env-a-deploy-receipt-content',
        'env-a-domain-content',
      ],
    ]);
  });

  it('still delivers the Environment heads when the active receipt read is refused', async () => {
    const { ports, prepared } = home({ receiptFails: true });
    await prepareDeploymentEnvironmentRecipientsV1(ports, { serverId: 'home', environmentId: 'env-a' }, context);
    expect(prepared).toEqual([
      ['env-a-content', 'env-a-runtime-content', 'env-a-retained-content', 'env-a-domain-content'],
    ]);
  });

  it('delivers every Source head, each active receipt and defaults, and never lists receipt history', async () => {
    const { ports, prepared, calls } = home();
    await expect(
      prepareProjectSourceDeploymentRecipientsV1(
        ports,
        { serverId: 'home', projectSourceId: 'source' },
        context,
      ),
    ).resolves.toBeUndefined();
    expect(new Set(prepared.flat())).toEqual(
      new Set([
        'env-a-content',
        'env-a-runtime-content',
        'env-a-retained-content',
        'env-a-deploy-receipt-content',
        'env-a-domain-content',
        'env-b-content',
        'env-b-runtime-content',
        'env-b-retained-content',
        'env-b-deploy-receipt-content',
        'env-b-domain-content',
        'defaults-content',
      ]),
    );
    expect(calls).not.toContain('deployments.receipts.list');
  });

  it('delivers the same Artifact ids from complete inventory and direct Domain pages', async () => {
    const complete = home({ inventory: 'complete' });
    const partial = home({ inventory: 'partial' });
    const fallback = home();
    for (const { ports } of [complete, partial, fallback]) {
      await prepareProjectSourceDeploymentRecipientsV1(ports, { serverId: 'home', projectSourceId: 'source' }, context);
    }
    const selected = (fixture: ReturnType<typeof home>) => [...(fixture.prepared[0] ?? [])].sort();
    const domainRequests = (fixture: ReturnType<typeof home>) =>
      fixture.calls.filter(actionId => actionId === 'deployments.domains.list');
    expect(selected(complete)).toContain('env-b-domain-content');
    expect(selected(complete)).toEqual(selected(partial));
    expect(selected(complete)).toEqual(selected(fallback));
    expect(domainRequests(complete)).toHaveLength(0);
    expect(domainRequests(partial)).toHaveLength(2);
    expect(domainRequests(fallback)).toHaveLength(2);
  });

  it('still delivers readable heads when one read is refused', async () => {
    const { ports, prepared } = home({ domainsFail: true });
    await expect(
      prepareDeploymentEnvironmentRecipientsV1(
        ports,
        { serverId: 'home', environmentId: 'env-a' },
        context,
      ),
    ).resolves.toBeUndefined();
    expect(prepared).toEqual([
      ['env-a-content', 'env-a-runtime-content', 'env-a-retained-content', 'env-a-deploy-receipt-content'],
    ]);
  });

  it('settles without failing when the keyholder preparation is refused', async () => {
    const { ports } = home();
    const refused = {
      ...ports,
      prepareArtifactRecipients: async () => {
        throw new Error('artifact_access_forbidden');
      },
    };
    await expect(
      prepareDeploymentEnvironmentRecipientsV1(
        refused,
        { serverId: 'home', environmentId: 'env-a' },
        context,
      ),
    ).resolves.toBeUndefined();
  });

  it('selects only Permissions edits as Environment access changes', () => {
    expect(
      changesDeploymentEnvironmentAccessV1({
        patch: { deployerMode: 'chosen' },
      }),
    ).toBe(true);
    expect(
      changesDeploymentEnvironmentAccessV1({ patch: { dataEditors: [] } }),
    ).toBe(true);
    expect(
      changesDeploymentEnvironmentAccessV1({
        patch: { protection: 'production' },
      }),
    ).toBe(false);
    expect(changesDeploymentEnvironmentAccessV1({})).toBe(false);
  });

  describe('Permissions Save delivery', () => {
    const update = (patch: Readonly<Record<string, unknown>>, expectedRevision = 3) => ({ serverId: 'home', environmentId: 'env-a',
      ...reference('env-a-content'), expectedRevision, patch });
    async function save(patch: Readonly<Record<string, unknown>>, savedRevision: number, ports: 'own' | 'none' = 'own') {
      const fixture = home();
      const route = (async (actionId: string, input: Readonly<Record<string, unknown>>, context: ActionExecutorContext) =>
        actionId === 'deployments.environments.update' ? { ok: true, environmentId: 'env-a', revision: savedRevision }
          : fixture.ports.deploymentAction(actionId as never, input as never, context)) as DeploymentContentRecipientPortsV1['deploymentAction'];
      const wrapped = withDeploymentEnvironmentRecipientDeliveryV1(route, () => ports === 'own' ? fixture.ports : null);
      const result = await wrapped('deployments.environments.update', update(patch) as never, context);
      return { result, prepared: fixture.prepared };
    }

    it('delivers after a committed Permissions change and returns the route result unchanged', async () => {
      const { result, prepared } = await save({ deployerMode: 'chosen', deployerPrincipals: [{ kind: 'team', teamId: 'team' }] }, 4);
      expect(result).toEqual({ ok: true, environmentId: 'env-a', revision: 4 });
      expect(prepared).toHaveLength(1);
    });

    it('delivers nothing for an unchanged Save, a non-access edit, or a host without its own keys', async () => {
      expect((await save({ deployerMode: 'chosen' }, 3)).prepared).toEqual([]);
      expect((await save({ protection: 'production' }, 4)).prepared).toEqual([]);
      expect((await save({ deployerMode: 'chosen' }, 4, 'none')).prepared).toEqual([]);
    });

    it('settles a committed Save as succeeded when the caller aborts during delivery', async () => {
      const fixture = home();
      const controller = new AbortController();
      const aborting = { ...fixture.ports, async prepareArtifactRecipients() {
        controller.abort();
        throw new DOMException('aborted', 'AbortError');
      } };
      const route = (async () => ({ ok: true, environmentId: 'env-a', revision: 4 })) as DeploymentContentRecipientPortsV1['deploymentAction'];
      const wrapped = withDeploymentEnvironmentRecipientDeliveryV1(route, () => aborting);
      await expect(wrapped('deployments.environments.update', update({ deployerMode: 'chosen' }) as never,
        { ...context, signal: controller.signal })).resolves.toEqual({ ok: true, environmentId: 'env-a', revision: 4 });
    });
  });

  it('[R6]: overlaps deployments.receipts.get with deployments.domains.list inside collectEnvironmentHeads', async () => {
    const base = home();
    let releaseReceipt!: () => void;
    let receiptPending = false;
    let domainsStartedWhileReceiptPending = false;
    const receiptGate = new Promise<void>(resolve => { releaseReceipt = resolve; });
    const ports: DeploymentContentRecipientPortsV1 = {
      ...base.ports,
      async deploymentAction(actionId, input, ctx) {
        if (actionId === 'deployments.receipts.get') {
          receiptPending = true;
          await receiptGate;
          receiptPending = false;
          return base.ports.deploymentAction(actionId, input, ctx);
        }
        if (actionId === 'deployments.domains.list') {
          domainsStartedWhileReceiptPending = receiptPending;
          releaseReceipt();
          return base.ports.deploymentAction(actionId, input, ctx);
        }
        return base.ports.deploymentAction(actionId, input, ctx);
      },
    };
    const pending = prepareDeploymentEnvironmentRecipientsV1(
      ports,
      { serverId: 'home', environmentId: 'env-a' },
      context,
    );
    await new Promise(resolve => setTimeout(resolve, 20));
    if (!domainsStartedWhileReceiptPending) releaseReceipt();
    await pending;
    expect(domainsStartedWhileReceiptPending).toBe(true);
    expect(base.prepared).toEqual([
      [
        'env-a-content',
        'env-a-runtime-content',
        'env-a-retained-content',
        'env-a-deploy-receipt-content',
        'env-a-domain-content',
      ],
    ]);
  });

  it('[R6]: overlaps ports.readDefaults with environments list+collect inside prepareProjectSourceDeploymentRecipientsV1', async () => {
    const base = home();
    let releaseEnvList!: () => void;
    let envListPending = false;
    let readDefaultsStartedWhileEnvListPending = false;
    const envListGate = new Promise<void>(resolve => { releaseEnvList = resolve; });
    const ports: DeploymentContentRecipientPortsV1 = {
      ...base.ports,
      async deploymentAction(actionId, input, ctx) {
        if (actionId === 'deployments.environments.list') {
          envListPending = true;
          await envListGate;
          envListPending = false;
        }
        return base.ports.deploymentAction(actionId, input, ctx);
      },
      async readDefaults(sourceId, ctx) {
        readDefaultsStartedWhileEnvListPending = envListPending;
        releaseEnvList();
        return base.ports.readDefaults(sourceId, ctx);
      },
    };
    const pending = prepareProjectSourceDeploymentRecipientsV1(
      ports,
      { serverId: 'home', projectSourceId: 'source' },
      context,
    );
    await new Promise(resolve => setTimeout(resolve, 20));
    if (!readDefaultsStartedWhileEnvListPending) releaseEnvList();
    await pending;
    expect(readDefaultsStartedWhileEnvListPending).toBe(true);
    expect(base.prepared).toHaveLength(1);
    expect(base.prepared[0]?.at(-1)).toBe('defaults-content');
  });

  it('delivers retained database content omitted from inventory, within the listed Environments', async () => {
    const envIds = ['env-1', 'env-2', 'env-3', 'env-4'];
    const prepared: string[][] = [];
    const counts = { environmentsList: 0, environmentsGet: 0, receiptsGet: 0, domainsList: 0 };
    const ports: DeploymentContentRecipientPortsV1 = {
      async deploymentAction(actionId, input) {
        const record = input as Readonly<Record<string, unknown>>;
        if (actionId === 'deployments.environments.list') {
          counts.environmentsList++;
          return {
            ok: true,
            nextCursor: null,
            items: envIds.map(id => createDeploymentEnvironmentHeaderV1({
              id,
              runtimeTargetLinkId: `${id}-runtime`,
              ...reference(`${id}-content`),
            })),
            runtimeTargetLinks: envIds.map(id => createDeploymentTargetLinkHeaderV1({
              id: `${id}-runtime`,
              environmentId: id,
              activeDeploymentId: `${id}-deploy`,
              ...reference(`${id}-runtime-content`),
            })),
            dataTargetLinks: envIds.map(id => createDeploymentTargetLinkHeaderV1({
              id: `${id}-data`,
              environmentId: id,
              role: 'data',
              source: { kind: 'plugin', contribution: { pluginId: 'postgres', localId: 'pg' } },
              targetKind: 'postgres',
              machines: [],
              members: [],
              activeDeploymentId: undefined,
              ...reference(`${id}-data-content`),
            })),
            coverage: 'complete',
            liveAddressDomains: [...envIds, 'other-environment'].map(domain),
            servingDeployments: envIds.map(id => createDeploymentReceiptHeaderV1({
              id: `${id}-deploy`,
              environmentId: id,
              targetLinkId: `${id}-runtime`,
              ...reference(`${id}-deploy-receipt-content`),
            })),
          };
        }
        if (actionId === 'deployments.environments.get') {
          counts.environmentsGet++;
          const id = String(record.environmentId);
          return {
            ok: true,
            environment: createDeploymentEnvironmentHeaderV1({ id, runtimeTargetLinkId: `${id}-runtime`, ...reference(`${id}-content`) }),
            targetLinks: [
              createDeploymentTargetLinkHeaderV1({ id: `${id}-runtime`, environmentId: id, activeDeploymentId: `${id}-deploy`, ...reference(`${id}-runtime-content`) }),
              createDeploymentTargetLinkHeaderV1({ id: `${id}-data`, environmentId: id, role: 'data',
                source: { kind: 'plugin', contribution: { pluginId: 'postgres', localId: 'pg' } }, targetKind: 'postgres',
                machines: [], members: [], activeDeploymentId: undefined, ...reference(`${id}-data-content`) }),
              createDeploymentTargetLinkHeaderV1({ id: `${id}-detached`, environmentId: id, role: 'data', state: 'detached', detachedAtMs: 2,
                source: { kind: 'plugin', contribution: { pluginId: 'postgres', localId: 'pg' } }, targetKind: 'postgres',
                machines: [], members: [], activeDeploymentId: undefined, ...reference(`${id}-detached-content`) }),
            ],
          };
        }
        if (actionId === 'deployments.receipts.get') {
          counts.receiptsGet++;
          const id = String(record.environmentId);
          const deploymentId = String(record.deploymentId);
          return {
            ok: true,
            deployment: createDeploymentReceiptHeaderV1({
              id: deploymentId, environmentId: id, targetLinkId: `${id}-runtime`,
              ...reference(`${deploymentId}-receipt-content`),
            }),
          };
        }
        if (actionId === 'deployments.domains.list') {
          counts.domainsList++;
          const id = String(record.environmentId);
          return {
            ok: true, environmentId: id, revision: 1, nextCursor: null,
            domains: [{
              v: 1, id: `${id}-domain`, environmentId: id, targetLinkId: `${id}-runtime`,
              revision: 1, state: 'active', createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1,
              ...reference(`${id}-domain-content`),
            }],
          };
        }
        throw new Error(`unexpected ${actionId}`);
      },
      async readDefaults() {
        return { ok: true, projectSourceId: 'source', sourceRevision: 1, revision: 1, content: reference('defaults-content') };
      },
      async prepareArtifactRecipients(ids) { prepared.push([...ids]); },
    };

    await prepareProjectSourceDeploymentRecipientsV1(ports, { serverId: 'home', projectSourceId: 'source' }, context);

    expect(new Set(prepared.flat())).toEqual(new Set([
      ...envIds.flatMap(id => [
        `${id}-content`, `${id}-runtime-content`, `${id}-data-content`, `${id}-detached-content`,
        `${id}-deploy-receipt-content`, `${id}-domain-content`,
      ]),
      'defaults-content',
    ]));
    expect(counts).toEqual({
      environmentsList: 1,
      environmentsGet: envIds.length,
      receiptsGet: 0,
      domainsList: 0,
    });
  });
});
