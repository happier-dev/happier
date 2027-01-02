import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { parseSshTarget, splitSshHostPort } from '../../ssh/sshTarget.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { REMOTE_HOST_ACTION_INPUT_SCHEMAS_V1 as inputs, REMOTE_HOST_ACTION_OUTPUT_SCHEMAS_V1 as outputs, RemoteHostCredentialSelectionV1Schema, RemoteHostSystemTaskOutputV1Schema,
  type RemoteHostActionIdV1 } from '../../remoteHosts/remoteHostActionsV1.js';
import { projectSessionAllowedSystemTaskOutcome } from '../executor/sessionAllowedOutcome.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import type { ActionInputHints } from '../actionInputHints.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { projectRelayAccessConfigV1 } from '../../system/tasks/relayAccessConfigV1.js';

function projectRemoteHostObservation(value: unknown): unknown {
  const record = readRecord(value);
  const host = readRecord(record.host);
  const operation = readRecord(record.operation);
  const target = readRecord(record.target);
  const key = readRecord(record.key);
  const projectKey = (value: unknown) => {
    const row = readRecord(value);
    return { host: '[redacted]', ...(typeof row.port === 'number' ? { port: row.port } : {}),
      ...(typeof row.algorithm === 'string' ? { algorithm: row.algorithm } : {}),
      ...(typeof row.fingerprintSha256 === 'string' ? { fingerprintSha256: row.fingerprintSha256 } : {}) };
  };
  return {
    ...(typeof key.fingerprintSha256 === 'string' ? { key: projectKey(key) } : {}),
    ...(Array.isArray(record.keys) ? { keys: record.keys.map(projectKey) } : {}),
    ...(target.kind === 'native' || target.kind === 'desktop' ? { target: { kind: target.kind, identity: '[redacted]' } } : {}),
    ...(typeof record.status === 'string' ? { status: record.status } : {}),
    ...(typeof record.hostId === 'string' ? { hostId: record.hostId } : typeof host.id === 'string' ? { hostId: host.id } : {}),
    ...(typeof record.taskId === 'string' ? { taskId: record.taskId } : {}),
    ...(typeof record.revision === 'number' ? { revision: record.revision } : {}),
    ...(operation.kind === 'disable' ? { operation: { kind: 'disable' } }
      : operation.kind === 'configure' ? { operation: { kind: 'configure', config: projectRelayAccessConfigV1(operation.config) } } : {}),
  };
}

const remoteHostSaveReviewSchema = lazyZodSchema(() => z.strictObject({
  hostId: z.string(),
  name: z.optional(z.string()),
  hostname: z.optional(z.string()),
  port: z.optional(z.number()),
  username: z.optional(z.string()),
}));

function projectRemoteHostSaveReview(input: unknown): unknown {
  const { host: { id, name, ssh } } = inputs['remote_hosts.save'].parse(input);
  const target = parseSshTarget(ssh.target);
  const { host, port: writtenPort } = splitSshHostPort(target.host);
  const port = ssh.port ?? (writtenPort ? Number(writtenPort) : undefined);
  // A pasted SSH URI can contain userinfo. Only review literal address operands.
  return {
    hostId: id,
    name,
    ...(/^[^\s/@\\?#]+$/u.test(host) ? { hostname: host } : {}),
    ...(port === undefined ? {} : { port }),
    ...(/^[^\s:/@\\%?#]+$/u.test(target.username) ? { username: target.username } : {}),
  };
}

// The same safe fields feed the default preview and shared approval admission.
// URLs can contain credentials; only the existing live-only invocation keeps them.
const relayConfigurationFields: ActionInputHints['fields'] = [
  { path: 'hostId', title: 'Remote host', widget: 'text', required: true },
  { path: 'operation.kind', title: 'Operation', widget: 'select', required: true,
    options: [{ value: 'configure', label: 'Configure relay' }, { value: 'disable', label: 'Disable relay' }] },
  { path: 'operation.config', title: 'Access selection', widget: 'json', required: true,
    visibleWhen: { op: 'eq', path: 'operation.kind', value: 'configure' } },
];

type RemoteHostActionSpec<Id extends RemoteHostActionIdV1> = PreNormalizedActionSpec & Readonly<{
  id: Id; inputSchema: (typeof inputs)[Id]; outputSchema: (typeof outputs)[Id];
}>;

function remoteHostSpec<Id extends RemoteHostActionIdV1>(id: Id, title: string, summary: string, options: Readonly<{
  client?: boolean; read?: boolean; danger?: boolean; titleKey?: string;
}>): RemoteHostActionSpec<Id> {
  const liveOnly = id === 'remote_hosts.save' || id === 'remote_hosts.relay.configure' || id === 'remote_hosts.trusted_keys.remove'
    || id === 'remote_hosts.trusted_keys.clear' || id === 'remote_hosts.tunnel.stop';
  const outputSchema = outputs[id];
  return {
    id, approvalPolicy: { uiConfirmation: options.read || id === 'remote_hosts.relay.restart' ? 'direct' : 'policy' }, approval: { result: 'required' }, title, ...(options.titleKey ? { titleKey: options.titleKey } : {}), safety: options.danger ? 'danger' : 'safe',
    ...({
      'remote_hosts.trusted_keys.remove': { confirmVerb: { key: 'common.remove', fallback: 'Remove' }, irreversible: true },
      'remote_hosts.trusted_keys.clear': { confirmVerb: { key: 'common.remove', fallback: 'Remove' }, irreversible: true },
      'remote_hosts.tunnel.stop': { confirmVerb: { key: 'common.stop', fallback: 'Stop' } },
      'remote_hosts.save': { confirmVerb: { key: 'common.save', fallback: 'Save' } },
      'remote_hosts.delete': { confirmVerb: { key: 'common.delete', fallback: 'Delete' }, irreversible: true },
      'remote_hosts.connect': { confirmVerb: { key: 'common.open', fallback: 'Open' } },
      'remote_hosts.setup_as_machine': { confirmVerb: { key: 'common.install', fallback: 'Install' } },
      'remote_hosts.relay.configure': { confirmVerb: { key: 'common.save', fallback: 'Save' } },
      'remote_hosts.relay.test': { confirmVerb: { key: 'common.run', fallback: 'Run' } },
      'remote_hosts.cli.install_or_update': { confirmVerb: { key: 'common.install', fallback: 'Install' } },
      'remote_hosts.daemon.install_or_update': { confirmVerb: { key: 'common.install', fallback: 'Install' } },
      'remote_hosts.daemon.start': { confirmVerb: { key: 'common.start', fallback: 'Start' } },
      'remote_hosts.daemon.stop': { confirmVerb: { key: 'common.stop', fallback: 'Stop' } },
      'remote_hosts.daemon.restart': { confirmVerb: { key: 'localServices.effectReview.restart', fallback: 'Restart' } },
      'remote_hosts.relay.install_or_update': { confirmVerb: { key: 'common.install', fallback: 'Install' } },
      'remote_hosts.relay.start': { confirmVerb: { key: 'common.start', fallback: 'Start' } },
      'remote_hosts.relay.stop': { confirmVerb: { key: 'common.stop', fallback: 'Stop' } },
      'remote_hosts.credential.change': { confirmVerb: { key: 'common.change', fallback: 'Change' } },
      'remote_hosts.personal_home.erase': { confirmVerb: { key: 'common.delete', fallback: 'Delete' }, irreversible: true },
    } as Partial<Record<RemoteHostActionIdV1, Pick<PreNormalizedActionSpec, 'confirmVerb' | 'irreversible'>>>)[id],
    returnsContent: 'none',
    sideEffectClass: options.read ? 'read' : options.danger ? 'danger' : 'write', changesAccount: !options.read,
    requiredAuthority: 'account_automation', executionPlacement: options.client ? 'client' : 'account', placements: [],
    surfaces: { ui: true, cli: !options.client, agent: true, mcp: true, voice: false, rpc: !options.client },
    bindings: { mcpToolName: id.replaceAll('.', '_'), ...(!options.client ? { rpcMethod: id } : {}) },
    inputSchema: inputs[id], outputSchema,
    ...(outputSchema === RemoteHostSystemTaskOutputV1Schema || outputSchema === outputs['remote_hosts.tunnel.stop']
      ? { sessionAllowedOutcome: result => projectSessionAllowedSystemTaskOutcome(outputSchema, result) } : {}),
    projectObservationInput: projectRemoteHostObservation, projectObservationOutput: projectRemoteHostObservation,
    ...(id === 'remote_hosts.save' ? { approvalPresentation: {
      inputSchema: remoteHostSaveReviewSchema,
      projectInput: projectRemoteHostSaveReview,
      technicalInputPaths: ['hostId'],
      inputHints: { fields: [
        { path: 'name', title: 'Name', widget: 'text', required: false },
        { path: 'hostname', title: 'Hostname', widget: 'text', required: false },
        { path: 'port', title: 'Port', widget: 'number', required: false },
        { path: 'username', title: 'Username', widget: 'text', required: false },
      ] },
    } } : !liveOnly ? { approvalPresentation: { summary: () => summary, projectInput: (input: unknown) => {
      const value = readRecord(input);
      return { ...readRecord(projectRemoteHostObservation(input)),
        ...(typeof value.expectedRevision === 'number' || value.expectedRevision === 'absent'
          ? { expectedRevision: value.expectedRevision } : {}),
        ...(id === 'remote_hosts.duplicate' ? { newHostId: value.newHostId, name: value.name } : {}),
        ...(id === 'remote_hosts.credential.change'
          ? { credential: RemoteHostCredentialSelectionV1Schema.parse(value.credential) } : {}),
      };
    } } } : {}),
    // Composite saves may contain Plain SavedSecret content. Only the admitted
    // live invocation keeps it; durable approval state uses the safe projection.
    ...(liveOnly ? { approvalInputCustody: 'live_only' as const } : {}),
    inputHints: { description: summary, fields: id === 'remote_hosts.relay.configure' ? relayConfigurationFields
      : id === 'remote_hosts.trusted_keys.remove' ? [{ path: 'key', title: 'Exact trusted host key', widget: 'json', required: true }]
      : id === 'remote_hosts.trusted_keys.clear' ? [{ path: 'keys', title: 'Reviewed trusted host keys', widget: 'json', required: true }]
      : id === 'remote_hosts.tunnel.stop' ? [{ path: 'target', title: 'Exact local tunnel target', widget: 'json', required: true }] : [] },
    ...(!options.client ? { cli: { acceptsServerId: true, commands: [{ path: id.split('.').map(segment => segment.replaceAll('_', '-')), visibility: 'canonical' as const }] } } : {}),
  };
}
function createRemoteHostActionSpecsV1() {
  return [
  remoteHostSpec('remote_hosts.trusted_keys.list', 'List trusted SSH host keys', 'Read this device’s trusted SSH host keys.', { client: true, read: true }),
  remoteHostSpec('remote_hosts.trusted_keys.remove', 'Remove trusted SSH host key', 'Remove the exact reviewed key from this device.', { client: true, danger: true }),
  remoteHostSpec('remote_hosts.trusted_keys.clear', 'Clear trusted SSH host keys', 'Remove only the reviewed set of trusted keys from this device.', { client: true, danger: true }),
  remoteHostSpec('remote_hosts.tunnel.stop', 'Stop SSH tunnel', 'Release the exact native lease or stop the exact desktop tunnel.', { titleKey: 'settings.remoteHostsSshTunnelStopTitle', client: true, danger: true }),
  remoteHostSpec('remote_hosts.tunnel.list', 'List active SSH tunnels', 'Read the active SSH tunnels on this device.', { client: true, read: true }),
  remoteHostSpec('remote_hosts.ssh.discover', 'Discover configured SSH hosts', 'Read SSH hosts configured on this device.', { client: true, read: true }),
  remoteHostSpec('remote_hosts.list', 'List remote hosts',
    'See the remote hosts saved in your account.', { read: true,  }),
  remoteHostSpec('remote_hosts.read', 'Read remote host',
    'See one saved remote host: its address, how it connects and what is set up on it.', { read: true,  }),
  remoteHostSpec('remote_hosts.add', 'Add remote host',
    'Open the form for adding a computer you reach over SSH.', { titleKey: 'settings.remoteHostsAddHostTitle', client: true,  }),
  remoteHostSpec('remote_hosts.edit', 'Edit remote host',
    'Open a saved remote host for editing.', { titleKey: 'settings.remoteHostsEditHostTitle', client: true,  }),
  remoteHostSpec('remote_hosts.save', 'Save remote host',
    'Save a remote host with its address and sign-in details.', { danger: true }),
  remoteHostSpec('remote_hosts.duplicate', 'Duplicate remote host',
    'Make a copy of a saved remote host to adjust.', {  }),
  remoteHostSpec('remote_hosts.delete', 'Delete remote host',
    'Remove a saved remote host from your account. Nothing on the host itself changes.', { danger: true }),
  remoteHostSpec('remote_hosts.connect', 'Connect to remote host',
    'Open a connection to a saved remote host from this device.', { client: true, danger: true }),
  remoteHostSpec('remote_hosts.setup_as_machine', 'Set up remote host as a machine',
    'Install Happier on the host and add it to your machines, so sessions can run there.', { client: true, danger: true }),
  remoteHostSpec('remote_hosts.relay.use', 'Use remote host as relay',
    'Choose this host as the relay your devices connect through.', { client: true,  }),
  remoteHostSpec('remote_hosts.relay.configure', 'Configure relay on remote host',
    'Set how the relay on this host is reached and who may use it.', { client: true, danger: true }),
  remoteHostSpec('remote_hosts.relay.test', 'Test relay on remote host',
    'Check that your devices can reach the relay on this host.', { client: true, danger: true }),
  remoteHostSpec('remote_hosts.cli.install_or_update', 'Install or update Happier on remote host',
    'Install the Happier command-line app on the host, or bring it up to date.', { client: true, danger: true }),
  remoteHostSpec('remote_hosts.daemon.install_or_update', 'Install or update background service on remote host',
    'Install the Happier background service on the host, or bring it up to date.', { client: true, danger: true }),
  remoteHostSpec('remote_hosts.daemon.start', 'Start background service on remote host',
    'Start the Happier background service, so the host can run sessions.', { client: true, danger: true }),
  remoteHostSpec('remote_hosts.daemon.stop', 'Stop background service on remote host',
    'Stop the Happier background service. Sessions on the host cannot be reached until it starts again.', { client: true, danger: true }),
  remoteHostSpec('remote_hosts.daemon.restart', 'Restart background service on remote host',
    'Stop and start the Happier background service on the host.', { client: true, danger: true }),
  remoteHostSpec('remote_hosts.relay.status', 'Check relay on remote host',
    'See whether the relay on this host is installed and running.', { client: true, read: true,  }),
  remoteHostSpec('remote_hosts.relay.access.status', 'Get relay access status on remote host',
    'Read the admitted host’s existing relay access configuration and reachability.', { client: true, read: true }),
  remoteHostSpec('remote_hosts.relay.install_or_update', 'Install or update relay on remote host',
    'Install the relay on the host, or bring it up to date.', { client: true, danger: true }),
  remoteHostSpec('remote_hosts.relay.start', 'Start relay on remote host',
    'Start the relay, so devices can connect through this host.', { client: true, danger: true }),
  remoteHostSpec('remote_hosts.relay.stop', 'Stop relay on remote host',
    'Stop the relay. Devices that connect through this host lose that path until it starts again.', { client: true, danger: true }),
  remoteHostSpec('remote_hosts.relay.restart', 'Restart relay on remote host',
    'Stop and start the relay on this host.', { client: true, danger: true }),
  remoteHostSpec('remote_hosts.credential.change', 'Change remote host sign-in',
    'Replace the key or password used to sign in to this host.', { danger: true }),
  remoteHostSpec('remote_hosts.personal_home.erase', 'Erase personal Home on remote host',
    'Permanently delete the personal Home kept on this host, with everything in it.', { client: true, danger: true }),
] as const satisfies readonly PreNormalizedActionSpec[];
}

export const REMOTE_HOST_ACTION_SPECS_V1: ReturnType<typeof createRemoteHostActionSpecsV1> = lazyActionSpecArray(createRemoteHostActionSpecsV1);
