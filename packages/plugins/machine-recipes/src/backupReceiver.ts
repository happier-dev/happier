import type { MachineRecipeV1 } from '@happier-dev/plugin-sdk';

const input = (path: string) => ({ kind: 'input' as const, path });
const template = (value: string, variables: Record<string, string | ReturnType<typeof input>>) => ({ kind: 'template' as const, value, variables });
const marker = template('happier-backup-receiver-{username}', { username: input('username') });
const keyPath = template('/etc/ssh/happier-backup-keys/{username}', { username: input('username') });
const configPath = template('/etc/ssh/sshd_config.d/00-happier-backup-{username}.conf', { username: input('username') });
const keyContent = (key: string) => template('restrict,command="internal-sftp" {key}\n', { key: input(key) });
const policy = template(`# Happier backup receiver {username}
Match User {username}
    ChrootDirectory "{chrootPath}"
    ForceCommand internal-sftp
    AuthenticationMethods publickey
    PubkeyAuthentication yes
    PasswordAuthentication no
    KbdInteractiveAuthentication no
    DisableForwarding yes
    PermitTTY no
    PermitTunnel no
    PermitUserRC no
    AuthorizedKeysFile /etc/ssh/happier-backup-keys/{username}
Match all
`, { username: input('username'), chrootPath: input('chrootPath') });
const administrator = { user: input('administrator.username'), host: input('administrator.host'), address: input('administrator.address') };
const probe = { kind: 'sshd' as const, publicHostKeyEvidence: true as const, contexts: [
  { user: input('username'), host: input('connection.host'), address: input('connection.address'), expected: {
    chrootdirectory: input('chrootPath'), forcecommand: 'internal-sftp', authenticationmethods: 'publickey', pubkeyauthentication: 'yes',
    passwordauthentication: 'no', kbdinteractiveauthentication: 'no', disableforwarding: 'yes', permittty: 'no',
    permittunnel: 'no', permituserrc: 'no', authorizedkeysfile: keyPath,
  } },
  administrator,
] };
const removalProbe = { kind: 'sshd' as const, contexts: [administrator] };
const publicKey = { type: 'string' as const,
  pattern: '^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)) [A-Za-z0-9+/]+={0,2}(?: [^\\r\\n\\u0000]+)?$(?![\\s\\S])',
};
// Paths are quoted in sshd configuration; native token/escape expansion is not
// allowed to change the reviewed filesystem scope.
const path = { type: 'string' as const, pattern: '^/[^\\r\\n\\u0000"\\\\%]*[^/\\r\\n\\u0000"\\\\%]$(?![\\s\\S])' };
const connection = { type: 'object' as const, properties: {
  host: { type: 'string' as const, minLength: 1, pattern: '^[^\\r\\n\\u0000,]+$(?![\\s\\S])' },
  address: { type: 'string' as const, minLength: 1, pattern: '^[^\\r\\n\\u0000,]+$(?![\\s\\S])' },
}, required: ['host', 'address'], additionalProperties: false };
const account = { id: 'receiver-account', kind: 'user' as const, username: input('username'), home: '/',
  shell: '/usr/sbin/nologin', system: true, locked: true, supplementaryGroups: [], ownershipMarker: marker };
const service = { id: 'ssh-service', kind: 'serviceUnit' as const, unit: input('sshServiceUnit'), enabled: true, running: true };
const keyFile = { kind: 'file' as const, path: keyPath, owner: 'root', group: 'root', mode: 0o644 };
const configFile = { kind: 'file' as const, path: configPath, owner: 'root', group: 'root', mode: 0o644,
  validate: probe, probe, onChange: { serviceStepId: service.id, action: 'reload' as const } };

/** Opt-in data only. Unsupported native SSH probes never imply receiver readiness. */
export const BACKUP_RECEIVER_RECIPE: Omit<MachineRecipeV1, 'id'> & Required<Pick<MachineRecipeV1, 'removeSteps'>> = {
  revision: '1', title: { key: 'bundledPlugins.machineRecipes.recipes.backupReceiver.title', fallback: 'Backup receiver' },
  description: { key: 'bundledPlugins.machineRecipes.recipes.backupReceiver.description', fallback: 'A private login that another Machine sends its backups to. Removing it keeps every backup.' },
  inputSchema: { type: 'object', properties: {
    username: { type: 'string', pattern: '^(?!(?:root|happier|happier-agent|nobody|daemon|bin|sys|sync|games|man|lp|mail|news|uucp|proxy|www-data|backup|list|irc|gnats|sshd|_sshd|messagebus|polkitd|sudo|docker|adm|wheel|shadow|disk|staff|users|nogroup)$)(?!systemd-)[a-z_][a-z0-9_-]*$(?![\\s\\S])' },
    chrootPath: path, repositoryPath: path, senderPublicKey: publicKey, previousSenderPublicKey: publicKey,
    endpoint: { type: 'object', properties: {
      host: { type: 'string', minLength: 1, pattern: '^[^\\s\\[\\]\\/\\\\,@]+$' },
      port: { type: 'integer', minimum: 1, maximum: 65535 },
    }, required: ['host', 'port'], additionalProperties: false },
    connection,
    administrator: { ...connection, properties: { ...connection.properties, username: {
      type: 'string', pattern: '^[a-zA-Z_][a-zA-Z0-9_.-]*[$]?$(?![\\s\\S])' },
    }, required: ['username', 'host', 'address'] },
    sshServiceUnit: { type: 'string', enum: ['ssh.service', 'sshd.service'] },
  }, required: ['username', 'chrootPath', 'repositoryPath', 'senderPublicKey', 'connection', 'administrator', 'sshServiceUnit'], additionalProperties: false },
  inputConstraints: [{ kind: 'pathWithin', path: 'repositoryPath', root: 'chrootPath' }],
  // The person answers where the backups go and who may connect; the login name and SSH service start at their usual
  // values and stand last, beside the key that matters only when it is replaced.
  inputHints: { fields: [
    { path: 'endpoint.host', title: { key: 'bundledPlugins.machineRecipes.text.receivingAddress', fallback: 'Address for receiving backups' }, widget: 'text', placeholder: '100.64.0.12', requiredWhen: { op: 'truthy', path: 'endpoint.port' },
      description: { key: 'bundledPlugins.machineRecipes.text.receivingAddressBody', fallback: 'The receiving machine’s address on a private network both machines share.' } },
    { path: 'endpoint.port', title: { key: 'bundledPlugins.machineRecipes.text.sshPort', fallback: 'SSH port' }, widget: 'integer', placeholder: '22', requiredWhen: { op: 'truthy', path: 'endpoint.host' },
      description: { key: 'bundledPlugins.machineRecipes.text.n22UnlessYouMovedSsh', fallback: '22 unless you moved SSH.' } },
    { path: 'chrootPath', title: { key: 'bundledPlugins.machineRecipes.text.backupFolder', fallback: 'Folder for the backups' }, widget: 'text', required: true, placeholder: '/srv/backups',
      description: { key: 'bundledPlugins.machineRecipes.text.backupFolderBody', fallback: 'On the receiving machine. The sending machine sees nothing outside this folder.' } },
    { path: 'repositoryPath', title: { key: 'bundledPlugins.machineRecipes.text.backupSubfolder', fallback: 'Subfolder for the files' }, widget: 'text', required: true, placeholder: '/srv/backups/files',
      description: { key: 'bundledPlugins.machineRecipes.text.backupSubfolderBody', fallback: 'The full path of a folder inside the one above.' } },
    { path: 'senderPublicKey', title: { key: 'bundledPlugins.machineRecipes.text.senderPublicKey', fallback: 'Sending machine’s public key' }, widget: 'text', required: true,
      description: { key: 'bundledPlugins.machineRecipes.text.senderPublicKeyBody', fallback: 'Its SSH public key, starting with ssh-ed25519 or ssh-rsa.' } },
    { path: 'connection.host', title: { key: 'bundledPlugins.machineRecipes.text.sendingMachine', fallback: 'Sending machine' }, widget: 'text', required: true,
      description: { key: 'bundledPlugins.machineRecipes.text.sendingMachineBody', fallback: 'The name of the machine that sends the backups.' } },
    { path: 'connection.address', title: { key: 'bundledPlugins.machineRecipes.text.sendingMachineAddress', fallback: 'Sending machine’s address' }, widget: 'text', required: true,
      description: { key: 'bundledPlugins.machineRecipes.text.sendingMachineAddressBody', fallback: 'The IP address it connects from, as the receiving machine sees it.' } },
    { path: 'administrator.username', title: { key: 'bundledPlugins.machineRecipes.text.yourSshUser', fallback: 'Your SSH user' }, widget: 'text', required: true,
      description: { key: 'bundledPlugins.machineRecipes.text.receiverSshUserBody', fallback: 'The account you sign in to the receiving machine with. Happier checks that it keeps its access.' } },
    { path: 'administrator.host', title: { key: 'bundledPlugins.machineRecipes.text.yourComputer', fallback: 'Your computer' }, widget: 'text', required: true,
      description: { key: 'bundledPlugins.machineRecipes.text.theNameOfTheComputerYouConnect', fallback: 'The name of the computer you connect from, so Happier can check your own access survives.' } },
    { path: 'administrator.address', title: { key: 'bundledPlugins.machineRecipes.text.yourAddress', fallback: 'Your address' }, widget: 'text', required: true,
      description: { key: 'bundledPlugins.machineRecipes.text.receiverYourAddressBody', fallback: 'The IP address you connect from, as the receiving machine sees it.' } },
    { path: 'username', title: { key: 'bundledPlugins.machineRecipes.text.backupLogin', fallback: 'Login name for backups' }, widget: 'text', required: true, defaultValue: 'happier-backup',
      description: { key: 'bundledPlugins.machineRecipes.text.backupLoginBody', fallback: 'A new account on the receiving machine, used only for backups.' } },
    { path: 'sshServiceUnit', title: { key: 'bundledPlugins.machineRecipes.text.sshService', fallback: 'SSH service' }, widget: 'select', required: true, defaultValue: 'ssh.service',
      options: [{ value: 'ssh.service', label: { key: 'bundledPlugins.machineRecipes.text.sshServiceDebianUbuntu', fallback: 'ssh.service (Debian, Ubuntu)' } },
        { value: 'sshd.service', label: { key: 'bundledPlugins.machineRecipes.text.sshdServiceFedoraRhel', fallback: 'sshd.service (Fedora, RHEL)' } }] },
    { path: 'previousSenderPublicKey', title: { key: 'bundledPlugins.machineRecipes.text.previousPublicKey', fallback: 'Previous public key' }, widget: 'text',
      description: { key: 'bundledPlugins.machineRecipes.text.previousPublicKeyBody', fallback: 'Only when you replace the sending machine’s key: the key it used until now.' } },
  ] },
  steps: [
    account,
    { id: 'receiver-chroot', kind: 'directory', path: input('chrootPath'), owner: 'root', group: 'root', mode: 0o755,
      protectedAncestors: true, preserveExistingOwnership: true, ownershipMarker: marker },
    { id: 'receiver-repository', kind: 'directory', path: input('repositoryPath'), owner: input('username'), group: input('username'), mode: 0o700,
      protectedAncestors: true, preserveExistingOwnership: true },
    { id: 'sender-key-directory', kind: 'directory', path: '/etc/ssh/happier-backup-keys', owner: 'root', group: 'root', mode: 0o755,
      protectedAncestors: true, preserveExistingOwnership: true, ownershipMarker: 'happier-backup-authorized-keys' },
    { ...keyFile, id: 'sender-key', content: keyContent('senderPublicKey'),
      when: [{ input: { op: 'not', predicate: { op: 'truthy', path: 'previousSenderPublicKey' } } }] },
    { ...keyFile, id: 'sender-key-rotation', content: keyContent('senderPublicKey'),
      expectedContentDigest: { kind: 'renderedContent', content: keyContent('previousSenderPublicKey') },
      when: [{ input: { op: 'truthy', path: 'previousSenderPublicKey' } }] },
    { ...configFile, id: 'receiver-ssh-policy', content: policy }, service,
  ],
  removeSteps: [
    { ...account, state: 'absent' },
    { ...keyFile, id: 'sender-key', state: 'absent', expectedContentDigest: { kind: 'renderedContent', content: keyContent('senderPublicKey') } },
    { ...configFile, id: 'receiver-ssh-policy', state: 'absent', validate: removalProbe, probe: removalProbe,
      expectedContentDigest: { kind: 'renderedContent', content: policy } }, service,
  ],
};
