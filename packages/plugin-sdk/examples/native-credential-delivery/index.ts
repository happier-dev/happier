import { definePlugin, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
  defineMachineProvisionerSchemas,
  MachineProvisionerBootstrapCarrierV1Schema,
  MachineProvisionerCheckResultV1Schema,
  MachineProvisionerNativeCredentialApplyResultV1Schema,
  MachineProvisionerNativeExecResultV1Schema,
  MachineProvisionerObservationV1Schema,
  MachineProvisionerPowerResultV1Schema,
  MachineProvisionerPutFileResultV1Schema,
  type MachineProvisionerNativeCredentialApplyInputV1,
  type MachineProvisionerNativeCredentialApplyResultV1,
} from '@happier-dev/plugin-sdk/machine-provisioners';
import {
  defineProtocolArray,
  defineProtocolNumber,
  defineProtocolObject,
  defineProtocolString,
  type ProtocolComposableSchema,
  type ProtocolSchemaOutput,
} from '@happier-dev/plugin-sdk/protocol';

const PLUGIN_ID = 'examples.native-credential-delivery';
const API = 'https://api.sandboxes.example.test';
/** Marks the egress rules this plugin writes, so it never replaces another tool's rules. */
const RULE_OWNER = 'happier';

const text = defineProtocolString({ minLength: 1 });
const launch = defineProtocolObject({ name: text }, { policy: 'closed' });
const resource = defineProtocolObject({ id: text, name: text }, { policy: 'closed' });
const roles = defineMachineProvisionerSchemas({ launch, resource });
type Sandbox = ProtocolSchemaOutput<typeof resource>;

const sandboxAnswer = defineProtocolObject({
  id: text,
  name: text,
  status: text,
  egressRules: defineProtocolArray(defineProtocolObject({ id: text, owner: text }, { policy: 'closed' })),
}, { policy: 'closed' });
const execAnswer = defineProtocolObject({
  exitCode: defineProtocolNumber({ integer: true }),
  stdoutBase64: defineProtocolString(),
  stderrBase64: defineProtocolString(),
}, { policy: 'closed' });
const doneAnswer = defineProtocolObject({}, { policy: 'closed' });

type Answer<T> = { kind: 'ok'; value: T } | { kind: 'absent' } | { kind: 'failed' };

/**
 * One request to the vendor. A failure carries no vendor text: an error answer
 * may repeat the request, and an egress-rule request contains the real key.
 */
async function callVendor<T>(
  context: PluginInvocationContext,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  schema: ProtocolComposableSchema<unknown, T>,
  body?: unknown,
): Promise<Answer<T>> {
  try {
    const response = await context.services.http.request({
      method,
      url: API + path,
      // Never send a request that carries a key to another address.
      redirect: 'error',
      ...(body === undefined ? {} : {
        headers: { 'content-type': 'application/json' },
        body: new TextEncoder().encode(JSON.stringify(body)),
      }),
    }, { signal: context.signal });
    if (response.status === 404) return { kind: 'absent' };
    if (response.status < 200 || response.status > 299) return { kind: 'failed' };
    const parsed = schema.safeParse(JSON.parse(new TextDecoder().decode(response.body)));
    return parsed.success ? { kind: 'ok', value: parsed.data } : { kind: 'failed' };
  } catch {
    context.signal.throwIfAborted();
    return { kind: 'failed' };
  }
}

const sandboxPath = (sandbox: Sandbox) => `/v1/sandboxes/${encodeURIComponent(sandbox.id)}`;

function httpsDestination(value: string): URL | null {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url?.protocol === 'https:' ? url : null;
}

/**
 * Replaces the sandbox's egress rules with the complete set the host asked for.
 * A binding missing from the set loses its rule, so an empty set removes them all.
 */
async function applyNativeCredentials(
  input: MachineProvisionerNativeCredentialApplyInputV1<Sandbox>,
  context: PluginInvocationContext,
): Promise<MachineProvisionerNativeCredentialApplyResultV1> {
  const sandbox = input.resource.value;
  const current = await callVendor(context, 'GET', sandboxPath(sandbox), sandboxAnswer);
  if (current.kind === 'absent') return { kind: 'refused', code: 'sandbox_absent' };
  if (current.kind === 'failed') return { kind: 'unknown', code: 'sandbox_unavailable' };
  if (current.value.id !== sandbox.id || current.value.name !== sandbox.name) {
    return { kind: 'refused', code: 'sandbox_mismatch' };
  }
  if (current.value.egressRules.some((rule) => rule.owner !== RULE_OWNER)) {
    return { kind: 'refused', code: 'egress_rules_not_owned' };
  }

  // Open every binding before the first write, so a refusal changes nothing.
  const rules = [];
  for (const binding of input.bindings) {
    const destination = httpsDestination(binding.destination);
    if (!destination) return { kind: 'refused', code: 'destination_unsupported' };
    const opened = await context.services.machineProvisioners
      .materializeNativeCredentialHeaders({ bindingKey: binding.bindingKey });
    if (!opened.ok) return { kind: 'refused', code: opened.code };
    const attribution = (binding.attributionHeaders ?? []).map(({ name, value }) => [name, value] as const);
    for (const [index, request] of binding.requests.entries()) {
      rules.push({
        id: `${binding.bindingKey}:${index}`,
        owner: RULE_OWNER,
        host: destination.host,
        path: request.path,
        methods: request.methods,
        // Only a request that carries this binding's placeholder gets its key.
        when: { header: binding.placeholder.header, value: binding.placeholder.value },
        set: { ...Object.fromEntries(attribution), ...opened.headers },
      });
    }
  }

  const written = await callVendor(context, 'PUT', `${sandboxPath(sandbox)}/egress-rules`, sandboxAnswer, { rules });
  const confirmed = written.kind === 'ok'
    && written.value.id === sandbox.id
    && written.value.egressRules.length === rules.length
    && rules.every((rule) => written.value.egressRules.some(({ id }) => id === rule.id));
  // The write may have happened. Say so; the host applies the whole set again.
  return confirmed ? { kind: 'confirmed' } : { kind: 'unknown', code: 'egress_rules_unconfirmed' };
}

const role = {
  scopes: ['machine'],
  surfaces: ['plugin'],
  execution: { target: 'daemon' },
  hostAccess: ['vendor-api'],
} as const;
const confirmation = {
  title: 'Change this example sandbox?',
  body: 'This changes a sandbox at the example vendor.',
};

export const { manifest, activate } = definePlugin({
  id: PLUGIN_ID,
  version: '0.1.0',
  displayName: 'Native credential delivery example',
  description: 'Creates sandboxes at an example vendor that adds a shared Team key outside the sandbox.',
  entrypoints: { daemon: './dist/index.js' },
  hostAccess: {
    required: [{
      id: 'vendor-api',
      capability: 'network',
      reason: 'Create sandboxes and set their egress rules at the example vendor.',
      scope: { targets: [{ kind: 'fixedOrigin', origin: API }], methods: ['GET', 'POST', 'PUT', 'DELETE'] },
    }],
    optional: [],
  },
  machineProvisioners: {
    sandbox: {
      title: 'Example sandbox',
      icon: 'cloud',
      resourceKind: 'example-sandbox',
      schemaVersion: 1,
      enrollmentRole: 'sandbox',
      launchSchema: launch.jsonSchema,
      resourceSchema: resource.jsonSchema,
      resourceIdPath: 'id',
      platforms: ['darwin', 'linux', 'win32'],
      prerequisites: [],
      billing: { location: 'cloud', stoppedBilling: 'unknown' },
      retention: { supportedIntents: ['delete'] },
      actions: { check: 'check', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', destroy: 'destroy' },
      bootstrapTransport: { kind: 'native', exec: 'exec', putFile: 'put-file' },
      nativeCredentialDelivery: {
        apply: 'apply-native-credentials',
        transports: ['https_headers'],
        preservesEndpoint: true,
        perBindingMatching: true,
      },
    },
  },
  actions: {
    'apply-native-credentials': {
      ...role, title: 'Set key rules', dangerLevel: 'writesRemote',
      confirmation: {
        title: 'Send the shared key to the example vendor?',
        body: 'The vendor adds it to matching requests outside the sandbox.',
      },
      inputSchema: roles.nativeCredentialApplyInput,
      resultSchema: MachineProvisionerNativeCredentialApplyResultV1Schema,
      run: applyNativeCredentials,
    },
    check: {
      ...role, title: 'Check the example vendor', dangerLevel: 'safe',
      inputSchema: roles.checkInput,
      resultSchema: MachineProvisionerCheckResultV1Schema,
      // A real plugin asks the vendor whether this account may use egress rules.
      run: async () => ({ available: true, nativeCredentialDelivery: { status: 'supported' as const } }),
    },
    acquire: {
      ...role, title: 'Create an example sandbox', dangerLevel: 'writesRemote', changesAccount: true, confirmation,
      inputSchema: roles.acquireInput,
      resultSchema: roles.acquireResult,
      async run(input, context) {
        const created = await callVendor(context, 'POST', '/v1/sandboxes', sandboxAnswer, { name: input.launch.name });
        if (created.kind !== 'ok') {
          return { kind: 'unknown' as const, recovery: { reference: input.launch.name, reason: 'create_unconfirmed' } };
        }
        return {
          kind: 'bound' as const,
          resource: {
            contributionRef: { pluginId: PLUGIN_ID, localId: 'sandbox' },
            schemaVersion: 1,
            value: { id: created.value.id, name: created.value.name },
          },
        };
      },
    },
    bootstrap: {
      ...role, title: 'Open the sandbox transport', dangerLevel: 'safe',
      inputSchema: roles.bootstrapInput,
      resultSchema: MachineProvisionerBootstrapCarrierV1Schema,
      run: async () => ({
        kind: 'native' as const,
        transport: { contributionRef: { pluginId: PLUGIN_ID, localId: 'sandbox' }, schemaVersion: 1 },
      }),
    },
    inspect: {
      ...role, title: 'Read the example sandbox', dangerLevel: 'safe',
      inputSchema: roles.resourceInput,
      resultSchema: MachineProvisionerObservationV1Schema,
      async run(input, context) {
        const found = await callVendor(context, 'GET', sandboxPath(input.resource), sandboxAnswer);
        const availability = found.kind === 'ok' ? 'present' as const : found.kind === 'absent' ? 'absent' as const : 'unavailable' as const;
        return { observedAt: context.invokedAtMs, availability };
      },
    },
    destroy: {
      ...role, title: 'Delete the example sandbox', dangerLevel: 'writesRemote', changesAccount: true, confirmation,
      inputSchema: roles.resourceInput,
      resultSchema: MachineProvisionerPowerResultV1Schema,
      async run(input, context) {
        const deleted = await callVendor(context, 'DELETE', sandboxPath(input.resource), doneAnswer);
        return deleted.kind === 'failed'
          ? { kind: 'unknown' as const, code: 'delete_unconfirmed' }
          : { kind: 'confirmed' as const };
      },
    },
    exec: {
      ...role, title: 'Run a command in the example sandbox', dangerLevel: 'writesRemote', confirmation,
      inputSchema: roles.execInput,
      resultSchema: MachineProvisionerNativeExecResultV1Schema,
      async run(input, context) {
        const { resource: sandbox, ...command } = input;
        const ran = await callVendor(context, 'POST', `${sandboxPath(sandbox)}/exec`, execAnswer, command);
        if (ran.kind !== 'ok') throw new Error('The example vendor did not confirm the command.');
        return {
          termination: {
            observed: { kind: 'exit' as const, exitCode: ran.value.exitCode },
            requestedBy: { kind: 'none' as const },
          },
          stdoutBase64: ran.value.stdoutBase64,
          stderrBase64: ran.value.stderrBase64,
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      },
    },
    'put-file': {
      ...role, title: 'Write a file in the example sandbox', dangerLevel: 'writesRemote', confirmation,
      inputSchema: roles.putFileInput,
      resultSchema: MachineProvisionerPutFileResultV1Schema,
      async run(input, context) {
        const { resource: sandbox, ...file } = input;
        const put = await callVendor(context, 'PUT', `${sandboxPath(sandbox)}/files`, doneAnswer, file);
        return put.kind === 'ok'
          ? { kind: 'confirmed' as const }
          : { kind: 'unknown' as const, code: 'file_unconfirmed' };
      },
    },
  },
});
