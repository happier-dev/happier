import { createTailscaleJoinSteps, machineConnectorCredentialDirectory,
  SharedSavedSecretReferenceSelectionV1Schema, type MachineRecipeV1 } from '@happier-dev/plugin-sdk';

const requiredFacts = [{ kind: 'init' as const, system: 'systemd' as const }];
const input = (path: string) => ({ kind: 'input' as const, path });
const credentialFile = { kind: 'targetFact' as const, fact: 'invocation.credentialFile' as const };
const unit = 'tailscaled.service';
const socketDirectory = '/run/tailscale';
const dropInDirectory = `/etc/systemd/system/${unit}.d`;
const dropIn = `${dropInDirectory}/60-happier-localapi.conf`;
const privateSocketMode = '0750';
const restrictSocketDirectory = `/usr/bin/chgrp -- {group} ${socketDirectory}`;

// Keep the vendor's socket path and root-private StateDirectory. Systemd
// restores runtime directory ownership for ExecStart, so grant the daemon's
// group traversal only after the notifying service has started.
const localApiPolicy = `[Service]\nRuntimeDirectoryMode=${privateSocketMode}\nExecStartPost=${restrictSocketDirectory}\n`;
const localApiIsPrivate = `set -eu
group=$(awk '/^ExecStartPost=\\/usr\\/bin\\/chgrp -- / { print $3 }' '${dropIn}')
test -n "$group"
test "$(systemctl show --property=NeedDaemonReload --value -- '${unit}')" = no
test "$(stat -c '%u:%G:%a' -- '${socketDirectory}')" = "0:$group:${privateSocketMode.slice(1)}"
test -S '${socketDirectory}/tailscaled.sock'
`;
// Vendor-native keyring endpoints verified together, not inferred across distros.
// https://pkgs.tailscale.com/stable/ (2026-11-09)
const distributions = [
  { id: 'ubuntu-resolute', os: 'ubuntu', release: 'resolute' },
  { id: 'ubuntu-noble', os: 'ubuntu', release: 'noble' },
  { id: 'ubuntu-jammy', os: 'ubuntu', release: 'jammy' },
  { id: 'debian-bookworm', os: 'debian', release: 'bookworm' },
  { id: 'debian-trixie', os: 'debian', release: 'trixie' },
] as const;
const sources = distributions.flatMap(({ id, os, release }) => {
  const when = [{ input: { op: 'eq' as const, path: 'distribution', value: id } }];
  const nativeField = (field: string, value: string) => {
    const args = ['-Ex', `${field}=(${value}|"${value}"|'${value}')`, '/etc/os-release'];
    return { id: `${id}-${field.toLowerCase()}`, kind: 'command' as const, executable: 'grep', args,
      requiredFacts, when, check: { executable: 'grep', args, unsatisfiedExitCodes: [] } };
  };
  return [nativeField('ID', os), nativeField('VERSION_CODENAME', release),
    { id: `${id}-source`, kind: 'packageSource' as const, manager: 'apt' as const, requiredFacts, when,
      path: '/etc/apt/sources.list.d/tailscale.list', keyPath: '/usr/share/keyrings/tailscale-archive-keyring.gpg',
      url: `https://pkgs.tailscale.com/stable/${os}`, suite: release, components: ['main'], architectures: ['amd64', 'arm64'],
      keyUrl: `https://pkgs.tailscale.com/stable/${os}/${release}.noarmor.gpg`,
      keyFingerprint: '2596A99EAAB33821893C0A79458CA832957F5868' }];
});

export const tailscaleServer: Omit<MachineRecipeV1, 'id'> = {
  revision: '2', title: { key: 'bundledPlugins.machineRecipes.recipes.tailscaleServer.title', fallback: 'Tailscale server' },
  description: { key: 'bundledPlugins.machineRecipes.recipes.tailscaleServer.description', fallback: 'Install the signed vendor package, disconnect the current profile and authenticate with the selected saved key. No exit node or advertised routes.' },
  inputSchema: { type: 'object', properties: {
    distribution: { type: 'string', enum: distributions.map(distribution => distribution.id) },
    joinCredential: SharedSavedSecretReferenceSelectionV1Schema.jsonSchema,
    // Omitted means the daemon user becomes the operator, so the reachability profile read works.
    setOperator: { type: 'boolean' },
  }, required: ['distribution', 'joinCredential'], additionalProperties: false },
  inputHints: { fields: [{ path: 'joinCredential', title: { key: 'bundledPlugins.machineRecipes.text.tailscaleSetupKey', fallback: 'Tailscale setup key' }, widget: 'select', required: true,
    inputType: { hostType: 'savedSecretReference' } }] },
  steps: [...sources,
    { id: 'tailscale-localapi-directory', kind: 'directory', path: dropInDirectory, owner: 'root', group: 'root',
      mode: 0o755, preserveExistingOwnership: true, requiredFacts },
    { id: 'tailscale-localapi-policy', kind: 'file', path: dropIn, owner: 'root', group: 'root', mode: 0o644,
      content: { kind: 'template', value: localApiPolicy, variables: { group: { kind: 'targetFact', fact: 'daemon.primaryGroup' } } }, requiredFacts },
    { id: 'tailscale-package', kind: 'package', manager: 'apt', packages: [{ name: 'tailscale' }], requiredFacts },
    { id: 'tailscale-localapi-activate', kind: 'script', shell: 'sh', requiredFacts, affects: { services: [unit] },
      review: { title: { key: 'bundledPlugins.machineRecipes.text.restrictTailscaleLocalAdministration', fallback: 'Restrict Tailscale local administration' }, description: { key: 'bundledPlugins.machineRecipes.text.restartTailscaleWithItsLocalapiSocketReachable', fallback: 'Restart Tailscale with its LocalAPI socket reachable only by root and the daemon group.' } },
      check: { body: localApiIsPrivate, unsatisfiedExitCodes: [1, 2] },
      body: `set -eu
systemctl daemon-reload
test "$(systemctl show --property=RuntimeDirectory --value -- '${unit}')" = tailscale
test "$(systemctl show --property=RuntimeDirectoryMode --value -- '${unit}')" = '${privateSocketMode}'
systemctl restart -- '${unit}'
` },
    { id: 'tailscale-service', kind: 'serviceUnit', unit, enabled: true, running: true, requiredFacts },
    { ...machineConnectorCredentialDirectory, requiredFacts },
    { id: 'tailscale-credential', kind: 'file', path: credentialFile, owner: 'root', group: 'root', mode: 0o600,
      lifetime: 'invocation', content: { kind: 'secretGrant', credentialSelection: {
        provider: { kind: 'builtin', id: 'tailscale' }, config: {},
        credentialRefs: [{ purpose: 'network.join', credentialRef: { kind: 'savedSecret',
          ref: input('joinCredential.ref'), resourceRevision: input('joinCredential.resourceRevision') } }],
      } }, requiredFacts },
    ...createTailscaleJoinSteps({ credentialFile, credentialInputPath: 'joinCredential', switchNetworkInputPath: 'joinCredential' })
      .map(step => ({ ...step, requiredFacts })),
  ],
};
