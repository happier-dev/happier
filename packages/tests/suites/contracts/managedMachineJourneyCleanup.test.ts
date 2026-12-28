import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { expect, it } from 'vitest';

import { runManagedMachineJourney } from '../../src/scenarios/managedMachines.scenario';

type Journey = Parameters<typeof runManagedMachineJourney>[0];

it.each([
  null,
  'before-delete.inspect.json',
  'before-delete.controller.json',
  'journey-timings.json',
])('confirms Delete when the journey fails with blocked artifact path %j', async (blockedPath) => {
  const testDir = await mkdtemp(join(tmpdir(), 'managed-journey-cleanup-'));
  const provider = { pluginId: 'fixture.compute', localId: 'vm' };
  const launch = { provider, schemaVersion: 1, name: 'fixture', choices: {} };
  const emptySchema = { type: 'object', properties: {}, additionalProperties: false };
  const originalFailure = new Error('Controller disconnected during installation');
  let deleted = false;
  let observedAbsence = false;
  const ok = (result: unknown) => ({ ok: true as const, result });
  const executeConfirmed = async (id: ActionId, input: unknown) => {
    switch (id) {
      case 'machines.provisioners.list':
        return ok({ provisioners: [{
          contribution: provider, occurrenceId: 'fixture', acquireExecutionTarget: 'daemon',
          descriptor: {
            id: 'vm', title: { key: 'vm', fallback: 'VM' }, icon: 'server', resourceKind: 'vm',
            launchSchema: emptySchema, resourceSchema: emptySchema, schemaVersion: 1, platforms: ['linux'],
            prerequisites: [], billing: { location: 'local', stoppedBilling: 'not-billed' },
            retention: { supportedIntents: ['delete'] },
            actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', destroy: 'destroy' },
          },
        }] });
      case 'machines.provisioners.check':
        return ok({ available: true });
      case 'machines.provisioners.options':
        return ok({ base: { launch: {} }, dimensions: { size: [], image: [], location: [], network: [], duration: [] } });
      case 'machines.managed.acquire':
        return ok({ managedId: 'managed', operation: { operationId: 'create' } });
      case 'action.operations.get':
        if ((input as { waitForTerminal?: boolean }).waitForTerminal) throw originalFailure;
        return ok({ kind: 'found', operation: {
          version: 1, operationId: 'create', revision: 1, actionId: 'machines.managed.acquire',
          state: 'running', title: 'Create', scope: { accountId: 'account', machineId: 'controller' },
          createdAt: 0, startedAt: 0, cancellation: 'unsupported',
        } });
      case 'machines.managed.inspect':
        return ok({ machine: { id: 'managed' } });
      case 'machines.managed.get':
        if (deleted) observedAbsence = true;
        return ok({ id: 'managed', homeId: 'home', custodianAccountId: 'account', creationState: 'active',
          launch, allocation: deleted ? 'confirmed-absent' : 'may-exist', intentRevision: deleted ? 2 : 1,
          desired: deleted ? 'delete' : 'start', desiredWhen: 'now', retention: { kind: 'until-delete' },
          wakeOnAcceptedMessage: true });
      case 'machines.managed.delete':
        expect(input).toMatchObject({ managedId: 'managed', expectedRevision: 1 });
        deleted = true;
        return ok({ kind: 'accepted', managedId: 'managed', intentRevision: 2,
          machineReferences: { homeId: 'home', machineId: null, references: [], unavailable: [], coverage: 'complete' } });
      default:
        throw new Error(`Unexpected fixture action: ${id}`);
    }
  };

  try {
    await writeFile(join(testDir, 'installation-identity.json'), JSON.stringify({
      version: 1, installationId: 'installation', createdAt: 0,
      publicKey: Buffer.from('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a', 'hex').toString('base64url'),
      privateKey: Buffer.alloc(64).toString('base64url'),
    }));
    if (blockedPath) await mkdir(join(testDir, blockedPath));
    // The failed installation exits before the journey uses the account or online UI methods.
    const rejected = expect(runManagedMachineJourney({
      fixture: { serverId: 'home' } as Journey['fixture'],
      controller: { homeDir: testDir, target: { machineId: 'controller' } } as Journey['controller'],
      account: {} as Journey['account'],
      ui: { serverId: 'home', executeConfirmed } as Journey['ui'],
      testDir, provider, selectors: {}, selection: {}, agentTarget: {}, guestDirectory: '/fixture',
      enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' }, requireSshTrust: false,
    })).rejects;

    if (blockedPath === null) {
      await rejected.toBe(originalFailure);
    } else {
      await rejected.toMatchObject({ errors: [originalFailure, expect.objectContaining({
        code: 'EISDIR', path: join(testDir, blockedPath),
      })] });
    }
    expect(observedAbsence).toBe(true);
  } finally {
    await rm(testDir, { recursive: true, force: true });
  }
});
