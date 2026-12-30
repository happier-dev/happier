import { Buffer } from 'node:buffer';
import type { ActionExecuteResult, ActionId } from '@happier-dev/protocol';
import { SUPPORTER_CODE_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readMissingActionSecretInputPaths } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { writeInputPath } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { promptInput, promptSecretInput, isInteractiveTerminal } from '@/terminal/prompts/promptInput';
import { isApprovalRequestCreatedResult, type ApprovalRequestCreatedResult } from '@/cli/commands/session/shared/tryHandleApprovalRequestCreated';
import type { ActionCliFailure } from '../commandPresentation';
import { readObjectShape, type ActionCliParseSuccess } from '../parseCommandInput';
import type { z } from 'zod/mini';

type Input = Readonly<Record<string, unknown>>;
type ReadAction = (actionId: ActionId, input: Input) => Promise<ActionExecuteResult>;
type SecretInputDeclaration = Parameters<typeof readMissingActionSecretInputPaths>[0];

/** The Action failed before a mutation; retain its typed outcome at the CLI boundary. */
export class SavedSecretsInputFailure extends Error {
  constructor(readonly failure: ActionCliFailure) {
    super(failure.errorMessage ?? failure.errorCode);
  }
}

export class SavedSecretsInputReadApproval extends Error {
  constructor(readonly result: ApprovalRequestCreatedResult) {
    super('Metadata read requires approval.');
  }
}

function invalid(message: string): never {
  throw new SavedSecretsInputFailure({ errorCode: 'invalid_arguments', errorMessage: message });
}

export function needsSavedSecretsInputPreparation(actionId: string): boolean {
  return actionId === 'secrets.create' || actionId === 'secrets.update' || actionId === 'secrets.delete'
    || actionId === 'secrets.shared.grants.set' || actionId === 'registries.sources.create' || actionId === 'registries.sources.token.set' || actionId === SUPPORTER_CODE_APPLY_ACTION_ID_V1;
}

/**
 * The schema that admits what was typed while a flag only this preparation understands is still in it
 * (`--token-secret`, `--rename`): such a flag may stand beside `--input-json` as well as alone.
 */
export function selectSavedSecretsTypedSchema(params: Readonly<{
  actionId: string;
  parsed: Pick<ActionCliParseSuccess, 'canonicalBase' | 'callerOverlay'>;
  inputSchema: z.ZodMiniType;
  callerSchema: z.ZodMiniType;
}>): z.ZodMiniType | null {
  if (!needsSavedSecretsInputPreparation(params.actionId)) return null;
  if (params.parsed.canonicalBase === null) return params.callerSchema;
  const canonicalFields = readObjectShape(params.inputSchema);
  return canonicalFields && Object.keys(params.parsed.callerOverlay).some(field => !Object.hasOwn(canonicalFields, field))
    ? params.callerSchema : null;
}

async function readMetadata(execute: ReadAction, actionId: ActionId, input: Input = {}): Promise<unknown> {
  const { normalizeActionExecuteResult, unwrapCliActionSuccessPayload } = await import('@/cli/commands/session/shared/normalizeActionExecuteResult');
  const result = normalizeActionExecuteResult(await execute(actionId, input));
  if (!result.ok) throw new SavedSecretsInputFailure(result);
  const payload = unwrapCliActionSuccessPayload(result.data);
  if (isApprovalRequestCreatedResult(payload)) throw new SavedSecretsInputReadApproval(payload);
  return payload;
}

function selectUnique<T>(matches: readonly T[], label: string): T {
  if (matches.length === 0) invalid(`${label} was not found in this Home.`);
  if (matches.length > 1) invalid(`${label} is ambiguous. Use its id.`);
  return matches[0]!;
}

/** An exact private-resource identity always wins over a display-name match. */
export function matchPersonalSavedSecretMetadata<T extends Readonly<{ secretId: string; name: string }>>(
  entries: readonly T[], identifier: unknown,
): readonly T[] {
  const ids = entries.filter(secret => secret.secretId === identifier);
  return ids.length ? ids : entries.filter(secret => secret.name === identifier);
}

/** Read bytes once, keep whitespace, and remove only the shell's final line ending. */
async function readSecretValue(signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw new SavedSecretsInputFailure({ errorCode: 'cancelled' });
  let value: string;
  if (process.stdin.isTTY) {
    if (!isInteractiveTerminal()) invalid('Provide the secret value through stdin.');
    try { value = await promptInput('Secret value: ', { secret: true, ...(signal ? { signal } : {}) }); }
    catch (error) {
      if (signal?.aborted) throw new SavedSecretsInputFailure({ errorCode: 'cancelled' });
      throw error;
    }
  } else {
    const input = process.stdin;
    const chunks: Buffer[] = [];
    value = await new Promise<string>((resolve, reject) => {
      const cleanup = () => {
        input.removeListener('data', onData);
        input.removeListener('end', onEnd);
        input.removeListener('error', onError);
        signal?.removeEventListener('abort', onAbort);
      };
      const onData = (chunk: string | Uint8Array) => chunks.push(Buffer.from(chunk));
      const onEnd = () => { cleanup(); resolve(Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/u, '')); };
      const onError = () => { cleanup(); reject(new SavedSecretsInputFailure({ errorCode: 'invalid_arguments', errorMessage: 'Could not read the secret value from stdin.' })); };
      const onAbort = () => { cleanup(); input.pause(); reject(new SavedSecretsInputFailure({ errorCode: 'cancelled' })); };
      input.on('data', onData);
      input.once('end', onEnd);
      input.once('error', onError);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
      else if (input.readableEnded) onEnd();
    });
  }
  if (value.length === 0) invalid('The secret value must not be empty.');
  return value;
}

async function resolveSavedSecretEntry(execute: ReadAction, identifier: unknown) {
  const [{ SharedSavedSecretListOutputV1Schema }, { parseSavedSecretRefV1 }] = await Promise.all([
    import('@happier-dev/protocol/account/settings/savedSecretResourceActionsV1'),
    import('@happier-dev/protocol/account/settings/savedSecretReferenceV1'),
  ]);
  const entries: import('@happier-dev/protocol/account/settings/savedSecretCatalogV1').SavedSecretCatalogEntryV1[] = [];
  let cursor: string | null | undefined;
  do {
    const parsed = SharedSavedSecretListOutputV1Schema.safeParse(await readMetadata(execute,
      'secrets.shared.list', cursor ? { cursor } : {}));
    if (!parsed.success) invalid('Saved Secret metadata is unavailable.');
    entries.push(...parsed.data.resources.filter(entry => 'ref' in entry));
    cursor = parsed.data.nextCursor;
  } while (cursor);
  const identities = entries.filter(entry => {
    if (entry.ref === identifier) return true;
    try {
      const ref = parseSavedSecretRefV1(entry.ref);
      return (ref.kind === 'shared_resource' ? ref.resourceId : ref.personalId) === identifier;
    } catch { return false; }
  });
  return selectUnique(identities.length ? identities : entries.filter(entry => entry.name === identifier), 'Saved Secret');
}

async function resolveSecretRef(execute: ReadAction, identifier: string): Promise<string> {
  const { parseSavedSecretRefV1 } = await import('@happier-dev/protocol/account/settings/savedSecretReferenceV1');
  const entry = await resolveSavedSecretEntry(execute, identifier);
  if (!entry.capabilities.use) invalid('This Saved Secret cannot be used.');
  if(parseSavedSecretRefV1(entry.ref).kind!=='shared_resource')invalid('Import this Saved Secret into the current private resource catalog before binding it.');
  return entry.ref;
}

/** Prepare through the authenticated executor; no Settings writer or secret materializer belongs here. */
export async function prepareSavedSecretsCliInput(params: Readonly<{
  actionId: string; input: Input; execute: ReadAction; signal?: AbortSignal; secretInput?: SecretInputDeclaration;
  sessionContext?: boolean; optionalSecretPath?: string;
}>): Promise<Input> {
  const { actionId, input, execute } = params;
  if (actionId === SUPPORTER_CODE_APPLY_ACTION_ID_V1) {
    if (params.sessionContext) return input;
    if (!isInteractiveTerminal()) invalid('Enter the Supporter code at the hidden terminal prompt.');
    if (params.signal?.aborted) throw new SavedSecretsInputFailure({ errorCode: 'cancelled' });
    const code = (await promptSecretInput('Supporter code: ', { signal: params.signal })).trim().toLowerCase();
    return { ...input, code };
  }
  if (!needsSavedSecretsInputPreparation(actionId)) {
    let prepared = params.optionalSecretPath
      ? writeInputPath(input, params.optionalSecretPath, await readSecretValue(params.signal))
      : input;
    for (const path of readMissingActionSecretInputPaths(params.secretInput ?? {}, input)) {
      prepared = writeInputPath(prepared, path, await readSecretValue(params.signal));
    }
    return prepared;
  }
  if (actionId === 'secrets.create') {
    const { passkeyFormat, ...ordinaryInput } = input;
    if (input.source !== undefined) {
      if (passkeyFormat !== undefined) invalid('Choose one source or import format.');
      return ordinaryInput;
    }
    const value = await readSecretValue(params.signal);
    if (passkeyFormat === undefined) return { ...ordinaryInput, value };
    let exported: unknown;
    try { exported = JSON.parse(value); }
    catch { throw new SavedSecretsInputFailure({ errorCode: 'input_invalid' }); }
    const { parseSavedSecretPasskeyImportV1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceContentV1');
    const parsed = parseSavedSecretPasskeyImportV1({ format: passkeyFormat, value: exported });
    if (parsed.status !== 'ready') throw new SavedSecretsInputFailure({ errorCode: parsed.status });
    return { ...ordinaryInput, kind: 'other', source: parsed.source };
  }
  if (actionId === 'secrets.update' || actionId === 'secrets.delete') {
    const { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } = await import('@happier-dev/protocol/account/settings/personalSavedSecretActionsV1');
    const parsed = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.list'].safeParse(await readMetadata(execute, 'secrets.list'));
    if (!parsed.success) invalid('Saved Secret metadata is unavailable.');
    const secret = selectUnique(matchPersonalSavedSecretMetadata(parsed.data.secrets, input.secretId), 'Saved Secret');
    const resolved = { secretId: secret.secretId, expectedUpdatedAt: input.expectedUpdatedAt ?? secret.updatedAt,
      ...(input.storage === undefined ? {} : { storage: input.storage }) };
    if (actionId === 'secrets.delete') return { ...resolved,
      ...(input.confirmedUnreadableReferences === undefined ? {} : { confirmedUnreadableReferences: input.confirmedUnreadableReferences }) };
    if (input.source !== undefined) return { ...resolved, source: input.source,
      ...(typeof input.rename === 'string' ? { name: input.rename } : {}) };
    return typeof input.rename === 'string'
      ? { ...resolved, name: input.rename }
      : { ...resolved, value: await readSecretValue(params.signal) };
  }
  if (actionId === 'secrets.shared.grants.set') {
    const { accountId, teamId, ...canonical } = input;
    if (accountId === undefined && teamId === undefined) return canonical;
    if (Object.keys(canonical).some(key => key !== 'resourceId')) invalid('Use either recipient flags or the complete audience input.');
    const { parseSavedSecretRefV1 } = await import('@happier-dev/protocol/account/settings/savedSecretReferenceV1');
    const entry = await resolveSavedSecretEntry(execute, canonical.resourceId);
    const ref = parseSavedSecretRefV1(entry.ref);
    if (!entry.capabilities.manageAccess || ref.kind !== 'shared_resource' || entry.revision === null) {
      invalid('Access cannot be changed for this Saved Secret.');
    }
    return { resourceId: ref.resourceId, expectedRevision: entry.revision,
      accountGrants: accountId === undefined ? [] : [accountId],
      teamGrants: teamId === undefined ? [] : [teamId], groupGrants: [] };
  }
  const { tokenSecret, secret, clear, npmProfile, clearNpmProfile, ...ordinaryInput } = input;
  const canonical: Record<string, unknown> = ordinaryInput;
  const tokenIdentifier = actionId === 'registries.sources.create' ? tokenSecret : secret;
  if (typeof tokenIdentifier === 'string') canonical.token = { secretRef: await resolveSecretRef(execute, tokenIdentifier) };
  else if (clear === true) canonical.token = null;
  if (typeof npmProfile === 'string') canonical.npmRegistryProfileId = npmProfile;
  else if (clearNpmProfile === true) canonical.npmRegistryProfileId = null;
  if (actionId === 'registries.sources.token.set') {
    const { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } = await import('@happier-dev/protocol/registries/registryActionsV1');
    const parsed = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.list'].safeParse(await readMetadata(execute, 'registries.sources.list'));
    if (!parsed.success) invalid('Registry source metadata is unavailable.');
    const ids = parsed.data.sources.filter(source => source.id === input.sourceId);
    const source = selectUnique(ids.length ? ids : parsed.data.sources.filter(source => source.title === input.sourceId), 'Registry source');
    canonical.sourceId = source.id;
  }
  return canonical;
}
