import { projectActionFailureCauseV1, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { DeploymentTargetRoleInputProtocolSchemasV1 as inputs,
  DeploymentTargetVariablesReadResultV1ProtocolSchema as readOutput,
  DeploymentTargetVariablesSyncResultV1ProtocolSchema as syncOutput, PluginError, isPluginError,
  type DeploymentTargetVariablesReadInputV1,
  type JsonValue } from '@happier-dev/plugin-sdk';
import type { DeploymentTargetVariablesSyncInputV1, DeploymentTargetVariablesSyncResultV1 }
  from '@happier-dev/plugin-sdk/deployment-targets';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { isObject } from '../connectedAccounts/probe.js';
import { request, requestTeardownResource, type CloudflareAccountIo, type DeploymentContext } from './deploymentHttp.js';
import { pagesCommon, pagesIo } from './pagesPrepare.js';
import { createDeploymentTargetVariableSyncV1, projectDeploymentTargetVariablesV1,
  type DeploymentTargetObservedVariableV1 } from '@happier-dev/deployment-protocol/v1';
import { cloudflareRoleSchema, type CloudflareRoleInput } from './targetSelection.js';

type Product = 'pages' | 'workers';
type Read = CloudflareRoleInput<DeploymentTargetVariablesReadInputV1>;
type Sync = CloudflareRoleInput<DeploymentTargetVariablesSyncInputV1>;
type SyncResult = DeploymentTargetVariablesSyncResultV1;
type VariablesContext = CloudflareAccountIo & Readonly<{
  services: Readonly<{ secrets?: Pick<PluginAccountActionContext['services']['secrets'], 'readSavedSecret'> }>;
}>;
const CLOUDFLARE_WORKER_SECRET_CONCURRENCY = 6;

function refuse(code: string): never { throw new PluginError({ code }); }

function scope(product: Product, input: Read) {
  const environment = input.providerEnvironment.selection;
  if (product === 'workers') {
    if (environment.kind === 'preview' && 'scriptName' in environment) {
      // Use the captured immutable Preview identity; a missing Preview must never
      // fall back to the parent Worker's production settings.
      if (!input.preparedNative?.previewId) refuse('deployment_content_unavailable');
      return { root: `/workers/workers/${encodeURIComponent(environment.scriptName)}/previews/${encodeURIComponent(input.preparedNative.previewId)}/deployments/latest`, arm: undefined };
    }
    if (environment.kind !== 'script') refuse('unsupported_action');
    return { root: `/workers/scripts/${encodeURIComponent(environment.scriptName)}/settings`, arm: undefined };
  }
  if (environment.kind !== 'production' && (environment.kind !== 'preview' || 'scriptName' in environment
    || environment.gitBranch !== undefined)) refuse('unsupported_action');
  if (!input.preparedNative?.projectName) refuse('deployment_content_unavailable');
  return { root: `/pages/projects/${encodeURIComponent(input.preparedNative.projectName)}`, arm: environment.kind };
}

/** Cloudflare's variable schemas expose no per-key revision. Never infer drift from project timestamps.
 * Value fields from settings/project responses are discarded at this adapter boundary.
 */
async function snapshot(product: Product, input: Read, context: CloudflareAccountIo) {
  const selected = scope(product, input);
  const reply = await request(pagesIo(context), input.providerIdentity.providerAccountId, selected.root, 'observe');
  if ('code' in reply) throw withActionFailureDiagnostic(new PluginError({ code: reply.code, details: { phase: reply.phase },
    failureCause: projectActionFailureCauseV1(reply, `deployment.cloudflare.${reply.phase}`) }),
    { phase: `deployment.cloudflare.${reply.phase}`, causeKind: 'native_failure', error: reply });
  const value = reply.value;
  if (!isObject(value)) refuse('provider_response_invalid');
  const variables = new Map<string, DeploymentTargetObservedVariableV1>();
  const bindingNames = new Set<string>();
  let wranglerConfigHash: string | undefined;
  function add(key: string, secret: boolean) {
    if (!key || variables.has(key)) refuse('provider_response_invalid');
    variables.set(key, { key, providerId: key, secret });
  }
  if (product === 'pages') {
    if (value.id !== input.providerIdentity.providerResourceId || value.name !== input.preparedNative?.projectName
      || !isObject(value.deployment_configs)) refuse('provider_response_invalid');
    const config = value.deployment_configs[selected.arm!];
    if (!isObject(config) || config.env_vars != null && !isObject(config.env_vars)) refuse('provider_response_invalid');
    if (typeof config.wrangler_config_hash === 'string') wranglerConfigHash = config.wrangler_config_hash;
    for (const [key, row] of Object.entries(config.env_vars ?? {})) {
      if (!isObject(row) || row.type !== 'plain_text' && row.type !== 'secret_text') refuse('provider_response_invalid');
      add(key, row.type === 'secret_text');
    }
  } else {
    if (value.bindings !== undefined && !Array.isArray(value.bindings)) refuse('provider_response_invalid');
    for (const row of value.bindings ?? []) {
      if (!isObject(row) || typeof row.name !== 'string' || !row.name || typeof row.type !== 'string'
        || bindingNames.has(row.name)) refuse('provider_response_invalid');
      bindingNames.add(row.name);
      if (row.type === 'plain_text' || row.type === 'json' || row.type === 'secret_text' || row.type === 'secret_key') {
        add(row.name, row.type === 'secret_text' || row.type === 'secret_key');
      }
    }
  }
  const annotations = product === 'workers' && isObject(value.annotations)
    ? Object.fromEntries(Object.entries(value.annotations).filter(([key, value]) =>
      (key === 'workers/message' || key === 'workers/tag') && typeof value === 'string')) : undefined;
  return { ...selected, variables, bindingNames, annotations, wranglerConfigHash };
}

/** Primary API schemas checked 2026-11-12:
 * Pages documents null deletion; official Wrangler mutates only the supplied
 * env_vars key (pages/secret/index.ts put/delete), preserving other keys.
 * Workers script settings PATCH accepts multipart settings and inherited bindings.
 * https://developers.cloudflare.com/api/resources/pages/subresources/projects/methods/edit/
 * https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/script_and_version_settings/methods/edit/
 */
async function sync(product: Product, input: Sync, context: VariablesContext): Promise<SyncResult> {
  // The documented Preview env PATCH creates a deployment. P43's variable-sync
  // contract forbids automatic deployments, so only its metadata read is supported.
  // https://raw.githubusercontent.com/cloudflare/api-schemas/main/openapi.json
  // /workers/workers/{worker_id}/previews/{preview_id}/deployments/latest
  if (product === 'workers' && input.providerEnvironment.selection.kind !== 'script') refuse('unsupported_action');
  const destination = input.telemetryDestination;
  if (destination && product !== 'workers') refuse('unsupported_action');
  if (destination && (destination.decision === 'activate' || (input.set.length === 0 && input.remove.length === 0))) {
    return { v: 1, owned: input.owned, variables: [], failures: [],
      telemetryDestination: await syncWorkerTelemetryDestination(input, destination, context) };
  }
  const observed = await snapshot(product, input, context);
  // Worker Builds uses a separate trigger-scoped API. Runtime settings cannot
  // satisfy any build row, even when a same-name runtime row follows it.
  const planned = createDeploymentTargetVariableSyncV1(input, [...observed.variables.values()], product === 'workers' ? {
    opaqueKeys: observed.bindingNames,
    unsupportedSetKeys: new Set(input.set.filter(binding => binding.phase !== 'runtime').map(binding => binding.name)),
  } : {});
  async function sendWrite(
    path: string,
    method: 'PATCH' | 'PUT' | 'DELETE',
    payload?: unknown,
    contentType = 'application/json',
  ): Promise<{ ok: true } | { ok: false; code: 'provider_response_invalid' | 'outcome_unknown' | 'provider_request_failed' }> {
    const reply = await request(pagesIo(context), input.providerIdentity.providerAccountId, path, 'send', ['write', method], payload, contentType)
      .catch((error: unknown) => {
        // A dispatched write outcome must not discard earlier successful ownership.
        // Host admission/custody errors retain their invocation-level semantics.
        if (isPluginError(error) && error.data.failureCause?.phase === 'deployment.provider.send') {
          if (error.code === 'outcome_unknown') return { code: error.code };
          if (typeof error.data.failureCause.httpStatus === 'number') return { code: 'provider_request_failed' as const };
        }
        throw error;
      });
    if ('code' in reply) {
      const code = reply.code === 'provider_response_invalid' || reply.code === 'outcome_unknown' ? reply.code : 'provider_request_failed';
      return { ok: false, code };
    }
    return { ok: true };
  }
  const failures = planned.result().failures;
  const materializeFailureStart = failures.length;
  const materialized = await Promise.all(planned.set.map(binding => planned.materialize(binding, context)));
  if (failures.length - materializeFailureStart > 1) {
    const setOrder = new Map(planned.set.map((binding, index) => [binding.name, index]));
    const sorted = failures.slice(materializeFailureStart)
      .sort((left, right) => (setOrder.get(left.key) ?? 0) - (setOrder.get(right.key) ?? 0));
    failures.splice(materializeFailureStart, sorted.length, ...sorted);
  }
  const setEntries: Array<{ key: string; value: string; secret: boolean }> = [];
  for (let i = 0; i < planned.set.length; i++) {
    const binding = planned.set[i]!;
    const entry = materialized[i];
    if (entry) setEntries.push({ key: binding.name, value: entry.value, secret: entry.secret });
  }
  const removeKeys = planned.remove.map(row => row.key);

  if (product === 'pages') {
    if (setEntries.length > 0 || removeKeys.length > 0) {
      const envVars: Record<string, { type: 'plain_text' | 'secret_text'; value: string } | null> = {};
      for (const entry of setEntries) {
        envVars[entry.key] = { type: entry.secret ? 'secret_text' : 'plain_text', value: entry.value };
      }
      for (const key of removeKeys) {
        envVars[key] = null;
      }
      const payload = {
        deployment_configs: {
          [observed.arm!]: {
            env_vars: envVars,
            ...(observed.wranglerConfigHash === undefined ? {} : { wrangler_config_hash: observed.wranglerConfigHash }),
          },
        },
      };
      const outcome = await sendWrite(observed.root, 'PATCH', payload);
      if (outcome.ok) {
        for (const entry of setEntries) {
          planned.acknowledgeSet({ key: entry.key, providerId: entry.key, secret: entry.secret });
        }
        for (const key of removeKeys) {
          planned.acknowledgeRemove(key);
        }
      } else {
        for (const entry of setEntries) planned.fail(entry.key, outcome.code);
        for (const key of removeKeys) planned.fail(key, outcome.code);
      }
    }
  } else {
    // Workers: batch all plain_text sets and removals into a single /settings PATCH,
    // inheriting every untouched binding (including secret/opaque bindings whose GET
    // shape cannot safely be re-submitted).
    const plainSets = setEntries.filter(entry => !entry.secret);
    const secretSets = setEntries.filter(entry => entry.secret);
    const plainRemoves = removeKeys.filter(key => !observed.variables.get(key)?.secret);
    const secretRemoves = removeKeys.filter(key => observed.variables.get(key)?.secret);

    if (plainSets.length > 0 || plainRemoves.length > 0) {
      const touched = new Set<string>([...plainSets.map(entry => entry.key), ...plainRemoves]);
      const bindings: { name: string; type: string; text?: string }[] = [...observed.bindingNames]
        .filter(name => !touched.has(name)).map(name => ({ name, type: 'inherit' }));
      for (const entry of plainSets) {
        bindings.push({ name: entry.key, type: 'plain_text', text: entry.value });
      }
      const form = new FormData();
      form.set('settings', JSON.stringify({ bindings, ...(observed.annotations ? { annotations: observed.annotations } : {}) }));
      const encoded = new Response(form);
      const contentType = encoded.headers.get('content-type')!;
      const payload = new Uint8Array(await encoded.arrayBuffer());
      const outcome = await sendWrite(observed.root, 'PATCH', payload, contentType);
      if (outcome.ok) {
        for (const entry of plainSets) {
          observed.bindingNames.add(entry.key);
          planned.acknowledgeSet({ key: entry.key, providerId: entry.key, secret: false });
        }
        for (const key of plainRemoves) {
          observed.bindingNames.delete(key);
          planned.acknowledgeRemove(key);
        }
      } else {
        for (const entry of plainSets) planned.fail(entry.key, outcome.code);
        for (const key of plainRemoves) planned.fail(key, outcome.code);
      }
    }

    // Secret PUT/DELETE endpoints each mutate one independent secret; run with bounded concurrency
    // after the /settings PATCH so newly created secrets cannot be dropped by an inherited snapshot.
    const secretOps: Array<
      | { kind: 'put'; key: string; value: string }
      | { kind: 'delete'; key: string }
    > = [
      ...secretSets.map(entry => ({ kind: 'put' as const, key: entry.key, value: entry.value })),
      ...secretRemoves.map(key => ({ kind: 'delete' as const, key })),
    ];
    if (secretOps.length > 0) {
      const outcomes = new Array<
        | { ok: true }
        | { ok: false; code: 'provider_response_invalid' | 'outcome_unknown' | 'provider_request_failed' }
        | undefined
      >(secretOps.length);
      let nextIndex = 0;
      let fatalError: { cause: unknown } | undefined;
      async function secretWorker(): Promise<void> {
        while (!fatalError && nextIndex < secretOps.length) {
          const index = nextIndex++;
          const op = secretOps[index]!;
          try {
            if (op.kind === 'put') {
              const path = observed.root.replace(/\/settings$/u, '/secrets');
              outcomes[index] = await sendWrite(path, 'PUT', { name: op.key, text: op.value, type: 'secret_text' });
            } else {
              const path = observed.root.replace(/\/settings$/u, `/secrets/${encodeURIComponent(op.key)}`);
              outcomes[index] = await sendWrite(path, 'DELETE');
            }
          } catch (cause) {
            fatalError ??= { cause };
            return;
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(CLOUDFLARE_WORKER_SECRET_CONCURRENCY, secretOps.length) }, secretWorker),
      );
      if (fatalError) throw fatalError.cause;
      for (let i = 0; i < secretOps.length; i++) {
        const op = secretOps[i]!;
        const outcome = outcomes[i]!;
        if (outcome.ok) {
          if (op.kind === 'put') {
            observed.bindingNames.add(op.key);
            planned.acknowledgeSet({ key: op.key, providerId: op.key, secret: true });
          } else {
            observed.bindingNames.delete(op.key);
            planned.acknowledgeRemove(op.key);
          }
        } else {
          planned.fail(op.key, outcome.code);
        }
      }
    }
  }
  const result = planned.result();
  return destination ? { ...result, telemetryDestination: await syncWorkerTelemetryDestination(input, destination, context) } : result;
}

type DestinationSync = NonNullable<SyncResult['telemetryDestination']>;
type Destination = DestinationSync['owned'][number];
type DestinationFailure = DestinationSync['failures'][number]['code'];
type DestinationIntent = NonNullable<Sync['telemetryDestination']>;
const destinationPath = '/workers/observability/destinations';
const destinationPathForSlug = (slug: string) => `${destinationPath}/${encodeURIComponent(slug)}`;
const destinationNamePrefix = (targetLinkId: string, type: Destination['type']) => `happier-${targetLinkId}-${type}-`;
const destinationNameSuffix = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Stored Link handles are claims. Check the provider's name before a write.
 * The v4 API exposes a paginated list and no read by slug. Discard headers.
 * https://developers.cloudflare.com/api/resources/workers/subresources/observability/subresources/destinations/methods/list/
 */
async function readOwnedDestinationNames(io: DeploymentContext, accountId: string,
  targetLinkId: string, destinations: readonly Destination[]): Promise<Map<Destination, string | PluginError>> {
  const results = new Map<Destination, string | PluginError>();
  if (destinations.length === 0) return results;
  const remaining = new Set(destinations);
  const bySlug = new Map<string, Destination[]>();
  for (const destination of destinations) {
    const group = bySlug.get(destination.slug);
    if (group) group.push(destination);
    else bySlug.set(destination.slug, [destination]);
  }
  const perPage = 50; // Cloudflare's documented maximum.
  for (let page = 1; ; page++) {
    const reply = await request(io, accountId, `${destinationPath}?page=${page}&perPage=${perPage}`, 'observe');
    if ('code' in reply) throw new PluginError({ code: reply.code });
    if (!Array.isArray(reply.value) || reply.value.length > perPage) refuse('provider_response_invalid');
    for (const row of reply.value) {
      if (!isObject(row) || typeof row.slug !== 'string' || typeof row.name !== 'string') refuse('provider_response_invalid');
      const matched = bySlug.get(row.slug);
      if (!matched) continue;
      for (const destination of matched) {
        if (!remaining.has(destination)) continue;
        const prefix = destinationNamePrefix(targetLinkId, destination.type);
        if (!row.name.startsWith(prefix) || !destinationNameSuffix.test(row.name.slice(prefix.length))) {
          results.set(destination, new PluginError({ code: 'deployment_access_denied' }));
        } else {
          results.set(destination, row.name);
        }
        remaining.delete(destination);
      }
      if (remaining.size === 0) return results;
    }
    if (reply.value.length < perPage) return results;
  }
}

function destinationFailure(error: unknown): DestinationFailure {
  if (!isPluginError(error)) return 'outcome_unknown';
  const httpStatus = error.data.failureCause?.httpStatus;
  if (httpStatus === 409) return 'deployment_conflict';
  switch (error.code) {
    case 'deployment_access_denied':
    case 'secret_use_client_required':
    case 'secret_missing':
    case 'plugin_secret_custody_unavailable':
    case 'provider_request_failed':
    case 'provider_response_invalid':
      return error.code;
    default:
      return httpStatus === 404 ? 'provider_request_failed' : 'outcome_unknown';
  }
}

/** Both the reviewed off path and Worker teardown release these exact account
 * resources. Absent is success. A failed deletion retains its ownership. */
export async function removeWorkerTelemetryDestinations(io: DeploymentContext, accountId: string,
  targetLinkId: string, destinations: readonly Destination[]): Promise<DestinationSync> {
  if (destinations.length === 0) return { owned: [], configured: [], failures: [] };
  let names: Map<Destination, string | PluginError>;
  try {
    names = await readOwnedDestinationNames(io, accountId, targetLinkId, destinations);
  } catch (error) {
    const code = destinationFailure(error);
    return { owned: [...destinations], configured: [], failures: destinations.map(destination => ({ type: destination.type, code })) };
  }
  const outcomes = await Promise.all(destinations.map(async destination => {
    const lookedUp = names.get(destination);
    if (lookedUp === undefined) return null;
    if (lookedUp instanceof PluginError) return { destination, code: destinationFailure(lookedUp) };
    try {
      await requestTeardownResource(io, accountId, destinationPathForSlug(destination.slug), ['write', 'DELETE']);
      return null;
    } catch (error) {
      return { destination, code: destinationFailure(error) };
    }
  }));
  const owned: Destination[] = [];
  const failures: DestinationSync['failures'] = [];
  for (const outcome of outcomes) {
    if (!outcome) continue;
    owned.push(outcome.destination);
    failures.push({ type: outcome.destination.type, code: outcome.code });
  }
  return { owned, configured: [], failures };
}

/** Cloudflare's v4 account-level API takes one dataset per destination. Only
 * acknowledged identifiers cross back out of this boundary. (2026-11-24.)
 * https://developers.cloudflare.com/api/resources/workers/subresources/observability/subresources/destinations/
 */
async function syncWorkerTelemetryDestination(input: Sync, intent: DestinationIntent,
  context: VariablesContext): Promise<DestinationSync> {
  const io = pagesIo(context);
  const { providerAccountId } = input.providerIdentity;
  if (intent.decision === 'remove') return removeWorkerTelemetryDestinations(io, providerAccountId, input.targetLinkId, intent.owned);

  const types = ['traces', 'logs'] as const;
  const owned = [...intent.owned];
  const configured: DestinationSync['configured'] = [];
  const failures: DestinationSync['failures'] = [];
  if (intent.decision === 'activate' && owned.length === 0) return { owned, configured, failures };

  if (intent.decision === 'allocate') {
    const results = await Promise.all(types.map(async type => {
      if (owned.some(row => row.type === type)) return null;
      const dataset = 'opentelemetry-' + type;
      const configuration = { type: 'logpush', url: new URL('/v1/' + type, intent.collectorUrl).href };
      try {
        const name = destinationNamePrefix(input.targetLinkId, type) + globalThis.crypto.randomUUID();
        const reply = await request(io, providerAccountId, destinationPath, 'send', ['write', 'POST'], {
          // Allocation is disabled and has no collector credential before the Link records the slug.
          name, enabled: false, skipPreflightCheck: true,
          configuration: { ...configuration, logpushDataset: dataset, headers: {} },
        });
        if ('code' in reply) throw new PluginError({ code: reply.code });
        const value = reply.value;
        if (!isObject(value) || typeof value.slug !== 'string' || !value.slug || value.name !== name
          || value.enabled !== false || !isObject(value.configuration) || value.configuration.logpushDataset !== dataset)
          refuse('provider_response_invalid');
        return { ok: true as const, destination: { type, slug: value.slug } };
      } catch (error) {
        return { ok: false as const, failure: { type, code: destinationFailure(error) } };
      }
    }));
    for (const entry of results) {
      if (!entry) continue;
      if (entry.ok) owned.push(entry.destination);
      else failures.push(entry.failure);
    }
    return { owned, configured, failures };
  }

  const targets = types.flatMap(type => {
    const handle = owned.find(row => row.type === type);
    return handle ? [{ type, handle }] : [];
  });
  if (targets.length === 0) return { owned, configured, failures };
  let names: Map<Destination, string | PluginError>;
  try {
    names = await readOwnedDestinationNames(io, providerAccountId, input.targetLinkId, targets.map(row => row.handle));
  } catch (error) {
    const code = destinationFailure(error);
    return { owned, configured, failures: targets.map(({ type }) => ({ type, code })) };
  }
  let bearer: Promise<string> | undefined;
  const results = await Promise.all(targets.map(async ({ type, handle }) => {
    const dataset = 'opentelemetry-' + type;
    const configuration = { type: 'logpush', url: new URL('/v1/' + type, intent.collectorUrl).href };
    try {
      const lookedUp = names.get(handle);
      if (lookedUp === undefined) refuse('provider_request_failed');
      if (lookedUp instanceof PluginError) throw lookedUp;
      const name = lookedUp;
      if (!context.services.secrets) refuse('secret_use_client_required');
      bearer ??= context.services.secrets.readSavedSecret(intent.bearer.ref,
        { resourceRevision: intent.bearer.resourceRevision, signal: context.signal });
      const reply = await request(io, providerAccountId, destinationPathForSlug(handle.slug), 'send', ['write', 'PATCH'], {
        enabled: true, configuration: { ...configuration, headers: { Authorization: 'Bearer ' + await bearer }, replaceHeaders: true },
      });
      if ('code' in reply) throw new PluginError({ code: reply.code });
      const value = reply.value;
      if (!isObject(value) || value.slug !== handle.slug || value.name !== name
        || value.enabled !== true || !isObject(value.configuration) || value.configuration.logpushDataset !== dataset)
        refuse('provider_response_invalid');
      return { ok: true as const, configured: { ...handle, name: value.name } };
    } catch (error) {
      return { ok: false as const, failure: { type, code: destinationFailure(error) } };
    }
  }));
  for (const entry of results) {
    if (entry.ok) configured.push(entry.configured);
    else failures.push(entry.failure);
  }
  return { owned, configured, failures };
}

function action(product: Product, operation: 'read' | 'sync') {
  const write = operation === 'sync';
  return { ...pagesCommon, hostAccess: [`cloudflare-${product}`, 'deploy.manage'],
    title: `${write ? 'Synchronize' : 'List'} Cloudflare ${product} variables`,
    dangerLevel: write ? 'writesRemote' as const : 'safe' as const, readOnly: !write,
    ...(write ? { confirmation: { title: 'Synchronize these Cloudflare variables?' } } : {}),
    inputSchema: cloudflareRoleSchema(inputs[`variables.${operation}`].jsonSchema, product),
    resultSchema: (write ? syncOutput : readOutput).jsonSchema,
    async run(raw: JsonValue, context: VariablesContext): Promise<JsonValue> {
      if (operation === 'sync') return sync(product, raw as unknown as Sync, context);
      const input = raw as unknown as Read;
      const ownedDestinations = product === 'workers' && input.ownedTelemetryDestinations?.length
        ? input.ownedTelemetryDestinations : undefined;
      if (ownedDestinations) scope(product, input);
      const [observed, destinationNames] = await Promise.all([
        snapshot(product, input, context),
        ownedDestinations
          ? readOwnedDestinationNames(pagesIo(context), input.providerIdentity.providerAccountId, input.targetLinkId, ownedDestinations)
          : undefined,
      ]);
      const telemetryDestinations = ownedDestinations && destinationNames
        ? ownedDestinations.flatMap(destination => {
          const name = destinationNames.get(destination);
          return typeof name === 'string' ? [{ ...destination, name }] : [];
        })
        : undefined;
      return {
        v: 1,
        variables: projectDeploymentTargetVariablesV1([...observed.variables.values()], input.owned),
        ...(telemetryDestinations !== undefined ? { telemetryDestinations } : {}),
      };
    } };
}
export const variableActions = {
  'pages-variables-read': action('pages', 'read'), 'pages-variables-sync': action('pages', 'sync'),
  'workers-variables-read': action('workers', 'read'), 'workers-variables-sync': action('workers', 'sync'),
} as const;
