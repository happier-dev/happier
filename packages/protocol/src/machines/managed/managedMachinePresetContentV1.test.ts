import { randomBytesFactory, recipientCensus, enrollPresetRecipient, openPresetDataKey, sealHistoricalPresetFixture, wrapHistoricalPresetDataKey, type PresetTestRecipient } from './managedMachinePresetContentV1.testkit.js';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '../../crypto/xWingDraft11.js';
import { describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';

import { zodSchemaToJsonSchemaObject } from '../../actions/actionInputJsonSchema.js';
import { compileActionInputJsonSchema } from '../../actions/actionInputJsonSchemaValidation.js';
import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { openEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag } from '../../crypto/encryptedDataKeyEnvelopeV1.js';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { computeContentPublicKeyFingerprint } from '../identity/contentPublicKeyFingerprint.js';
import { SavedSecretResourceEnvelopeCensusRecipientV1Schema, SavedSecretResourceRecipientEnvelopeV1Schema } from '../../account/settings/savedSecretCatalogV1.js';
import { ManagedConfigurationFactsV1Schema } from './managedConfigurationV1.js';
import { computeWorkspaceSyncPolicyDigest } from '../../sessions/control/handoff/workspaceSyncSchemas.js';
import * as managedPresetContent from './managedMachinePresetContentV1.js';
import { createManagedMachinePresetAcquireOverrideV1, createManagedMachinePresetEnrollmentIdentityOverrideV1,
  createManagedMachinePresetLaunchNameOverrideV1,
  createManagedMachinePresetResizeOverrideV1, createManagedMachinePresetSetupOverrideV1,
  createManagedMachinePresetSavedSecretSourceReferenceRewriteV1,
  createManagedMachinePresetSavedSecretReferenceRewriteV1,
  ManagedMachinePresetRecipientProjectionV1Schema,
  openManagedMachinePresetContentV1,
  openManagedMachinePresetRecipientProjectionV1, openManagedMachinePresetRecipientProjectionWithDataKeyV1, projectManagedMachinePresetForRecipientV1,
  readManagedMachinePresetContentOverrideForModeV1, readManagedMachinePresetLaunchNameOverrideForModeV1,
  replaceManagedMachinePresetPreparationV1,
  replaceManagedMachinePresetLaunchNameV1, replaceManagedMachinePresetResizeV1,
  replaceManagedMachinePresetSetupV1, resolveManagedMachinePresetAcquireOverrideV1,
  resolveManagedMachinePresetEnrollmentIdentityOverrideV1,
  resolveManagedMachinePresetLaunchNameOverrideV1,
  resolveManagedMachinePresetResizeOverrideV1,
  resolveManagedMachinePresetSetupOverrideV1,
  rewrapManagedMachinePresetRecipientsV1, rewriteManagedMachinePresetSavedSecretReferencesV1,
  transitionManagedMachinePresetContentEncryptionModeV1, sealManagedMachinePresetContentV1,
  ManagedMachinePresetContentV1Schema, ManagedMachinePresetEnvelopeV1Schema,
  ManagedMachinePresetRecipientV1Schema } from './managedMachinePresetContentV1.js';

const homeId = 'srv_12345678901234567890123456789012';

const content = {
  v: 1 as const,
  name: 'Team guest',
  launch: {
    provider: { pluginId: 'custom.compute', localId: 'vm' },
    schemaVersion: 1,
    name: 'Guest',
    choices: { image: 'ubuntu' },
  },
  setup: { scripts: [{ body: 'echo setup', affects: 'none' as const }] },
  controllerDisplayName: 'Controller',
};

const reviewedFacts = ManagedConfigurationFactsV1Schema.parse({
  launch: content.launch,
  optionStatus: 'current',
  prerequisites: [],
  billing: { location: 'local', stoppedBilling: 'not-billed' },
  retentionCapabilities: { supportedIntents: ['delete'] },
  retention: { kind: 'until-delete' },
  wakeOnAcceptedMessage: false,
});

describe('Project files private preset default', () => {
  const presetId = 'project-files-preset';

  it('retains an authored two-way choice without a content policy in a plain envelope', () => {
    const authored = { ...content, projectFiles: { kind: 'sync', mode: 'keep_both_in_sync' } };
    const sealed = sealManagedMachinePresetContentV1({ presetId, mode: 'plain', content: authored });
    expect(openManagedMachinePresetContentV1({ presetId, mode: 'plain', content: sealed.content }))
      .toMatchObject({ projectFiles: authored.projectFiles });
  });
});

describe('Project files private preset default', () => {
  const presetId = 'project-files-preset';
  const policy = { v: 1 as const, selection: 'all_files' as const,
    extraIgnorePatterns: ['private/**'], extraIncludePatterns: ['build/result.txt'] };
  const contentPolicy = { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) };
  it('keeps the choice inside encrypted preset content', async () => {
    const key = new Uint8Array(32).fill(47);
    const projectFiles = { kind: 'copy_once' as const, contentPolicy };
    const sealed = await sealHistoricalPresetFixture({ presetId, mode: 'e2ee',
      content: { ...content, projectFiles }, randomBytes: randomBytesFactory(100),
      recipientCensus: [recipientCensus('author', key)] });
    expect(sealed.content.t).toBe('encrypted');
    expect(openManagedMachinePresetContentV1({ presetId, mode: 'e2ee', content: sealed.content,
      recipients: sealed.recipients, accountId: 'author', accountKey: key }))
      .toMatchObject({ projectFiles });
  });

  it('retains an authored two-way choice through the existing plain envelope', () => {
    const authored = { ...content, projectFiles: { kind: 'sync', mode: 'keep_both_in_sync', contentPolicy } };
    const sealed = sealManagedMachinePresetContentV1({ presetId, mode: 'plain', content: authored });
    expect(openManagedMachinePresetContentV1({ presetId, mode: 'plain', content: sealed.content }))
      .toMatchObject({ projectFiles: authored.projectFiles });
  });

  it.each(['plain', 'e2ee'] as const)('retains a qualified Git account reference in the %s envelope', async mode => {
    const key = new Uint8Array(32).fill(48);
    const projectFiles = { kind: 'git_clone' as const, branch: 'feature/work',
      source: { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        repository: { nameWithOwner: 'owner/project' }, protocol: 'https' as const },
      gitAccount: { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: 'work' } };
    const sealed = mode === 'plain' ? sealManagedMachinePresetContentV1({ presetId, mode, content: { ...content, projectFiles } })
      : await sealHistoricalPresetFixture({ presetId, mode, content: { ...content, projectFiles },
        randomBytes: randomBytesFactory(110), recipientCensus: [recipientCensus('author', key)] });
    const opened = mode === 'plain' ? openManagedMachinePresetContentV1({ presetId, mode, content: sealed.content })
      : openManagedMachinePresetContentV1({ presetId, mode, content: sealed.content, recipients: sealed.recipients,
        accountId: 'author', accountKey: key });
    expect(opened).toMatchObject({ projectFiles });
  });
});

function unavailableRecipientCensus(accountId: string) {
  return SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse({
    account: { kind: 'account', accountId, firstName: accountId, lastName: null, username: accountId, avatarUrl: null },
    readiness: { status: 'unavailable', reason: 'encryption_setup_required' },
    envelopeStatus: 'missing',
  });
}

function transitionRecipient(recipient: PresetTestRecipient) {
  return {
    recipientAccountId: recipient.census.account.accountId,
    publicKey: recipient.recipient.publicKey,
    bindingFingerprint: computeContentPublicKeyFingerprint(recipient.recipient.publicKey),
  };
}

function openCurrentPreset(
  presetId: string,
  stored: Omit<Parameters<typeof projectManagedMachinePresetForRecipientV1>[0], 'recipientAccountId'>,
  recipient: PresetTestRecipient,
) {
  const projection = projectManagedMachinePresetForRecipientV1({
    ...stored, recipientAccountId: recipient.census.account.accountId,
  });
  return openManagedMachinePresetRecipientProjectionWithDataKeyV1({
    presetId, projection, openDataKey: openPresetDataKey(recipient),
  });
}

describe('managed machine preset content envelope', () => {
  it('seals a scoped copy for the Account under the device-provided copy key', async () => {
    const presetId = 'arm-scoped-preset';
    const copyDataKey = new Uint8Array(32).fill(23);
    const account = await enrollPresetRecipient(homeId, 'author', 17);
    const input = { presetId, homeId, actor: null, mode: 'e2ee' as const, content, randomBytes: randomBytesFactory(90) };
    const source = await sealManagedMachinePresetContentV1({ ...input, recipientCensus: [account.census] });
    const copy = await sealManagedMachinePresetContentV1({ ...input, copyDataKey,
      recipientCensus: [{ ...account.census, envelopeStatus: 'prepared' }] });
    const copyProjection = projectManagedMachinePresetForRecipientV1({ ...copy, recipientAccountId: 'author' });
    await expect(openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId, projection: copyProjection,
      openDataKey: async () => copyDataKey.slice() })).resolves.toEqual(content);
    expect(copyDataKey).toEqual(new Uint8Array(32).fill(23));
    await expect(openPresetDataKey(account)(copy.recipients[0]!.envelope.encryptedDataKey)).resolves.toEqual(copyDataKey);
    const sourceProjection = projectManagedMachinePresetForRecipientV1({ ...source, recipientAccountId: 'author' });
    await expect(openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId, projection: sourceProjection,
      openDataKey: async () => copyDataKey.slice() })).resolves.toBeNull();
  });

  it('seals a mixed Team preset to its ready encrypted members', async () => {
    const author = await enrollPresetRecipient(homeId, 'author', 81);
    const member = await enrollPresetRecipient(homeId, 'member', 82);
    const plainMember = SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse({
      ...unavailableRecipientCensus('plain-member'),
      readiness: { status: 'unavailable', reason: 'plain_account' },
    });
    const input = {
      homeId, mode: 'e2ee' as const, content, teamId: 'team-1',
      actor: { accountId: 'author', readXWingPublicKey: async () => author.recipient.publicKey },
      randomBytes: randomBytesFactory(110),
    };

    const encryptedTeam = await sealManagedMachinePresetContentV1({
      ...input, presetId: 'encrypted-team-preset', recipientCensus: [member.census, author.census],
    });
    expect(encryptedTeam.recipients.map(({ accountId }) => accountId).sort()).toEqual(['author', 'member']);

    const mixedTeam = await sealManagedMachinePresetContentV1({
      ...input, presetId: 'mixed-team-preset', recipientCensus: [plainMember, member.census, author.census],
    });
    expect(mixedTeam.recipients.map(({ accountId }) => accountId).sort()).toEqual(['author', 'member']);
  });

  it('seals and repairs a preset for the current admitted Account recipients', async () => {
    const presetId = 'fresh-preset';
    const randomBytes = randomBytesFactory(110);
    const author = await enrollPresetRecipient(homeId, 'author', 81);
    const member = await enrollPresetRecipient(homeId, 'member', 82);
    const joined = await enrollPresetRecipient(homeId, 'joined', 83);
    const retired = await createXWingDraft11Recipient(new Uint8Array(32).fill(84));
    const kem = await loadXWingDraft11();
    const input = { presetId, homeId, mode: 'e2ee' as const, content, randomBytes, teamId: 'team-1',
      recipientCensus: [author.census, member.census] };
    await expect(sealManagedMachinePresetContentV1({
      ...input, actor: { accountId: 'author', readXWingPublicKey: async () => retired.publicKey },
    })).rejects.toMatchObject({ code: 'recipient_key_unavailable' });
    const readXWingPublicKey = async () => author.recipient.publicKey;
    const sealed = await sealManagedMachinePresetContentV1({
      ...input, actor: { accountId: 'author', readXWingPublicKey },
      recipientCensus: [...input.recipientCensus, unavailableRecipientCensus('joined')],
    });
    expect(sealed.recipients.map(entry => entry.accountId)).toEqual(['author', 'member']);
    expect(sealed.recipients.map(({ envelope }) => readEncryptedDataKeyEnvelopeV1Tag(decodeBase64(envelope.encryptedDataKey))))
      .toEqual([ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG]);
    const open = (recipient: typeof author.recipient) => async (envelope: string) =>
      openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(envelope), purpose: 'machine-preset', recipient, kem });
    const memberProjection = projectManagedMachinePresetForRecipientV1({ content: sealed.content,
      recipients: sealed.recipients, recipientAccountId: 'member' });
    await expect(openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId, projection: memberProjection,
      openDataKey: open(member.recipient) })).resolves.toEqual(content);
    await expect(openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId, projection: memberProjection,
      openDataKey: open(retired) })).resolves.toBeNull();
    const currentCensus = [author.census, member.census].map(row => ({ ...row, envelopeStatus: 'prepared' as const }));
    const repaired = await rewrapManagedMachinePresetRecipientsV1({ presetId, content: sealed.content, homeId, accountId: 'author', randomBytes,
      recipients: sealed.recipients, openDataKey: open(author.recipient), readXWingPublicKey,
      recipientCensus: [...currentCensus, joined.census, unavailableRecipientCensus('waiting')] });
    await expect(rewrapManagedMachinePresetRecipientsV1({
      presetId, content: sealed.content, homeId, accountId: 'author', randomBytes, recipients: sealed.recipients,
      openDataKey: open(author.recipient), readXWingPublicKey: async () => retired.publicKey,
      recipientCensus: [{ ...author.census, envelopeStatus: 'stale' }, joined.census],
    })).resolves.toBeNull();
    expect(repaired?.map(row => row.accountId)).toEqual(['author', 'member', 'joined']);
    expect(repaired?.slice(0, 2)).toEqual(sealed.recipients);
    expect(readEncryptedDataKeyEnvelopeV1Tag(decodeBase64(repaired![2]!.envelope.encryptedDataKey))).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
    await expect(openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId, openDataKey: open(joined.recipient),
      projection: projectManagedMachinePresetForRecipientV1({ content: sealed.content, recipients: repaired!, recipientAccountId: 'joined' }),
    })).resolves.toEqual(content);
  });

  it.each(['plain', 'e2ee'] as const)('retains the %s author source review through member naming and operational updates', async mode => {
    const presetId = 'author-reviewed-preset';
    const authorKey = new Uint8Array(32).fill(42);
    const memberKey = new Uint8Array(32).fill(43);
    const randomBytes = randomBytesFactory(120);
    const effectReview = { kind: 'devcontainer' as const, reviewedEffectDigest: 'a'.repeat(64), effects: [] };
    const sealed = mode === 'plain'
      ? sealManagedMachinePresetContentV1({ presetId, mode, content })
      : await sealHistoricalPresetFixture({ presetId, mode, content, teamId: 'team-1', randomBytes,
        recipientCensus: [recipientCensus('author', authorKey), recipientCensus('member', memberKey)] });
    const auth = mode === 'plain' ? { presetId, mode } : { presetId, mode,
      recipients: sealed.recipients, accountId: 'author', accountKey: authorKey, randomBytes };
    const optionProjection = { kind: 'ready' as const, launch: content.launch.choices,
      nativeFacts: {}, prices: [], effectReview };
    const approved = managedPresetContent.captureManagedMachinePresetAuthorEffectReviewV1({ ...auth,
      content: sealed.content, optionProjection });
    expect(approved).not.toBeNull();
    if (!approved) return;
    expect(managedPresetContent.captureManagedMachinePresetAuthorEffectReviewV1({ ...auth,
      content: approved, optionProjection: { ...optionProjection, effectReview: { ...effectReview,
        reviewedEffectDigest: 'b'.repeat(64) } } })).toBeNull();
    expect(managedPresetContent.captureManagedMachinePresetAuthorEffectReviewV1({ ...auth,
      content: sealed.content, optionProjection: { ...optionProjection, launch: { image: 'different' } } })).toBeNull();
    const projection = projectManagedMachinePresetForRecipientV1({ content: approved,
      recipients: sealed.recipients, recipientAccountId: 'member' });
    const override = mode === 'plain'
      ? createManagedMachinePresetAcquireOverrideV1({ presetId, mode, projection, launchName: 'Member container' })
      : createManagedMachinePresetAcquireOverrideV1({ presetId, mode, projection, launchName: 'Member container',
        accountId: 'member', accountKey: memberKey, randomBytes });
    expect(override).not.toBeNull();
    if (!override) return;
    const opened = mode === 'plain'
      ? openManagedMachinePresetContentV1({ presetId, mode, content: override.content })
      : openManagedMachinePresetContentV1({ presetId, mode, content: override.content,
        recipients: sealed.recipients, accountId: 'member', accountKey: memberKey });
    expect(opened).toMatchObject({ launch: { name: 'Member container' }, authorEffectReview: effectReview });
    expect(opened).not.toHaveProperty('reviewedFacts');
    expect(resolveManagedMachinePresetAcquireOverrideV1({ baseContent: { ...content, authorEffectReview: effectReview },
      overrideContent: opened })).toEqual({ launchName: 'Member container' });
    expect(resolveManagedMachinePresetAcquireOverrideV1({ baseContent: { ...content, authorEffectReview: effectReview },
      overrideContent: { ...opened, authorEffectReview: { ...effectReview, reviewedEffectDigest: 'b'.repeat(64) } } })).toBeNull();
    const operational = replaceManagedMachinePresetLaunchNameV1({ ...auth, content: approved,
      launchName: content.launch.name, reviewedFacts });
    expect(openManagedMachinePresetContentV1({ ...auth, content: operational }))
      .toMatchObject({ reviewedFacts, authorEffectReview: effectReview });
    expect(() => sealManagedMachinePresetContentV1({ presetId, mode: 'plain',
      content: { ...content, authorEffectReview: effectReview } })).toThrow('managed_preset_author_effect_review_forbidden');
    const authorProjection = projectManagedMachinePresetForRecipientV1({ content: approved,
      recipients: sealed.recipients, recipientAccountId: 'author' });
    const replacement = { ...content, launch: { ...content.launch, choices: { image: 'new-source' } } };
    if (mode === 'plain') {
      const replaced = managedPresetContent.replaceManagedMachinePresetAuthorContentV1({
        presetId, mode, projection: authorProjection, content: replacement,
      });
      expect(replaced).not.toBeNull();
      expect(openManagedMachinePresetContentV1({ presetId, mode, content: replaced?.content }))
        .toEqual(replacement);
    } else {
      const author = await enrollPresetRecipient(homeId, 'author', 42);
      const member = await enrollPresetRecipient(homeId, 'member', 43);
      const replaced = await managedPresetContent.replaceManagedMachinePresetAuthorContentV1({
        presetId, mode, homeId, projection: authorProjection, content: replacement,
        accountId: 'author', accountKey: authorKey, randomBytes, owner: { kind: 'team', teamId: 'team-1' },
        readXWingPublicKey: async () => author.recipient.publicKey, recipientCensus: [author.census, member.census],
      });
      if (!replaced) throw new Error('Expected the current preset replacement');
      await expect(openCurrentPreset(presetId, replaced, author)).resolves.toEqual(replacement);
    }
  });

  it('keeps Setup Retry facts encrypted under the existing snapshot key and refuses a wrong-mode rewrite', async () => {
    const accountKey = new Uint8Array(32).fill(71);
    const randomBytes = randomBytesFactory(10);
    const sealed = await sealHistoricalPresetFixture({ presetId: 'bound-setup', mode: 'e2ee', content,
      recipientCensus: [recipientCensus('owner', accountKey)], randomBytes });
    const sourceFacts = { 'private-source': { pendingScripts: [1] } };
    const rewritten = replaceManagedMachinePresetLaunchNameV1({ presetId: 'bound-setup', mode: 'e2ee',
      content: sealed.content, recipients: sealed.recipients, accountId: 'owner', accountKey,
      launchName: content.launch.name, setupSourceFacts: sourceFacts, randomBytes });
    expect(rewritten?.t).toBe('encrypted');
    expect(JSON.stringify(rewritten)).not.toContain('private-source');
    expect(openManagedMachinePresetContentV1({ presetId: 'bound-setup', mode: 'e2ee', content: rewritten,
      recipients: sealed.recipients, accountId: 'owner', accountKey })).toMatchObject({ setupSourceFacts: sourceFacts });
    expect(replaceManagedMachinePresetLaunchNameV1({ presetId: 'bound-setup', mode: 'plain',
      content: sealed.content, launchName: content.launch.name, setupSourceFacts: sourceFacts })).toBeNull();
    expect(() => sealManagedMachinePresetContentV1({ presetId: 'author', mode: 'plain',
      content: { ...content, setupSourceFacts: sourceFacts } })).toThrow();
  });

  it('requires at least one private preset body alongside its name', () => {
    expect(ManagedMachinePresetContentV1Schema.safeParse({ v: 1, name: 'empty' }).success).toBe(false);
  });

  it('migrates a full retained preset body across Account modes without passing daemon fields through fresh author sealing', async () => {
    const transition = Reflect.get(managedPresetContent, 'transitionManagedMachinePresetContentEncryptionModeV1');
    expect(transition).toBeTypeOf('function');
    if (typeof transition !== 'function') return;

    const snapshot = ManagedMachinePresetContentV1Schema.parse({
      ...content,
      enrollmentIdentity: {
        kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server',
        adminAccessAtCreation: 'ask', administrator: { username: 'private-migration-admin' },
      },
      reviewedFacts,
      setupSourceFacts: { 'private-source': { pendingScripts: [1] } },
      nativeResult: {
        kind: 'bound',
        resource: {
          contributionRef: content.launch.provider, schemaVersion: content.launch.schemaVersion,
          value: { namespace: 'private-migration-namespace', transport: 'private-migration-transport', backendId: 'private-migration-id' },
        },
      },
      observation: {
        observedAt: 123, availability: 'present', power: 'running',
        size: { cpuCores: 8 },
        nativeCause: { localCause: 'native_command_failed', command: 'create', exitCode: 1, stderr: '/private/migration/stderr' },
      },
      nativeControlResult: { kind: 'power', intent: 'start', result: { kind: 'confirmed' } },
      resize: { cpuCores: 16 },
    });
    const targetSecret = new Uint8Array(32).fill(81);
    const currentRecipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(82));
    const targetAccountRecipient = { recipientAccountId: 'owner', publicKey: currentRecipient.publicKey,
      bindingFingerprint: computeContentPublicKeyFingerprint(currentRecipient.publicKey) };
    const kem = await loadXWingDraft11();
    const openTargetKey = (encoded: string) => {
      const envelope = decodeBase64(encoded);
      return openEncryptedDataKeyEnvelopeV1({ envelope, recipient: currentRecipient, purpose: 'machine-preset', kem });
    };
    const encrypted = await transition({
      presetId: 'preset-mode-transition', fromMode: 'plain', toMode: 'e2ee',
      source: { content: { t: 'plain', v: snapshot }, recipientEnvelope: null },
      accountId: 'owner', targetContentPublicKey: tweetnacl.box.keyPair.fromSecretKey(targetSecret).publicKey,
      targetAccountRecipient, randomBytes: randomBytesFactory(520),
    });
    expect(encrypted).not.toBeNull();
    expect(encrypted?.recipients).toHaveLength(1);
    expect(encrypted?.recipients[0]?.accountId).toBe('owner');
    expect(JSON.stringify(encrypted?.content)).not.toContain('private-migration-admin');
    {
      const envelope = decodeBase64(encrypted?.recipients[0]?.envelope.encryptedDataKey ?? '');
      expect(readEncryptedDataKeyEnvelopeV1Tag(envelope))
        .toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
      expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: targetSecret })).toBeNull();
    }

    const sourceDataKey = openTargetKey(encrypted?.recipients[0]?.envelope.encryptedDataKey ?? '');
    if (!sourceDataKey || !encrypted) throw new Error('Expected source data key');
    expect(await transition({
      presetId: 'preset-mode-transition', fromMode: 'e2ee', toMode: 'plain',
      source: { content: encrypted.content, recipientEnvelope: encrypted.recipients[0]!.envelope },
      sourceDataKey: new Uint8Array(sourceDataKey.length).fill(99),
    })).toBeNull();
    expect(await transition({
      presetId: 'preset-mode-transition', fromMode: 'e2ee', toMode: 'plain',
      source: { content: encrypted.content, recipientEnvelope: encrypted.recipients[0]!.envelope },
      sourceDataKey,
    })).toEqual({ content: { t: 'plain', v: snapshot }, recipients: [] });
    const rotated = await transition({
      presetId: 'preset-mode-transition', fromMode: 'plain', toMode: 'e2ee',
      source: { content: { t: 'plain', v: snapshot }, recipientEnvelope: null },
      accountId: 'owner', targetContentPublicKey: tweetnacl.box.keyPair.fromSecretKey(targetSecret).publicKey,
      targetAccountRecipient, randomBytes: randomBytesFactory(530),
    });
    const rotatedKey = rotated && openTargetKey(rotated.recipients[0]?.envelope.encryptedDataKey ?? '');
    expect(rotatedKey).not.toBeNull();
    expect(rotatedKey).not.toEqual(sourceDataKey);
  });

  it('seals retained native facts without inventing a historical admission review', async () => {
    const owner = await enrollPresetRecipient(homeId, 'owner', 84);
    const retained = { ...content, nativeResult: { kind: 'bound', resource: {
      contributionRef: content.launch.provider, schemaVersion: content.launch.schemaVersion,
      value: { instance: 'retained-private-native' },
    } }, observation: { observedAt: 123, availability: 'present', power: 'running' } };
    const source = { content: { t: 'plain', v: retained }, recipientEnvelope: null };
    const encrypted = await transitionManagedMachinePresetContentEncryptionModeV1({
      presetId: 'legacy-without-review', fromMode: 'plain', toMode: 'e2ee', source,
      accountId: 'owner', targetContentPublicKey: tweetnacl.box.keyPair.fromSecretKey(owner.classicalKey).publicKey,
      targetAccountRecipient: transitionRecipient(owner),
      randomBytes: randomBytesFactory(61),
    });
    expect(encrypted).not.toBeNull();
    if (!encrypted) throw new Error('Expected retained native seal');
    expect(JSON.stringify(encrypted)).not.toContain('retained-private-native');
    await expect(openCurrentPreset('legacy-without-review', encrypted, owner)).resolves.toEqual(retained);
    await expect(transitionManagedMachinePresetContentEncryptionModeV1({
      presetId: 'legacy-without-review', fromMode: 'plain', toMode: 'plain', source,
    })).resolves.toEqual({ content: source.content, recipients: [] });
    expect(() => sealManagedMachinePresetContentV1({ presetId: 'legacy-without-review', mode: 'plain', content: retained }))
      .toThrow('managed_preset_author_native_result_forbidden');
  });
  it('rewrites promoted Saved Secret references through the private content owner without losing a retained snapshot', async () => {
    const transition = Reflect.get(managedPresetContent, 'transitionManagedMachinePresetContentEncryptionModeV1');
    expect(transition).toBeTypeOf('function');
    if (typeof transition !== 'function') return;

    const rewrites = [{ personalSecretId: 'personal-token', resourceId: 'shared-token', resourceRevision: 1 }];
    const source = ManagedMachinePresetContentV1Schema.parse({
      ...content,
      setup: {
        ...content.setup,
        secretRefs: {
          v: 1,
          bindings: {
            TOKEN: { ref: 'personal-token' },
            UNTOUCHED: { ref: 'personal-unmapped' },
          },
        },
      },
    });
    const rewrittenSource = rewriteManagedMachinePresetSavedSecretReferencesV1({ content: source, rewrites });
    const expectedSource = ManagedMachinePresetContentV1Schema.parse({
      ...source,
      setup: {
        ...source.setup,
        secretRefs: {
          v: 1,
          bindings: {
            TOKEN: { ref: 'happier:shared-secret:v1:shared-token', revision: 1 },
            UNTOUCHED: { ref: 'personal-unmapped' },
          },
        },
      },
    });
    expect(rewrittenSource).toEqual(expectedSource);
    expect(rewriteManagedMachinePresetSavedSecretReferencesV1({
      content: source,
      rewrites: [{ personalSecretId: 'personal-token', resourceId: 'shared-token', resourceRevision: 0 }],
    })).toBeNull();

    const ownerSecret = new Uint8Array(32).fill(82);
    const formerSecret = new Uint8Array(32).fill(83);
    const owner = await enrollPresetRecipient(homeId, 'owner', 82);
    const newMember = await enrollPresetRecipient(homeId, 'new', 84);
    const preparation = { enabled: true as const };
    const prepared = {
      operationId: 'promotion-prepare',
      binding: {
        configuration: { launch: { provider: source.launch!.provider, schemaVersion: source.launch!.schemaVersion,
          choices: source.launch!.choices }, setup: source.setup },
        machineId: 'prepare-host', cliIdentity: 'home-payload:0.3:promotion',
        credentialConfigurations: [],
      },
      status: 'building' as const,
    };
    const initialSourceWrite = await sealHistoricalPresetFixture({
      presetId: 'preset-promoted-source',
      mode: 'e2ee',
      content: { ...source, preparation },
      teamId: 'team-1',
      recipientCensus: [recipientCensus('owner', ownerSecret), recipientCensus('former', formerSecret)],
      randomBytes: randomBytesFactory(540),
    });
    const retainedSourceWrite = replaceManagedMachinePresetPreparationV1({
      presetId: 'preset-promoted-source', mode: 'e2ee', content: initialSourceWrite.content,
      recipients: initialSourceWrite.recipients, accountId: 'owner', accountKey: ownerSecret,
      expectedOperationId: null, prepared, randomBytes: randomBytesFactory(541),
    });
    if (!retainedSourceWrite) throw new Error('Expected retained source fixture');
    const sourceRewrite = await createManagedMachinePresetSavedSecretSourceReferenceRewriteV1({
      presetId: 'preset-promoted-source', mode: 'e2ee',
      projection: projectManagedMachinePresetForRecipientV1({ content: retainedSourceWrite.content,
        recipients: initialSourceWrite.recipients, recipientAccountId: 'owner' }),
      accountId: 'owner', accountKey: ownerSecret, homeId, rewrites,
      readXWingPublicKey: async () => owner.recipient.publicKey, recipientCensus: [{ ...owner.census, envelopeStatus: 'prepared' }, newMember.census],
      randomBytes: randomBytesFactory(542),
    });
    if (!sourceRewrite) throw new Error('Expected a resealed source preset');
    await expect(openCurrentPreset('preset-promoted-source', sourceRewrite, owner))
      .resolves.toEqual({ ...expectedSource, preparation, prepared });
    await expect(openCurrentPreset('preset-promoted-source', sourceRewrite, newMember))
      .resolves.toEqual({ ...expectedSource, preparation, prepared });
    expect(openManagedMachinePresetContentV1({
      presetId: 'preset-promoted-source', mode: 'e2ee', content: sourceRewrite?.content,
      recipients: initialSourceWrite.recipients, accountId: 'former', accountKey: formerSecret,
    })).toBeNull();

    const retained = ManagedMachinePresetContentV1Schema.parse({
      ...source,
      enrollmentIdentity: {
        kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server',
        adminAccessAtCreation: 'ask', administrator: { username: 'private-promotion-admin' },
      },
      reviewedFacts: {
        ...reviewedFacts,
        launch: source.launch,
      },
      nativeResult: {
        kind: 'bound',
        resource: {
          contributionRef: source.launch.provider, schemaVersion: source.launch.schemaVersion,
          value: { namespace: 'private-promotion-namespace', transport: 'private-promotion-transport', backendId: 'private-promotion-id' },
        },
      },
      observation: {
        observedAt: 456, availability: 'present', power: 'running', size: { cpuCores: 8 },
        nativeCause: { localCause: 'native_command_failed', command: 'create', exitCode: 1, stderr: '/private/promotion/stderr' },
      },
      nativeControlResult: { kind: 'power', intent: 'start', result: { kind: 'confirmed' } },
      resize: { cpuCores: 16 },
    });
    const storedSnapshot = await transition({
      presetId: 'preset-promoted-snapshot', fromMode: 'plain', toMode: 'e2ee',
      source: { content: { t: 'plain', v: retained }, recipientEnvelope: null },
      accountId: 'owner', targetContentPublicKey: tweetnacl.box.keyPair.fromSecretKey(owner.classicalKey).publicKey,
      targetAccountRecipient: transitionRecipient(owner),
      randomBytes: randomBytesFactory(550),
    });
    if (!storedSnapshot) throw new Error('Expected encrypted retained snapshot');
    const snapshotKey = await openPresetDataKey(owner)(storedSnapshot.recipients[0]!.envelope.encryptedDataKey);
    if (!snapshotKey) throw new Error('Expected the retained snapshot key');
    const historicalRecipients = wrapHistoricalPresetDataKey(
      snapshotKey, [recipientCensus('owner', ownerSecret)], randomBytesFactory(555),
    );
    snapshotKey.fill(0);
    const projection = projectManagedMachinePresetForRecipientV1({
      content: storedSnapshot.content, recipients: historicalRecipients, recipientAccountId: 'owner',
    });
    const rewrittenSnapshot = createManagedMachinePresetSavedSecretReferenceRewriteV1({
      presetId: 'preset-promoted-snapshot', mode: 'e2ee', projection,
      accountId: 'owner', accountKey: ownerSecret, rewrites, randomBytes: randomBytesFactory(560),
    });
    expect(rewrittenSnapshot).not.toBeNull();
    expect(createManagedMachinePresetSavedSecretReferenceRewriteV1({
      presetId: 'preset-promoted-snapshot', mode: 'e2ee', projection,
      accountId: 'owner', accountKey: formerSecret, rewrites, randomBytes: randomBytesFactory(570),
    })).toBeNull();
    expect(openManagedMachinePresetContentV1({
      presetId: 'preset-promoted-snapshot', mode: 'e2ee', content: rewrittenSnapshot?.content,
      recipients: historicalRecipients, accountId: 'owner', accountKey: ownerSecret,
    })).toEqual({ ...retained, setup: expectedSource.setup });
  });

  it('seals an acquire-only enrollment identity override and rejects every other private drift', async () => {
    const enrollmentIdentity = {
      kind: 'dedicatedDaemonUser' as const,
      username: 'happier' as const,
      serviceMode: 'user' as const,
      role: 'server' as const,
      adminAccessAtCreation: 'ask' as const,
      administrator: { username: 'private-admin-user' },
    };

    expect(ManagedMachinePresetContentV1Schema.safeParse({ ...content, enrollmentIdentity }).success).toBe(true);
    const ownerSecret = new Uint8Array(32).fill(78);
    const sealed = await sealHistoricalPresetFixture({
      presetId: 'preset-enrollment-identity',
      mode: 'e2ee',
      content,
      recipientCensus: [recipientCensus('owner', ownerSecret)],
      randomBytes: randomBytesFactory(430),
    });
    expect(() => sealManagedMachinePresetContentV1({
      presetId: 'preset-enrollment-identity',
      mode: 'e2ee',
      content: { ...content, enrollmentIdentity },
      recipientCensus: [recipientCensus('owner', ownerSecret)],
      randomBytes: randomBytesFactory(440),
    })).toThrow('managed_preset_author_enrollment_identity_forbidden');

    const projection = projectManagedMachinePresetForRecipientV1({
      content: sealed.content,
      recipients: sealed.recipients,
      recipientAccountId: 'owner',
    });
    const override = createManagedMachinePresetEnrollmentIdentityOverrideV1({
      presetId: 'preset-enrollment-identity',
      mode: 'e2ee',
      projection,
      accountId: 'owner',
      accountKey: ownerSecret,
      enrollmentIdentity,
      randomBytes: randomBytesFactory(450),
    });
    expect(override).not.toBeNull();
    expect(JSON.stringify(override)).not.toContain('private-admin-user');
    if (override === null) throw new Error('Expected encrypted enrollment-identity override');

    const baseContent = openManagedMachinePresetContentV1({
      presetId: 'preset-enrollment-identity', mode: 'e2ee', content: sealed.content, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret,
    });
    const overrideContent = openManagedMachinePresetContentV1({
      presetId: 'preset-enrollment-identity', mode: 'e2ee', content: override.content, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret,
    });
    expect(overrideContent).toEqual({ ...content, enrollmentIdentity });
    expect(resolveManagedMachinePresetEnrollmentIdentityOverrideV1({ baseContent, overrideContent })).toEqual(enrollmentIdentity);
    expect(resolveManagedMachinePresetEnrollmentIdentityOverrideV1({
      baseContent,
      overrideContent: { ...overrideContent!, launch: { ...overrideContent!.launch!, name: 'not permitted' } },
    })).toBeNull();

    const plain = sealManagedMachinePresetContentV1({
      presetId: 'preset-enrollment-identity-plain', mode: 'plain', content,
    });
    const plainProjection = projectManagedMachinePresetForRecipientV1({
      content: plain.content, recipients: plain.recipients, recipientAccountId: 'owner',
    });
    expect(createManagedMachinePresetEnrollmentIdentityOverrideV1({
      presetId: 'preset-enrollment-identity-plain', mode: 'plain', projection: plainProjection, enrollmentIdentity,
    })).toEqual({ content: { t: 'plain', v: { ...content, enrollmentIdentity } } });
  });

  it('composes private acquire name and enrollment identity in one same-DEK carrier', async () => {
    const ownerSecret = new Uint8Array(32).fill(79);
    const enrollmentIdentity = {
      kind: 'dedicatedDaemonUser' as const,
      username: 'happier' as const,
      serviceMode: 'user' as const,
      role: 'deployTarget' as const,
      adminAccessAtCreation: 'ask' as const,
      administrator: { username: 'private-combined-admin' },
    };
    const sealed = await sealHistoricalPresetFixture({
      presetId: 'preset-combined-acquire-override', mode: 'e2ee', content,
      recipientCensus: [recipientCensus('owner', ownerSecret)], randomBytes: randomBytesFactory(460),
    });
    const projection = projectManagedMachinePresetForRecipientV1({
      content: sealed.content, recipients: sealed.recipients, recipientAccountId: 'owner',
    });
    const override = createManagedMachinePresetAcquireOverrideV1({
      presetId: 'preset-combined-acquire-override', mode: 'e2ee', projection,
      accountId: 'owner', accountKey: ownerSecret,
      launchName: 'private combined name', enrollmentIdentity, randomBytes: randomBytesFactory(470),
    });
    expect(override).not.toBeNull();
    expect(JSON.stringify(override)).not.toContain('private-combined-admin');
    if (override === null) throw new Error('Expected combined acquire override');
    const baseContent = openManagedMachinePresetContentV1({
      presetId: 'preset-combined-acquire-override', mode: 'e2ee', content: sealed.content, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret,
    });
    const overrideContent = openManagedMachinePresetContentV1({
      presetId: 'preset-combined-acquire-override', mode: 'e2ee', content: override.content, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret,
    });
    expect(resolveManagedMachinePresetAcquireOverrideV1({ baseContent, overrideContent })).toEqual({
      launchName: 'private combined name', enrollmentIdentity,
    });
    expect(resolveManagedMachinePresetAcquireOverrideV1({
      baseContent,
      overrideContent: { ...overrideContent!, setup: { scripts: [{ body: 'not permitted', affects: 'none' }] } },
    })).toBeNull();

    // A cloud computer the Home provides has no launch. Its start sends the content as it was saved.
    const provided = { v: 1 as const, name: 'Cloud computer', funding: { kind: 'home' as const, size: 'small' as const } };
    expect(resolveManagedMachinePresetAcquireOverrideV1({ baseContent: provided, overrideContent: provided })).toEqual({});
    expect(resolveManagedMachinePresetAcquireOverrideV1({ baseContent: provided,
      overrideContent: { ...provided, funding: { kind: 'home', size: 'xlarge' } } })).toBeNull();

    const setupOnly = { v: 1 as const, name: 'Setup only', setup: content.setup };
    const plainProjection = projectManagedMachinePresetForRecipientV1({
      content: { t: 'plain', v: setupOnly }, recipients: [], recipientAccountId: 'owner',
    });
    expect(createManagedMachinePresetAcquireOverrideV1({
      presetId: 'preset-identity-only', mode: 'plain', projection: plainProjection, enrollmentIdentity,
    })).toEqual({ content: { t: 'plain', v: { ...setupOnly, enrollmentIdentity } } });
  });

  it('round-trips plain preset content without recipient envelopes', () => {
    const sealed = sealManagedMachinePresetContentV1({
      presetId: 'preset-plain',
      mode: 'plain',
      content,
    });

    expect(sealed).toEqual({
      content: { t: 'plain', v: content },
      recipients: [],
    });
    expect(openManagedMachinePresetContentV1({
      presetId: 'preset-plain',
      mode: 'plain',
      content: sealed.content,
    })).toEqual(content);
  });

  it('authenticates a daemon launch-name overlay and reseals under the existing DEK only', async () => {
    const ownerSecret = new Uint8Array(32).fill(71);
    const sealed = await sealHistoricalPresetFixture({
      presetId: 'preset-daemon-overlay',
      mode: 'e2ee',
      content,
      recipientCensus: [recipientCensus('owner', ownerSecret)],
      randomBytes: randomBytesFactory(110),
    });

    const updated = replaceManagedMachinePresetLaunchNameV1({
      presetId: 'preset-daemon-overlay',
      mode: 'e2ee',
      content: sealed.content,
      recipients: sealed.recipients,
      accountId: 'owner',
      accountKey: ownerSecret,
      launchName: 'Bootstrap retry name',
      randomBytes: randomBytesFactory(140),
    });

    const admittedDataKey = openEncryptedDataKeyEnvelopeV1({
      envelope: decodeBase64(sealed.recipients[0]!.envelope.encryptedDataKey),
      recipientSecretKeyOrSeed: ownerSecret,
    });
    if (!admittedDataKey) throw new Error('Expected the fixture recipient to open the existing DEK');
    try {
      expect(replaceManagedMachinePresetLaunchNameV1({
        presetId: 'preset-daemon-overlay',
        mode: 'e2ee',
        content: sealed.content,
        dataKey: admittedDataKey,
        launchName: 'Bootstrap retry name',
        randomBytes: randomBytesFactory(140),
      })).toEqual(updated);
    } finally { admittedDataKey.fill(0); }

    expect(updated).not.toBeNull();
    expect(updated).not.toEqual(sealed.content);
    expect(openManagedMachinePresetContentV1({
      presetId: 'preset-daemon-overlay',
      mode: 'e2ee',
      content: updated,
      recipients: sealed.recipients,
      accountId: 'owner',
      accountKey: ownerSecret,
    })).toEqual({
      ...content,
      launch: { ...content.launch, name: 'Bootstrap retry name' },
    });
    expect(openManagedMachinePresetContentV1({
      presetId: 'preset-daemon-overlay',
      mode: 'e2ee',
      content: sealed.content,
      recipients: sealed.recipients,
      accountId: 'owner',
      accountKey: ownerSecret,
    })).toEqual(content);
    expect(replaceManagedMachinePresetLaunchNameV1({
      presetId: 'wrong-preset',
      mode: 'e2ee',
      content: sealed.content,
      recipients: sealed.recipients,
      accountId: 'owner',
      accountKey: ownerSecret,
      launchName: 'Bootstrap retry name',
      randomBytes: randomBytesFactory(150),
    })).toBeNull();
    expect(replaceManagedMachinePresetLaunchNameV1({
      presetId: 'preset-daemon-overlay',
      mode: 'e2ee',
      content: sealed.content,
      recipients: sealed.recipients,
      accountId: 'owner',
      accountKey: new Uint8Array(32).fill(72),
      launchName: 'Bootstrap retry name',
      randomBytes: randomBytesFactory(160),
    })).toBeNull();
    expect(replaceManagedMachinePresetLaunchNameV1({
      presetId: 'preset-daemon-overlay',
      mode: 'e2ee',
      content: sealed.content,
      recipients: sealed.recipients,
      accountId: 'owner',
      accountKey: ownerSecret,
      launchName: content.launch.name,
      randomBytes: randomBytesFactory(170),
    })).toEqual(sealed.content);

    const plain = sealManagedMachinePresetContentV1({
      presetId: 'preset-daemon-overlay-plain',
      mode: 'plain',
      content,
    });
    expect(replaceManagedMachinePresetLaunchNameV1({
      presetId: 'preset-daemon-overlay-plain',
      mode: 'plain',
      content: plain.content,
      launchName: 'Plain bootstrap retry name',
    })).toEqual({
      t: 'plain',
      v: { ...content, launch: { ...content.launch, name: 'Plain bootstrap retry name' } },
    });
  });

  it('seals an acquire-only launch override and immutable daemon review under the existing DEK', async () => {
    const ownerSecret = new Uint8Array(32).fill(73);
    const reviewedFactsForRequestedName = ManagedConfigurationFactsV1Schema.parse({
      ...reviewedFacts,
      launch: { ...reviewedFacts.launch, name: 'Requested private name' },
    });
    expect(() => sealManagedMachinePresetContentV1({
      presetId: 'preset-admitted-snapshot',
      mode: 'e2ee',
      content: { ...content, reviewedFacts },
      recipientCensus: [recipientCensus('owner', ownerSecret)],
      randomBytes: randomBytesFactory(190),
    })).toThrow('managed_preset_author_reviewed_facts_forbidden');

    const sealed = await sealHistoricalPresetFixture({
      presetId: 'preset-admitted-snapshot',
      mode: 'e2ee',
      content,
      recipientCensus: [recipientCensus('owner', ownerSecret)],
      randomBytes: randomBytesFactory(200),
    });
    const projection = projectManagedMachinePresetForRecipientV1({
      content: sealed.content,
      recipients: sealed.recipients,
      recipientAccountId: 'owner',
    });
    expect(projection.recipientEnvelope).not.toBeNull();
    expect(openManagedMachinePresetRecipientProjectionV1({
      presetId: 'preset-admitted-snapshot', mode: 'e2ee', projection,
      accountId: 'owner', accountKey: ownerSecret,
    })).toEqual(content);
    expect(replaceManagedMachinePresetLaunchNameV1({
      presetId: 'preset-admitted-snapshot', mode: 'e2ee', content: projection.content,
      recipients: [{ accountId: 'owner', envelope: projection.recipientEnvelope! }],
      accountId: 'owner', accountKey: ownerSecret, launchName: 'Requested private name', randomBytes: randomBytesFactory(205),
    })).not.toBeNull();
    const override = createManagedMachinePresetLaunchNameOverrideV1({
      presetId: 'preset-admitted-snapshot',
      mode: 'e2ee',
      projection,
      accountId: 'owner',
      accountKey: ownerSecret,
      launchName: 'Requested private name',
      randomBytes: randomBytesFactory(210),
    });

    expect(override).not.toBeNull();
    expect(readManagedMachinePresetContentOverrideForModeV1({ mode: 'e2ee', override })).toEqual(override);
    expect(readManagedMachinePresetLaunchNameOverrideForModeV1({ mode: 'e2ee', override })).toEqual(override);
    expect(readManagedMachinePresetLaunchNameOverrideForModeV1({ mode: 'plain', override })).toBeNull();
    if (override === null) throw new Error('Expected encrypted acquire name override');
    const baseContent = openManagedMachinePresetContentV1({
      presetId: 'preset-admitted-snapshot', mode: 'e2ee', content: sealed.content, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret,
    });
    const overrideContent = openManagedMachinePresetContentV1({
      presetId: 'preset-admitted-snapshot', mode: 'e2ee', content: override.content, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret,
    });
    expect(resolveManagedMachinePresetLaunchNameOverrideV1({ baseContent, overrideContent }))
      .toBe('Requested private name');
    expect(resolveManagedMachinePresetLaunchNameOverrideV1({
      baseContent,
      overrideContent: { ...overrideContent!, controllerDisplayName: 'Not permitted' },
    })).toBeNull();

    const admitted = replaceManagedMachinePresetLaunchNameV1({
      presetId: 'preset-admitted-snapshot',
      mode: 'e2ee',
      content: override.content,
      recipients: sealed.recipients,
      accountId: 'owner',
      accountKey: ownerSecret,
      launchName: 'Requested private name',
      reviewedFacts: reviewedFactsForRequestedName,
      randomBytes: randomBytesFactory(220),
    });
    expect(admitted).not.toBeNull();
    expect(openManagedMachinePresetContentV1({
      presetId: 'preset-admitted-snapshot', mode: 'e2ee', content: admitted, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret,
    })).toEqual({
      ...content,
      launch: { ...content.launch, name: 'Requested private name' },
      reviewedFacts: reviewedFactsForRequestedName,
    });
    expect(replaceManagedMachinePresetLaunchNameV1({
      presetId: 'preset-admitted-snapshot',
      mode: 'e2ee',
      content: admitted,
      recipients: sealed.recipients,
      accountId: 'owner',
      accountKey: ownerSecret,
      launchName: 'Requested private name',
      reviewedFacts: reviewedFactsForRequestedName,
      randomBytes: randomBytesFactory(230),
    })).toEqual(admitted);
    expect(replaceManagedMachinePresetLaunchNameV1({
      presetId: 'preset-admitted-snapshot',
      mode: 'e2ee',
      content: override.content,
      recipients: sealed.recipients,
      accountId: 'owner',
      accountKey: ownerSecret,
      launchName: 'Requested private name',
      reviewedFacts,
      randomBytes: randomBytesFactory(240),
    })).toBeNull();
  });

  it('keeps a provider-native result in the admitted sealed snapshot and binds it to the reviewed launch', async () => {
    const ownerSecret = new Uint8Array(32).fill(75);
    const sealed = await sealHistoricalPresetFixture({
      presetId: 'preset-private-native-result',
      mode: 'e2ee',
      content,
      recipientCensus: [recipientCensus('owner', ownerSecret)],
      randomBytes: randomBytesFactory(280),
    });
    const nativeResult = {
      kind: 'bound' as const,
      resource: {
        contributionRef: content.launch.provider,
        schemaVersion: content.launch.schemaVersion,
        value: { namespace: 'private-team-namespace', transport: 'private-transport', backendId: 'private-backend-id' },
      },
    };
    const observation = {
      observedAt: 123,
      availability: 'present' as const,
      power: 'running' as const,
      size: { cpuCores: 8, memoryBytes: 34_359_738_368 },
      prices: [{ amount: '12.34', currency: 'USD', unit: 'month', source: 'private-plan', observedAt: 123 }],
      nativeCause: { localCause: 'native_command_failed' as const, command: 'create' as const,
        exitCode: 1, stderr: '/private/namespace/backend' },
    };
    const snapshot = replaceManagedMachinePresetLaunchNameV1({
      presetId: 'preset-private-native-result', mode: 'e2ee', content: sealed.content, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret, launchName: content.launch.name,
      reviewedFacts, nativeResult, observation, randomBytes: randomBytesFactory(290),
    });
    expect(snapshot).not.toBeNull();
    expect(JSON.stringify(snapshot)).not.toContain('private-backend-id');
    expect(JSON.stringify(snapshot)).not.toContain('/private/namespace/backend');
    expect(openManagedMachinePresetContentV1({
      presetId: 'preset-private-native-result', mode: 'e2ee', content: snapshot, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret,
    })).toEqual({ ...content, reviewedFacts, nativeResult, observation });
    expect(replaceManagedMachinePresetLaunchNameV1({
      presetId: 'preset-private-native-result', mode: 'e2ee', content: snapshot, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret, launchName: content.launch.name,
      reviewedFacts, nativeResult, observation, randomBytes: randomBytesFactory(300),
    })).toEqual(snapshot);
    expect(replaceManagedMachinePresetLaunchNameV1({
      presetId: 'preset-private-native-result', mode: 'e2ee', content: sealed.content, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret, launchName: content.launch.name,
      reviewedFacts,
      nativeResult: { ...nativeResult, resource: { ...nativeResult.resource,
        contributionRef: { pluginId: 'other.compute', localId: 'vm' } } },
      randomBytes: randomBytesFactory(310),
    })).toBeNull();
    expect(() => sealManagedMachinePresetContentV1({
      presetId: 'preset-private-native-result', mode: 'e2ee', content: { ...content, reviewedFacts, nativeResult },
      recipientCensus: [recipientCensus('owner', ownerSecret)], randomBytes: randomBytesFactory(320),
    })).toThrow('managed_preset_author_native_result_forbidden');
    expect(() => sealManagedMachinePresetContentV1({
      presetId: 'preset-private-native-result', mode: 'e2ee', content: { ...content, reviewedFacts, observation },
      recipientCensus: [recipientCensus('owner', ownerSecret)], randomBytes: randomBytesFactory(330),
    })).toThrow('managed_preset_author_observation_forbidden');
  });

  it('advertises the provider control result while preserving the received wire value', () => {
    const schema = managedPresetContent.ManagedMachinePresetNativeControlResultV1Schema;
    const result = { kind: 'rebuild', result: { kind: 'refused', code: '  provider_refused  ' } };
    const extra = { ...result, result: { ...result.result, undeclared: true } };
    const validate = compileActionInputJsonSchema(zodSchemaToJsonSchemaObject(schema));

    expect(validate(result)).toBe(true);
    expect(validate(extra)).toBe(false);
    expect(schema.parse(result)).toEqual(result);
    expect(schema.safeParse(extra).success).toBe(false);
  });

  it('keeps full provider control outcomes in the sealed snapshot and binds control references to the reviewed launch', async () => {
    const ownerSecret = new Uint8Array(32).fill(77);
    const sealed = await sealHistoricalPresetFixture({
      presetId: 'preset-private-control-result',
      mode: 'e2ee',
      content,
      recipientCensus: [recipientCensus('owner', ownerSecret)],
      randomBytes: randomBytesFactory(380),
    });
    const nativeControlResult = {
      kind: 'rebuild' as const,
      result: {
        kind: 'bound' as const,
        resource: {
          contributionRef: content.launch.provider,
          schemaVersion: content.launch.schemaVersion,
          value: { namespace: 'private-rebuild-namespace', transport: 'private-rebuild-transport', backendId: 'private-rebuild-id' },
        },
      },
    };
    expect(replaceManagedMachinePresetLaunchNameV1({
      presetId: 'preset-private-control-result-plain', mode: 'plain', content: { t: 'plain', v: content },
      launchName: content.launch.name, reviewedFacts, nativeControlResult,
    })).toEqual({ t: 'plain', v: { ...content, reviewedFacts, nativeControlResult } });
    const snapshot = replaceManagedMachinePresetLaunchNameV1({
      presetId: 'preset-private-control-result', mode: 'e2ee', content: sealed.content, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret, launchName: content.launch.name,
      reviewedFacts, nativeControlResult, randomBytes: randomBytesFactory(390),
    });
    expect(snapshot).not.toBeNull();
    expect(JSON.stringify(snapshot)).not.toContain('private-rebuild-id');
    expect(openManagedMachinePresetContentV1({
      presetId: 'preset-private-control-result', mode: 'e2ee', content: snapshot, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret,
    })).toEqual({ ...content, reviewedFacts, nativeControlResult });

    const diagnosticControlResult = {
      kind: 'rebuild' as const,
      result: {
        kind: 'unknown' as const,
        recovery: { reference: 'private-rebuild-reference', reason: 'native_result_unknown', consoleUrl: 'https://private-console.example/rebuild' },
        nativeCause: { localCause: 'native_command_failed' as const, command: 'restart' as const,
          exitCode: 1, stderr: '/private/rebuild/diagnostic' },
      },
    };
    const diagnosticSnapshot = replaceManagedMachinePresetLaunchNameV1({
      presetId: 'preset-private-control-result', mode: 'e2ee', content: snapshot, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret, launchName: content.launch.name,
      reviewedFacts, nativeControlResult: diagnosticControlResult, randomBytes: randomBytesFactory(400),
    });
    expect(JSON.stringify(diagnosticSnapshot)).not.toContain('/private/rebuild/diagnostic');
    expect(openManagedMachinePresetContentV1({
      presetId: 'preset-private-control-result', mode: 'e2ee', content: diagnosticSnapshot, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret,
    })).toEqual({ ...content, reviewedFacts, nativeControlResult: diagnosticControlResult });

    expect(replaceManagedMachinePresetLaunchNameV1({
      presetId: 'preset-private-control-result', mode: 'e2ee', content: sealed.content, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret, launchName: content.launch.name,
      reviewedFacts,
      nativeControlResult: { kind: 'delete', result: { kind: 'accepted', nativeOperationRef: {
        contributionRef: { pluginId: 'other.compute', localId: 'vm' }, schemaVersion: content.launch.schemaVersion, value: { operationId: 'wrong-provider' },
      } } },
      randomBytes: randomBytesFactory(410),
    })).toBeNull();
    expect(() => sealManagedMachinePresetContentV1({
      presetId: 'preset-private-control-result', mode: 'e2ee', content: { ...content, reviewedFacts, nativeControlResult },
      recipientCensus: [recipientCensus('owner', ownerSecret)], randomBytes: randomBytesFactory(420),
    })).toThrow('managed_preset_author_native_control_result_forbidden');
  });

  it('seals each private override with an admitted DEK and no classical Account key', async () => {
    const presetId = 'preset-current-overrides';
    const owner = await enrollPresetRecipient(homeId, 'owner', 74);
    const sealed = await sealManagedMachinePresetContentV1({ presetId, homeId, actor: null, mode: 'e2ee', content,
      recipientCensus: [owner.census], randomBytes: randomBytesFactory(247) });
    const projection = projectManagedMachinePresetForRecipientV1({ ...sealed, recipientAccountId: 'owner' });
    const envelope = projection.recipientEnvelope?.encryptedDataKey;
    if (!envelope) throw new Error('Expected the projected recipient envelope');
    const dataKey = await openPresetDataKey(owner)(envelope);
    if (!dataKey) throw new Error('Expected admitted fixture DEK');
    try {
      const current = { presetId, mode: 'e2ee' as const, projection, dataKey, randomBytes: randomBytesFactory(249) };
      const launchName = 'Private machine';
      const enrollmentIdentity = { kind: 'guestProcess' as const, role: 'sandbox' as const };
      const setup = { scripts: [{ body: 'echo private setup', affects: 'none' as const }] };
      const size = { cpuCores: 8, memoryBytes: 34_359_738_368 };
      const overrides = [
        createManagedMachinePresetAcquireOverrideV1({ ...current, launchName, enrollmentIdentity }),
        createManagedMachinePresetLaunchNameOverrideV1({ ...current, launchName }),
        createManagedMachinePresetSetupOverrideV1({ ...current, setup }),
        createManagedMachinePresetResizeOverrideV1({ ...current, size }),
      ];
      const opened = await Promise.all(overrides.map(override => override && openManagedMachinePresetRecipientProjectionWithDataKeyV1({
        presetId, projection: { ...projection, content: override.content },
        openDataKey: async selected => selected === envelope ? dataKey.slice() : null,
      })));
      expect(opened).toMatchObject([
        { launch: { name: launchName }, enrollmentIdentity }, { launch: { name: launchName } }, { setup }, { resize: size },
      ]);
    } finally { dataKey.fill(0); }
  });

  it('seals a setup-only acquire override under the existing DEK and rejects every other private drift', async () => {
    const ownerSecret = new Uint8Array(32).fill(74);
    const sealed = await sealHistoricalPresetFixture({
      presetId: 'preset-setup-override',
      mode: 'e2ee',
      content,
      recipientCensus: [recipientCensus('owner', ownerSecret)],
      randomBytes: randomBytesFactory(250),
    });
    const admitted = replaceManagedMachinePresetLaunchNameV1({
      presetId: 'preset-setup-override', mode: 'e2ee', content: sealed.content, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret, launchName: content.launch.name,
      reviewedFacts, randomBytes: randomBytesFactory(255),
    });
    expect(admitted).not.toBeNull();
    const projection = projectManagedMachinePresetForRecipientV1({
      content: admitted!,
      recipients: sealed.recipients,
      recipientAccountId: 'owner',
    });
    const setup = { scripts: [{ body: 'echo edited setup', affects: 'none' as const }] };

    const override = createManagedMachinePresetSetupOverrideV1({
      presetId: 'preset-setup-override',
      mode: 'e2ee',
      projection,
      accountId: 'owner',
      accountKey: ownerSecret,
      setup,
      randomBytes: randomBytesFactory(260),
    });
    expect(override).not.toBeNull();
    if (override === null) throw new Error('Expected encrypted setup override');

    const baseContent = openManagedMachinePresetContentV1({
      presetId: 'preset-setup-override', mode: 'e2ee', content: admitted!, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret,
    });
    const overrideContent = openManagedMachinePresetContentV1({
      presetId: 'preset-setup-override', mode: 'e2ee', content: override.content, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret,
    });
    expect(overrideContent).toEqual({ ...content, setup, reviewedFacts });
    expect(resolveManagedMachinePresetSetupOverrideV1({ baseContent, overrideContent })).toEqual(setup);
    expect(resolveManagedMachinePresetSetupOverrideV1({
      baseContent,
      overrideContent: { ...overrideContent!, launch: { ...overrideContent!.launch!, name: 'not permitted' } },
    })).toBeNull();
    const { reviewedFacts: ignoredReviewedFacts, ...withoutReviewedFacts } = overrideContent!;
    expect(ignoredReviewedFacts).toEqual(reviewedFacts);
    expect(resolveManagedMachinePresetSetupOverrideV1({ baseContent, overrideContent: withoutReviewedFacts })).toBeNull();
    expect(resolveManagedMachinePresetSetupOverrideV1({
      baseContent,
      overrideContent: { ...overrideContent!, nativeResult: {
        kind: 'bound', resource: { contributionRef: content.launch.provider, schemaVersion: content.launch.schemaVersion,
          value: { privateBackend: 'not permitted' } },
      } },
    })).toBeNull();

    expect(replaceManagedMachinePresetSetupV1({
      presetId: 'preset-setup-override', mode: 'e2ee', content: projection.content,
      recipients: [{ accountId: 'owner', envelope: projection.recipientEnvelope! }],
      accountId: 'owner', accountKey: ownerSecret, setup, randomBytes: randomBytesFactory(270),
    })).not.toBeNull();
    expect(createManagedMachinePresetSetupOverrideV1({
      presetId: 'preset-setup-override', mode: 'plain', projection, setup,
    })).toBeNull();

    const plain = sealManagedMachinePresetContentV1({
      presetId: 'preset-setup-override-plain', mode: 'plain', content,
    });
    const plainProjection = projectManagedMachinePresetForRecipientV1({
      content: plain.content, recipients: plain.recipients, recipientAccountId: 'owner',
    });
    const plainOverride = createManagedMachinePresetSetupOverrideV1({
      presetId: 'preset-setup-override-plain', mode: 'plain', projection: plainProjection, setup,
    });
    expect(plainOverride).toEqual({ content: { t: 'plain', v: { ...content, setup } } });
  });

  it('seals a resize-only control override under the existing DEK and rejects every other private drift', async () => {
    const ownerSecret = new Uint8Array(32).fill(76);
    const sealed = await sealHistoricalPresetFixture({
      presetId: 'preset-resize-override',
      mode: 'e2ee',
      content,
      recipientCensus: [recipientCensus('owner', ownerSecret)],
      randomBytes: randomBytesFactory(340),
    });
    const admitted = replaceManagedMachinePresetLaunchNameV1({
      presetId: 'preset-resize-override', mode: 'e2ee', content: sealed.content, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret, launchName: content.launch.name,
      reviewedFacts, randomBytes: randomBytesFactory(345),
    });
    expect(admitted).not.toBeNull();
    const projection = projectManagedMachinePresetForRecipientV1({
      content: admitted!, recipients: sealed.recipients, recipientAccountId: 'owner',
    });
    const size = { cpuCores: 8, memoryBytes: 34_359_738_368 };

    const override = createManagedMachinePresetResizeOverrideV1({
      presetId: 'preset-resize-override', mode: 'e2ee', projection,
      accountId: 'owner', accountKey: ownerSecret, size, randomBytes: randomBytesFactory(350),
    });
    expect(override).not.toBeNull();
    if (override === null) throw new Error('Expected encrypted resize override');

    const baseContent = openManagedMachinePresetContentV1({
      presetId: 'preset-resize-override', mode: 'e2ee', content: admitted!, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret,
    });
    const overrideContent = openManagedMachinePresetContentV1({
      presetId: 'preset-resize-override', mode: 'e2ee', content: override.content, recipients: sealed.recipients,
      accountId: 'owner', accountKey: ownerSecret,
    });
    expect(overrideContent).toEqual({ ...content, reviewedFacts, resize: size });
    expect(resolveManagedMachinePresetResizeOverrideV1({ baseContent, overrideContent })).toEqual(size);
    expect(resolveManagedMachinePresetResizeOverrideV1({
      baseContent,
      overrideContent: { ...overrideContent!, reviewedFacts: { ...reviewedFacts, optionStatus: 'loading' } },
    })).toEqual(size);
    expect(resolveManagedMachinePresetResizeOverrideV1({
      baseContent,
      overrideContent: { ...overrideContent!, launch: { ...overrideContent!.launch!, name: 'not permitted' } },
    })).toBeNull();
    expect(resolveManagedMachinePresetResizeOverrideV1({
      baseContent,
      overrideContent: { ...overrideContent!, setup: { scripts: [{ body: 'not permitted', affects: 'none' }] } },
    })).toBeNull();

    expect(replaceManagedMachinePresetResizeV1({
      presetId: 'preset-resize-override', mode: 'e2ee', content: projection.content,
      recipients: [{ accountId: 'owner', envelope: projection.recipientEnvelope! }],
      accountId: 'owner', accountKey: ownerSecret, size, randomBytes: randomBytesFactory(360),
    })).not.toBeNull();
    expect(createManagedMachinePresetResizeOverrideV1({
      presetId: 'preset-resize-override', mode: 'plain', projection, size,
    })).toBeNull();

    const plain = sealManagedMachinePresetContentV1({
      presetId: 'preset-resize-override-plain', mode: 'plain', content,
    });
    const plainProjection = projectManagedMachinePresetForRecipientV1({
      content: plain.content, recipients: plain.recipients, recipientAccountId: 'owner',
    });
    expect(createManagedMachinePresetResizeOverrideV1({
      presetId: 'preset-resize-override-plain', mode: 'plain', projection: plainProjection, size,
    })).toEqual({ content: { t: 'plain', v: { ...content, resize: size } } });
    expect(() => sealManagedMachinePresetContentV1({
      presetId: 'preset-resize-override', mode: 'e2ee', content: { ...content, resize: size },
      recipientCensus: [recipientCensus('owner', ownerSecret)], randomBytes: randomBytesFactory(370),
    })).toThrow('managed_preset_author_resize_forbidden');
  });

  it('exports one opaque storage envelope shape for preset and managed-machine projections', () => {
    const envelope = {
      // The server owns only this carrier; clients validate/open the private body.
      content: { t: 'plain' as const, v: { privateBody: 'not inspected by the envelope owner' } },
      recipients: [],
      controllerPoolId: 'c1d23348-62b4-4584-aeb2-3c8e312acc8c',
    };
    expect(ManagedMachinePresetEnvelopeV1Schema.parse(envelope)).toEqual(envelope);
    expect(ManagedMachinePresetEnvelopeV1Schema.safeParse({ ...envelope, machineId: 'not-a-recipient' }).success).toBe(false);
  });

  it('projects only the requesting Account envelope and opens through that projection', async () => {
    const ownerSecret = new Uint8Array(32).fill(31);
    const memberSecret = new Uint8Array(32).fill(32);
    const sealed = await sealHistoricalPresetFixture({
      presetId: 'preset-reader-projection',
      mode: 'e2ee',
      content,
      recipientCensus: [recipientCensus('owner', ownerSecret), recipientCensus('member', memberSecret)],
      randomBytes: randomBytesFactory(180),
    });
    const projection = projectManagedMachinePresetForRecipientV1({
      content: sealed.content,
      recipients: sealed.recipients,
      recipientAccountId: 'member',
    });

    expect(projection).toEqual({ content: sealed.content, recipientEnvelope: sealed.recipients[1]!.envelope });
    expect(projection).not.toHaveProperty('recipients');
    const admitted = ManagedMachinePresetRecipientProjectionV1Schema.parse(projection);
    const parseAgain = vi.spyOn(ManagedMachinePresetRecipientProjectionV1Schema, 'safeParse');
    try {
      const openAdmitted = managedPresetContent.openAdmittedManagedMachinePresetRecipientProjectionV1;
      const input = { presetId: 'preset-reader-projection', mode: 'e2ee' as const, projection: admitted,
        accountId: 'member', accountKey: memberSecret };
      expect(openAdmitted(input)).toEqual(content);
      expect(openAdmitted({ ...input, presetId: 'different-preset' })).toBeNull();
      expect(openAdmitted({ ...input, accountKey: ownerSecret })).toBeNull();
      expect(parseAgain).not.toHaveBeenCalled();
    } finally {
      parseAgain.mockRestore();
    }
    expect(openManagedMachinePresetRecipientProjectionV1({
      presetId: 'preset-reader-projection',
      mode: 'e2ee',
      projection,
      accountId: 'member',
      accountKey: memberSecret,
    })).toEqual(content);
    expect(projectManagedMachinePresetForRecipientV1({
      content: sealed.content,
      recipients: sealed.recipients,
      recipientAccountId: 'not-a-recipient',
    }).recipientEnvelope).toBeNull();
    expect(ManagedMachinePresetRecipientProjectionV1Schema.safeParse({
      content: { t: 'plain', v: { opaque: true } },
      recipientEnvelope: sealed.recipients[0]!.envelope,
    }).success).toBe(false);
  });

  it('seals one preset DEK to the full census and drops an ex-member on fresh reseal', async () => {
    const presetId = 'preset-e2ee';
    const owner = await enrollPresetRecipient(homeId, 'owner', 3);
    const member = await enrollPresetRecipient(homeId, 'member', 4);
    const former = await enrollPresetRecipient(homeId, 'ex-member', 5);
    const custodian = await enrollPresetRecipient(homeId, 'custodian', 6);
    const audience = [owner, member, custodian];
    const sealed = await sealManagedMachinePresetContentV1({
      presetId, homeId, actor: null, mode: 'e2ee', content,
      recipientCensus: audience.map(recipient => recipient.census), randomBytes: randomBytesFactory(),
    });
    expect(sealed.recipients.map(item => item.accountId)).toEqual(['owner', 'member', 'custodian']);
    expect(sealed.recipients.every(item => !('machineId' in item))).toBe(true);
    const dataKeys = await Promise.all(sealed.recipients.map(async ({ envelope }, i) => {
      expect(SavedSecretResourceRecipientEnvelopeV1Schema.parse(envelope)).toEqual(envelope);
      return openPresetDataKey(audience[i]!)(envelope.encryptedDataKey);
    }));
    expect(dataKeys[0]).not.toBeNull();
    expect(dataKeys).toEqual([dataKeys[0], dataKeys[0], dataKeys[0]]);
    for (const recipient of audience) await expect(openCurrentPreset(presetId, sealed, recipient)).resolves.toEqual(content);
    await expect(openCurrentPreset(presetId, sealed, former)).resolves.toBeNull();
    await expect(openPresetDataKey(former)(sealed.recipients[1]!.envelope.encryptedDataKey)).resolves.toBeNull();

    const revisedContent = { ...content, name: 'Team guest revised' };
    const resealed = await sealManagedMachinePresetContentV1({
      presetId, homeId, actor: null, mode: 'e2ee', content: revisedContent,
      recipientCensus: [owner.census, custodian.census], randomBytes: randomBytesFactory(40),
    });
    expect(resealed.recipients.map(item => item.accountId)).toEqual(['owner', 'custodian']);
    await expect(openCurrentPreset(presetId, resealed, member)).resolves.toBeNull();
    await expect(openCurrentPreset(presetId, { ...resealed, recipients: sealed.recipients }, member)).resolves.toBeNull();
    await expect(openCurrentPreset(presetId, resealed, custodian)).resolves.toEqual(revisedContent);
  });

  it('preserves prepared envelopes and rewraps only stale or newly admitted recipients', async () => {
    const presetId = 'preset-rewrap';
    const owner = await enrollPresetRecipient(homeId, 'owner', 21);
    const former = await enrollPresetRecipient(homeId, 'former-member', 22);
    const priorCustodian = await enrollPresetRecipient(homeId, 'custodian', 23);
    const joined = await enrollPresetRecipient(homeId, 'joined-member', 24);
    const rotatedCustodian = await enrollPresetRecipient(homeId, 'custodian', 25);
    const initialAudience = [owner, former, priorCustodian];
    const initial = await sealManagedMachinePresetContentV1({
      presetId, homeId, actor: null, mode: 'e2ee', content, teamId: 'team-1',
      recipientCensus: initialAudience.map(recipient => recipient.census), randomBytes: randomBytesFactory(60),
    });
    await expect(openCurrentPreset(presetId, initial, former)).resolves.toEqual(content);

    const repair = { presetId, content: initial.content, homeId, recipients: initial.recipients, accountId: 'owner', openDataKey: openPresetDataKey(owner) };
    const unchanged = await rewrapManagedMachinePresetRecipientsV1({
      ...repair,
      recipientCensus: initialAudience.map(({ census }) => ({ ...census, envelopeStatus: 'prepared' })),
      randomBytes: randomBytesFactory(80),
    });
    expect(unchanged).toEqual(initial.recipients);

    const recipientCensus = [
      { ...owner.census, envelopeStatus: 'prepared' as const },
      { ...rotatedCustodian.census, envelopeStatus: 'stale' as const },
      joined.census,
    ];
    const recipients = await rewrapManagedMachinePresetRecipientsV1({
      ...repair, recipientCensus, randomBytes: randomBytesFactory(90),
    });
    if (!recipients) throw new Error('Expected rewrapped preset recipients');
    expect(recipients.map(item => item.accountId)).toEqual(['owner', 'custodian', 'joined-member']);
    expect(recipients[0]!.envelope).toEqual(initial.recipients[0]!.envelope);
    expect(recipients[1]!.envelope).not.toEqual(initial.recipients[2]!.envelope);
    const rewrapped = { ...initial, recipients };
    await expect(openCurrentPreset(presetId, rewrapped, rotatedCustodian)).resolves.toEqual(content);
    await expect(openCurrentPreset(presetId, rewrapped, priorCustodian)).resolves.toBeNull();
    await expect(openCurrentPreset(presetId, rewrapped, joined)).resolves.toEqual(content);
    await expect(openCurrentPreset(presetId, rewrapped, former)).resolves.toBeNull();
    expect(await rewrapManagedMachinePresetRecipientsV1({
      ...repair, accountId: 'former-member', openDataKey: openPresetDataKey(former),
      recipientCensus, randomBytes: randomBytesFactory(100),
    })).toBeNull();
  });

  describe('whom a preset is for', () => {
    const presetId = 'addressed-preset';
    const seal = async (teamId?: string, id = presetId) => {
      const owner = await enrollPresetRecipient(homeId, 'owner', 31);
      const later = await enrollPresetRecipient(homeId, 'later', 32);
      const randomBytes = randomBytesFactory(140);
      const actor = { accountId: 'owner', readXWingPublicKey: async () => owner.recipient.publicKey };
      const sealed = await sealManagedMachinePresetContentV1({ presetId: id, homeId, mode: 'e2ee', content, randomBytes, actor,
        ...(teamId ? { teamId } : {}), recipientCensus: [owner.census] });
      const handOn = (stored: unknown, recipients = sealed.recipients) => rewrapManagedMachinePresetRecipientsV1({ presetId,
        content: stored, recipients, homeId, ...actor, openDataKey: openPresetDataKey(owner), randomBytes,
        recipientCensus: [{ ...owner.census, envelopeStatus: 'prepared' }, later.census] });
      return { owner, later, sealed, handOn, randomBytes, actor };
    };

    it('keeps a personal preset with its owner when the Home lists somebody else', async () => {
      const { owner, later, sealed, handOn, randomBytes, actor } = await seal();
      expect(sealed.recipients.map(row => row.accountId)).toEqual(['owner']);
      await expect(handOn(sealed.content)).resolves.toBeNull();
      const listed = { homeId, recipientCensus: [owner.census, later.census], randomBytes };
      await expect(async () => await sealManagedMachinePresetContentV1({ ...listed, presetId, mode: 'e2ee', content, actor }))
        .rejects.toThrow('managed_preset_recipient_census_incomplete');
      const saved = { ...listed, ...actor, presetId, mode: 'e2ee' as const, owner: { kind: 'account' as const, accountId: 'owner' }, openDataKey: openPresetDataKey(owner),
        projection: projectManagedMachinePresetForRecipientV1({ ...sealed, recipientAccountId: 'owner' }) };
      await expect(managedPresetContent.replaceManagedMachinePresetAuthorContentV1({ ...saved, content })).resolves.toBeNull();
      await expect(createManagedMachinePresetSavedSecretSourceReferenceRewriteV1({ ...saved, rewrites: [] })).resolves.toBeNull();
      const own = await managedPresetContent.replaceManagedMachinePresetAuthorContentV1({
        ...saved, content, recipientCensus: [owner.census] });
      expect(own?.recipients.map(row => row.accountId)).toEqual(['owner']);
    });

    it('preserves the typed reason when the author loses access to their recipient key before saving', async () => {
      const { owner, sealed, randomBytes, actor } = await seal();
      const params = {
        ...actor, presetId, homeId, mode: 'e2ee' as const, owner: { kind: 'account' as const, accountId: 'owner' },
        recipientCensus: [owner.census], randomBytes,
        readXWingPublicKey: async () => null, content: { ...content, name: 'Edited preset' },
      };
      const projection = projectManagedMachinePresetForRecipientV1({ ...sealed, recipientAccountId: 'owner' });
      const refusal = { code: 'recipient_key_unavailable', reason: 'encryption_inconsistent' };
      const incumbentKey = await openPresetDataKey(owner)(sealed.recipients[0]!.envelope.encryptedDataKey);
      if (!incumbentKey) throw new Error('Expected the incumbent to open');
      const accountKey = new Uint8Array(32).fill(27);
      const legacyRecipients = wrapHistoricalPresetDataKey(incumbentKey, [recipientCensus('owner', accountKey)], randomBytes);
      await expect(managedPresetContent.replaceManagedMachinePresetAuthorContentV1({
        ...params, projection, openDataKey: async () => incumbentKey,
      })).rejects.toMatchObject(refusal);
      expect(incumbentKey).toEqual(new Uint8Array(32));
      await expect(managedPresetContent.replaceManagedMachinePresetAuthorContentV1({
        ...params, accountKey, projection: projectManagedMachinePresetForRecipientV1({
          content: sealed.content, recipients: legacyRecipients, recipientAccountId: 'owner',
        }),
      })).rejects.toMatchObject(refusal);
    });

    it('hands on no key that opens another preset', async () => {
      const { later, sealed, handOn } = await seal('team-1', 'another-preset');
      expect(sealed.recipients.map(row => row.accountId)).toEqual(['owner']);
      expect(later.census.envelopeStatus).toBe('missing');
      await expect(handOn(sealed.content)).resolves.toBeNull();
    });

    it('reaches a later Team member after each kind of write', async () => {
      const { owner, later, sealed, handOn, randomBytes, actor } = await seal('team-1');
      const dataKey = await openPresetDataKey(owner)(sealed.recipients[0]!.envelope.encryptedDataKey);
      if (!dataKey) throw new Error('Expected the owner key');
      const saved = { ...actor, presetId, mode: 'e2ee' as const, homeId, randomBytes, recipientCensus: [owner.census],
        owner: { kind: 'team' as const, teamId: 'team-1' },
        openDataKey: openPresetDataKey(owner),
        projection: projectManagedMachinePresetForRecipientV1({ ...sealed, recipientAccountId: 'owner' }) };
      const renamed = replaceManagedMachinePresetLaunchNameV1({ presetId, mode: 'e2ee', content: sealed.content,
        dataKey, randomBytes, launchName: 'Member guest' });
      const edited = await managedPresetContent.replaceManagedMachinePresetAuthorContentV1({ ...saved,
        content: { ...content, name: 'Edited by a second manager' } });
      const rewritten = await createManagedMachinePresetSavedSecretSourceReferenceRewriteV1({ ...saved, rewrites: [] });
      if (!renamed || !edited || !rewritten) throw new Error('Expected every write to succeed');
      for (const [stored, name] of [
        [sealed, content.name], [{ ...sealed, content: renamed }, content.name],
        [edited, 'Edited by a second manager'], [rewritten, content.name],
      ] as const) {
        const recipients = await handOn(stored.content, stored.recipients);
        expect(recipients?.map(row => row.accountId)).toEqual(['owner', 'later']);
        await expect(openCurrentPreset(presetId, { content: stored.content, recipients: recipients! }, later))
          .resolves.toMatchObject({ name });
      }
    });
  });

  it('refuses mode mismatches and ciphertext bound to another preset', async () => {
    const ownerSecret = new Uint8Array(32).fill(7);
    const sealed = await sealHistoricalPresetFixture({
      presetId: 'preset-bound',
      mode: 'e2ee',
      content,
      recipientCensus: [recipientCensus('owner', ownerSecret)],
      randomBytes: randomBytesFactory(),
    });

    expect(openManagedMachinePresetContentV1({
      presetId: 'preset-bound',
      mode: 'plain',
      content: sealed.content,
    })).toBeNull();
    expect(openManagedMachinePresetContentV1({
      presetId: 'preset-bound',
      mode: 'e2ee',
      content: { t: 'plain', v: content },
      recipients: sealed.recipients,
      accountId: 'owner',
      accountKey: ownerSecret,
    })).toBeNull();
    expect(openManagedMachinePresetContentV1({
      presetId: 'different-preset',
      mode: 'e2ee',
      content: sealed.content,
      recipients: sealed.recipients,
      accountId: 'owner',
      accountKey: ownerSecret,
    })).toBeNull();
  });

  it('keeps recipient envelopes Account-scoped and refuses incomplete or duplicate canonical censuses', () => {
    const ownerSecret = new Uint8Array(32).fill(9);
    const owner = recipientCensus('owner', ownerSecret);
    expect(ManagedMachinePresetRecipientV1Schema.safeParse({
      accountId: 'owner',
      envelope: {
        encryptedDataKey: 'not-an-envelope',
        recipientContentPublicKeyFingerprint: 'not-a-fingerprint',
      },
      machineId: 'machine-1',
    }).success).toBe(false);
    expect(() => sealManagedMachinePresetContentV1({
      presetId: 'preset-duplicate',
      mode: 'e2ee',
      content,
      recipientCensus: [owner, owner],
      randomBytes: randomBytesFactory(),
    })).toThrow('managed_preset_duplicate_recipient');
    expect(() => sealManagedMachinePresetContentV1({
      presetId: 'preset-incomplete',
      mode: 'e2ee',
      content,
      recipientCensus: [owner, unavailableRecipientCensus('custodian')],
      randomBytes: randomBytesFactory(),
    })).toThrow('managed_preset_recipient_census_incomplete');
    expect(() => sealManagedMachinePresetContentV1({
      presetId: 'preset-stale-envelope',
      mode: 'e2ee',
      content,
      recipientCensus: [owner, recipientCensus('custodian', new Uint8Array(32).fill(10), 'prepared')],
      randomBytes: randomBytesFactory(),
    })).toThrow('managed_preset_recipient_census_incomplete');
  });
});
