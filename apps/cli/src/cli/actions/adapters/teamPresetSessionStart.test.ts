import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';

import { tokenizeShellWords } from '@happier-dev/protocol/tools/shellWords';
import { handleTeamPresetSessionStart } from './teamPresetSessionStart';

afterEach(() => vi.restoreAllMocks());

it('returns a Session command tied to the pending computer approval and retains the chosen Project files', async () => {
  const requestId = '516bf2cf-a96f-4fa7-9e90-66e2ac62fbc2';
  const token = ['header', Buffer.from(JSON.stringify({
    sub: 'person', provenance: { v: 1, kind: 'account', authority: 'present_user' },
  })).toString('base64url'), 'signature'].join('.');
  const home = { serverId: 'profile', serverApiUrl: 'https://home.test' };
  const placement = { kind: 'preset', homeId: 'srv_home', presetId: 'preset', poolId: 'selected-pool',
    projectFiles: { kind: 'copy_once' },
    projectFilesSource: { target: { serverId: 'srv_home', machineId: 'source' }, directory: '/source' },
  };
  vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'e2ee', updatedAt: 1 } });
  vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { kind: 'found', preset: {
    id: 'preset', homeId: 'srv_home', revision: 1, owner: { kind: 'team', teamId: 'team' },
    contentEncryptionMode: 'e2ee', content: { t: 'encrypted', c: Buffer.alloc(40).toString('base64') }, recipients: [],
    controller: { machineId: 'controller', installationId: 'installation' }, teamAcquireDelegated: true,
  } } });
  let output = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
    output += String(chunk);
    const callback = args.find(argument => typeof argument === 'function');
    if (typeof callback === 'function') callback();
    return true;
  });
  const executeAcquire = async (_actionId: string, input: unknown) => {
    expect(input).toMatchObject({ selection: { id: 'preset', poolId: 'selected-pool' } });
    return { ok: true as const, result: { kind: 'approval_request_created', artifactId: 'computer-approval' } };
  };
  await expect(handleTeamPresetSessionStart({
    credentials: { token, encryption: null }, home, serverIdentityId: 'srv_home', input: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      directory: { kind: 'path', path: '/workspace' }, sessionPlacement: placement,
    },
    requestId, managedSelection: null, explicitHome: true, json: true, getServerProfile: async () => ({
      id: 'profile', name: 'Profile', serverUrl: 'https://home.test', webappUrl: '',
      createdAt: 0, updatedAt: 0, lastUsedAt: 0,
    }), executeAcquire,
  })).resolves.toBe(true);
  const envelope = JSON.parse(output);
  expect(envelope).toMatchObject({ ok: true, data: { kind: 'approval_request_created', artifactId: 'computer-approval',
    command: expect.any(String) } });
  const command = tokenizeShellWords(envelope.data.command)!;
  const readArgument = (flag: string) => command[command.indexOf(flag) + 1];
  expect(readArgument('--managed-creation-request-id')).toBe(requestId);
  expect(readArgument('--server-id')).toBe('profile');
  expect(readArgument('--request-id')).not.toBe(requestId);
  expect(JSON.parse(readArgument('--input-json'))).toMatchObject({ sessionPlacement: placement });
});
