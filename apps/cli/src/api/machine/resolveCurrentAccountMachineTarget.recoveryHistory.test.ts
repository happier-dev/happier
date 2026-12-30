import { describe, expect, it, onTestFinished } from 'vitest';

import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';

import { sealOwnResourceDataKey } from '@/api/encryption/resourceDataKey';
import { createTwiceReplacedRecoveryAccount, startReplacedRecoveryHome } from '@/testkit/auth/rotatedRecoveryAccount';

import { createMachineContentCodec } from './machineStoredContent';
import { listCurrentAccountMachines } from './resolveCurrentAccountMachineTarget';

const accountId = 'machine-owner';
const homeId = 'srv_machine_inventory_recovery';
const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`;

function publishedMachine(id: string, custodian: string, accountRoot?: Uint8Array) {
  const dataKey = new Uint8Array(32).fill(id.length);
  const codec = createMachineContentCodec(accountRoot
    ? { encryptionMode: 'e2ee', encryptionVariant: 'dataKey', encryptionKey: dataKey }
    : { encryptionMode: 'plain' });
  const facts = {
    host: `host-${id}`, displayName: `Computer ${id}`, platform: 'linux', arch: 'arm64',
    happyCliVersion: 'test', homeDir: `/home/${id}`, happyHomeDir: `/home/${id}/.happier`,
    agentInventory: { checkedAt: 123, installedAgentIds: ['opencode'] },
  };
  return {
    id, managedMachineRef: null, active: true, revokedAt: null, replacedByMachineId: null,
    access: { custodian: { accountId: custodian, displayName: custodian }, role: custodian === accountId ? 'manage' : 'use',
      resourceMode: accountRoot ? 'e2ee' : 'plain', accessState: 'ready' },
    metadata: codec.encodeStored(MachinePublishedMetadataV1Schema.parse(facts)),
    dataEncryptionKey: accountRoot ? sealOwnResourceDataKey({ type: 'rotatedContent', contentRoot: accountRoot, recoveryLocator: new Uint8Array(32) }, 'machine', dataKey) : null,
    facts,
  };
}

describe('Machine inventory after recovery key replacements', () => {
  it('opens metadata written under both older keys with one history request and still reads current rows', async () => {
    const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
    const first = publishedMachine('first', accountId, deriveAccountContentRootV2(account.original));
    const second = publishedMachine('second', accountId, deriveAccountContentRootV2(account.middle));
    const current = publishedMachine('current', accountId, account.contentRoot);
    const foreign = publishedMachine('foreign', 'other-owner', new Uint8Array(32).fill(81));
    let rows = [current, foreign];
    const home = await startReplacedRecoveryHome({ homeId, accountId, account, configure: app => {
      app.get('/v1/machines', async () => rows.map(({ facts: _facts, ...row }) => row));
    } });
    onTestFinished(home.close);
    const list = () => listCurrentAccountMachines({ token, serverHttpBaseUrl: home.origin, credentials: {
      token, encryption: { type: 'rotatedContent', contentRoot: account.contentRoot, recoveryLocator: account.locator },
    } });
    const visible = ({ id, facts }: ReturnType<typeof publishedMachine>) => ({
      id, label: facts.displayName, platform: facts.platform, arch: facts.arch, homeDir: facts.homeDir, agentInventory: facts.agentInventory,
    });

    const currentOnly = await list();
    expect(currentOnly[0]).toMatchObject(visible(current));
    expect(currentOnly[1]).toMatchObject({ id: foreign.id, label: foreign.id, access: foreign.access });
    expect(currentOnly[1]).not.toHaveProperty('platform');
    expect(home.state.historyReads).toBe(0);

    rows = [first, second, current, foreign];
    const retained = await list();
    expect(retained.slice(0, 3)).toMatchObject([visible(first), visible(second), visible(current)]);
    expect(retained[3]).toEqual(currentOnly[1]);
    expect(home.state.historyReads).toBe(1);
    expect(home.state.unexpected).toEqual([]);

    home.state.historyStatus = 503;
    const unavailable = await list();
    expect(unavailable[0]).toMatchObject({ id: first.id, label: first.id });
    expect(unavailable[0]).not.toHaveProperty('homeDir');
    expect(unavailable[2]).toMatchObject(visible(current));
    expect(home.state.historyReads).toBe(2);
  });

  it('keeps plain Machine metadata readable without an Account history request', async () => {
    const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
    const { facts, ...plain } = publishedMachine('plain', accountId);
    const home = await startReplacedRecoveryHome({ homeId, accountId, account, configure: app => {
      app.get('/v1/machines', async () => [plain]);
    } });
    onTestFinished(home.close);
    home.state.mode = 'plain';
    expect(await listCurrentAccountMachines({ token, credentials: { token, encryption: null }, serverHttpBaseUrl: home.origin }))
      .toMatchObject([{ id: plain.id, label: facts.displayName, platform: facts.platform, homeDir: facts.homeDir,
        agentInventory: facts.agentInventory }]);
    expect(home.state.historyReads).toBe(0);
    expect(home.state.unexpected).toEqual([]);
  });
});
