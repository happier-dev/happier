import type { ActionExecutorContext, ActionExecutorDeps, ActionExecuteFailure, HostReviewedChildrenPreparationV1 } from '@happier-dev/protocol/actions/executor/types';
import type { AccountResourceSealActorV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { MachinePresetActionInputSchemasV1, MachinePresetWireInputSchemasV1, type MachinePresetCaptureInputV1, type MachinePresetWireInputV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { ManagedMachinePresetGetResultV1Schema, type ManagedMachinePresetRecipientCensusResultV1,
  type ManagedMachinePresetRecipientCensusInputV1, type ManagedMachinePresetV1, mergeMachineSetupsV1, PresetMutationResultV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { machineSetupSourceApplyOriginKeyV1, machineSetupSourceOriginKeyV1, projectMachineSetupSavedSourceReferenceV1,
  readMachineSetupDesiredV1, type MachineSetupDesiredV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import { captureManagedMachinePresetAuthorEffectReviewV1, projectManagedMachinePresetForRecipientV1,
  replaceManagedMachinePresetAuthorContentV1, sealManagedMachinePresetContentV1,
  type ManagedMachinePresetContentSealV1, type ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { MachineProvisionerOptionsResultV1Schema, projectMachineProvisionerSelectionV1,
  readMachineProvisionerSelectionForLaunchV1, requiresMachineProvisionerEffectReviewV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ManagedMachinePresetSavedSecretPromotionReaderV1 } from './presetSavedSecretPromotion.js';
import { qualifyManagedOpaquePresetProvisionerV1, type ManagedProvisionerSelectionRead } from './provisioners.js';
import { PluginError } from '../../plugins/errors.js';

function readAuthoredConfiguration(content: ManagedMachinePresetContentV1) {
  if (content.launch === undefined) return { setup: content.setup };
  // Physical guest names are display metadata, just as in the private prepared binding.
  const { name: _name, ...launch } = content.launch;
  return { launch, setup: content.setup, credentialBroker: content.credentialBroker === true };
}

/** Admit the preset audience against the writer's captured Account mode before sealing. */
export function admitManagedMachinePresetAuthorCensusV1(
  writerMode: ManagedMachinePresetV1['contentEncryptionMode'] | null,
  census: ManagedMachinePresetRecipientCensusResultV1 | null,
) {
  if (!census || !writerMode) return { kind: 'refused', code: 'content_unavailable' } as const;
  if (census.kind === 'refused') return census;
  if (census.contentEncryptionMode !== writerMode) return { kind: 'refused', code: 'account_mode_mismatch' } as const;
  return census;
}

/** The Home census admitted while sealing one preset Save. */
export type AdmittedManagedMachinePresetAuthorCensusV1 = Readonly<{
  target: Extract<ManagedMachinePresetRecipientCensusInputV1, { owner: unknown }>;
  result: Extract<ManagedMachinePresetRecipientCensusResultV1, { kind: 'ready' }>;
}>;

/** Use the published Manage decision and the same retained field as the Setup tab. */
export function readMachinePresetCaptureSetupV1(machine: Readonly<{ metadata: unknown; access?: { role: string } | null }> | null) {
  if (machine?.access?.role !== 'manage') return { ok: false as const, errorCode: 'permission_denied', error: 'permission_denied' };
  const setup = readMachineSetupDesiredV1(machine.metadata);
  return setup.status === 'ready' ? setup.policy
    : { ok: false as const, errorCode: 'content_unavailable', error: 'content_unavailable' };
}

/** Execute an admitted reference-only Create without publishing the opened Setup through the Action. */
export async function executeManagedMachinePresetCaptureV1(
  input: MachinePresetCaptureInputV1,
  context: ActionExecutorContext,
  deps: Parameters<typeof prepareManagedMachinePresetAuthoringV1>[1] & Readonly<{
    readCaptureMachineSetup(machineId: string): Promise<MachineSetupDesiredV1 | ActionExecuteFailure>;
    create(input: MachinePresetWireInputV1<'machines.presets.create'>): Promise<unknown>;
  }>,
) {
  const { capture, ...target } = input;
  const failure = (code: string): ActionExecuteFailure => ({ ok: false, errorCode: code, error: code });
  const desired = await deps.readCaptureMachineSetup(capture.machineId);
  if ('ok' in desired) return desired;
  if (desired.revision !== capture.desiredRevision) return failure('request_conflict');
  const retained = new Map(desired.sources.map(source => [machineSetupSourceOriginKeyV1(source), source]));
  const omitted = new Set(capture.omittedItems?.map(({ sourceIndex, itemIndex }) => `${sourceIndex}.${itemIndex}`));
  const setups = [];
  for (const [sourceIndex, reference] of capture.sources.entries()) {
    const origin = machineSetupSourceApplyOriginKeyV1(reference);
    const source = retained.get(origin);
    if (!source || !sameStrictJsonValue(reference, projectMachineSetupSavedSourceReferenceV1(source))) return failure('request_conflict');
    retained.delete(origin);
    const { items, ...setup } = source.setup;
    const selected = items?.filter((_, itemIndex) => !omitted.delete(`${sourceIndex}.${itemIndex}`));
    setups.push(selected?.length ? { ...setup, items: selected } : setup);
  }
  if (omitted.size) return failure('invalid_parameters');
  const merged = mergeMachineSetupsV1(setups);
  if (!merged.ok) return failure(merged.errorCode);
  context.signal?.throwIfAborted();
  const prepared = await prepareManagedMachinePresetAuthoringV1({ actionId: 'machines.presets.create', context, input: {
    ...target, contentEncryptionMode: 'plain', recipients: [],
    content: { t: 'plain', v: { v: 1, name: capture.name, setup: merged.setup } },
  } }, deps);
  if (!prepared) return failure('admission_unavailable');
  if ('ok' in prepared) return prepared;
  const draft = MachinePresetWireInputSchemasV1['machines.presets.create'].safeParse(prepared.input);
  if (!draft.success) return failure('admission_unavailable');
  context.signal?.throwIfAborted();
  const result = await deps.create(draft.data);
  const refusal = ActionExecuteFailureSchema.safeParse(result);
  if (refusal.success) return refusal.data;
  const saved = PresetMutationResultV1Schema.safeParse(result);
  if (!saved.success) return failure('invalid_action_output');
  return saved.data.kind === 'saved'
    ? { kind: 'captured' as const, presetId: saved.data.preset.id, revision: saved.data.preset.revision }
    : saved.data;
}

/** The author captures native source effects into the exact carrier reviewed by Save. */
export async function prepareManagedMachinePresetAuthoringV1(
  request: Parameters<NonNullable<ActionExecutorDeps['prepareHostReviewedChildren']>>[0],
  deps: Readonly<{
    custody: Pick<ManagedMachinePresetSavedSecretPromotionReaderV1, 'accountId' | 'open' | 'openE2eeDataKey' | 'readXWingPublicKey' | 'withE2eeAccountKey' | 'readRecipientCensus'> & Readonly<{
      sealOwnDataKey?: AccountResourceSealActorV1['sealOwnDataKey'];
      readWriterMode(): Promise<ManagedMachinePresetV1['contentEncryptionMode'] | null>;
    }>;
    admittedRecipientCensus?: AdmittedManagedMachinePresetAuthorCensusV1;
    readSelectedProvisioners: ManagedProvisionerSelectionRead;
    randomBytes(length: number): Uint8Array;
  }>,
): Promise<HostReviewedChildrenPreparationV1 | ActionExecuteFailure | null> {
  if (request.actionId !== 'machines.presets.create' && request.actionId !== 'machines.presets.update') return null;
  const input = MachinePresetActionInputSchemasV1[request.actionId].parse(request.input);
  if (request.approvalReplay === true || 'capture' in input) return null;
  const value = 'patch' in input ? input.patch : input;
  if (!value.content) {
    if ('patch' in input && input.patch.configurationRevision !== undefined) {
      const { configurationRevision: _configurationRevision, ...patch } = input.patch;
      return { children: [], input: { ...input, patch } };
    }
    return null;
  }
  const failure = (code: string): ActionExecuteFailure => ({ ok: false, errorCode: code, error: code });
  let incumbent: ManagedMachinePresetV1 | undefined;
  if ('patch' in input) {
    if (!request.invokeChild) return failure('admission_unavailable');
    const read = await request.invokeChild({ action: 'machines.presets.get', role: 'preset-authoring-read',
      input: { homeId: input.homeId, id: input.id } });
    if (!read.ok) return read;
    const found = ManagedMachinePresetGetResultV1Schema.safeParse(read.result);
    if (!found.success) return failure('managed_response_invalid');
    if (found.data.kind !== 'found') return failure(found.data.code);
    if (found.data.preset.revision !== input.expectedRevision) return failure('conflict');
    incumbent = found.data.preset;
  }
  const controller = value.controller === undefined ? incumbent?.controller : value.controller;
  const controllerPoolId = value.controllerPoolId === undefined ? incumbent?.controllerPoolId : value.controllerPoolId;
  let mode = value.contentEncryptionMode ?? incumbent?.contentEncryptionMode ?? (value.content.t === 'plain' ? 'plain' : 'e2ee');
  let recipients = value.recipients ?? incumbent?.recipients ?? [];
  let authored = value.content;
  if (authored.t === 'plain') {
    const admitted = deps.admittedRecipientCensus;
    const target = { homeId: input.homeId, owner: 'patch' in input ? incumbent!.owner : input.owner,
      ...(controller ? { controller } : {}), ...(controllerPoolId ? { controllerPoolId } : {}) };
    // Update admission normally reads the stored mode and target. The author census for a
    // prospective target can stand in for that read only when the incumbent matches it.
    const matchesIncumbent = !incumbent || (incumbent.contentEncryptionMode === admitted?.result.contentEncryptionMode
      && sameStrictJsonValue(target, { homeId: incumbent.homeId, owner: incumbent.owner,
        ...(incumbent.controller ? { controller: incumbent.controller } : {}),
        ...(incumbent.controllerPoolId ? { controllerPoolId: incumbent.controllerPoolId } : {}) }));
    let census: ReturnType<typeof admitManagedMachinePresetAuthorCensusV1>;
    if (admitted && matchesIncumbent && sameStrictJsonValue(admitted.target, target)) {
      census = admitted.result;
    } else {
      // An Action draft without a census needs the Home's decision before review.
      const writerMode = await deps.custody.readWriterMode();
      census = admitManagedMachinePresetAuthorCensusV1(writerMode, writerMode && await deps.custody.readRecipientCensus({
        ...target, ...('patch' in input ? { presetId: input.id } : {}),
      }));
    }
    if (census.kind === 'refused') return failure(census.code);
    if (census.contentEncryptionMode === 'e2ee') {
      const draft = authored.v;
      let sealed: ManagedMachinePresetContentSealV1 | null;
      const actor = { accountId: deps.custody.accountId, readXWingPublicKey: deps.custody.readXWingPublicKey,
        sealOwnDataKey: target.owner.kind === 'account' && target.owner.accountId === deps.custody.accountId
          ? deps.custody.sealOwnDataKey : undefined };
      try {
        if (incumbent?.contentEncryptionMode === 'e2ee') {
          const replacement = { presetId: input.id, mode: 'e2ee' as const,
            projection: projectManagedMachinePresetForRecipientV1({ content: incumbent.content,
              recipients: incumbent.recipients, recipientAccountId: deps.custody.accountId }),
            content: draft, homeId: input.homeId, owner: target.owner, recipientCensus: census.recipients,
            randomBytes: deps.randomBytes, ...actor };
          sealed = deps.custody.openE2eeDataKey
            ? await replaceManagedMachinePresetAuthorContentV1({ ...replacement, accountId: deps.custody.accountId,
              openDataKey: deps.custody.openE2eeDataKey })
            : await deps.custody.withE2eeAccountKey(key => replaceManagedMachinePresetAuthorContentV1({ ...replacement, ...key }));
        } else {
          // The Team comes from the author, never from the Home's row: the App encrypts such a preset first.
          if (incumbent && target.owner.kind === 'team') return failure('invalid_request');
          sealed = await sealManagedMachinePresetContentV1({ presetId: input.id, mode: 'e2ee', content: draft,
            homeId: input.homeId, recipientCensus: census.recipients, randomBytes: deps.randomBytes,
            ...(target.owner.kind === 'team' ? { teamId: target.owner.teamId } : {}), actor });
        }
      } catch { return failure('invalid_request'); }
      if (!sealed) return failure('content_unavailable');
      mode = 'e2ee';
      authored = sealed.content;
      recipients = [...sealed.recipients];
    }
  }
  const projection = projectManagedMachinePresetForRecipientV1({ content: authored, recipients,
    recipientAccountId: deps.custody.accountId });
  const content = await deps.custody.open({ presetId: input.id, mode, projection });
  if (!content) return failure('content_unavailable');
  const previous = incumbent && await deps.custody.open({ presetId: input.id, mode: incumbent.contentEncryptionMode,
    projection: projectManagedMachinePresetForRecipientV1({ content: incumbent.content, recipients: incumbent.recipients,
      recipientAccountId: deps.custody.accountId }) });
  if (incumbent && !previous) return failure('content_unavailable');
  const configurationRevision = incumbent && previous ? (incumbent.configurationRevision ?? 0)
    + (sameStrictJsonValue(readAuthoredConfiguration(previous), readAuthoredConfiguration(content),
      { omitUndefinedObjectMembers: true }) ? 0 : 1) : 0;
  const setupRevision = incumbent && previous ? (incumbent.setupRevision ?? 0)
    + (sameStrictJsonValue(previous.setup ?? {}, content.setup ?? {}, { omitUndefinedObjectMembers: true }) ? 0 : 1) : 0;
  const sealedDraft = authored === value.content ? {} : { contentEncryptionMode: mode, content: authored, recipients };
  const preparedInput = 'patch' in input ? { ...input, patch: { ...input.patch, ...sealedDraft, configurationRevision, setupRevision } }
    : { ...input, ...sealedDraft, configurationRevision, setupRevision };
  const prepared: HostReviewedChildrenPreparationV1 = {
    children: [],
    input: preparedInput,
    ...(previous ? { nativeConfirmationSubject: { reference: { kind: 'machinePreset', id: input.id, homeId: input.homeId },
      name: previous.name } } : {}),
  };
  if (!content.launch) return prepared;
  if (content.authorEffectReview) {
    if (previous && sameStrictJsonValue(previous.launch, content.launch)
      && sameStrictJsonValue(previous.authorEffectReview, content.authorEffectReview)) return prepared;
    return failure('invalid_request');
  }
  const entries = await deps.readSelectedProvisioners(content.launch.provider.pluginId);
  if (entries && 'ok' in entries) return entries;
  const qualification = qualifyManagedOpaquePresetProvisionerV1({ launch: content.launch, provisioners: entries ?? [] });
  if (qualification.kind === 'refused') return failure(qualification.code);
  const descriptor = qualification.provisioner;
  if (!requiresMachineProvisionerEffectReviewV1(descriptor, content.launch.choices)) return prepared;
  if (!request.invokeChild) return failure('admission_unavailable');
  const native = await request.invokeChild({ action: 'machines.provisioners.options', role: 'preset-authoring-review', input: {
    homeId: input.homeId, contribution: content.launch.provider,
    ...(controller ? { controller } : {}),
    ...(content.launch.credentials ? { credentials: content.launch.credentials } : {}),
    selectors: content.launch.choices,
  } });
  if (!native.ok) return native;
  const options = MachineProvisionerOptionsResultV1Schema.safeParse(native.result);
  if (!options.success) return failure('managed_response_invalid');
  const optionProjection = projectMachineProvisionerSelectionV1({ options: options.data,
    selection: readMachineProvisionerSelectionForLaunchV1(options.data, content.launch.choices), launchSchema: descriptor.launchSchema });
  if (optionProjection.kind !== 'ready') {
    const { code, unavailableReason } = optionProjection;
    if (optionProjection.kind !== 'unavailable') return failure(code);
    return { ...failure(code), details: new PluginError({ code, details: projectNativeJsonValueForTransport({
      code, available: false, status: unavailableReason?.status, prerequisites: options.data.base?.prerequisites,
    }) }).data };
  }
  const capture = { presetId: input.id, content: authored, optionProjection };
  let captured;
  if (mode === 'plain') {
    captured = captureManagedMachinePresetAuthorEffectReviewV1({ ...capture, mode });
  } else if (deps.custody.openE2eeDataKey) {
    const envelope = projection.recipientEnvelope?.encryptedDataKey;
    const dataKey = envelope ? await deps.custody.openE2eeDataKey(envelope) : null;
    try {
      captured = dataKey ? captureManagedMachinePresetAuthorEffectReviewV1({
        ...capture, mode, dataKey, randomBytes: deps.randomBytes,
      }) : null;
    } finally { dataKey?.fill(0); }
  } else {
    captured = await deps.custody.withE2eeAccountKey(key => captureManagedMachinePresetAuthorEffectReviewV1({
      ...capture, mode, recipients, ...key, randomBytes: deps.randomBytes,
    }));
  }
  if (!captured) return failure('content_unavailable');
  return { ...prepared, input: 'patch' in preparedInput ? { ...preparedInput, patch: { ...preparedInput.patch,
    contentEncryptionMode: mode, recipients, content: captured } }
    : { ...preparedInput, content: captured }, approvalPreview: projectNativeJsonValueForTransport({ authorEffectReview: optionProjection.effectReview }) };
}
