import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HAPPIER_PROFILE_IMPORT_FIELD } from '../connected-accounts/serviceDeclarations.js';
import { createConnectedServiceProfileImport } from './connectedServiceImport.js';

describe('earlier Happier profile import', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    { serviceId: 'openai-codex', agentId: 'codex', homeDirectoryName: 'codex-home', credentialFile: 'auth.json' },
    { serviceId: 'antigravity', agentId: 'agy', homeDirectoryName: '', credentialFile: 'antigravity-cli/antigravity-oauth-token' },
  ])('lists and selects $agentId profiles in ordinary and relocated homes', async layout => {
    const directory = await mkdtemp(join(tmpdir(), 'earlier-happier-profiles-'));
    try {
      const root = await realpath(directory);
      vi.stubEnv('HOME', root);
      vi.stubEnv('USERPROFILE', root);
      vi.stubEnv('HAPPIER_HOME_DIR', '');
      const servers = join(root, '.happier', 'servers');
      const homes = (server: string) => join(servers, server, 'daemon', 'connected-services', 'homes');
      const relocatedRoot = join(root, 'relocated-homes');
      const credential = async (homesRoot: string, profileId: string) => {
        const path = join(homesRoot, layout.serviceId, profileId, layout.agentId, layout.homeDirectoryName, layout.credentialFile);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, 'synthetic native credential');
        return path;
      };
      const ordinary = await credential(homes('ordinary'), 'ordinary');
      const relocated = await credential(relocatedRoot, 'relocated');
      await mkdir(dirname(homes('relocated')), { recursive: true });
      await symlink(relocatedRoot, homes('relocated'), 'junction');
      await credential(relocatedRoot, '__groups/group');

      const serviceRoot = join(relocatedRoot, layout.serviceId);
      await symlink(join(serviceRoot, 'relocated'), join(serviceRoot, 'redirected-profile'), 'junction');
      const nested = join(serviceRoot, 'redirected-home', layout.agentId, layout.homeDirectoryName);
      await mkdir(dirname(nested), { recursive: true });
      await symlink(join(serviceRoot, 'relocated', layout.agentId, layout.homeDirectoryName), nested, 'junction');
      const linkedCredential = join(serviceRoot, 'linked-credential', layout.agentId, layout.homeDirectoryName, layout.credentialFile);
      await mkdir(dirname(linkedCredential), { recursive: true });
      await symlink(relocated, linkedCredential, 'file');

      const importer = createConnectedServiceProfileImport(layout);
      const signal = new AbortController().signal;
      const field = await importer.selectionField(signal);
      const options = field?.presentation?.options ?? [];
      expect(options.map(option => option.title)).toEqual(['ordinary', 'relocated']);
      const selectedFiles = await Promise.all(options.map(option => importer.selectedCredentialFile({
        [HAPPIER_PROFILE_IMPORT_FIELD.id]: option.value,
      }, signal)));
      expect(selectedFiles).toEqual([ordinary, relocated]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
