import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { DOCKER_ENGINE_RECIPE_REF_V1 } from '@happier-dev/plugin-sdk';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue, parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { MachineRecipeV1Schema, resolveMachineRecipeStepInputsV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { PLUGIN_MANIFEST } from './manifest.js';

it('publishes the Docker recipe under the reference used to prepare a deployment host', () => {
  const parsed = parsePluginManifest(PLUGIN_MANIFEST);
  if (!parsed.ok) throw new Error('First-party recipe declaration was refused');
  expect(parsed.manifest.id).toBe(DOCKER_ENGINE_RECIPE_REF_V1.pluginId);
  expect(parsed.manifest.contributes.machineRecipes?.find(entry => entry.id === DOCKER_ENGINE_RECIPE_REF_V1.recipeId))
    .toMatchObject({ id: DOCKER_ENGINE_RECIPE_REF_V1.recipeId, revision: DOCKER_ENGINE_RECIPE_REF_V1.revision, software: true });
});

it('offers repair access only through a locked account and one fixed reboot command', () => {
  const parsed = parsePluginManifest(PLUGIN_MANIFEST);
  if (!parsed.ok) throw new Error('First-party recipe declaration was refused');
  const declaration = parsed.manifest.contributes.machineRecipes?.find(recipe => recipe.id === 'repair-access');
  expect(declaration).toBeDefined();
  const recipe = MachineRecipeV1Schema.parse(declaration);
  expect(recipe.revision).toBe('2');
  const inputs = { publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h',
    previousPublicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h',
    repairTarget: { address: 'repair-host', port: 22 },
    administrator: { username: 'operator', host: 'repair-host', address: '192.0.2.2' },
    sshServiceUnit: 'ssh.service' };
  const resolved = recipe.steps.map(step => resolveMachineRecipeStepInputsV1(step, inputs));
  expect(resolved).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'user', username: 'happier-repair', locked: true }),
    expect.objectContaining({ kind: 'file', path: '/etc/ssh/happier-repair-keys/happier-repair', owner: 'root', mode: 0o644,
      content: { kind: 'literal', value: expect.stringContaining('restrict,command="/opt/happier/bin/happier-repair" ssh-ed25519 ') } }),
    expect.objectContaining({ kind: 'file', path: '/opt/happier/bin/happier-repair', owner: 'root', mode: 0o755 }),
    expect.objectContaining({ kind: 'file', path: '/etc/ssh/sshd_config.d/00-happier-repair.conf', owner: 'root',
      validate: expect.objectContaining({ kind: 'sshd', publicHostKeyEvidence: true, contexts: expect.arrayContaining([
        expect.objectContaining({ user: 'happier-repair', expected: expect.objectContaining({
          forcecommand: '/opt/happier/bin/happier-repair', authorizedkeysfile: '/etc/ssh/happier-repair-keys/happier-repair',
          passwordauthentication: 'no', permittty: 'no', disableforwarding: 'yes',
        }) }),
      ]) }) }),
  ]));
  const command = resolved.find(step => step.id === 'repair-script');
  if (command?.kind !== 'file' || command.content?.kind !== 'literal') throw new Error('Missing fixed repair command');
  expect(spawnSync('sh', ['-c', command.content.value], { env: { ...process.env, SSH_ORIGINAL_COMMAND: 'sh' } }).status).toBe(126);
  expect(resolved).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'file', path: '/etc/sudoers.d/happier-repair', mode: 0o440, validate: 'sudoers',
      content: { kind: 'literal', value: 'happier-repair ALL=(root) NOPASSWD: /usr/sbin/reboot\n' } }),
  ]));
  expect(recipe.removeSteps?.map(step => step.id)).toEqual(expect.arrayContaining([
    'repair-account', 'repair-key', 'repair-script', 'repair-sudoers', 'repair-ssh-policy',
  ]));
});

it('accepts a plain repair destination and refuses SSH user or option syntax', () => {
  const parsed = parsePluginManifest(PLUGIN_MANIFEST);
  if (!parsed.ok) throw new Error('First-party recipe declaration was refused');
  const recipe = parsed.manifest.contributes.machineRecipes?.find(entry => entry.id === 'repair-access');
  if (!recipe) throw new Error('Repair recipe is absent');
  const validator = compilePluginJsonSchema(recipe.inputSchema);
  const input = {
    publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h',
    repairTarget: { address: 'host.example', port: 22 },
    administrator: { username: 'operator', host: 'host.example', address: '192.0.2.2' },
    sshServiceUnit: 'ssh.service',
  };
  expect(isValidPluginJsonSchemaValue(validator, input)).toBe(true);
  expect(isValidPluginJsonSchemaValue(validator, { ...input,
    repairTarget: { address: 'root@host.example', port: 22 } })).toBe(false);
  expect(isValidPluginJsonSchemaValue(validator, { ...input,
    repairTarget: { address: '-oProxyCommand=bad', port: 22 } })).toBe(false);
});

it('offers Railpack as cold software with one reviewed native archive install', () => {
  const parsed = parsePluginManifest(PLUGIN_MANIFEST);
  if (!parsed.ok) throw new Error('First-party recipe declaration was refused');
  expect(parsed.manifest.entrypoints?.daemon).toBeUndefined();
  const recipe = parsed.manifest.contributes.machineRecipes?.find(entry => entry.id === 'railpack');
  expect(recipe).toMatchObject({ software: true, steps: [{ kind: 'railpackArchive', version: 'latest' }] });
  if (!recipe) throw new Error('Railpack recipe is absent');
  const validator = compilePluginJsonSchema(recipe.inputSchema);
  expect(isValidPluginJsonSchemaValue(validator, {})).toBe(true);
  expect(isValidPluginJsonSchemaValue(validator, { url: 'https://example.com/archive.tar.gz' })).toBe(false);
});

it('routes Coder server setup through the host-owned stable package installer', () => {
  const parsed = parsePluginManifest(PLUGIN_MANIFEST);
  if (!parsed.ok) throw new Error('First-party recipe declaration was refused');
  const recipe = parsed.manifest.contributes.machineRecipes?.find(entry => entry.id === 'coder');
  expect(recipe?.steps.find(step => step.id === 'install')).toMatchObject({ kind: 'coderPackage' });
  expect(recipe?.steps.find(step => step.id === 'server')).toMatchObject({ kind: 'serviceUnit', unit: 'coder.service' });
});

it('offers cloudflared as cold software with only a reviewed stable native install', () => {
  const parsed = parsePluginManifest(PLUGIN_MANIFEST);
  if (!parsed.ok) throw new Error('First-party recipe declaration was refused');
  const recipe = parsed.manifest.contributes.machineRecipes?.find(entry => entry.id === 'cloudflared');
  expect(recipe).toMatchObject({ software: true, steps: [{ kind: 'cloudflaredArchive', version: 'latest' }] });
  if (!recipe) throw new Error('Cloudflared recipe is absent');
  const validator = compilePluginJsonSchema(recipe.inputSchema);
  expect(isValidPluginJsonSchemaValue(validator, {})).toBe(true);
  expect(isValidPluginJsonSchemaValue(validator, { url: 'https://example.com/cloudflared' })).toBe(false);
});

it('publishes both server installers with literal reviewed bodies, native first-presence footprints and scoped removals', () => {
  const parsed = parsePluginManifest(PLUGIN_MANIFEST);
  if (!parsed.ok) throw new Error('First-party recipe declaration was refused');
  for (const [id, directory] of [['coolify', '/data/coolify'], ['dokploy', '/etc/dokploy']] as const) {
    const recipe = parsed.manifest.contributes.machineRecipes?.find(entry => entry.id === id);
    expect(recipe).toMatchObject({ revision: '1', software: true });
    expect(recipe?.steps.find(step => step.kind === 'directory')).toMatchObject({ kind: 'directory', path: directory });
    const install = recipe?.steps.find(step => step.id === 'install');
    expect(install?.kind).toBe('script');
    if (install?.kind !== 'script') throw new Error('Missing literal installer');
    expect(install.check).toBeDefined();
    const removal = recipe?.removeSteps?.find(step => step.kind === 'script');
    if (removal?.kind !== 'script') throw new Error('Missing declared scoped removal');
    expect(removal.review?.title).toMatch(/data/);
  }
});

it('installs and removes the managed desktop prerequisites through the virtual-display recipe', () => {
  const parsed = parsePluginManifest(PLUGIN_MANIFEST);
  if (!parsed.ok) throw new Error('First-party recipe declaration was refused');
  const recipe = parsed.manifest.contributes.machineRecipes?.find(entry => entry.id === 'virtual-display');
  const packages = ['xvfb', 'openbox', 'at-spi2-core', 'dbus', 'libglib2.0-bin'].map(name => ({ name }));
  expect(recipe?.steps).toEqual([{ id: 'display-packages', kind: 'package', manager: 'apt', packages }]);
  expect(recipe?.removeSteps).toEqual([{ id: 'display-packages', kind: 'package', manager: 'apt', state: 'absent', packages }]);
});

it('publishes journal access only as a reviewed existing-group daemon membership with exact revocation', () => {
  const parsed = parsePluginManifest(PLUGIN_MANIFEST);
  if (!parsed.ok) throw new Error('First-party recipe declaration was refused');
  const journal = parsed.manifest.contributes.machineRecipes?.find(recipe => recipe.id === 'journal-reader');
  expect(journal).toBeDefined();
  expect(journal?.revision).toBe('1');
  const group = { kind: 'input', path: 'journalGroup' };
  const daemon = { kind: 'targetFact', fact: 'daemon.username' };
  expect(journal?.steps).toMatchObject([{ id: 'journal-access', kind: 'group', name: group, members: [daemon], existingOnly: true,
    requiredFacts: [{ kind: 'journalReadGroup', group }] }]);
  expect(journal?.steps).toHaveLength(1);
  expect(journal?.removeSteps).toMatchObject([{ id: 'journal-access', kind: 'group', name: group, members: [daemon], existingOnly: true, state: 'absent' }]);
  expect(journal?.removeSteps).toHaveLength(1);
  if (!journal) throw new Error('Journal reader declaration is absent');
  // A managed guest's daemon runs as its bootstrap account, not a fixed `happier` user.
  const facts = { 'daemon.username': 'happier-bootstrap' };
  const recipe = MachineRecipeV1Schema.parse(journal);
  for (const step of [...recipe.steps, ...(recipe.removeSteps ?? [])]) {
    expect(resolveMachineRecipeStepInputsV1(step, { journalGroup: 'systemd-journal' }, facts))
      .toMatchObject({ kind: 'group', name: 'systemd-journal', members: ['happier-bootstrap'] });
  }
  const validator = compilePluginJsonSchema(journal.inputSchema);
  expect(isValidPluginJsonSchemaValue(validator, { journalGroup: 'systemd-journal' })).toBe(true);
  expect(isValidPluginJsonSchemaValue(validator, { journalGroup: 'adm' })).toBe(true);
  for (const inputs of [{}, { journalGroup: '--root' }, { journalGroup: 'adm\n' },
    { journalGroup: 'adm', members: ['happier-agent'] }, { journalGroup: 'adm', daemonUsername: 'happier-agent' }]) {
    expect(isValidPluginJsonSchemaValue(validator, inputs)).toBe(false);
  }
});

it('publishes software as cold declarations without an executable or action registration', () => {
  const parsed = parsePluginManifest(PLUGIN_MANIFEST);
  expect(parsed.ok, parsed.ok ? undefined : JSON.stringify(parsed.diagnostics)).toBe(true);
  if (!parsed.ok) throw new Error('First-party recipe declaration was refused');
  expect(parsed.manifest.entrypoints?.daemon).toBeUndefined();
  expect(parsed.manifest.contributes.actions ?? []).toEqual([]);
  expect(parsed.manifest.contributes.machineRecipes).toEqual(expect.arrayContaining(
    ['fonts', 'ffmpeg', 'virtual-display'].map(id => expect.objectContaining({ id, revision: '1', software: true })),
  ));
});

it('publishes an opt-in restricted receiver with exact reviewed removal and both SSH probe contexts', () => {
  const parsed = parsePluginManifest(PLUGIN_MANIFEST);
  if (!parsed.ok) throw new Error('First-party recipe declaration was refused');
  const receiver = parsed.manifest.contributes.machineRecipes?.find(recipe => recipe.id === 'backup-receiver');
  expect(receiver).toBeDefined();
  expect(receiver?.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
  expect(receiver?.steps).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'user', locked: true, supplementaryGroups: [], ownershipMarker: expect.any(Object) }),
    expect.objectContaining({ kind: 'directory', owner: 'root', mode: 0o755, protectedAncestors: true }),
    expect.objectContaining({ kind: 'file', owner: 'root', validate: { kind: 'sshd', publicHostKeyEvidence: true, contexts: [
      expect.objectContaining({ user: { kind: 'input', path: 'username' } }),
      expect.objectContaining({ user: { kind: 'input', path: 'administrator.username' } }),
    ] } }),
  ]));
  expect(receiver?.removeSteps).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'file', state: 'absent', expectedContentDigest: { kind: 'renderedContent', content: expect.any(Object) } }),
    expect.objectContaining({ kind: 'user', state: 'absent', ownershipMarker: expect.any(Object) }),
  ]));
  expect(receiver?.removeSteps?.some(step => step.kind === 'directory')).toBe(false);
});

it('admits only a dedicated login, reviewed paths and single-line public sender keys', () => {
  const parsed = parsePluginManifest(PLUGIN_MANIFEST);
  if (!parsed.ok) throw new Error('First-party recipe declaration was refused');
  const receiver = parsed.manifest.contributes.machineRecipes?.find(recipe => recipe.id === 'backup-receiver');
  if (!receiver) throw new Error('Restricted receiver declaration is absent');
  const validator = compilePluginJsonSchema(receiver.inputSchema);
  const inputs = { username: 'archive-receiver', chrootPath: '/srv/archives', repositoryPath: '/srv/archives/repository',
    senderPublicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h',
    connection: { host: 'receiver', address: '192.0.2.2' }, administrator: { username: 'operator', host: 'receiver', address: '192.0.2.3' },
    sshServiceUnit: 'ssh.service',
  };
  expect(isValidPluginJsonSchemaValue(validator, inputs)).toBe(true);
  expect(isValidPluginJsonSchemaValue(validator, { ...inputs, administrator: { ...inputs.administrator, username: 'root' } })).toBe(true);
  expect(isValidPluginJsonSchemaValue(validator, { ...inputs, previousSenderPublicKey: inputs.senderPublicKey })).toBe(true);
  for (const extra of [{ sshPrivateKey: 'private' }, { repositoryPassword: 'private' }, { password: 'private' }]) {
    expect(isValidPluginJsonSchemaValue(validator, { ...inputs, ...extra })).toBe(false);
  }
  for (const senderPublicKey of [`${inputs.senderPublicKey}\n`, `${inputs.senderPublicKey}\nssh-ed25519 AAAA`,
    `command="sh" ${inputs.senderPublicKey}`, '-----BEGIN OPENSSH PRIVATE KEY-----']) {
    expect(isValidPluginJsonSchemaValue(validator, { ...inputs, senderPublicKey })).toBe(false);
  }
  for (const username of ['root', 'happier', 'happier-agent', 'backup', 'docker', 'sudo', 'systemd-network', 'archive\n']) {
    expect(isValidPluginJsonSchemaValue(validator, { ...inputs, username })).toBe(false);
  }
  for (const chrootPath of ['/srv/%h', '/srv/"escape', '/srv/escape\n']) {
    expect(isValidPluginJsonSchemaValue(validator, { ...inputs, chrootPath })).toBe(false);
  }
});
