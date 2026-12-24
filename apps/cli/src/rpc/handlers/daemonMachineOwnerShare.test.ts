import { expect, it } from 'vitest';
import nacl from 'tweetnacl';
import { socketRpcCodec, type SocketRpcContent } from '@happier-dev/sync-client';
import type { MachineMetadataFieldPortV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import { openMachineOwnerShareStatementV1, readMachineOwnerShareRemainingV1, updateMachineOwnerShareStatementV1, type MachineShareChange } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { decodeBase64, decrypt, encodeBase64, encrypt } from '@/api/encryption';
import { registerDaemonMachineOwnerShareRpcHandlers } from './daemonMachineOwnerShare';

const METHOD = 'machines.ownerShare.change';
const account = (accountId: string) => ({ kind: 'account', accountId }) as const;
const team = (teamId: string) => ({ kind: 'team', teamId }) as const;

async function fixture() {
  const identity = { homeId: 'srv_home', accountId: 'owner', machineId: 'machine', installationId: 'installation' };
  const contentRoot = nacl.randomBytes(32);
  const key = nacl.randomBytes(32);
  const content: SocketRpcContent = { mode: 'e2ee', cipher: {
    encryptRaw: async value => encodeBase64(encrypt(key, 'dataKey', value)),
    decryptRaw: async value => decrypt(key, 'dataKey', decodeBase64(value)),
  } };
  const callId = '0123456789abcdef0123456789abcdef';
  let metadata: Record<string, unknown> = { host: 'h' };
  let metadataVersion = 1;
  let grants: { principal: PrincipalRefV1; level: 'view' | 'admin' }[] = [
    { principal: account('manager'), level: 'admin' }, { principal: account('user'), level: 'view' }, { principal: team('crew'), level: 'view' },
  ];
  let hasOwnerKey = true;
  let deliveryFails = false;
  let deliveries = 0;
  let beforeWrite: (() => Promise<void>) | undefined;
  const port: MachineMetadataFieldPortV1 = {
    read: async () => ({ status: 'ready', metadata, metadataVersion }),
    compareAndSwap: async input => {
      const interrupt = beforeWrite;
      beforeWrite = undefined;
      await interrupt?.();
      if (input.expectedMetadataVersion !== metadataVersion) return { status: 'conflict', metadata, metadataVersion };
      metadata = input.metadata;
      return { status: 'applied', metadata, metadataVersion: ++metadataVersion };
    },
  };
  const readGrants = async () => {
    const custodian = { accountId: identity.accountId, displayName: 'Owner' };
    return { machineId: identity.machineId, custodian, access: { custodian, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' },
      canManage: true, ownDirectGrant: false, ownAccessSources: [],
      grants: grants.map(grant => ({ machineId: identity.machineId, ...grant, display: { name: 'Somebody' }, readiness: 'ready', audience: [],
        removal: { losesAccessAccountIds: [] } })) };
  };
  const recordAsOwner = (principal: PrincipalRefV1, level: 'view' | 'admin') => updateMachineOwnerShareStatementV1({ port, identity, contentRoot,
    randomBytes: nacl.randomBytes, change: { principal, role: level === 'admin' ? 'manage' : 'use' },
    readRemaining: async () => readMachineOwnerShareRemainingV1(await readGrants(), identity.machineId, identity.accountId) });
  for (const { principal, level } of grants) expect(await recordAsOwner(principal, level)).toBe('applied');
  const installed = { token: `header.${Buffer.from(JSON.stringify({ sub: identity.accountId })).toString('base64url')}.signature` };
  const manager = new RpcHandlerManager({ scopePrefix: identity.machineId, localMachineId: identity.machineId,
    encryptionMode: 'e2ee', encryptionKey: key, encryptionVariant: 'dataKey', logger: () => {},
    // Home's admission is the network boundary; the record check, the handler and the write stay real.
    authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId: identity.machineId,
      resolveInstallationId: () => identity.installationId, resolveCustodianAccountId: async () => identity.accountId,
      resolveHomeServerIdentityId: async () => identity.homeId, verifyMachineAdmission: async () => true,
      readOwnerShareCustody: () => ({ installed, read: async () => ({ accountId: identity.accountId, contentRoot,
        statement: metadata.ownerShareStatement, metadataVersion }) }) }, 'authenticated_home_socket') });
  registerDaemonMachineOwnerShareRpcHandlers(manager, { machineId: identity.machineId, randomBytes: nacl.randomBytes,
    readOwner: async () => hasOwnerKey ? { identity, contentRoot } : null, captureMetadataPort: () => port, readGrants,
    deliverKeys: async () => { deliveries++; if (deliveryFails) throw new Error('offline'); } });
  const setGrant = (principal: PrincipalRefV1, level?: 'view' | 'admin') => {
    grants = [...grants.filter(grant => JSON.stringify(grant.principal) !== JSON.stringify(principal)), ...(level ? [{ principal, level }] : [])];
  };
  const before = async () => JSON.stringify(await openMachineOwnerShareStatementV1(metadata.ownerShareStatement, identity, contentRoot));
  return {
    before,
    record: () => openMachineOwnerShareStatementV1(metadata.ownerShareStatement, identity, contentRoot),
    setGrant,
    ownerSharesBeforeNextWrite: (principal: PrincipalRefV1, level: 'view' | 'admin') => {
      beforeWrite = async () => { setGrant(principal, level); expect(await recordAsOwner(principal, level)).toBe('applied'); };
    },
    loseOwnerKey: () => { hasOwnerKey = false; },
    failDelivery: () => { deliveryFails = true; },
    deliveries: () => deliveries,
    ask: async (actorAccountId: string, change: MachineShareChange, options: { homeRole?: 'use' | 'manage'; teams?: string[]; machineId?: string } = {}) => {
      const method = `${identity.machineId}:${METHOD}`;
      const response = await manager.handleRequest({ method,
        params: await socketRpcCodec.encodeParams(content, { machineId: options.machineId ?? identity.machineId, ...change }, { method, callId }),
        machineAdmission: { machineId: identity.machineId, installationId: identity.installationId, custodianAccountId: identity.accountId,
          actorAccountId, role: options.homeRole ?? 'manage', encryptionMode: 'e2ee', metadataVersion,
          ...(options.teams ? { admittedTeamIds: options.teams } : {}) } }, undefined, 'authenticated_home_socket');
      return typeof response === 'string' ? socketRpcCodec.decodeResult(content, { ok: true, result: response }, callId) : response;
    },
  };
}

it('adds, changes and removes a person or Team for a manager, and delivers keys', async () => {
  const f = await fixture();
  f.setGrant(account('bob'), 'view');
  expect(await f.ask('manager', { principal: account('bob'), role: 'use' })).toEqual({ status: 'applied' });
  expect((await f.record())?.use?.accountIds).toEqual(expect.arrayContaining(['user', 'bob']));
  f.setGrant(team('design'), 'admin');
  expect(await f.ask('manager', { principal: team('design'), role: 'manage' })).toEqual({ status: 'applied' });
  expect((await f.record())?.manage?.teamIds).toEqual(['design']);
  expect((await f.record())?.use?.teamIds).toEqual(['crew']);
  // A member of a Team named with Manage is a manager too.
  f.setGrant(account('bob'));
  expect(await f.ask('designer', { principal: account('bob') }, { teams: ['design'] })).toEqual({ status: 'applied' });
  expect((await f.record())?.use?.accountIds).toEqual(['user']);
  expect(f.deliveries()).toBe(2);
});

it('keeps the Team the owner shares with while a manager shares with another', async () => {
  const f = await fixture();
  f.setGrant(team('design'), 'view');
  f.ownerSharesBeforeNextWrite(team('sales'), 'view');
  expect(await f.ask('manager', { principal: team('design'), role: 'use' })).toEqual({ status: 'applied' });
  expect((await f.record())?.use?.teamIds).toEqual(['crew', 'sales', 'design']);
});

it('refuses everybody the record does not name as a manager, whatever the Home says', async () => {
  const f = await fixture();
  f.setGrant(account('bob'), 'view');
  const before = await f.before();
  const change = { principal: account('bob'), role: 'use' } as const;
  expect(await f.ask('user', change)).toMatchObject({ errorCode: 'machine_manage_required' });
  expect(await f.ask('member', change, { teams: ['crew'] })).toMatchObject({ errorCode: 'machine_manage_required' });
  expect(await f.ask('stranger', change)).toMatchObject({ errorCode: 'machine_owner_share_required' });
  expect(await f.ask('manager', change, { homeRole: 'use' })).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
  // The owner's own App and CLI write the record, so a call in the owner's name isn't theirs.
  expect(await f.ask('owner', change)).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
  expect(await f.before()).toBe(before);
  expect(f.deliveries()).toBe(0);
});

it("refuses a change the Home hasn't saved, so a token or an Agent without permission changes nothing", async () => {
  const f = await fixture();
  const before = await f.before();
  const refused = { status: 'grant_not_saved' };
  expect(await f.ask('manager', { principal: account('bob'), role: 'use' })).toEqual(refused);
  expect(await f.ask('manager', { principal: account('user'), role: 'manage' })).toEqual(refused);
  expect(await f.ask('manager', { principal: account('user') })).toEqual(refused);
  expect(await f.before()).toBe(before);
});

it('never touches the owner or another computer', async () => {
  const f = await fixture();
  const before = await f.before();
  for (const change of [{ principal: account('owner') }, { principal: account('owner'), role: 'use' }] as const) {
    expect(await f.ask('manager', change)).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
  }
  f.setGrant(account('bob'), 'view');
  expect(await f.ask('manager', { principal: account('bob'), role: 'use' }, { machineId: 'another' })).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
  expect(await f.before()).toBe(before);
});

it("says so without the owner's key, and keeps a recorded change when key delivery has to wait", async () => {
  const f = await fixture();
  f.setGrant(account('bob'), 'view');
  f.failDelivery();
  expect(await f.ask('manager', { principal: account('bob'), role: 'use' })).toEqual({ status: 'applied' });
  f.loseOwnerKey();
  f.setGrant(account('bob'));
  expect(await f.ask('manager', { principal: account('bob') })).toEqual({ status: 'locked' });
  expect((await f.record())?.use?.accountIds).toContain('bob');
});
