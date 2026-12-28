import { createHash } from 'node:crypto';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import type { PluginWebSocketConnection } from '@happier-dev/plugin-sdk/http';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { isMachineProvisionerCreateRefusal, projectMachineProvisionerActionFailure as projectExternalActionFailure, type MachineProvisionerObservationV1, type MachineProvisionerPowerResultV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import { coderCredentialUnavailable } from './connection.js';
import { BILLING, CoderAgentNameSchema, CoderOperationSchema, CoderResourceSchema, reference, RECONCILIATION, type CoderAcquireOperation, type CoderDeleteOperation, type CoderLaunch, type CoderResource } from './schemas.js';

// Coder v2.39.0 codersdk/{workspaces,workspacebuilds,workspaceagents}.go. Decode consumed
// fields at the HTTP boundary; native response additions remain compatible.
const open = { policy: 'additive-open/drop' } as const;
const text = defineProtocolString({ minLength: 1 });
const nullableText = defineProtocolUnion([defineProtocolString(), defineProtocolLiteral(null)]);
const userSchema = defineProtocolObject({ id: text, username: text }, open);
const templateVersionSchema = defineProtocolObject({ id: text, template_id: text, organization_id: text }, open);
const agentSchema = defineProtocolObject({ id: text, name: text, status: text, parent_id: nullableText.optional() }, open);
const resourcesSchema = defineProtocolArray(defineProtocolObject({ agents: defineProtocolArray(agentSchema).nullable().optional() }, open));
const buildSchema = defineProtocolObject({ id: text, workspace_id: text, template_version_id: text, transition: text, status: text,
  job: defineProtocolObject({ status: text }, open),
  resources: resourcesSchema.nullable().optional(),
}, open);
const workspaceSchema = defineProtocolObject({ id: text, owner_id: text, owner_name: text, organization_id: text, template_id: text, name: text,
  template_name: defineProtocolString().optional(), template_display_name: defineProtocolString().optional(),
  latest_build: buildSchema, dormant_at: nullableText.optional(),
}, open);
const workspaceListingSchema = defineProtocolObject({ workspaces: defineProtocolArray(workspaceSchema) }, open);
const buildFailed = (build: ReturnType<typeof buildSchema.parse>) => build.job.status === 'failed' || build.job.status === 'canceled' || build.status === 'failed' || build.status === 'canceled';
type Workspace = ReturnType<typeof workspaceSchema.parse>;
type Acquisition = ReturnType<typeof RECONCILIATION.result.parse>;
type Destruction = ReturnType<typeof RECONCILIATION.destroyResult.parse>;
class CoderNativeError extends PluginError {
  constructor(code: string, message?: string, readonly status?: number) { super({ code, ...(message ? { message } : {}) }); }
}
const fail = (code: string, message?: string): never => { throw new CoderNativeError(code, message); };
export const coderFailureCode = (error: unknown) => error instanceof CoderNativeError ? error.code : 'provider_unavailable';
// Native failures retain operation-specific recovery after an effect. If one
// escapes before admission, the host still receives the canonical PluginError.
function projectCoderFailure<T>(error: unknown, fallback: () => T | PromiseLike<T>): T | PromiseLike<T> {
  return error instanceof CoderNativeError ? fallback() : projectExternalActionFailure(error, fallback);
}
// Coder's workspace-name boundary is 32 characters. A stable managed row name
// allows owner-qualified recovery even when the create response was lost.
export const coderWorkspaceName = (managedId: string) => 'hm-' + createHash('sha256').update(managedId).digest('hex').slice(0, 29);
const pending = (operation: CoderAcquireOperation): Acquisition => ({ kind: 'pending', nativeOperationRef: reference(operation) });
const unknown = (operation: CoderAcquireOperation, reason: string): Acquisition => ({ kind: 'unknown', recovery: { reference: operation.workspaceId ?? `${operation.ownerId}/${operation.workspaceName}`, reason } });
const resourceFor = (native: Workspace, managedId: string, agentName: string): CoderResource => ({ workspaceId: native.id, ownerId: native.owner_id, ownerName: native.owner_name,
  workspaceName: native.name, organizationId: native.organization_id, templateId: native.template_id, agentName, managedId });
export function coderWorkspaceStatus(native: Workspace): 'running' | 'stopped' | 'starting' | 'unknown' {
  const status = native.latest_build.status;
  return status === 'running' || status === 'stopped' || status === 'starting' ? status : 'unknown';
}
export function routableCoderAgents(resources: Workspace['latest_build']['resources']) {
  const agents = new Map<string, ReturnType<typeof agentSchema.parse> | null>();
  for (const resource of resources ?? []) {
    for (const agent of resource.agents ?? []) agents.set(agent.name, agents.has(agent.name) ? null : agent);
  }
  return [...agents.values()].flatMap(agent => agent && CoderAgentNameSchema.safeParse(agent.name).success ? [agent] : []);
}
function powerOf(native: Workspace) {
  const status = coderWorkspaceStatus(native);
  return status === 'starting' ? 'unknown' : status;
}
const inProgress = (status: string) => status === 'pending' || status === 'starting' || status === 'stopping' || status === 'deleting' || status === 'canceling';
const pendingStop = (build: Workspace['latest_build']) => build.transition === 'stop' && inProgress(build.status);

export function createCoderClient(input: { endpoint?: string; request: (path: string, init?: RequestInit) => Promise<Response>; signal: AbortSignal; observedAt: number; waitForObservation: () => Promise<void> }) {
  let userPromise: Promise<ReturnType<typeof userSchema.parse>> | undefined;
  const server = input.endpoint ? `The Coder server at ${input.endpoint}` : 'The Coder server';
  async function request(path: string, method = 'GET', body?: unknown, acceptMissing = false) {
    input.signal.throwIfAborted();
    const response = await input.request('/api/v2' + path, { method, redirect: 'error', signal: input.signal,
      headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).catch((error: unknown) => {
      input.signal.throwIfAborted();
      if (isPluginError(error)) throw error;
      return fail('provider_unavailable', `${server} can’t be reached.`);
    });
    if (response.status === 401) throw coderCredentialUnavailable();
    if (response.status === 403) throw new PluginError({ code: 'permission_denied' });
    if (response.status === 404 && acceptMissing) return null;
    if (response.status >= 400 && response.status < 500) throw new CoderNativeError('invalid_request', undefined, response.status);
    if (!response.ok) fail('provider_unavailable', `${server} answered with an error (${response.status}).`);
    try { return await response.json() as unknown; } catch { return fail('coder_invalid_response'); }
  }
  async function qualifyTemplateVersion(selection: Pick<CoderLaunch, 'templateVersionId' | 'templateId' | 'organizationId'>) {
    const version = templateVersionSchema.parse(await request('/templateversions/' + encodeURIComponent(selection.templateVersionId)));
    if (version.id !== selection.templateVersionId || version.template_id !== selection.templateId || version.organization_id !== selection.organizationId) throw new PluginError({ code: 'resource_mismatch' });
    return version;
  }
  function user() {
    return userPromise ??= request('/users/me').then(value => {
      const parsed = userSchema.safeParse(value);
      return parsed.success ? parsed.data : fail('coder_invalid_response');
    });
  }
  async function principal(ownerId: string) {
    if ((await user()).id !== ownerId) throw new PluginError({ code: 'permission_denied' });
  }
  function parseWorkspace(value: unknown) {
    const parsed = workspaceSchema.safeParse(value);
    return parsed.success ? parsed.data : fail('coder_invalid_response');
  }
  function matches(native: Workspace, expected: Pick<CoderResource, 'ownerId' | 'organizationId' | 'templateId'>) {
    return native.owner_id === expected.ownerId && native.organization_id === expected.organizationId && native.template_id === expected.templateId;
  }
  function qualifyWorkspace(value: unknown, resource: Pick<CoderResource, 'workspaceId' | 'ownerId' | 'organizationId' | 'templateId'>) {
    const native = parseWorkspace(value);
    if (native.id !== resource.workspaceId || !matches(native, resource)) fail('coder_resource_mismatch');
    return native;
  }
  async function read(resource: Pick<CoderResource, 'workspaceId' | 'ownerId' | 'organizationId' | 'templateId'>) {
    const [principalOutcome, workspaceOutcome] = await Promise.allSettled([
      principal(resource.ownerId),
      request('/workspaces/' + encodeURIComponent(resource.workspaceId) + '?include_deleted=true', 'GET', undefined, true),
    ]);
    if (principalOutcome.status === 'rejected') throw principalOutcome.reason;
    if (workspaceOutcome.status === 'rejected') throw workspaceOutcome.reason;
    const value = workspaceOutcome.value;
    if (value === null) return null;
    const native = qualifyWorkspace(value, resource);
    return native.latest_build.status === 'deleted' ? null : native;
  }
  async function observePendingStop(resource: CoderResource, openWatch: (path: string) => Promise<PluginWebSocketConnection>) {
    // Coder v2.39 sends the current workspace after subscribing, then pushes workspace updates.
    const watch = await openWatch('/api/v2/workspaces/' + encodeURIComponent(resource.workspaceId) + '/watch-ws');
    try {
      for (;;) {
        const frame = await watch.receive({ signal: input.signal });
        if (frame.kind === 'closed') return fail('provider_unavailable');
        if (frame.kind !== 'text') return fail('coder_invalid_response');
        let event: unknown;
        try { event = JSON.parse(frame.text); } catch { return fail('coder_invalid_response'); }
        if (!event || typeof event !== 'object' || !('type' in event) || typeof event.type !== 'string') return fail('coder_invalid_response');
        if (event.type === 'error') return fail('provider_unavailable');
        if (event.type !== 'data') continue;
        const native = qualifyWorkspace('data' in event ? event.data : undefined, resource);
        if (native.dormant_at || !pendingStop(native.latest_build)) return native;
      }
    } finally {
      await watch.dispose();
    }
  }
  async function bindExistingWorkspace(launch: CoderLaunch, workspaceId: string, managedId: string): Promise<Acquisition> {
    const owner = await user();
    const native = await read({ ...launch, workspaceId, ownerId: owner.id });
    return native
      ? { kind: 'bound', resource: reference(resourceFor(native, managedId, launch.agentName)) }
      : { kind: 'rejected', code: 'managed_not_found' };
  }
  async function operationFor(launch: CoderLaunch, managedId: string): Promise<CoderAcquireOperation> {
    const owner = await user();
    return { kind: 'acquire', launch, managedId, ownerId: owner.id, ownerName: owner.username, workspaceName: coderWorkspaceName(managedId) };
  }
  async function observeAcquisition(operation: CoderAcquireOperation, native: Workspace): Promise<Acquisition> {
    if (!matches(native, { ownerId: operation.ownerId, organizationId: operation.launch.organizationId, templateId: operation.launch.templateId })
      || native.name !== operation.workspaceName || native.latest_build.template_version_id !== operation.launch.templateVersionId
      || operation.workspaceId !== undefined && native.id !== operation.workspaceId) {
      if (operation.workspaceId) return fail('coder_resource_mismatch');
      return unknown(operation, 'coder_resource_mismatch');
    }
    const retained = { ...operation, workspaceId: native.id, buildId: operation.buildId ?? native.latest_build.id };
    // Allocation is real even when an agent is disconnected or Start failed.
    // Bind only after native creation settles; the shared bootstrap owns guest IO.
    if (!inProgress(native.latest_build.status)) return { kind: 'bound', resource: { ...reference(resourceFor(native, retained.managedId, retained.launch.agentName)), origin: 'created' as const } };
    return pending(retained);
  }
  async function observeRetainedAcquisitionWithWorkspace(operation: CoderAcquireOperation): Promise<{ result: Acquisition; native?: Workspace }> {
    const path = operation.workspaceId ? '/workspaces/' + encodeURIComponent(operation.workspaceId)
      : '/users/' + encodeURIComponent(operation.ownerId) + '/workspace/' + encodeURIComponent(operation.workspaceName);
    const [principalOutcome, workspaceOutcome] = await Promise.allSettled([
      principal(operation.ownerId),
      request(path + '?include_deleted=true', 'GET', undefined, true),
    ]);
    if (principalOutcome.status === 'rejected') throw principalOutcome.reason;
    if (workspaceOutcome.status === 'rejected') throw workspaceOutcome.reason;
    const value = workspaceOutcome.value;
    // A missing name after uncertain create does not prove the POST never
    // arrived; no second allocation or absence declaration is authorized.
    if (value === null) {
      if (operation.workspaceId) return fail('coder_acquisition_unconfirmed');
      return { result: unknown(operation, 'coder_acquisition_unconfirmed') };
    }
    const native = parseWorkspace(value);
    return { result: await observeAcquisition(operation, native), native };
  }
  async function observeRetainedAcquisition(operation: CoderAcquireOperation): Promise<Acquisition> {
    return (await observeRetainedAcquisitionWithWorkspace(operation)).result;
  }
  async function recoverWithWorkspace(raw: unknown): Promise<{ result: Acquisition; native?: Workspace }> {
    const operation = CoderOperationSchema.parse(raw);
    if (operation.kind === 'delete') return { result: { kind: 'bound', resource: reference(operation.resource) } };
    try {
      const workspaceId = operation.launch.existingWorkspaceId;
      if (workspaceId) {
        const owner = await user();
        const native = await read({ ...operation.launch, workspaceId, ownerId: owner.id });
        return {
          result: native
            ? { kind: 'bound', resource: reference(resourceFor(native, operation.managedId, operation.launch.agentName)) }
            : { kind: 'rejected', code: 'managed_not_found' },
          ...(native ? { native } : {}),
        };
      }
      return await observeRetainedAcquisitionWithWorkspace(operation);
    }
    catch (error) {
      if (operation.workspaceId && !operation.launch.existingWorkspaceId) return { result: pending(operation) };
      return { result: await projectCoderFailure(error, () => unknown(operation, coderFailureCode(error))) };
    }
  }
  async function recover(raw: unknown): Promise<Acquisition> {
    return (await recoverWithWorkspace(raw)).result;
  }
  async function buildObservation(resource: CoderResource, buildId: string) {
    const value = await request('/workspacebuilds/' + encodeURIComponent(buildId));
    const parsed = buildSchema.safeParse(value);
    if (!parsed.success || parsed.data.id !== buildId || parsed.data.workspace_id !== resource.workspaceId) return fail('coder_resource_mismatch');
    return parsed.data;
  }
  async function submitBuild(resource: CoderResource, transition: 'start' | 'stop' | 'delete') {
    const value = await request('/workspaces/' + encodeURIComponent(resource.workspaceId) + '/builds', 'POST', { transition });
    const parsed = buildSchema.safeParse(value);
    if (!parsed.success || parsed.data.workspace_id !== resource.workspaceId || parsed.data.transition !== transition) return fail('coder_invalid_response');
    return parsed.data;
  }
  async function inspect(resource: CoderResource): Promise<MachineProvisionerObservationV1> {
    try {
      const native = await read(resource);
      return native ? { observedAt: input.observedAt, availability: 'present', power: powerOf(native), storage: 'unknown', billing: BILLING,
        ...(native.dormant_at ? { reason: 'coder_dormant' } : {}) }
        : { observedAt: input.observedAt, availability: 'absent', storage: 'lost', billing: BILLING };
    } catch (error) { return projectCoderFailure(error, () => ({ observedAt: input.observedAt, availability: 'unavailable', power: 'unknown', reason: coderFailureCode(error) })); }
  }
  async function cleanup(raw: unknown): Promise<ReturnType<typeof RECONCILIATION.cleanupResult.parse>> {
    const operation = CoderOperationSchema.parse(raw);
    if (operation.kind !== 'delete') return { kind: 'unknown', code: 'coder_acquisition_unconfirmed' };
    try {
      const native = await read(operation.resource);
      if (!native) return { kind: 'confirmed' };
      const observed = operation.buildId && operation.buildId !== native.latest_build.id
        ? await buildObservation(operation.resource, operation.buildId)
        : native.latest_build;
      if (observed.transition === 'delete' && buildFailed(observed)) return { kind: 'unknown', code: 'coder_build_failed' };
      return { kind: 'unknown', code: 'coder_delete_pending' };
    } catch (error) { return projectCoderFailure(error, () => ({ kind: 'unknown', code: coderFailureCode(error) })); }
  }
  async function destroy(value: ReturnType<typeof RECONCILIATION.destroyInput.parse>): Promise<Destruction> {
    let resource: CoderResource;
    let knownNative: Workspace | undefined;
    if ('nativeOperation' in value) {
      if (value.nativeOperation.kind === 'delete') {
        const observed = await cleanup(value.nativeOperation);
        if (observed.kind === 'confirmed') return { kind: 'confirmed' };
        if (observed.kind === 'unknown' && observed.code !== 'coder_delete_pending') return observed;
        return { kind: 'accepted', nativeOperationRef: reference(value.nativeOperation) };
      }
      const { result: recovered, native: recoveredWorkspace } = await recoverWithWorkspace(value.nativeOperation);
      if (recovered.kind === 'rejected' && recovered.code === 'managed_not_found') return { kind: 'confirmed' };
      if (recovered.kind === 'pending') {
        const operation = CoderOperationSchema.parse(recovered.nativeOperationRef.value);
        // A known allocated workspace may be deleted even while its create
        // build runs. Coder itself owns whether it can admit that transition.
        if (operation.kind !== 'acquire' || !operation.workspaceId || !recoveredWorkspace) return { kind: 'unknown', code: 'coder_acquisition_unconfirmed' };
        resource = { workspaceId: operation.workspaceId, ownerId: operation.ownerId, ownerName: operation.ownerName, workspaceName: operation.workspaceName,
          organizationId: operation.launch.organizationId, templateId: operation.launch.templateId, agentName: operation.launch.agentName, managedId: operation.managedId };
        knownNative = recoveredWorkspace;
      } else if (recovered.kind === 'bound') {
        resource = CoderResourceSchema.parse(recovered.resource.value);
        knownNative = recoveredWorkspace;
      } else return { kind: 'unknown', code: 'coder_acquisition_unconfirmed' };
    } else resource = value.resource;
    let operation: CoderDeleteOperation = { kind: 'delete', resource };
    let issued = false;
    try {
      const native = knownNative ?? await read(resource);
      if (!native || native.latest_build.status === 'deleted') return { kind: 'confirmed' };
      if (native.latest_build.transition === 'delete') {
        operation = { ...operation, buildId: native.latest_build.id };
        return { kind: 'accepted', nativeOperationRef: reference(operation) };
      }
      issued = true;
      const build = await submitBuild(resource, 'delete');
      operation = { ...operation, buildId: build.id };
      return { kind: 'accepted', nativeOperationRef: reference(operation) };
    } catch (error) { return projectCoderFailure(error, () => issued && coderFailureCode(error) !== 'invalid_request'
      ? { kind: 'accepted', nativeOperationRef: reference(operation) } : { kind: issued ? 'refused' : 'unknown', code: coderFailureCode(error) }); }
  }
  return {
    request, read, operationFor, recover, inspect, destroy, cleanup, qualifyTemplateVersion,
    async check() { await user(); return { available: true }; },
    async listOwnWorkspaces(): Promise<readonly Workspace[]> {
      const listing = workspaceListingSchema.safeParse(await request('/workspaces?q=owner:me'));
      return listing.success ? listing.data.workspaces : fail('coder_invalid_response');
    },
    /** A stop build carries no agents; the template version still names those its next start brings. */
    async templateVersionResources(templateVersionId: string) {
      const parsed = resourcesSchema.safeParse(await request('/templateversions/' + encodeURIComponent(templateVersionId) + '/resources'));
      return parsed.success ? parsed.data : fail('coder_invalid_response');
    },
    async acquire(launch: CoderLaunch, managedId: string): Promise<Acquisition> {
      if (launch.existingWorkspaceId) return bindExistingWorkspace(launch, launch.existingWorkspaceId, managedId);
      const [, operation] = await Promise.all([
        qualifyTemplateVersion(launch),
        operationFor(launch, managedId),
      ]);
      let native: Workspace;
      try {
        const value = await request('/users/' + encodeURIComponent(operation.ownerId) + '/workspaces', 'POST', {
          name: operation.workspaceName, template_version_id: launch.templateVersionId,
          rich_parameter_values: launch.parameterValues, ...(launch.presetId ? { template_version_preset_id: launch.presetId } : {}),
        });
        native = parseWorkspace(value);
      } catch (error) {
        return projectCoderFailure(error, () => error instanceof CoderNativeError && isMachineProvisionerCreateRefusal(error.status, [409, 429])
          ? { kind: 'rejected', code: 'invalid_request' } : pending(operation));
      }
      const retained = { ...operation, workspaceId: native.id, buildId: native.latest_build.id };
      try {
        let result = await observeAcquisition(operation, native);
        while (result.kind === 'pending') {
          await input.waitForObservation(); input.signal.throwIfAborted();
          result = await observeRetainedAcquisition(retained);
        }
        return result;
      } catch { return pending(retained); }
    },
    async power(resource: CoderResource, intent: string): Promise<MachineProvisionerPowerResultV1> {
      input.signal.throwIfAborted();
      if (intent !== 'start' && intent !== 'stop') return { kind: 'refused', code: 'invalid_request' };
      let issued = false;
      try {
        let native = await read(resource);
        if (!native) return { kind: 'refused', code: 'managed_not_found' };
        if (intent === 'start' && native.dormant_at) return { kind: 'refused', code: 'coder_dormant' };
        if (powerOf(native) === (intent === 'start' ? 'running' : 'stopped')) return { kind: 'confirmed' };
        issued = true;
        // Retry observes an already admitted matching build; it never starts
        // another build merely because the earlier reply was uncertain.
        const build = native.latest_build.transition === intent && inProgress(native.latest_build.status)
          ? native.latest_build : await submitBuild(resource, intent);
        let observed = build;
        let polled = false;
        while (true) {
          if (observed.transition !== intent) fail('coder_resource_mismatch');
          if (buildFailed(observed)) return { kind: 'unknown', code: 'coder_build_failed' };
          if (observed.job.status === 'succeeded' && (polled || !inProgress(observed.status))) {
            native = await read(resource);
            if (!native) return { kind: 'unknown', code: 'managed_not_found' };
            if (powerOf(native) === (intent === 'start' ? 'running' : 'stopped')) return { kind: 'confirmed' };
          }
          await input.waitForObservation(); input.signal.throwIfAborted();
          observed = await buildObservation(resource, build.id);
          polled = true;
        }
      } catch (error) { input.signal.throwIfAborted(); return projectCoderFailure(error, () => ({ kind: issued ? 'unknown' : 'refused', code: coderFailureCode(error) })); }
    },
    async guest(resource: CoderResource, openWatch?: (path: string) => Promise<PluginWebSocketConnection>) {
      let native = await read(resource);
      if (!native) throw new PluginError({ code: 'managed_not_found' });
      if (openWatch && !native.dormant_at && pendingStop(native.latest_build)) native = await observePendingStop(resource, openWatch);
      if (native.latest_build.status === 'deleted') throw new PluginError({ code: 'managed_not_found' });
      if (native.dormant_at) throw new PluginError({ code: 'coder_dormant' });
      const power = powerOf(native);
      if (power === 'stopped') {
        const path = `/@${encodeURIComponent(native.owner_name)}/${encodeURIComponent(native.name)}`;
        throw new PluginError({ code: 'managed_power_required',
          message: 'This Coder workspace is stopped. Open in Coder to start it.',
          ...(input.endpoint ? { remediation: { kind: 'openUrl', url: new URL(path, input.endpoint).href } } : {}),
        });
      }
      if (power !== 'running' || !routableCoderAgents(native.latest_build.resources).some(agent => agent.name === resource.agentName)) {
        throw new PluginError({ code: 'coder_agent_unavailable' });
      }
      return { ...resource, ownerName: native.owner_name, workspaceName: native.name };
    },
  };
}
export type CoderClient = ReturnType<typeof createCoderClient>;
