import { SSH_HARDENING_RECIPE_REF_V1, type MachineRecipeV1 } from '@happier-dev/plugin-sdk';

const input = (path: string) => ({ kind: 'input' as const, path });
const port = { kind: 'template' as const, value: '{port}', variables: { port: input('currentPort') } };
const context = { user: input('administrator.username'), host: input('administrator.host'), address: input('administrator.address') };
const expected = { authenticationmethods: 'publickey', pubkeyauthentication: 'yes', passwordauthentication: 'no',
  permitrootlogin: 'no', permitemptypasswords: 'no', kbdinteractiveauthentication: 'no', disableforwarding: 'yes',
  allowtcpforwarding: 'no', allowagentforwarding: 'no', x11forwarding: 'no', permittunnel: 'no', port };
const probe = { kind: 'sshd' as const, contexts: [{ ...context, expected }, { ...context, user: 'root', expected }] };
const removalProbe = { kind: 'sshd' as const, contexts: [{ ...context, expected: { pubkeyauthentication: 'yes', port } }] };
const content = { kind: 'literal' as const, value: `# Happier SSH hardening
AuthenticationMethods publickey
PubkeyAuthentication yes
PasswordAuthentication no
PermitRootLogin no
PermitEmptyPasswords no
ChallengeResponseAuthentication no
KbdInteractiveAuthentication no
DisableForwarding yes
AllowTcpForwarding no
AllowAgentForwarding no
X11Forwarding no
PermitTunnel no
` };
const file = { id: 'ssh-policy', kind: 'file' as const, path: '/etc/ssh/sshd_config.d/00-happier-hardening.conf',
  owner: 'root', group: 'root', mode: 0o644, onChange: { serviceStepId: 'ssh-service', action: 'reload' as const },
  requiredFacts: [{ kind: 'init' as const, system: 'systemd' as const }] };
const service = { id: 'ssh-service', kind: 'serviceUnit' as const, unit: input('sshServiceUnit'), running: true,
  requiredFacts: [{ kind: 'init' as const, system: 'systemd' as const }] };

/** The native owner proves Include ordering, candidate validity and effective policy. */
export const sshHardening: Omit<MachineRecipeV1, 'id'> = {
  revision: SSH_HARDENING_RECIPE_REF_V1.revision, title: { key: 'bundledPlugins.machineRecipes.recipes.sshHardening.title', fallback: 'SSH hardening' },
  description: { key: 'bundledPlugins.machineRecipes.recipes.sshHardening.description', fallback: 'Key-only administrator access, no root login or forwarding. Keep the current SSH port and the platform PAM policy.' },
  inputSchema: { type: 'object', properties: {
    administrator: { type: 'object', properties: {
      username: { type: 'string', pattern: '^(?!root$)[a-zA-Z_][a-zA-Z0-9_.-]*[$]?$(?![\\s\\S])' },
      host: { type: 'string', minLength: 1, pattern: '^[^,\\r\\n\\u0000]+$(?![\\s\\S])' },
      address: { type: 'string', minLength: 1, pattern: '^[^,\\r\\n\\u0000]+$(?![\\s\\S])' },
    }, required: ['username', 'host', 'address'], additionalProperties: false },
    currentPort: { type: 'integer', minimum: 1, maximum: 65535 },
    sshServiceUnit: { type: 'string', enum: ['ssh.service', 'sshd.service'] },
  }, required: ['administrator', 'currentPort', 'sshServiceUnit'], additionalProperties: false },
  // Only who keeps access is a person's answer; the port and service name start at their usual values.
  inputHints: { fields: [
    { path: 'administrator.username', title: { key: 'bundledPlugins.machineRecipes.text.yourSshUser', fallback: 'Your SSH user' }, widget: 'text', required: true,
      description: { key: 'bundledPlugins.machineRecipes.text.theAccountYouSignInToThis', fallback: 'The account you sign in to this machine with. It keeps key-only access; root sign-in turns off.' } },
    { path: 'administrator.host', title: { key: 'bundledPlugins.machineRecipes.text.yourComputer', fallback: 'Your computer' }, widget: 'text', required: true,
      description: { key: 'bundledPlugins.machineRecipes.text.theNameOfTheComputerYouConnect', fallback: 'The name of the computer you connect from, so Happier can check your own access survives.' } },
    { path: 'administrator.address', title: { key: 'bundledPlugins.machineRecipes.text.yourAddress', fallback: 'Your address' }, widget: 'text', required: true,
      description: { key: 'bundledPlugins.machineRecipes.text.theIpAddressYouConnectFromAs', fallback: 'The IP address you connect from, as this machine sees it.' } },
    { path: 'currentPort', title: { key: 'bundledPlugins.machineRecipes.text.sshPort', fallback: 'SSH port' }, widget: 'integer', defaultValue: 22,
      description: { key: 'bundledPlugins.machineRecipes.text.staysAsItIs22UnlessYou', fallback: 'Stays as it is. 22 unless you moved SSH.' } },
    { path: 'sshServiceUnit', title: { key: 'bundledPlugins.machineRecipes.text.sshService', fallback: 'SSH service' }, widget: 'select', defaultValue: 'ssh.service',
      options: [{ value: 'ssh.service', label: { key: 'bundledPlugins.machineRecipes.text.sshServiceDebianUbuntu', fallback: 'ssh.service (Debian, Ubuntu)' } }, { value: 'sshd.service', label: { key: 'bundledPlugins.machineRecipes.text.sshdServiceFedoraRhel', fallback: 'sshd.service (Fedora, RHEL)' } }] },
  ] },
  steps: [{ ...file, content, validate: probe, probe }, service],
  removeSteps: [{ ...file, state: 'absent', expectedContentDigest: { kind: 'renderedContent', content },
    validate: removalProbe }, service],
};
