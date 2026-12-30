import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { describe, expect, it, vi } from 'vitest';

import { createBuiltinRelayAccessSelection as selection } from '@happier-dev/cli-common/relayAccess';
import type { SystemTaskSshConnectionConfig } from '@happier-dev/cli-common/systemTasks';

import { createRelayAccessConfigStore } from './relayAccessConfigStore.js';

describe('relayAccessConfigStore', () => {
  it('reads the canonical selection from the exact addressed SSH target', async () => {
    const config = { provider: { kind: 'builtin', id: 'lan' }, config: { url: 'https://relay.remote.example.test' }, credentialRefs: [] };
    const ssh: SystemTaskSshConnectionConfig = { target: 'dev@example.test', auth: 'agent', port: 2222 };
    const runRemoteText = vi.fn(async () => ({ status: 0, stdout: JSON.stringify(config), stderr: '' }));
    const store = createRelayAccessConfigStore({ resolveHappyHomeDir: () => '/unused-local-home', ssh: {
      runRemoteText, copyLocalFileToRemote: async () => undefined,
    } });
    expect(await store.readConfig({ target: { kind: 'ssh', ssh } })).toEqual({ selection: config });
    expect(runRemoteText).toHaveBeenCalledWith(expect.objectContaining({ ssh }));
  });

  it('writes local relay access config into an already-resolved happy home dir (no nested .happier)', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'hsetup-relay-access-local-'));
    const happyHomeDir = join(rootDir, '.happier');
    try {
      const store = createRelayAccessConfigStore({
        resolveHappyHomeDir: () => happyHomeDir,
      });

      const config = selection('lan', { url: 'http://192.168.0.2:3005' });

      await store.writeConfig({
        target: { kind: 'local' },
        config,
      });

      const persisted = await readFile(join(happyHomeDir, 'relay', 'access', 'local.json'), 'utf8');
      expect(JSON.parse(persisted)).toEqual(config);
      expect(await store.readConfig({ target: { kind: 'local' } })).toEqual({ selection: config });
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it('writes local relay access config into an override happy home dir (HAPPIER_HOME_DIR style)', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'hsetup-relay-access-home-override-'));
    try {
      const store = createRelayAccessConfigStore({
        resolveHappyHomeDir: () => happyHomeDir,
      });

      const config = selection('localOnly');

      await store.writeConfig({
        target: { kind: 'local' },
        config,
      });

      const persisted = await readFile(join(happyHomeDir, 'relay', 'access', 'local.json'), 'utf8');
      expect(JSON.parse(persisted)).toEqual(config);
      expect(await store.readConfig({ target: { kind: 'local' } })).toEqual({ selection: config });
    } finally {
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it('writes ssh relay access config without leaking secrets into remote commands', async () => {
      const localHomeDir = await mkdtemp(join(tmpdir(), 'hsetup-relay-access-store-'));
    try {
      const runRemoteText = vi.fn(async (_params: { ssh: SystemTaskSshConnectionConfig; remoteCommand: string }) => ({
        status: 0,
        stdout: '',
        stderr: '',
      }));
      let copiedLocalContents = '';
      const copyLocalFileToRemote = vi.fn(async (params: { ssh: SystemTaskSshConnectionConfig; localPath: string; remotePath: string }) => {
        copiedLocalContents = await readFile(params.localPath, 'utf8');
      });

      const store = createRelayAccessConfigStore({
        resolveHappyHomeDir: () => join(localHomeDir, '.happier'),
        ssh: {
          runRemoteText,
          copyLocalFileToRemote,
        },
      });

      const ssh: SystemTaskSshConnectionConfig = {
        target: 'root@example.test',
        auth: 'agent',
      };

      const config = selection('cloudflareNamed', { hostname: 'relay.example.test' }, [{
        purpose: 'tunnel.manage', credentialRef: { kind: 'connectedAccount', account: {
          service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'account-a',
        } },
      }]);

      await store.writeConfig({
        target: { kind: 'ssh', ssh },
        config,
      });

      const concatenatedRemoteCommands = runRemoteText.mock.calls
        .map((call) => String(call[0]?.remoteCommand ?? ''))
        .join('\n');
      expect(concatenatedRemoteCommands).not.toContain('super-secret');

      expect(copyLocalFileToRemote).toHaveBeenCalledTimes(1);
      expect(JSON.parse(copiedLocalContents)).toEqual(config);
    } finally {
      await rm(localHomeDir, { recursive: true, force: true });
    }
  });

  it.each(['local', 'ssh'] as const)('reads the canonical configuration on the addressed %s host and refuses one it cannot read', async (transport) => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'hsetup-relay-access-read-'));
    const config = selection('lan', { url: 'http://192.0.2.20:3005' });
    const localConfigPath = join(happyHomeDir, 'relay', 'access', 'local.json');
    const ssh: SystemTaskSshConnectionConfig = { target: 'fixture@example.test', auth: 'agent' };
    const target = transport === 'ssh' ? { kind: 'ssh' as const, ssh } : { kind: 'local' as const };
    let remoteConfig = '';
    const store = createRelayAccessConfigStore({
      resolveHappyHomeDir: () => happyHomeDir,
      // Only the SSH transport is faked; the store owns real parsing and files.
      ssh: {
        runRemoteText: async ({ ssh: addressedSsh, remoteCommand }) => {
          expect(addressedSsh).toEqual(ssh);
          return { status: 0, stdout: remoteCommand.includes('; then cat ') ? remoteConfig : '', stderr: '' };
        },
        copyLocalFileToRemote: async ({ ssh: addressedSsh, localPath }) => {
          expect(addressedSsh).toEqual(ssh);
          remoteConfig = await readFile(localPath, 'utf8');
        },
      },
    });
    try {
      await mkdir(join(happyHomeDir, 'relay', 'access'), { recursive: true });
      // Different local bytes prove an SSH read cannot silently use the local Home.
      await writeFile(localConfigPath, 'not JSON');
      if (transport === 'ssh') expect(await store.readConfig({ target })).toBeNull();
      else await expect(store.readConfig({ target })).rejects.toMatchObject({ code: 'relay_access_record_unreadable' });
      await store.writeConfig({ target, config });
      expect(await store.readConfig({ target })).toEqual({ selection: config });
      const save = async (record: unknown) => {
        if (transport === 'ssh') remoteConfig = JSON.stringify(record);
        else await writeFile(localConfigPath, JSON.stringify(record));
      };
      // The App saves the route beside the selection.
      const route = { ownerId: 'srv_home', hostname: 'home.example.test', httpsPort: 8443, path: '/', upstream: 'http://127.0.0.1:3005' };
      await save({ ...config, route });
      expect(await store.readConfig({ target })).toEqual({ selection: config, route });
      for (const undeclared of [
        { ...config, unreviewed: true },
        { ...config, config: { url: 'http://192.0.2.20:3005', unreviewed: true } },
      ]) {
        await save(undeclared);
        await expect(store.readConfig({ target })).rejects.toMatchObject({ code: 'relay_access_record_unreadable' });
      }
    } finally {
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });
});
