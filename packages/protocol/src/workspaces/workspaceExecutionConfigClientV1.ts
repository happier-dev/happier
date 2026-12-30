import { isActionExecuteFailure } from '../actions/actionExecutionResult.js';
import type { z } from '../zodRuntimePolicy.js';
import {
  AccountScopedContentRootRequiredError, createAccountScopedBlobHistoryReader, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext,
  type AccountScopedContentCryptoMaterial, type AccountScopedOpenResult, type AdmittedAccountWritePolicy,
} from '../crypto/accountScopedCipher.js';
import type { RecoverySelectedResealHistory } from '../auth/recoveryHistoryV1.js';
import {
  compareWorkspaceWorkerPreferenceMutationV1, createDefaultWorkspaceWorkerPreferenceV1,
  projectWorkspaceWorkerPreferenceV1, workspaceWorkerPreferencesEqualV1,
  WorkspaceExecutionConfigAddressV1Schema, WorkspaceExecutionConfigRevisionV1Schema,
  WorkspaceExecutionSettingsV1Schema, WorkspaceWorkerPreferenceExpectationV1Schema, WorkspaceWorkerPreferenceV1Schema,
  type WorkspaceExecutionConfigAddressV1, type WorkspaceExecutionConfigRevisionV1, type WorkspaceExecutionSettingsV1,
  type WorkspaceWorkerPreferenceExpectationV1, type WorkspaceWorkerPreferenceV1,
  type WorkspaceWorkerPreferenceReadResultV1, type WorkspaceWorkerPreferenceMutationResultV1,
} from './projectWorkerPreferencesV1.js';
import {
  buildWorkspaceExecutionConfigRowIdV1, WORKSPACE_EXECUTION_CONFIG_ACCOUNT_SCOPED_BLOB_KIND_V1,
  StoredWorkspaceExecutionConfigContentV1Schema, StoredWorkspaceExecutionConfigPrivatePayloadV1Schema,
  WorkspaceExecutionConfigMutationRequestV1Schema, WorkspaceExecutionConfigMutationResponseV1Schema,
  WorkspaceExecutionConfigReadResponseV1Schema, WorkspaceExecutionConfigPrivatePayloadV1Schema,
  type WorkspaceExecutionConfigContentV1,
} from './workspaceExecutionConfigRowV1.js';
import { compareProjectServicePlacementMutationV1, createDefaultProjectServicePlacementV1,
  ProjectServicePlacementGetV1Schema, ProjectServicePlacementSetV1Schema,
  projectServicePlacementsEqualV1, readProjectServicePlacementEntryV1,
  type ProjectServicePlacementGetV1, type ProjectServicePlacementSetV1,
  type ProjectServicePlacementReadResultV1, type ProjectServicePlacementMutationResultV1,
} from './projectServicePlacementV1.js';

export type WorkspaceExecutionConfigTransportV1 = Readonly<{
  read(input: Readonly<{ address: WorkspaceExecutionConfigAddressV1 }>): Promise<unknown>;
  mutate(input: z.infer<typeof WorkspaceExecutionConfigMutationRequestV1Schema>): Promise<unknown>;
}>;

export class WorkspaceExecutionConfigContentErrorV1 extends Error {
  constructor(public readonly status: 'locked' | 'invalid') {
    super(`workspace_execution_config_${status}`);
    this.name = 'WorkspaceExecutionConfigContentErrorV1';
  }
}

type WorkspaceExecutionConfigReadOptions = Readonly<{
  mode: 'plain' | 'e2ee'; material: AccountScopedContentCryptoMaterial | null;
  readPredecessorHistory?: () => Promise<RecoverySelectedResealHistory | null>;
}>;
type WorkspaceExecutionConfigOpenInput = WorkspaceExecutionConfigReadOptions & Readonly<{ rowId: string; content: unknown }>;
type WorkspaceExecutionConfigSealOptions = WorkspaceExecutionConfigReadOptions & (
  | Readonly<{ mode: 'plain'; writePolicy?: AdmittedAccountWritePolicy; randomBytes?: (length: number) => Uint8Array }>
  | Readonly<{ mode: 'e2ee'; material: null; writePolicy?: never; randomBytes?: never }>
  | Readonly<{ writePolicy: AdmittedAccountWritePolicy; randomBytes(length: number): Uint8Array }>
);

/** Prepare the same mode and row binding checks for direct opens and authenticated stored reads. */
function prepareWorkspaceExecutionConfigOpen<T>(input: WorkspaceExecutionConfigOpenInput,
  open: (params: Parameters<typeof openAccountScopedBlobCiphertext>[0], validate: (opened: AccountScopedOpenResult) => WorkspaceExecutionSettingsV1) => T,
): WorkspaceExecutionSettingsV1 | T {
  const content = StoredWorkspaceExecutionConfigContentV1Schema.safeParse(input.content);
  if (!content.success || (input.mode === 'plain') !== (content.data.t === 'plain')) {
    throw new WorkspaceExecutionConfigContentErrorV1('invalid');
  }
  if (content.data.t === 'plain') return content.data.v;
  if (!input.material) throw new WorkspaceExecutionConfigContentErrorV1('locked');
  return open({
    kind: WORKSPACE_EXECUTION_CONFIG_ACCOUNT_SCOPED_BLOB_KIND_V1, material: input.material, ciphertext: content.data.c,
  }, (opened) => {
    const payload = StoredWorkspaceExecutionConfigPrivatePayloadV1Schema.safeParse(opened?.value);
    if (opened?.kindTag !== 'canonical' || !payload.success || payload.data.rowId !== input.rowId) {
      throw new WorkspaceExecutionConfigContentErrorV1('invalid');
    }
    return payload.data.value;
  });
}

export function openWorkspaceExecutionConfigContentV1(input: WorkspaceExecutionConfigOpenInput): WorkspaceExecutionSettingsV1 {
  return prepareWorkspaceExecutionConfigOpen(input, (params, validate) => validate(openAccountScopedBlobCiphertext(params)));
}

export async function openStoredWorkspaceExecutionConfigContentV1(input: WorkspaceExecutionConfigOpenInput): Promise<WorkspaceExecutionSettingsV1> {
  const reader = createStoredWorkspaceExecutionConfigContentReaderV1(input);
  try {
    return await reader.open(input.rowId, input.content);
  } finally {
    reader.dispose();
  }
}

export function createStoredWorkspaceExecutionConfigContentReaderV1(options: WorkspaceExecutionConfigReadOptions) {
  const history = createAccountScopedBlobHistoryReader(options.readPredecessorHistory);
  return {
    async open(rowId: string, content: unknown): Promise<WorkspaceExecutionSettingsV1> {
      return await prepareWorkspaceExecutionConfigOpen({ ...options, rowId, content },
        async (params, validate) => validate(await history.open(params)));
    },
    dispose: history.dispose,
  };
}

export function sealWorkspaceExecutionConfigContentV1(input: WorkspaceExecutionConfigSealOptions & Readonly<{
  rowId: string; value: WorkspaceExecutionSettingsV1;
}>): WorkspaceExecutionConfigContentV1 {
  const value = WorkspaceExecutionSettingsV1Schema.parse(input.value);
  if (input.mode === 'plain') return { t: 'plain', v: value };
  if (!input.material || !input.writePolicy || !input.randomBytes) throw new WorkspaceExecutionConfigContentErrorV1('locked');
  return { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
    writePolicy: input.writePolicy,
    kind: WORKSPACE_EXECUTION_CONFIG_ACCOUNT_SCOPED_BLOB_KIND_V1, material: input.material,
    payload: WorkspaceExecutionConfigPrivatePayloadV1Schema.parse({ rowId: input.rowId, value }), randomBytes: input.randomBytes,
  }) };
}

type Observation = Readonly<{ status: 'ready'; value: WorkspaceExecutionSettingsV1 | null; revision: WorkspaceExecutionConfigRevisionV1 }>
  | Readonly<{ status: 'locked' | 'invalid' | 'unavailable' | 'cancelled' }>;
export type WorkspaceExecutionSettingsReadResultV1 = Readonly<{ status: 'ready'; settings: WorkspaceExecutionSettingsV1 | null }>
  | Readonly<{ status: 'locked' | 'invalid' | 'unavailable' }>;
type MutationInput = Readonly<{
  workspace: WorkspaceExecutionConfigAddressV1; expectedRevision: WorkspaceExecutionConfigRevisionV1;
  expected: WorkspaceWorkerPreferenceExpectationV1;
}>;

/** No cache or loader: both clients use this semantic operation at their captured Account/Home boundary. */
export function createWorkspaceExecutionConfigClientV1(options: WorkspaceExecutionConfigSealOptions & Readonly<{
  transport: WorkspaceExecutionConfigTransportV1; isCurrent(): boolean | Promise<boolean>; signal?: AbortSignal;
}>) {
  const current = async () => !options.signal?.aborted && await options.isCurrent();
  const observationResult = (value: WorkspaceExecutionSettingsV1 | null, revision: WorkspaceExecutionConfigRevisionV1) => {
    const preference = value === null ? createDefaultWorkspaceWorkerPreferenceV1() : projectWorkspaceWorkerPreferenceV1(value);
    return { preference, revision, provenance: workspaceWorkerPreferencesEqualV1(preference, createDefaultWorkspaceWorkerPreferenceV1())
      ? 'default' as const : 'saved' as const };
  };
  async function observe(workspace: WorkspaceExecutionConfigAddressV1, recoveringWrite = false): Promise<Observation> {
    if (!await current()) return { status: 'cancelled' };
    let raw: unknown;
    try { raw = await options.transport.read({ address: workspace }); }
    catch (error) {
      if (!recoveringWrite && isActionExecuteFailure(error)) throw error;
      return { status: await current() ? 'unavailable' : 'cancelled' };
    }
    if (!await current()) return { status: 'cancelled' };
    const response = WorkspaceExecutionConfigReadResponseV1Schema.safeParse(raw);
    if (!response.success) return { status: 'invalid' };
    if (response.data.status === 'absent') return { status: 'ready', value: null, revision: 'absent' };
    if (response.data.status === 'deleted') return { status: 'ready', value: null, revision: response.data.revision };
    try {
      const input = { ...options, rowId: buildWorkspaceExecutionConfigRowIdV1(workspace), content: response.data.content };
      const value = options.readPredecessorHistory ? await openStoredWorkspaceExecutionConfigContentV1(input) : openWorkspaceExecutionConfigContentV1(input);
      if (options.readPredecessorHistory && !await current()) return { status: 'cancelled' };
      return { status: 'ready', revision: response.data.revision, value };
    } catch (error) {
      return { status: error instanceof WorkspaceExecutionConfigContentErrorV1 ? error.status : 'invalid' };
    }
  }
  async function get(input: Readonly<{ workspace: WorkspaceExecutionConfigAddressV1 }>): Promise<WorkspaceWorkerPreferenceReadResultV1> {
    const address = WorkspaceExecutionConfigAddressV1Schema.safeParse(input.workspace);
    if (!address.success) return { status: 'invalid' };
    const observed = await observe(address.data);
    if (observed.status !== 'ready') return { status: observed.status === 'cancelled' ? 'unavailable' : observed.status };
    return { status: 'ready', ...observationResult(observed.value, observed.revision) };
  }
  /** Everything saved for the folder, for a device that sends it along. `null` when nothing is saved. */
  async function getSettings(input: Readonly<{ workspace: WorkspaceExecutionConfigAddressV1 }>): Promise<WorkspaceExecutionSettingsReadResultV1> {
    const observed = await observe(input.workspace);
    return observed.status === 'ready' ? { status: 'ready', settings: observed.value } : { status: observed.status === 'cancelled' ? 'unavailable' : observed.status };
  }
  async function mutateRow<TObservation>(workspace: WorkspaceExecutionConfigAddressV1, semantic: Readonly<{
    compare(value: WorkspaceExecutionSettingsV1 | null): ReturnType<typeof compareWorkspaceWorkerPreferenceMutationV1>;
    satisfied(value: WorkspaceExecutionSettingsV1 | null): boolean;
    observation(value: WorkspaceExecutionSettingsV1 | null, revision: WorkspaceExecutionConfigRevisionV1): TObservation;
  }>): Promise<(TObservation & { status: 'applied' | 'satisfied' | 'unchanged' | 'conflict' })
    | { status: 'outcomeUnknown' | 'cancelled' | 'locked' | 'invalid' | 'unavailable' }> {
    const observeUnknown = async () => {
      const after = await observe(workspace, true);
      // This observation follows an issued write. Losing its captured lifetime
      // cannot prove nonacceptance, and cannot authorize a replacement read.
      if (after.status === 'cancelled') return { status: 'outcomeUnknown' as const };
      if (after.status === 'ready' && semantic.satisfied(after.value)) return { status: 'satisfied' as const, ...semantic.observation(after.value, after.revision) };
      return { status: 'outcomeUnknown' as const };
    };
    // Only an explicit CAS conflict is proof of nonacceptance and permits a rebase/write.
    while (await current()) {
      if (options.mode === 'e2ee' && !options.material) return { status: 'locked' };
      const observed = await observe(workspace);
      if (observed.status !== 'ready') return observed;
      const compared = semantic.compare(observed.value);
      if (compared.status !== 'apply') return { status: compared.status, ...semantic.observation(compared.value, observed.revision) };
      let content: WorkspaceExecutionConfigContentV1;
      try {
        content = sealWorkspaceExecutionConfigContentV1({ ...options,
          rowId: buildWorkspaceExecutionConfigRowIdV1(workspace), value: compared.value,
        });
      } catch (error) {
        if (error instanceof WorkspaceExecutionConfigContentErrorV1 || error instanceof AccountScopedContentRootRequiredError) return { status: 'locked' };
        throw error;
      }
      if (!await current()) return { status: 'cancelled' };
      let raw: unknown;
      try {
        raw = await options.transport.mutate(WorkspaceExecutionConfigMutationRequestV1Schema.parse({ address: workspace, expectedRevision: observed.revision, content }));
      } catch (error) {
        if (isActionExecuteFailure(error)) throw error;
        return await observeUnknown();
      }
      const response = WorkspaceExecutionConfigMutationResponseV1Schema.safeParse(raw);
      if (!response.success) return await observeUnknown();
      if (response.data.status === 'conflict') continue;
      // A validated receipt belongs to this invoker even if its lifetime has
      // retired. It is not publication into another Account's domain state.
      return { status: 'applied', ...semantic.observation(compared.value, response.data.revision) };
    }
    return { status: 'cancelled' };
  }
  async function mutate(input: MutationInput, next: WorkspaceWorkerPreferenceV1 | null): Promise<WorkspaceWorkerPreferenceMutationResultV1> {
    const address = WorkspaceExecutionConfigAddressV1Schema.safeParse(input.workspace);
    const expected = WorkspaceWorkerPreferenceExpectationV1Schema.safeParse(input.expected);
    const parsedNext = next === null ? null : WorkspaceWorkerPreferenceV1Schema.safeParse(next);
    if (!address.success || !expected.success || !WorkspaceExecutionConfigRevisionV1Schema.safeParse(input.expectedRevision).success
      || (parsedNext !== null && !parsedNext.success)) return { status: 'invalid' };
    const canonicalNext = parsedNext === null ? null : parsedNext.data;
    return await mutateRow(address.data, {
      compare: (value) => compareWorkspaceWorkerPreferenceMutationV1({ current: value, expected: expected.data, next: canonicalNext }),
      satisfied: (value) => workspaceWorkerPreferencesEqualV1(observationResult(value, 'absent').preference, canonicalNext ?? createDefaultWorkspaceWorkerPreferenceV1()),
      observation: observationResult,
    });
  }
  const serviceObservation = (value: WorkspaceExecutionSettingsV1 | null, revision: WorkspaceExecutionConfigRevisionV1, serviceName: string) => {
    const entry = readProjectServicePlacementEntryV1(value, serviceName);
    return { placement: entry ?? createDefaultProjectServicePlacementV1(), revision, provenance: entry === null ? 'default' as const : 'saved' as const };
  };
  async function getService(input: ProjectServicePlacementGetV1): Promise<ProjectServicePlacementReadResultV1> {
    const parsed = ProjectServicePlacementGetV1Schema.safeParse(input);
    if (!parsed.success) return { status: 'invalid' };
    const observed = await observe(parsed.data.workspace);
    if (observed.status !== 'ready') return { status: observed.status === 'cancelled' ? 'unavailable' : observed.status };
    return { status: 'ready', ...serviceObservation(observed.value, observed.revision, parsed.data.serviceName) };
  }
  async function setService(input: ProjectServicePlacementSetV1): Promise<ProjectServicePlacementMutationResultV1> {
    const parsed = ProjectServicePlacementSetV1Schema.safeParse(input);
    if (!parsed.success) return { status: 'invalid' };
    const intent = parsed.data;
    return await mutateRow(intent.workspace, {
      compare: (value) => compareProjectServicePlacementMutationV1({ current: value, serviceName: intent.serviceName, expected: intent.expected, value: intent.value }),
      satisfied: (value) => {
        const entry = readProjectServicePlacementEntryV1(value, intent.serviceName);
        return entry !== null && projectServicePlacementsEqualV1(entry, intent.value);
      },
      observation: (value, revision) => serviceObservation(value, revision, intent.serviceName),
    });
  }
  return {
    get, getService, getSettings, setService,
    set: (input: MutationInput & Readonly<{ next: WorkspaceWorkerPreferenceV1 }>) => mutate(input, input.next),
    reset: (input: MutationInput) => mutate(input, null),
  };
}
