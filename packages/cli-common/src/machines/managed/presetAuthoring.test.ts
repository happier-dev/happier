import { describe, expect, it } from 'vitest';
import * as managed from './index.js';
import { MachineProvisionerContributionV1Schema, readMachineProvisionerOptionsRefusalV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { isPluginErrorData } from '@happier-dev/protocol/plugins/errors';
import { openManagedMachinePresetContentV1, openManagedMachinePresetRecipientProjectionV1,
  openManagedMachinePresetRecipientProjectionWithDataKeyV1,
  replaceManagedMachinePresetPreparationV1, replaceManagedMachinePresetSetupV1,
  sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import type { HostReviewedChildrenPreparationRequestV1 } from '@happier-dev/protocol/actions/executor/types';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { SavedSecretResourceEnvelopeCensusRecipientV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { ManagedMachinePresetUpdateInputV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import type { ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';

const descriptor = {
  id: 'container', title: 'Container', icon: 'cube', resourceKind: 'container', schemaVersion: 1,
  platforms: ['linux'], prerequisites: [], billing: { location: 'local', stoppedBilling: 'not-billed' },
  retention: { supportedIntents: ['delete'] },
  actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', destroy: 'destroy' },
  launchSchema: { type: 'object', properties: { source: { type: 'string', enum: ['image', 'file'] } },
    required: ['source'], additionalProperties: false },
  resourceSchema: { type: 'object', properties: {}, additionalProperties: false },
  effectReview: { requiredWhen: { op: 'eq', path: 'source', value: 'file' } },
};
const effectReview = { kind: 'devcontainer' as const, reviewedEffectDigest: 'a'.repeat(64),
  effects: [{ scope: 'host' as const, kind: 'initialize' as const, title: 'Initialize workspace', details: ['Run authored setup'] }] };
const contribution = { pluginId: 'test.compute', localId: 'container' };
const plainCensus = { kind: 'ready' as const, contentEncryptionMode: 'plain' as const, recipients: [] };
const controller = { machineId: 'author-computer', installationId: 'author-installation' };

describe('preset author source review', () => {
  it('saves an attached Setup copy by reference without returning its private body to the requester', async () => {
    const body = 'echo retained setup from before the origin changed';
    const source = { kind: 'accountPreset', presetId: 'original', presetRevision: 2 } as const;
    const readCaptureMachineSetup = async () => ({
      version: 1 as const, revision: 3, exclusions: [],
      sources: [{ ...source, contentEncryptionMode: 'plain' as const, setup: { scripts: [{ body, affects: 'none' as const }] } },
        { kind: 'direct' as const, setup: {} }],
    });
    const deps = {
      custody: { accountId: 'requester', readWriterMode: async () => 'plain' as const,
        open: params => openManagedMachinePresetRecipientProjectionV1({ ...params, mode: 'plain' }),
        withE2eeAccountKey: () => null, readRecipientCensus: async () => plainCensus },
      readSelectedProvisioners: async () => [],
      randomBytes: (length: number) => new Uint8Array(length),
    } satisfies Parameters<typeof managed.prepareManagedMachinePresetAuthoringV1>[1];
    const saved: unknown[] = [];
    const executor = createActionExecutor({
      prepareHostReviewedChildren: request => managed.prepareManagedMachinePresetAuthoringV1(request, deps),
      machinePresetAction: async ({ input, context }) => {
        if (!('capture' in input)) throw new Error('Expected reference-only Preset Create');
        return managed.executeManagedMachinePresetCaptureV1(input, context, { ...deps, readCaptureMachineSetup,
          create: async content => {
            saved.push(content);
            return { kind: 'saved', preset: { ...content, revision: 1 } };
          } });
      },
    });
    const result = await executor.execute('machines.presets.create', {
      homeId: 'home', id: 'captured', owner: { kind: 'account', accountId: 'requester' },
      capture: { machineId: 'installed-elsewhere', desiredRevision: 3, name: 'Captured setup',
        sources: [{ ...source, kind: 'accountPresetOpaque', contentEncryptionMode: 'plain' }] },
    }, { surface: 'cli', authority: 'present_user', runtimeAccountId: 'requester', serverId: 'home',
      actionCaller: { kind: 'host' }, presentUserConfirmation: { actionId: 'machines.presets.create' } });
    expect(result, JSON.stringify(result)).toEqual({ ok: true, result: { kind: 'captured', presetId: 'captured', revision: 1 } });
    expect(saved).toMatchObject([{ id: 'captured', content: { t: 'plain', v: { setup: { scripts: [{ body, affects: 'none' }] } } } }]);
  });

  it.each([
    { selected: true, code: 'invalid_request' },
    { selected: false, code: 'provider_unavailable' },
  ])('returns $code when a draft has invalid choices and the provider selection is $selected', async ({ selected, code }) => {
    const content = { t: 'plain', v: { v: 1, name: 'Draft preset', launch: { provider: contribution,
      schemaVersion: 1, name: 'Draft launch', choices: {} } } };
    const deps = { custody: { accountId: 'author', readWriterMode: async () => 'plain' as const,
      open: params => openManagedMachinePresetRecipientProjectionV1({ ...params, mode: 'plain' }),
      withE2eeAccountKey: () => null, readRecipientCensus: async () => plainCensus },
      readSelectedProvisioners: async () => selected ? [{ contribution, occurrenceId: 'installed',
        acquireExecutionTarget: 'daemon' as const, descriptor: MachineProvisionerContributionV1Schema.parse(descriptor) }] : [],
      randomBytes: (length: number) => new Uint8Array(length),
    } satisfies Parameters<typeof managed.prepareManagedMachinePresetAuthoringV1>[1];
    const result = await managed.prepareManagedMachinePresetAuthoringV1({ actionId: 'machines.presets.create',
      input: { id: 'preset', homeId: 'home', owner: { kind: 'team', teamId: 'team' }, contentEncryptionMode: 'plain',
        content, recipients: [], controller }, context: { runtimeAccountId: 'author' },
    }, deps);
    expect(result).toMatchObject({ ok: false, errorCode: code });
  });

  it('persists the captured carrier through the ordinary Save admission', async () => {
    const sealed = sealManagedMachinePresetContentV1({ presetId: 'preset', mode: 'plain', content: {
      v: 1, name: 'Team source', preparation: { enabled: false }, launch: { provider: contribution,
        schemaVersion: 1, name: 'Authored', choices: { source: 'file' } },
    } });
    const deps = { custody: { accountId: 'author', readWriterMode: async () => 'plain' as const,
      open: params => openManagedMachinePresetRecipientProjectionV1({ ...params, mode: 'plain' }), withE2eeAccountKey: () => null, readRecipientCensus: async () => plainCensus },
      readSelectedProvisioners: async () => [{ contribution, occurrenceId: 'installed', acquireExecutionTarget: 'daemon' as const,
        descriptor: MachineProvisionerContributionV1Schema.parse(descriptor) }], randomBytes: (length: number) => new Uint8Array(length),
    } satisfies Parameters<typeof managed.prepareManagedMachinePresetAuthoringV1>[1];
    let nativeOptions = 0;
    const executor = createActionExecutor({ prepareHostReviewedChildren: request => managed.prepareManagedMachinePresetAuthoringV1(request, deps),
      itemShareRecord: async () => ({ mode: 'plain' }),
      managedMachineAction: async ({ actionId }) => {
        expect(actionId).toBe('machines.provisioners.options');
        nativeOptions += 1;
        return { base: { launch: { source: 'file' }, effectReview },
          dimensions: { size: [], image: [], location: [], network: [], duration: [] } };
      },
      machinePresetAction: async ({ input }) => {
        expect(input).toHaveProperty('content.v.authorEffectReview', effectReview);
        return { kind: 'saved', preset: { ...input, revision: 1 } };
      },
    });
    const result = await executor.execute('machines.presets.create', { id: 'preset', homeId: 'home',
      owner: { kind: 'team', teamId: 'team' }, teamAcquireDelegated: true, contentEncryptionMode: 'plain',
      content: sealed.content, recipients: [], controller }, { surface: 'cli', authority: 'present_user',
      runtimeAccountId: 'author', serverId: 'home', actionCaller: { kind: 'host' },
      presentUserConfirmation: { actionId: 'machines.presets.create' } });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'saved' } });
    expect(nativeOptions).toBe(1);
  });
  it('rejects caller-supplied Save receipts and reuses only the canonical approval replay', async () => {
    const input = { id: 'preset', homeId: 'home', owner: { kind: 'team', teamId: 'team' },
      contentEncryptionMode: 'plain', recipients: [], controller, teamAcquireDelegated: true,
      content: { t: 'plain', v: { v: 1, name: 'Forged', authorEffectReview: effectReview,
        launch: { provider: contribution, schemaVersion: 1, name: 'Authored', choices: { source: 'file' } } } } };
    const deps = {
      custody: { accountId: 'author', readWriterMode: async () => 'plain' as const, open: params =>
        openManagedMachinePresetRecipientProjectionV1({ ...params, mode: 'plain' }), withE2eeAccountKey: () => null, readRecipientCensus: async () => plainCensus },
      readSelectedProvisioners: async () => [], randomBytes: (length: number) => new Uint8Array(length),
    } satisfies Parameters<typeof managed.prepareManagedMachinePresetAuthoringV1>[1];
    expect(await managed.prepareManagedMachinePresetAuthoringV1({ actionId: 'machines.presets.create', input,
      context: { runtimeAccountId: 'author' } }, deps)).toMatchObject({ ok: false, errorCode: 'invalid_request' });
    expect(await managed.prepareManagedMachinePresetAuthoringV1({ actionId: 'machines.presets.create', input,
      context: { runtimeAccountId: 'author' }, approvalReplay: true }, deps)).toBeNull();
  });
  it('uses the saved fixed controller when a new source revision omits routing from its patch', async () => {
    const content = { v: 1 as const, name: 'Team preset', launch: { provider: contribution, schemaVersion: 1,
      name: 'Authored container', choices: { source: 'file' } } };
    const sealed = sealManagedMachinePresetContentV1({ presetId: 'preset', mode: 'plain', content });
    const preset = { id: 'preset', homeId: 'home', revision: 4, owner: { kind: 'team', teamId: 'team' },
      contentEncryptionMode: 'plain', content: sealed.content, recipients: [], controller, teamAcquireDelegated: true };
    const nativeInputs: unknown[] = [];
    const prepared = await managed.prepareManagedMachinePresetAuthoringV1({ actionId: 'machines.presets.update',
      input: { id: 'preset', homeId: 'home', expectedRevision: 4, patch: { content: sealed.content } },
      context: { runtimeAccountId: 'author' }, invokeChild: async child => {
        if (child.action === 'machines.presets.get') return { ok: true, result: { kind: 'found', preset } };
        nativeInputs.push(child.input);
        if (!(child.input && typeof child.input === 'object' && 'controller' in child.input)) {
          return { ok: false, errorCode: 'controller_unavailable', error: 'controller_unavailable' };
        }
        return { ok: true, result: { base: { launch: content.launch.choices, effectReview },
          dimensions: { size: [], image: [], location: [], network: [], duration: [] } } };
      },
    }, { custody: { accountId: 'author', readWriterMode: async () => 'plain' as const, open: params => openManagedMachinePresetRecipientProjectionV1({ ...params, mode: 'plain' }),
      withE2eeAccountKey: () => null, readRecipientCensus: async () => plainCensus }, readSelectedProvisioners: async () => [{ contribution,
      occurrenceId: 'installed', acquireExecutionTarget: 'daemon', descriptor: MachineProvisionerContributionV1Schema.parse(descriptor) }],
      randomBytes: length => new Uint8Array(length) });
    expect(prepared).not.toHaveProperty('ok');
    expect(nativeInputs).toEqual([{ homeId: 'home', contribution, controller, selectors: { source: 'file' } }]);
  });
  it('returns the controller’s configuration refusal to the preset author before Save', async () => {
    const choices = { source: 'file' };
    const content = { v: 1 as const, name: 'Preset', launch: { provider: contribution, schemaVersion: 1,
      name: 'Container', choices } };
    const { content: sealed } = sealManagedMachinePresetContentV1({ presetId: 'preset', mode: 'plain', content });
    const status = 'Choose a configuration file inside the workspace folder.';
    const prepared = await managed.prepareManagedMachinePresetAuthoringV1({
      actionId: 'machines.presets.create', context: { runtimeAccountId: 'author' },
      input: { id: 'preset', homeId: 'home', owner: { kind: 'account', accountId: 'author' },
        contentEncryptionMode: 'plain', content: sealed, recipients: [], controller },
      // The installed controller’s Options Action is the external boundary.
      invokeChild: async () => ({ ok: true, result: {
        base: { launch: choices, available: false, unavailableReason: { code: 'invalid_request', status, fieldPath: 'source' } },
        dimensions: { size: [], image: [], location: [], network: [], duration: [] },
      } }),
    }, {
      custody: { accountId: 'author', readWriterMode: async () => 'plain',
        open: params => openManagedMachinePresetRecipientProjectionV1({ ...params, mode: 'plain' }),
        withE2eeAccountKey: () => null, readRecipientCensus: async () => plainCensus },
      readSelectedProvisioners: async () => [{ contribution, occurrenceId: 'installed', acquireExecutionTarget: 'daemon',
        descriptor: MachineProvisionerContributionV1Schema.parse(descriptor) }],
      randomBytes: length => new Uint8Array(length),
    });
    expect(prepared).toMatchObject({ ok: false, errorCode: 'invalid_request' });
    if (!prepared || !('ok' in prepared) || !isPluginErrorData(prepared.details) || !('details' in prepared.details)) {
      throw new Error('Expected the authored Options refusal');
    }
    expect(readMachineProvisionerOptionsRefusalV1(prepared.errorCode, prepared.details.details))
      .toMatchObject({ available: false, code: 'invalid_request', status });
  });

  it('captures source effects before Save approval with Prepare off and leaves image saves native-free', async () => {
    for (const source of ['file', 'image'] as const) {
      const content = { v: 1 as const, name: 'Team preset', preparation: { enabled: false },
        launch: { provider: contribution, schemaVersion: 1, name: 'Authored container', choices: { source } } };
      const sealed = sealManagedMachinePresetContentV1({ presetId: 'preset', mode: 'plain', content });
      const input = { id: 'preset', homeId: 'home', owner: { kind: 'team', teamId: 'team' },
        contentEncryptionMode: 'plain', content: sealed.content, recipients: [], controller, teamAcquireDelegated: true };
      const nativeInputs: unknown[] = [];
      // Only the installed native Action broker is substituted. Projection,
      // content opening, exact carrier capture, and member overrides remain real.
      const invokeChild: NonNullable<HostReviewedChildrenPreparationRequestV1['invokeChild']> = async child => {
        nativeInputs.push(child.input);
        return { ok: true, result: { base: { launch: { source }, effectReview },
          dimensions: { size: [], image: [], location: [], network: [], duration: [] } } };
      };
      const prepared = await managed.prepareManagedMachinePresetAuthoringV1({
        actionId: 'machines.presets.create', input, context: { runtimeAccountId: 'author' }, invokeChild,
      }, {
        custody: { accountId: 'author', readWriterMode: async () => 'plain' as const, open: params => openManagedMachinePresetRecipientProjectionV1({ ...params, mode: 'plain' }),
          withE2eeAccountKey: () => null, readRecipientCensus: async () => plainCensus },
        readSelectedProvisioners: async () => [{ contribution, occurrenceId: 'installed', acquireExecutionTarget: 'daemon',
          descriptor: MachineProvisionerContributionV1Schema.parse(descriptor) }],
        randomBytes: length => new Uint8Array(length).fill(7),
      });
      if (source === 'image') {
        expect(prepared).toMatchObject({ input: { configurationRevision: 0 } });
        expect(nativeInputs).toEqual([]);
        continue;
      }
      expect(prepared).not.toBeNull();
      if (!prepared || 'ok' in prepared) throw new Error(`Expected author review: ${JSON.stringify(prepared)}`);
      expect(prepared.approvalPreview).toMatchObject({ authorEffectReview: effectReview });
      const reviewedInput = prepared.input as typeof input;
      const opened = openManagedMachinePresetContentV1({ presetId: 'preset', mode: 'plain', content: reviewedInput.content });
      expect(opened).toMatchObject({ preparation: { enabled: false }, authorEffectReview: effectReview });
      if (!opened) throw new Error('Expected authored content');
      expect(managed.readManagedOpaquePresetAcquireEffectDigestV1(opened)).toBe(effectReview.reviewedEffectDigest);
      expect(nativeInputs).toEqual([{ homeId: 'home', contribution, controller, selectors: { source: 'file' } }]);
    }
  });
});

const encryptedHomeId = 'srv_12345678901234567890123456789012';

async function enrollRecipient(accountId: string, seed: number) {
  const recoverySecret = new Uint8Array(32).fill(seed);
  const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
    homeId: encryptedHomeId, accountId, recoverySecret, randomBytes: length => new Uint8Array(length).fill(seed) });
  const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret)));
  const kem = await loadXWingDraft11();
  return { readXWingPublicKey: async () => recipient.publicKey, openDataKey: async (envelope: string) => openEncryptedDataKeyEnvelopeV1({
    envelope: decodeBase64(envelope), recipient, kem, purpose: 'machine-preset' }),
  census: SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse({
    account: { kind: 'account', accountId, firstName: accountId, lastName: null, username: accountId, avatarUrl: null },
    readiness: { status: 'unavailable', reason: 'encryption_setup_required' }, envelopeStatus: 'missing',
    signedXWingRecipient, recipientEd25519Pk: signedXWingRecipient.binding.ed25519Pk }) };
}

describe('preset authored configuration counter', () => {
  // Owner ruling 2026-11-16: public reuse identity is a change counter, never a content digest.
  it.each(['plain', 'e2ee'] as const)('advances guest configuration changes through real %s custody', async mode => {
    const author = await enrollRecipient('author', 13);
    const recipientCensus = [author.census];
    let nonce = 30;
    const randomBytes = (length: number) => new Uint8Array(length).fill(nonce++);
    const seal = (content: ManagedMachinePresetContentV1) => mode === 'plain'
      ? sealManagedMachinePresetContentV1({ presetId: 'preset', mode, content })
      : sealManagedMachinePresetContentV1({ presetId: 'preset', mode, content, recipientCensus, randomBytes, homeId: encryptedHomeId,
        actor: { accountId: 'author', readXWingPublicKey: author.readXWingPublicKey } });
    const original = { v: 1 as const, name: 'Original', preparation: { enabled: false },
      launch: { provider: contribution, schemaVersion: 1, name: 'Guest', choices: { source: 'image' } },
      setup: { scripts: [{ body: 'echo initial', affects: 'none' as const }] } };
    const initial = await seal(original);
    const dataKeyOf = async (recipients: readonly { envelope: { encryptedDataKey: string } }[] = []) => {
      const key = recipients[0] && await author.openDataKey(recipients[0].envelope.encryptedDataKey);
      if (!key) throw new Error('Expected the author key');
      return key;
    };
    const preset = { id: 'preset', homeId: encryptedHomeId, revision: 9, configurationRevision: 4,
      owner: { kind: 'account' as const, accountId: 'author' }, contentEncryptionMode: mode,
      ...initial };
    const deps = { custody: { accountId: 'author', readWriterMode: async () => mode, open: params => params.mode === 'plain'
      ? openManagedMachinePresetRecipientProjectionV1({ ...params, mode: 'plain' })
      : openManagedMachinePresetRecipientProjectionWithDataKeyV1({ ...params, openDataKey: author.openDataKey }),
      withE2eeAccountKey: () => null, openE2eeDataKey: author.openDataKey, readXWingPublicKey: author.readXWingPublicKey,
      readRecipientCensus: async () => ({ kind: 'ready' as const, contentEncryptionMode: mode, recipients: recipientCensus }) },
      readSelectedProvisioners: async () => [{ contribution, occurrenceId: 'installed', acquireExecutionTarget: 'daemon' as const,
        descriptor: MachineProvisionerContributionV1Schema.parse(descriptor) }], randomBytes,
    } satisfies Parameters<typeof managed.prepareManagedMachinePresetAuthoringV1>[1];
    const cases: Array<readonly [ManagedMachinePresetContentV1, number]> = [
      [{ ...original, name: 'Renamed', launch: { ...original.launch, name: 'Display rename' },
        preparation: { enabled: true } }, 4],
      [{ ...original, launch: { ...original.launch, choices: { source: 'file' } } }, 5],
      [{ ...original, setup: { scripts: [{ body: 'echo edited', affects: 'none' as const }] } }, 5],
      [{ ...original, credentialBroker: true }, 5],
      [{ ...original, credentialBroker: false }, 4],
    ];
    for (const [next, expected] of cases) {
      const write = await seal(next);
      let reads = 0;
      const prepared = await managed.prepareManagedMachinePresetAuthoringV1({ actionId: 'machines.presets.update',
        input: { id: 'preset', homeId: encryptedHomeId, expectedRevision: 9,
          patch: { ...write, contentEncryptionMode: mode, configurationRevision: 88, setupRevision: 88 } }, context: { runtimeAccountId: 'author' },
        invokeChild: async child => {
          if (child.action === 'machines.presets.get') { reads += 1; return { ok: true, result: { kind: 'found', preset } }; }
          return { ok: true, result: { base: { launch: { source: 'file' }, effectReview },
            dimensions: { size: [], image: [], location: [], network: [], duration: [] } } };
        } }, deps);
      if (!prepared || 'ok' in prepared) throw new Error(`Expected counter write: ${JSON.stringify(prepared)}`);
      const captured = ManagedMachinePresetUpdateInputV1Schema.parse(prepared.input);
      expect(captured.patch.configurationRevision).toBe(expected);
      // A Machine setup notice must ignore launch edits and display/preparation metadata.
      expect(captured.patch).toHaveProperty('setupRevision', next.setup === original.setup ? 0 : 1);
      expect(reads).toBe(1);
      expect(captured.patch).not.toHaveProperty('configurationDigest');
      expect(await managed.prepareManagedMachinePresetAuthoringV1({ actionId: 'machines.presets.update',
        input: captured, context: { runtimeAccountId: 'author' }, approvalReplay: true }, deps)).toBeNull();
      if (prepared.approvalPreview !== undefined) {
        if (!captured.patch.content) throw new Error('Expected captured source carrier');
        const changedSetup = { scripts: [{ body: 'echo later', affects: 'none' as const }] };
        const source = { presetId: 'preset', content: captured.patch.content };
        const edited = mode === 'plain' ? replaceManagedMachinePresetSetupV1({ ...source, mode, setup: changedSetup })
          : replaceManagedMachinePresetSetupV1({ ...source, mode, dataKey: await dataKeyOf(captured.patch.recipients), randomBytes, setup: changedSetup });
        if (!edited) throw new Error('Expected source carrier setup edit');
        for (const [carrier, revision] of [[captured.patch.content, 5], [edited, 6]] as const) {
          expect(await managed.prepareManagedMachinePresetAuthoringV1({ actionId: 'machines.presets.update',
            input: { id: 'preset', homeId: encryptedHomeId, expectedRevision: 10, patch: { content: carrier } },
            context: { runtimeAccountId: 'author' }, invokeChild: async child => {
              expect(child.action).toBe('machines.presets.get');
              return { ok: true, result: { kind: 'found', preset: { ...preset, revision: 10, configurationRevision: 5,
                content: captured.patch.content, recipients: captured.patch.recipients ?? [] } } };
            } }, deps)).toMatchObject({ input: { patch: { configurationRevision: revision } } });
        }
      }
    }
    const { name: _guestName, ...launch } = original.launch;
    const preparation = { presetId: 'preset', content: initial.content, expectedOperationId: null,
      prepared: { operationId: 'prepare', status: 'building' as const,
        binding: { configuration: { launch, setup: original.setup }, machineId: 'prepare-host', cliIdentity: 'home:0.3:payload', credentialConfigurations: [] } } };
    const operational = mode === 'plain' ? replaceManagedMachinePresetPreparationV1({ ...preparation, mode })
      : replaceManagedMachinePresetPreparationV1({ ...preparation, mode, dataKey: await dataKeyOf(initial.recipients), randomBytes });
    if (!operational) throw new Error('Expected operational preparation write');
    expect(await managed.prepareManagedMachinePresetAuthoringV1({ actionId: 'machines.presets.update',
      input: { id: 'preset', homeId: encryptedHomeId, expectedRevision: 9, patch: { content: operational.content } },
      context: { runtimeAccountId: 'author' }, invokeChild: async () => ({ ok: true,
        result: { kind: 'found', preset } }) }, deps)).toMatchObject({ input: { patch: { configurationRevision: 4 } } });
  });

  it('starts new and legacy setup-only presets at zero and advances setup edits', async () => {
    const content = { v: 1 as const, name: 'Setup only', setup: { scripts: [{ body: 'echo setup', affects: 'none' as const }] } };
    const sealed = sealManagedMachinePresetContentV1({ presetId: 'preset', mode: 'plain', content });
    const deps = { custody: { accountId: 'author', readWriterMode: async () => 'plain' as const, open: params =>
      openManagedMachinePresetRecipientProjectionV1({ ...params, mode: 'plain' }), withE2eeAccountKey: () => null, readRecipientCensus: async () => plainCensus },
      readSelectedProvisioners: async () => [], randomBytes: (length: number) => new Uint8Array(length),
    } satisfies Parameters<typeof managed.prepareManagedMachinePresetAuthoringV1>[1];
    const create = { id: 'preset', homeId: 'home', owner: { kind: 'account' as const, accountId: 'author' },
      contentEncryptionMode: 'plain' as const, ...sealed };
    expect(await managed.prepareManagedMachinePresetAuthoringV1({ actionId: 'machines.presets.create', input: create,
      context: { runtimeAccountId: 'author' } }, deps)).toMatchObject({ input: { configurationRevision: 0 } });
    const cases: Array<readonly [ManagedMachinePresetContentV1, number]> = [[content, 0], [{ ...content,
      setup: { scripts: [{ body: 'echo changed', affects: 'none' as const }] } }, 1]];
    for (const [next, expected] of cases) {
      expect(await managed.prepareManagedMachinePresetAuthoringV1({ actionId: 'machines.presets.update',
        input: { id: 'preset', homeId: 'home', expectedRevision: 7,
          patch: sealManagedMachinePresetContentV1({ presetId: 'preset', mode: 'plain', content: next }) },
        context: { runtimeAccountId: 'author' }, invokeChild: async () => ({ ok: true,
          result: { kind: 'found', preset: { ...create, revision: 7 } } }) }, deps))
        .toMatchObject({ input: { patch: { configurationRevision: expected } } });
    }
  });

  it('preserves explicit setup counters through ordinary Update admission', async () => {
    const sealed = sealManagedMachinePresetContentV1({ presetId: 'preset', mode: 'plain', content: {
      v: 1, name: 'Setup', setup: { scripts: [{ body: 'echo setup', affects: 'none' }] },
    } });
    const deps = { custody: { accountId: 'author', readWriterMode: async () => 'plain' as const, open: params =>
      openManagedMachinePresetRecipientProjectionV1({ ...params, mode: 'plain' }), withE2eeAccountKey: () => null, readRecipientCensus: async () => plainCensus },
      readSelectedProvisioners: async () => [], randomBytes: (length: number) => new Uint8Array(length),
    } satisfies Parameters<typeof managed.prepareManagedMachinePresetAuthoringV1>[1];
    // Network persistence is the boundary: authoring and Action admission remain real.
    let persistedPatch: unknown;
    const executor = createActionExecutor({
      prepareHostReviewedChildren: request => managed.prepareManagedMachinePresetAuthoringV1(request, deps),
      machinePresetAction: async ({ input }) => {
        const update = ManagedMachinePresetUpdateInputV1Schema.parse(input);
        persistedPatch = update.patch;
        return { kind: 'saved', preset: { id: 'preset', homeId: 'home', revision: 2,
          owner: { kind: 'account', accountId: 'author' }, contentEncryptionMode: 'plain',
          ...sealed, setupRevision: update.patch.setupRevision } };
      },
    });
    const result = await executor.execute('machines.presets.update', {
      id: 'preset', homeId: 'home', expectedRevision: 1, patch: { setupRevision: 3 },
    }, { surface: 'cli', authority: 'present_user', runtimeAccountId: 'author', serverId: 'home',
      actionCaller: { kind: 'host' }, presentUserConfirmation: { actionId: 'machines.presets.update' } });
    expect(persistedPatch).toEqual({ setupRevision: 3 });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'saved', preset: { setupRevision: 3 } } });
  });

  it('fails closed when the incumbent is unavailable and strips counter edits from Keep-only patches', async () => {
    const deps = { custody: { accountId: 'author', readWriterMode: async () => 'plain' as const, open: params =>
      openManagedMachinePresetRecipientProjectionV1({ ...params, mode: 'plain' }), withE2eeAccountKey: () => null, readRecipientCensus: async () => plainCensus },
      readSelectedProvisioners: async () => [], randomBytes: (length: number) => new Uint8Array(length),
    } satisfies Parameters<typeof managed.prepareManagedMachinePresetAuthoringV1>[1];
    const request = { actionId: 'machines.presets.update', input: { id: 'preset', homeId: 'home', expectedRevision: 7,
      patch: { retention: { kind: 'until-delete' }, configurationRevision: 88 } }, context: { runtimeAccountId: 'author' } } satisfies Parameters<typeof managed.prepareManagedMachinePresetAuthoringV1>[0];
    expect(await managed.prepareManagedMachinePresetAuthoringV1(request, deps)).toMatchObject({
      input: { patch: { retention: { kind: 'until-delete' } } } });
    const prepared = await managed.prepareManagedMachinePresetAuthoringV1(request, deps);
    if (!prepared || 'ok' in prepared) throw new Error('Expected normalized Keep write');
    expect(ManagedMachinePresetUpdateInputV1Schema.parse(prepared.input).patch).not.toHaveProperty('configurationRevision');
    const content = { t: 'plain', v: { v: 1, name: 'Setup', setup: { scripts: [{ body: 'echo setup', affects: 'none' }] } } };
    expect(await managed.prepareManagedMachinePresetAuthoringV1({ ...request, input: { ...request.input, patch: { content } },
      invokeChild: async () => ({ ok: true, result: { kind: 'found', preset: { id: 'preset', homeId: 'home', revision: 7,
        owner: { kind: 'account', accountId: 'author' }, contentEncryptionMode: 'plain',
        content: { t: 'plain', v: { invalidPrivateBody: true } }, recipients: [] } } }) }, deps))
      .toMatchObject({ ok: false, errorCode: 'content_unavailable' });
  });
});

describe('preset author draft sealing', () => {
  // An agent invokes Save with a plaintext draft; the persisted Account mode, reported by the
  // host and confirmed by the recipient census, decides the stored arm.
  const owner = { kind: 'account' as const, accountId: 'author' };
  const draft = { v: 1 as const, name: 'Agent draft', setup: { scripts: [
    { body: 'echo one', affects: 'none' as const }, { body: 'echo two', affects: 'none' as const }] } };
  const censusInputs: unknown[] = [];
  let nonce = 50;
  const authoring = async (others: readonly Awaited<ReturnType<typeof enrollRecipient>>['census'][] = []) => {
    const author = await enrollRecipient('author', 31);
    const deps = { custody: { accountId: 'author', readWriterMode: async () => 'e2ee' as const,
      open: params => params.mode === 'plain' ? openManagedMachinePresetRecipientProjectionV1({ ...params, mode: 'plain' })
        : openManagedMachinePresetRecipientProjectionWithDataKeyV1({ ...params, openDataKey: author.openDataKey }),
      withE2eeAccountKey: () => null, openE2eeDataKey: author.openDataKey, readXWingPublicKey: author.readXWingPublicKey,
      readRecipientCensus: async input => { censusInputs.push(input); return { kind: 'ready', contentEncryptionMode: 'e2ee',
        recipients: [author.census, ...others] }; } },
      readSelectedProvisioners: async () => [], randomBytes: (length: number) => new Uint8Array(length).fill(nonce++),
    } satisfies Parameters<typeof managed.prepareManagedMachinePresetAuthoringV1>[1];
    const openE2ee = (carrier: { content: unknown; recipients: readonly { accountId: string; envelope: unknown }[] }) =>
      openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId: 'preset', openDataKey: author.openDataKey,
        projection: { content: carrier.content,
          recipientEnvelope: carrier.recipients.find(recipient => recipient.accountId === 'author')?.envelope ?? null } });
    return { author, deps, openE2ee };
  };

  it('seals a plaintext create draft for an E2EE Account before Save review', async () => {
    const { deps, openE2ee } = await authoring();
    const prepared = await managed.prepareManagedMachinePresetAuthoringV1({ actionId: 'machines.presets.create',
      input: { id: 'preset', homeId: encryptedHomeId, owner, contentEncryptionMode: 'plain', content: { t: 'plain', v: draft }, recipients: [] },
      context: { runtimeAccountId: 'author' } }, deps);
    if (!prepared || 'ok' in prepared) throw new Error(`Expected sealed Save: ${JSON.stringify(prepared)}`);
    const input = prepared.input as { contentEncryptionMode: string; content: { t: string }; recipients: { accountId: string; envelope: unknown }[] };
    expect(input).toMatchObject({ contentEncryptionMode: 'e2ee', content: { t: 'encrypted' }, configurationRevision: 0 });
    expect(input.recipients.map(recipient => recipient.accountId)).toEqual(['author']);
    await expect(openE2ee(input)).resolves.toEqual(draft);
    expect(censusInputs.at(-1)).toEqual({ homeId: encryptedHomeId, owner });
  });

  it.each([
    { target: { kind: 'team' as const, teamId: 'team' }, saved: ['author', 'member'] },
    { target: owner, saved: null },
  ])('prepares a $target.kind draft for its own audience when the Home lists two Accounts', async ({ target, saved }) => {
    const member = await enrollRecipient('member', 32);
    const { deps } = await authoring([member.census]);
    const prepared = await managed.prepareManagedMachinePresetAuthoringV1({ actionId: 'machines.presets.create',
      input: { id: 'preset', homeId: encryptedHomeId, owner: target, contentEncryptionMode: 'plain', content: { t: 'plain', v: draft }, recipients: [] },
      context: { runtimeAccountId: 'author' } }, deps);
    if (!saved) {
      expect(prepared).toMatchObject({ ok: false, errorCode: 'invalid_request' });
      return;
    }
    if (!prepared || 'ok' in prepared) throw new Error(`Expected sealed Save: ${JSON.stringify(prepared)}`);
    const input = prepared.input as { recipients: { accountId: string }[] };
    expect(input.recipients.map(recipient => recipient.accountId)).toEqual(saved);
  });

  const team = { kind: 'team' as const, teamId: 'team' };
  it.each([
    { saved: 'personal content', row: 'a Plain Team preset', sealedFor: undefined, stored: 'plain', shown: team, code: 'invalid_request' },
    { saved: 'personal content', row: 'a Plain Team preset with only its author listed', sealedFor: undefined, stored: 'plain', shown: team, alone: true, code: 'invalid_request' },
    { saved: 'Team content from the Home', row: 'a personal preset', sealedFor: 'team', stored: 'e2ee', shown: owner, byHome: true, code: 'content_unavailable' },
    { saved: 'Team content', row: 'a personal preset', sealedFor: 'team', stored: 'e2ee', shown: owner, code: 'content_unavailable' },
    { saved: 'Team content', row: "another Team's preset", sealedFor: 'team', stored: 'e2ee', shown: { ...team, teamId: 'other' }, code: 'content_unavailable' },
    { saved: 'Team content', row: 'the same Team preset', sealedFor: 'team', stored: 'e2ee', shown: team, code: null },
  ] as const)('edits $saved that the Home shows as $row only for the audience both name', async fixture => {
    const member = await enrollRecipient('member', 32);
    const { author, deps } = await authoring('alone' in fixture ? [] : [member.census]);
    const sealed = await sealManagedMachinePresetContentV1({ presetId: 'preset', mode: 'e2ee', content: draft, homeId: encryptedHomeId,
      actor: 'byHome' in fixture ? null : { accountId: 'author', readXWingPublicKey: author.readXWingPublicKey },
      ...(fixture.sealedFor ? { teamId: fixture.sealedFor } : {}), recipientCensus: [author.census],
      randomBytes: length => new Uint8Array(length).fill(3) });
    const carrier = fixture.stored === 'plain' ? { content: { t: 'plain', v: draft }, recipients: [] } : sealed;
    const prepared = await managed.prepareManagedMachinePresetAuthoringV1({ actionId: 'machines.presets.update',
      input: { id: 'preset', homeId: encryptedHomeId, expectedRevision: 2, patch: { content: { t: 'plain', v: { ...draft, name: 'Edited' } } } },
      context: { runtimeAccountId: 'author' }, invokeChild: async () => ({ ok: true, result: { kind: 'found', preset: {
        id: 'preset', homeId: encryptedHomeId, revision: 2, owner: fixture.shown, contentEncryptionMode: fixture.stored, ...carrier } } }) }, deps);
    if (fixture.code) {
      expect(prepared).toMatchObject({ ok: false, errorCode: fixture.code });
      return;
    }
    if (!prepared || 'ok' in prepared) throw new Error(`Expected sealed update: ${JSON.stringify(prepared)}`);
    const { patch } = ManagedMachinePresetUpdateInputV1Schema.parse(prepared.input);
    expect(patch.recipients?.map(recipient => recipient.accountId)).toEqual(['author', 'member']);
  });

  it('refuses a plain census for an E2EE Account before preparing the Save carrier', async () => {
    const { deps } = await authoring();
    const custody = { ...deps.custody,
      readRecipientCensus: async () => plainCensus };
    const prepared = await managed.prepareManagedMachinePresetAuthoringV1({ actionId: 'machines.presets.create',
      input: { id: 'preset', homeId: encryptedHomeId, owner, contentEncryptionMode: 'plain', content: { t: 'plain', v: draft }, recipients: [] },
      context: { runtimeAccountId: 'author' } }, { ...deps, custody });
    expect(prepared).toMatchObject({ ok: false, errorCode: 'account_mode_mismatch' });
  });

  it('seals a plaintext update draft against the E2EE incumbent and advances its setup revision', async () => {
    const { author, deps, openE2ee } = await authoring();
    const incumbent = await sealManagedMachinePresetContentV1({ presetId: 'preset', mode: 'e2ee', content: draft, homeId: encryptedHomeId,
      actor: { accountId: 'author', readXWingPublicKey: author.readXWingPublicKey }, recipientCensus: [author.census], randomBytes: length => new Uint8Array(length).fill(3) });
    const next = { ...draft, setup: { scripts: [...draft.setup.scripts, { body: 'echo three', affects: 'none' as const }] } };
    const prepared = await managed.prepareManagedMachinePresetAuthoringV1({ actionId: 'machines.presets.update',
      input: { id: 'preset', homeId: encryptedHomeId, expectedRevision: 2, patch: { content: { t: 'plain', v: next } } },
      context: { runtimeAccountId: 'author' }, invokeChild: async () => ({ ok: true, result: { kind: 'found', preset: {
        id: 'preset', homeId: encryptedHomeId, revision: 2, owner, contentEncryptionMode: 'e2ee', ...incumbent } } }) }, deps);
    if (!prepared || 'ok' in prepared) throw new Error(`Expected sealed update: ${JSON.stringify(prepared)}`);
    const { patch } = ManagedMachinePresetUpdateInputV1Schema.parse(prepared.input);
    expect(patch).toMatchObject({ contentEncryptionMode: 'e2ee', content: { t: 'encrypted' }, setupRevision: 1 });
    await expect(openE2ee({ content: patch.content, recipients: patch.recipients ?? [] })).resolves.toEqual(next);
    expect(censusInputs.at(-1)).toEqual({ homeId: encryptedHomeId, presetId: 'preset', owner });
  });
});
