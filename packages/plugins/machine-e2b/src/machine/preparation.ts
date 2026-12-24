import { isMachineProvisionerCreateRefusal, readMachineProvisionerCredentialRefusal, buildMachineProvisionerPreparationInstallScript, projectMachineProvisionerActionFailure, quoteMachineProvisionerShellArgument as quote, type MachineProvisionerNativeCauseV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import { projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion, encodeBase64, type ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';
import { HOSTED_COMPUTE_SIZES, createManagedMachinePresetPreparationBuildInputV1Schema, defineMachineProvisionerPreparationSchemas } from '@happier-dev/plugin-sdk/machine-provisioners';
import { E2B_API_ORIGIN } from '../api.js';
import { E2bNativeError, projectE2bNativeFailure } from './nativeFailure.js';
import { E2B_BASE_TEMPLATE, E2bLaunchSchema, reference, sized, type E2bLaunch } from './schemas.js';
import { createE2bBuildContext } from './buildContext.js';

const closed = { policy: 'closed' } as const;
const open = { policy: 'additive-open/drop' } as const;
const text = defineProtocolString({ minLength: 1, pattern: '\\S' });
const boolean = defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]);
export const E2B_PREPARATION_HOME = '/opt/happier';
export const E2bPreparationInputSchema = createManagedMachinePresetPreparationBuildInputV1Schema(E2bLaunchSchema);
export const E2bPreparedArtifactSchema = defineProtocolObject({ name: text, templateId: text, buildId: text, launch: E2bLaunchSchema }, closed);
export const E2bPreparationOperationSchema = defineProtocolObject({ name: text, launch: E2bLaunchSchema, templateId: text.optional(), buildId: text.optional() }, closed);
export const PREPARATION_SCHEMAS = defineMachineProvisionerPreparationSchemas({
  input: E2bPreparationInputSchema, launch: E2bLaunchSchema, artifact: E2bPreparedArtifactSchema, nativeOperation: E2bPreparationOperationSchema,
});
type BuildInput = ProtocolSchemaOutput<typeof E2bPreparationInputSchema>;
type Operation = ProtocolSchemaOutput<typeof E2bPreparationOperationSchema>;
type Artifact = ProtocolSchemaOutput<typeof E2bPreparedArtifactSchema>;
type BuildResult = ReturnType<typeof PREPARATION_SCHEMAS.buildResult.parse>;
type InspectResult = ReturnType<typeof PREPARATION_SCHEMAS.inspectResult.parse>;
type DestroyResult = ReturnType<typeof PREPARATION_SCHEMAS.destroyResult.parse>;
const templateFields = { templateID: text, buildID: defineProtocolString(), names: defineProtocolArray(text), public: boolean };
const templateSchema = defineProtocolObject(templateFields, open);
const detailSchema = defineProtocolObject({ ...templateFields, builds: defineProtocolArray(defineProtocolObject({ buildID: text, status: text.optional() }, open)) }, open);
const reservationSchema = defineProtocolObject({ templateID: text, buildID: text, names: defineProtocolArray(text), public: boolean }, open);
const aliasSchema = defineProtocolObject({ templateID: text, public: boolean }, open);
const statusSchema = defineProtocolObject({ templateID: text, buildID: text, status: text }, open);
const buildFailureSchema = defineProtocolObject({
  reason: defineProtocolObject({ step: defineProtocolString({ pattern: '^\\d+$' }), message: defineProtocolString() }, open),
}, open);
const uploadSchema = defineProtocolObject({ present: boolean, url: text.optional(),
  headers: defineProtocolObject({}, { policy: 'additive-open/preserve', additionalProperties: defineProtocolString() }).optional() }, open);
const sizedTemplatesSchema = defineProtocolArray(defineProtocolObject({ templateID: text, names: defineProtocolArray(text).optional(),
  cpuCount: defineProtocolNumber({ integer: true, minimum: 1 }), memoryMB: defineProtocolNumber({ integer: true, minimum: 1 }) }, open));
const named = (names: readonly string[], name: string) => names.some(value => value === name || value.split('/').length === 2 && value.split('/')[1] === name);
class PreparationError extends E2bNativeError {
  constructor(code: string, readonly status?: number, readonly nativeCause?: MachineProvisionerNativeCauseV1) { super({ code }); }
}
const httpCause = (status: number): MachineProvisionerNativeCauseV1 => ({
  httpStatusClass: status >= 500 ? '5xx' : status >= 400 ? '4xx' : status >= 300 ? '3xx' : 'other' });

// E2B OpenAPI 0.1.0 + JS template SDK, retrieved 2026-11-16:
// https://github.com/e2b-dev/E2B/blob/main/packages/js-sdk/src/template/buildApi.ts
// Reserve once, upload COPY files, then start a clean fromTemplate build.
// No enrolled sandbox, vendor logs, or Account material enters the image.
export function createE2bPreparationClient(request: typeof fetch, storage: Pick<HttpService, 'request'>, signal?: AbortSignal) {
  async function http(path: string, method = 'GET', body?: unknown) {
    signal?.throwIfAborted();
    const response = await request(E2B_API_ORIGIN + path, { method, signal, redirect: 'error', headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.ok && response.status !== 404) {
      // A definitely refused reservation or build start is the cause; a later status read only says the build never started.
      throw new PreparationError('e2b_http_' + response.status, response.status,
        method === 'POST' && isMachineProvisionerCreateRefusal(response.status, [409]) ? httpCause(response.status) : undefined);
    }
    return response;
  }
  /** Vendor-issued signed storage URL: no API key goes there. The host transport sends the byte body's exact
   * Content-Length, as S3 requires, and lets a slow upload finish; Node's own fetch drops it after 300 s. */
  async function upload(url: string, headers: Readonly<Record<string, string>> | undefined, body: Uint8Array) {
    signal?.throwIfAborted();
    let status: number;
    try { ({ status } = await storage.request({ url, method: 'PUT', redirect: 'error', headers, body }, { signal })); }
    catch (error) {
      signal?.throwIfAborted();
      return projectMachineProvisionerActionFailure(error, (): never => {
        throw new PreparationError('e2b_template_upload_failed', undefined, { localCause: 'native_command_failed', command: 'create',
          exitCode: null, failureCause: projectActionFailureCauseV1(error, 'e2b.template_upload') });
      });
    }
    if (status < 200 || status >= 300) throw new PreparationError('e2b_template_upload_http_' + status, status, httpCause(status));
  }
  async function json(response: Response): Promise<unknown> {
    if (!response.ok) throw new PreparationError('e2b_http_' + response.status, response.status);
    try { return await response.json() as unknown; }
    catch { throw new PreparationError('e2b_template_invalid_response'); }
  }
  function owned(value: ProtocolSchemaOutput<typeof templateSchema>, operation: Operation) {
    if (value.public || !named(value.names, operation.name)
      || operation.templateId !== undefined && value.templateID !== operation.templateId) throw new PreparationError('e2b_template_identity_mismatch');
    return value;
  }
  async function resolve(operation: Operation): Promise<Operation | null> {
    if (operation.templateId) return operation;
    // This exact team-scoped alias lookup also works before the first ready
    // build. It avoids enumerating unrelated templates to recover one operation.
    const response = await http('/templates/aliases/' + encodeURIComponent(operation.name));
    if (response.status === 404) return null;
    const parsed = aliasSchema.safeParse(await json(response));
    if (!parsed.success) throw new PreparationError('e2b_template_invalid_response');
    if (parsed.data.public) throw new PreparationError('e2b_template_identity_mismatch');
    return { ...operation, templateId: parsed.data.templateID };
  }
  async function readTemplate(operation: Operation) {
    const resolved = await resolve(operation);
    if (!resolved) return null;
    const response = await http('/templates/' + encodeURIComponent(resolved.templateId!));
    if (response.status === 404) return null;
    const parsed = detailSchema.safeParse(await json(response));
    if (!parsed.success) throw new PreparationError('e2b_template_invalid_response');
    owned(parsed.data, resolved);
    return { template: parsed.data, resolved };
  }
  async function read(operation: Operation) {
    const found = await readTemplate(operation);
    if (!found) return null;
    const { template, resolved } = found;
    const buildId = resolved.buildId ?? (template.builds.length === 1 ? template.builds[0]!.buildID : undefined);
    if (!buildId || !template.builds.some(build => build.buildID === buildId)) throw new PreparationError('e2b_template_identity_mismatch');
    return { template, operation: { ...resolved, buildId } };
  }
  function failure(error: unknown, operation: Operation, fallback: string, mayOwn = true) {
    const cause = error instanceof PreparationError && error.nativeCause ? { nativeCause: error.nativeCause } : {};
    return projectE2bNativeFailure(error, (): { kind: 'refused'; code: string; nativeCause?: MachineProvisionerNativeCauseV1 }
      | { kind: 'unknown'; code: string; nativeCause?: MachineProvisionerNativeCauseV1; nativeOperationRef: ReturnType<typeof reference<Operation>> } => {
      const code = error instanceof E2bNativeError ? error.code
        : error instanceof Error && (error.message === 'credential_unavailable' || error.message === 'provider_unavailable') ? error.message : fallback;
      if (!mayOwn && code === 'credential_unavailable') return { kind: 'refused', code };
      if (error instanceof PreparationError && (error.code === 'e2b_template_identity_mismatch'
        || !mayOwn && isMachineProvisionerCreateRefusal(error.status, [409]))) return { kind: 'refused', code, ...cause };
      return { kind: 'unknown', code, ...cause, nativeOperationRef: reference(operation) };
    });
  }
  async function inspect(input: { nativeOperation: Operation } | { operationId: string; launch: E2bLaunch }): Promise<InspectResult> {
    let operation: Operation = 'nativeOperation' in input ? E2bPreparationOperationSchema.parse(input.nativeOperation)
      : { name: 'happier-prepared-' + text.parse(input.operationId), launch: sized(input.launch) };
    try {
      const native = await read(operation);
      if (!native) return { kind: 'absent' };
      operation = native.operation;
      const response = await http('/templates/' + encodeURIComponent(operation.templateId!) + '/builds/' + encodeURIComponent(operation.buildId!) + '/status?limit=0');
      // A missing build is not proof that its allocated template is gone.
      const body = await json(response);
      const parsed = statusSchema.safeParse(body);
      if (!parsed.success) throw new PreparationError('e2b_template_invalid_response');
      const status = parsed.data;
      if (status.templateID !== operation.templateId || status.buildID !== operation.buildId) throw new PreparationError('e2b_template_identity_mismatch');
      switch (status.status) {
        case 'ready':
          if (native.template.buildID !== operation.buildId) return { kind: 'unknown', code: 'e2b_template_launch_unconfirmed', nativeOperationRef: reference(operation) };
          return { kind: 'ready', artifact: reference({ name: operation.name, templateId: operation.templateId!, buildId: operation.buildId!,
            launch: { ...operation.launch, templateId: operation.templateId! } }) };
        case 'building': return { kind: 'pending', nativeOperationRef: reference(operation) };
        // infra template_build_status.go: waiting means reserved but not started.
        // No producer advances that state after an interrupted reservation.
        case 'waiting': return { kind: 'failed', code: 'e2b_template_build_not_started', nativeOperationRef: reference(operation) };
        case 'error': {
          const failure = buildFailureSchema.safeParse(body);
          const reason = failure.success ? failure.data.reason : undefined;
          const code = reason
            ? `e2b_template_build_step_${reason.step}_${/fork\/exec [^\r\n:]+: argument list too long/i.test(reason.message) ? 'argument_too_long' : 'failed'}`
            : 'e2b_template_build_failed';
          return { kind: 'failed', code, nativeOperationRef: reference(operation) };
        }
        default: return { kind: 'unknown', code: 'e2b_template_state_unsupported', nativeOperationRef: reference(operation) };
      }
    } catch (error) {
      const result = await failure(error, operation, 'e2b_template_read_unconfirmed');
      return result.kind === 'refused' ? { kind: 'unknown', code: result.code, nativeOperationRef: reference(operation) } : result;
    }
  }
  function reserve(name: string, launch: ReturnType<typeof sized>) {
    const { cpuCores, memoryGb } = HOSTED_COMPUTE_SIZES[launch.size];
    return http('/v3/templates', 'POST', { name, cpuCount: cpuCores, memoryMB: memoryGb * 1024 });
  }
  async function reserved(operation: Operation, response: Response): Promise<Operation> {
    const parsed = reservationSchema.safeParse(await json(response));
    if (!parsed.success) throw new PreparationError('e2b_template_invalid_response');
    owned(parsed.data, operation);
    return { ...operation, templateId: parsed.data.templateID, buildId: parsed.data.buildID };
  }
  async function start(operation: Operation, content: { steps?: readonly unknown[] }) {
    const started = await http('/v2/templates/' + encodeURIComponent(operation.templateId!) + '/builds/' + encodeURIComponent(operation.buildId!), 'POST',
      { fromTemplate: operation.launch.templateId, ...content });
    if (!started.ok) throw new PreparationError('e2b_http_' + started.status, started.status);
  }
  /**
   * The template a start uses. E2B gives a sandbox the size of its template, so its base is copied once per size,
   * unchanged and under a fixed name; every later start, on any device or Home, finds that copy. Nothing is
   * allocated for the computer yet, so every failure here is a definite refusal and the next start tries again.
   */
  async function resolveLaunchTemplate(input: E2bLaunch, wait: () => Promise<void>): Promise<
    { kind: 'ready'; templateId: string } | { kind: 'rejected'; code: string; nativeCause?: MachineProvisionerNativeCauseV1 }> {
    if (input.templateId !== E2B_BASE_TEMPLATE) return { kind: 'ready', templateId: input.templateId };
    const launch = sized(input);
    const { cpuCores, memoryGb } = HOSTED_COMPUTE_SIZES[launch.size];
    const copy: Operation = { name: `happier-base-${cpuCores}cpu-${memoryGb}gb`, launch };
    let own: Operation | undefined;
    try {
      for (;;) {
        const template = (await readTemplate(copy))?.template;
        if (template?.builds.some(build => build.status === 'ready')) return { kind: 'ready', templateId: template.templateID };
        // A build that another start began serves this one too.
        if (!template?.builds.some(build => build.status === 'building')) {
          if (own) {
            const ended = await inspect({ nativeOperation: own });
            if (ended.kind !== 'pending' && ended.kind !== 'ready') return { kind: 'rejected', code: ended.kind === 'absent' ? 'e2b_template_build_failed' : ended.code };
          } else {
            own = await reserved(copy, await reserve(copy.name, launch));
            await start(own, {});
          }
        }
        await wait();
      }
    } catch (error) {
      signal?.throwIfAborted();
      return projectE2bNativeFailure(error, () => ({ kind: 'rejected' as const,
        code: error instanceof PreparationError ? readMachineProvisionerCredentialRefusal(error.status ?? 0) ?? error.code
          : error instanceof Error && error.message === 'credential_unavailable' ? error.message : 'provider_unavailable',
        ...(error instanceof PreparationError && error.nativeCause ? { nativeCause: error.nativeCause } : {}) }));
    }
  }
  async function build(input: { operationId: string; input: BuildInput }): Promise<BuildResult> {
    const definition = E2bPreparationInputSchema.parse(input.input);
    const launch = sized(definition.launch.choices);
    let operation: Operation = { name: 'happier-prepared-' + text.parse(input.operationId), launch };
    let mayOwn = false;
    try {
      // Reservation itself can allocate even if its response is lost.
      const response = await reserve(operation.name, launch);
      mayOwn = true;
      operation = await reserved(operation, response);
      const directory = '/tmp/happier-preparation-' + encodeURIComponent(input.operationId);
      const stageDirectory = directory + '/payload';
      const runScript = (name: string) => 'exec sh -e ' + quote(directory + '/' + name);
      const setupScript = definition.setupScript;
      const prepareScript = 'set -eu\ntrap ' + quote('rm -rf -- ' + quote(directory)) + ' EXIT\nmkdir -p ' + quote(stageDirectory) + '\n'
        + buildMachineProvisionerPreparationInstallScript({
          cli: { binaryPath: definition.cli.binaryPath, installScript: runScript('install.sh') },
          stageDirectory,
          setupScript: setupScript === undefined ? undefined : runScript('setup.sh'),
        });
      const encoder = new TextEncoder();
      const scriptFile = (path: string, script: string) => ({ path, contentsBase64: encodeBase64(encoder.encode(script)) });
      // Keep every script out of argv, including the install and setup shells.
      const scripts = [scriptFile('prepare.sh', prepareScript), scriptFile('install.sh', definition.cli.installScript)];
      if (setupScript !== undefined) scripts.push(scriptFile('setup.sh', setupScript));
      const context = await createE2bBuildContext([...scripts, ...definition.cli.files.map(file => ({ ...file, path: 'payload/' + file.path }))]);
      const target = uploadSchema.safeParse(await json(await http('/templates/' + encodeURIComponent(operation.templateId!) + '/files/' + context.hash)));
      if (!target.success) throw new PreparationError('e2b_template_invalid_response');
      if (!target.data.present) {
        if (!target.data.url || URL.parse(target.data.url)?.protocol !== 'https:') throw new PreparationError('e2b_template_invalid_response');
        await upload(target.data.url, target.data.headers, context.bytes);
      }
      await start(operation, { steps: [
        { type: 'COPY', args: ['.', directory + '/', 'root', ''], filesHash: context.hash },
        { type: 'RUN', args: ['sh -e ' + quote(directory + '/prepare.sh'), 'root'] },
      ] });
      return { kind: 'pending', nativeOperationRef: reference(operation) };
    } catch (error) {
      // A lost reservation is recoverable by name even before IDs were received.
      // Refuse only a definite rejection before allocation; retain every other outcome.
      if (mayOwn && error instanceof PreparationError && error.code === 'e2b_template_identity_mismatch') {
        return { kind: 'unknown', code: error.code, nativeOperationRef: reference(operation) };
      }
      return failure(error, operation, 'e2b_template_build_unconfirmed', mayOwn);
    }
  }
  async function destroy(input: { artifact?: Artifact; nativeOperation?: Operation }): Promise<DestroyResult> {
    const artifact = input.artifact && E2bPreparedArtifactSchema.parse(input.artifact);
    let operation: Operation = artifact ? { name: artifact.name, templateId: artifact.templateId, buildId: artifact.buildId, launch: artifact.launch }
      : E2bPreparationOperationSchema.parse(input.nativeOperation);
    try {
      const before = await read(operation);
      if (!before) return { kind: 'confirmed' };
      operation = before.operation;
      await http('/templates/' + encodeURIComponent(operation.templateId!), 'DELETE');
      return await read(operation) === null ? { kind: 'confirmed' } : { kind: 'pending', nativeOperationRef: reference(operation) };
    } catch (error) { return failure(error, operation, 'e2b_template_delete_unconfirmed'); }
  }
  return { build, inspect, destroy, resolveLaunchTemplate };
}

/** The team template's built size, read with the pool key; a sandbox inherits its template's size. */
export async function readE2bTemplateSize(input: Readonly<{ token: string; templateId: string; fetch: typeof fetch; signal?: AbortSignal }>) {
  const response = await input.fetch(E2B_API_ORIGIN + '/templates', { method: 'GET', redirect: 'error', signal: input.signal,
    headers: { 'x-api-key': input.token } });
  if (!response.ok) throw new PreparationError('e2b_http_' + response.status, response.status);
  const listed = sizedTemplatesSchema.safeParse(await response.json() as unknown);
  if (!listed.success) throw new PreparationError('e2b_template_invalid_response');
  const template = listed.data.find(value => value.templateID === input.templateId || named(value.names ?? [], input.templateId));
  return template ? { cpuCount: template.cpuCount, memoryMB: template.memoryMB } : null;
}
