import type { MachineRecipeV1 } from '@happier-dev/plugin-sdk';

const input = (path: string) => ({ kind: 'input' as const, path });
const keyPath = '/etc/ssh/happier-repair-keys/happier-repair';
const commandPath = '/opt/happier/bin/happier-repair';
const policyPath = '/etc/ssh/sshd_config.d/00-happier-repair.conf';
const sudoersPath = '/etc/sudoers.d/happier-repair';
const keyContent = (path: string) => ({ kind: 'template' as const,
  value: `restrict,command="${commandPath}" {key}\n`, variables: { key: input(path) } });
const scriptContent = { kind: 'literal' as const, value: `#!/bin/sh
set -eu
case "\${SSH_ORIGINAL_COMMAND:-}" in
  reboot) exec /usr/bin/sudo -n /usr/sbin/reboot ;;
  *) exit 126 ;;
esac
` };
const sudoersContent = { kind: 'literal' as const,
  value: 'happier-repair ALL=(root) NOPASSWD: /usr/sbin/reboot\n' };
const policyContent = { kind: 'literal' as const, value: `# Happier repair access
Match User happier-repair
    ForceCommand ${commandPath}
    AuthenticationMethods publickey
    PubkeyAuthentication yes
    PasswordAuthentication no
    KbdInteractiveAuthentication no
    DisableForwarding yes
    PermitTTY no
    PermitTunnel no
    PermitUserRC no
    AuthorizedKeysFile ${keyPath}
Match all
` };
const administrator = { user: input('administrator.username'), host: input('administrator.host'),
  address: input('administrator.address') };
// Match User is the only repair selector; representative client facts verify that rule without
// treating the SSHD probe's source address as the server's repair destination.
const repair = { user: 'happier-repair', host: 'happier-server', address: '127.0.0.1',
  expected: { forcecommand: commandPath, authenticationmethods: 'publickey', pubkeyauthentication: 'yes',
    passwordauthentication: 'no', kbdinteractiveauthentication: 'no', disableforwarding: 'yes',
    permittty: 'no', permittunnel: 'no', permituserrc: 'no', authorizedkeysfile: keyPath } };
const probe = { kind: 'sshd' as const, publicHostKeyEvidence: true as const, contexts: [repair, administrator] };
const removalProbe = { kind: 'sshd' as const, contexts: [administrator] };
const account = { id: 'repair-account', kind: 'user' as const, username: 'happier-repair', home: '/',
  shell: '/bin/sh', system: true, locked: true, supplementaryGroups: [], ownershipMarker: 'happier-repair-access' };
const keyFile = { id: 'repair-key', kind: 'file' as const, path: keyPath, owner: 'root', group: 'root', mode: 0o644 };
const scriptFile = { id: 'repair-script', kind: 'file' as const, path: commandPath, owner: 'root', group: 'root', mode: 0o755 };
const sudoersFile = { id: 'repair-sudoers', kind: 'file' as const, path: sudoersPath, owner: 'root', group: 'root', mode: 0o440 };
const policyFile = { id: 'repair-ssh-policy', kind: 'file' as const, path: policyPath, owner: 'root', group: 'root', mode: 0o644 };
const service = { id: 'repair-ssh-service', kind: 'serviceUnit' as const, unit: input('sshServiceUnit'), running: true };
const connection = { type: 'object' as const, properties: {
  host: { type: 'string' as const, minLength: 1, pattern: '^[^\\r\\n\\u0000,]+$(?![\\s\\S])' },
  address: { type: 'string' as const, minLength: 1, pattern: '^[^\\r\\n\\u0000,]+$(?![\\s\\S])' },
}, required: ['host', 'address'], additionalProperties: false };
const repairTarget = { type: 'object' as const, properties: {
  address: { type: 'string' as const, minLength: 1, pattern: '^[^\\s\\r\\n\\u0000,]+$(?![\\s\\S])' },
  port: { type: 'integer' as const, minimum: 1, maximum: 65535 },
}, required: ['address', 'port'], additionalProperties: false };
const publicKey = { type: 'string' as const,
  pattern: '^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)) [A-Za-z0-9+/]+={0,2}(?: [^\\r\\n\\u0000]+)?$(?![\\s\\S])' };

/** Installed only by an approved Machine setup apply; no personal SSH key enters server custody. */
export const REPAIR_ACCESS_RECIPE: Omit<MachineRecipeV1, 'id'> & Required<Pick<MachineRecipeV1, 'removeSteps'>> = {
  revision: '2', title: 'Happier repair access',
  description: 'A separate restricted SSH key that lets Happier reboot this Machine if its daemon is unavailable.',
  inputSchema: { type: 'object', properties: {
    publicKey, previousPublicKey: publicKey, repairTarget,
    administrator: { ...connection, properties: { ...connection.properties, username: {
      type: 'string', pattern: '^[a-zA-Z_][a-zA-Z0-9_.-]*[$]?$(?![\\s\\S])' },
    }, required: ['username', 'host', 'address'] },
    sshServiceUnit: { type: 'string', enum: ['ssh.service', 'sshd.service'] },
  }, required: ['publicKey', 'repairTarget', 'administrator', 'sshServiceUnit'], additionalProperties: false },
  inputHints: { fields: [
    { path: 'repairTarget.address', title: 'This server’s SSH address', widget: 'text', required: true,
      description: 'The address Happier should connect to if this Machine’s daemon cannot respond.' },
    { path: 'repairTarget.port', title: 'This server’s SSH port', widget: 'integer', defaultValue: 22,
      description: 'Use the port from your Remote Host connection.' },
    { path: 'administrator.username', title: 'Your SSH user', widget: 'text', required: true,
      description: 'Your existing administrator account, which keeps its access.' },
    { path: 'administrator.host', title: 'Your computer', widget: 'text', required: true,
      description: 'The computer you connect from, so Happier can check your own access survives.' },
    { path: 'administrator.address', title: 'Your address', widget: 'text', required: true,
      description: 'Your IP address as this Machine sees it.' },
    { path: 'sshServiceUnit', title: 'SSH service', widget: 'select', defaultValue: 'ssh.service',
      options: [{ value: 'ssh.service', label: 'ssh.service (Debian, Ubuntu)' },
        { value: 'sshd.service', label: 'sshd.service (Fedora, RHEL)' }] },
  ] },
  steps: [
    account,
    { id: 'repair-key-directory', kind: 'directory', path: '/etc/ssh/happier-repair-keys',
      owner: 'root', group: 'root', mode: 0o755, protectedAncestors: true,
      preserveExistingOwnership: true, ownershipMarker: 'happier-repair-keys' },
    { id: 'repair-command-directory', kind: 'directory', path: '/opt/happier/bin',
      owner: 'root', group: 'root', mode: 0o755, protectedAncestors: true,
      preserveExistingOwnership: true, ownershipMarker: 'happier-repair-command' },
    { ...scriptFile, content: scriptContent },
    { ...sudoersFile, content: sudoersContent, validate: 'sudoers' },
    { ...keyFile, content: keyContent('publicKey'),
      when: [{ input: { op: 'not', predicate: { op: 'truthy', path: 'previousPublicKey' } } }] },
    { ...keyFile, id: 'repair-key-rotation', content: keyContent('publicKey'),
      expectedContentDigest: { kind: 'renderedContent', content: keyContent('previousPublicKey') },
      when: [{ input: { op: 'truthy', path: 'previousPublicKey' } }] },
    { ...policyFile, content: policyContent, validate: probe, probe,
      onChange: { serviceStepId: service.id, action: 'reload' } },
    service,
  ],
  removeSteps: [
    { ...account, state: 'absent' },
    { ...keyFile, state: 'absent', expectedContentDigest: { kind: 'renderedContent', content: keyContent('publicKey') } },
    { ...policyFile, state: 'absent', expectedContentDigest: { kind: 'renderedContent', content: policyContent },
      validate: removalProbe, probe: removalProbe },
    { ...sudoersFile, state: 'absent', expectedContentDigest: { kind: 'renderedContent', content: sudoersContent } },
    { ...scriptFile, state: 'absent', expectedContentDigest: { kind: 'renderedContent', content: scriptContent } },
    service,
  ],
};
