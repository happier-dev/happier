import { SessionInitialTriggerV1Schema } from '../../workflows/triggers/workflowTriggerActionsV1.js';
import { SESSION_PRESET_BODY_VERSION } from '../../profiles/v2/schema.js';
import { roleInstructionsFromTextV1 } from '../../prompts/roles/roleInstructionsV1.js';
import { describe, expect, it } from 'vitest';
import { BotTemplateArtifactV1Schema, BotTemplateContentV1Schema, BotTemplateContentV1AuthoringSchema, BotTemplateReleaseV1Schema,
  projectBotTemplateArtifactHeaderV1, projectBotTemplateDraftPublicationV1, projectBotTemplateReleaseV1, readBotTemplateArtifactV1, readBotTemplateReleaseV1 } from './botTemplateV1.js';
import { prepareArtifactHeaderForBodyV1 } from '../../artifacts/artifactHeaderRestorationV1.js';
import { withArtifactExcerptV1 } from '../../artifacts/artifactExcerptV1.js';
import { botTemplateArtifactSharingAdapterV1 } from './botTemplateArtifactSharingV1.js';
import { freezeWave2StoreArtifactContentV1, getArtifactKindPolicyV1, getArtifactUseTargetV1 } from '../../artifacts/artifactSharingV1.js';
import { artifactActionListSelectionV1 } from '../../artifacts/artifactListSelectionV1.js';
import { PluginPublicationBotTemplateSchema } from '../../actions/specs/pluginPublication.js';

const content = () => BotTemplateContentV1Schema.parse({ v: 1,
  identity: { name: 'Garden', description: 'Reusable gardening advice', madeFromName: 'Garden Bot' },
  startsAs: { preset: { v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden setup', createdAt: 1, updatedAt: 1 },
    role: { name: 'Gardener', instructions: roleInstructionsFromTextV1('Explain the tradeoffs.'),
      runsAs: { kind: 'session' }, workspaceWrites: 'deny', secondOpinion: 'off', enabled: true }, skills: [] }, memoryRules: [],
  needs: { software: [], connectedAccounts: [], mcpServers: [] } });
const draft = () => BotTemplateArtifactV1Schema.parse({ v: 1, state: 'draft',
  sourceSessionRef: { serverId: 'home', sessionId: 'private-source' },
  releaseArtifactId: '8e60ee82-ac53-4f6f-b04c-ff7ef873b9c9', content: content(),
  candidates: { memoryRules: [
    { key: 'rule', text: 'Prefer native plants', selected: true, personal: false, sourceRef: 'private-memory' },
    { key: 'personal', text: 'PRIVATE_FACT', personal: true },
  ], skills: [] } });
const metadata = { version: '1.0.0', releasedAtMs: 100, changelog: 'First release' };

describe('Bot template release boundary', () => {
  it('saves edits to a portable Team draft without opening grants or admitting private candidates', () => {
    const source = draft();
    if (source.state !== 'draft') throw new Error('fixture must be a draft');
    const portable = { ...source, content: projectBotTemplateDraftPublicationV1(source).content,
      candidates: { memoryRules: [], skills: [] } };
    const current = { artifactId: 'team-draft', header: projectBotTemplateArtifactHeaderV1(portable),
      owner: { kind: 'team' as const, teamId: 'garden-team' }, access: 'admin' as const };
    const edited = { ...portable, content: { ...portable.content,
      identity: { ...portable.content.identity, description: 'Updated gardening advice' } } };
    const header = projectBotTemplateArtifactHeaderV1(edited);
    const body = JSON.stringify(edited);

    expect(prepareArtifactHeaderForBodyV1(header, body, { current, shared: true })).toEqual(header);
    expect(getArtifactUseTargetV1({ ...current, header, body }).canShare).toBe(false);
    expect(() => prepareArtifactHeaderForBodyV1(header, JSON.stringify({ ...edited, candidates: source.candidates }),
      { current, shared: true })).toThrow('artifact_shared_content_forbidden');
    expect(() => prepareArtifactHeaderForBodyV1(header, body,
      { current: { ...current, owner: { kind: 'account', accountId: 'garden-owner' } }, shared: true }))
      .toThrow('artifact_shared_content_forbidden');
  });
  it('omits empty settings from authored content and keeps a chosen setting on release', () => {
    const source = draft();
    if (source.state !== 'draft') throw new Error('fixture must be a draft');
    const empty = BotTemplateContentV1AuthoringSchema.parse({
      ...source.content, startsAs: { ...source.content.startsAs, settings: {} },
    });
    expect(JSON.parse(JSON.stringify(empty)).startsAs).not.toHaveProperty('settings');

    const chosen = { coordinationHelperQuietReport: { afterMinutes: null } };
    source.content.startsAs.settings = chosen;
    const release = projectBotTemplateReleaseV1(source, metadata);
    expect(release.content.startsAs.settings).toEqual(chosen);
  });

  it('keeps recipient-safe Automations and reports those bound to the author', () => {
    const source = draft();
    if (source.state !== 'draft') throw new Error('fixture must be a draft');
    const trigger = SessionInitialTriggerV1Schema.parse({
      target: { kind: 'workflow', ref: 'builtin:review-and-converge' },
      trigger: { kind: 'sessionLifecycle', enabled: true, events: ['parentTurnCompleted'], policy: { kind: 'everyMatch' } },
      executionTarget: { kind: 'session' },
      inputs: {},
      onComplete: { kind: 'originating_session' },
    });
    const authorWorkflow = '2a5c5a16-f35d-44c9-94b6-d8fd20baa3de';
    source.content.startsAs.preset.automations = [
      { ...trigger, target: { kind: 'workflow', ref: authorWorkflow } },
      { ...trigger, inputs: { targetSession: 'author-private-session' } },
      trigger,
    ];
    source.content.startsAs.role.automations = [{ ...trigger, visibleTeamId: 'private-team' }, trigger];
    const envelope = { v: 1 as const, state: 'released' as const, release: projectBotTemplateReleaseV1(source, metadata) };
    const frozen = freezeWave2StoreArtifactContentV1('botTemplate', {
      header: projectBotTemplateArtifactHeaderV1(envelope), body: JSON.stringify(envelope),
    });
    expect(frozen?.removed).toEqual(['automations']);
    if (!frozen) throw new Error('portable publication was refused');
    expect(frozen.body.includes(authorWorkflow) || frozen.body.includes('private-team')).toBe(false);
    expect(frozen.body.includes('author-private-session')).toBe(false);
    const released = readBotTemplateArtifactV1(frozen);
    if (released?.state !== 'released') throw new Error('portable publication did not produce a release');
    expect(released.release.content.startsAs.preset.automations).toEqual([trigger]);
    expect(released.release.content.startsAs.role.automations).toEqual([trigger]);
  });

  it('reports the private setup omitted from an already released Bot when publishing to the Store', () => {
    const source = draft();
    if (source.state !== 'draft') throw new Error('fixture must be a draft');
    source.content.startsAs.preset.id = 'private-author-preset';
    source.content.startsAs.preset.startsAs = { kind: 'role', roleId: 'private-author-role' };
    const purpose = { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'provider' };
    source.content.startsAs.preset.connectedAccounts = [{ purpose, choice: {
      account: 'personal', target: { kind: 'account', account: { service: { pluginId: 'happier.connected-services', localId: 'openai' }, accountId: 'private-provider-account' } },
    } }];
    source.content.startsAs.preset.approvalProfileId = 'private-approval-profile';
    source.content.startsAs.preset.capabilitySelection = {
      skills: { v: 1, forceIncludeSkillIds: ['private-skill'], forceExcludeSkillIds: [], excludeNativeSkillNames: ['workstation-skill'] },
    };
    const envelope = { v: 1 as const, state: 'released' as const, release: projectBotTemplateReleaseV1(source, metadata) };
    const frozen = freezeWave2StoreArtifactContentV1('botTemplate', {
      header: projectBotTemplateArtifactHeaderV1(envelope), body: JSON.stringify(envelope),
    });
    expect(frozen?.removed).toEqual(['accounts', 'approval', 'tools']);
    if (!frozen) throw new Error('portable publication was refused');
    expect(frozen.body.includes('private-')).toBe(false);
    expect(JSON.parse(frozen.body)).toMatchObject({ release: { content: { startsAs: {
      preset: {
        connectedAccounts: [{ purpose, choice: { account: 'own' } }],
        capabilitySelection: { skills: { excludeNativeSkillNames: ['workstation-skill'] } },
      },
      role: { instructions: roleInstructionsFromTextV1('Explain the tradeoffs.') },
    } } } });
  });

  it('omits private provider setup while retaining portable options in a published Bot', () => {
    const source = draft();
    if (source.state !== 'draft') throw new Error('fixture must be a draft');
    const preset = source.content.startsAs.preset;
    preset.preferredModelSelection = {
      v: 2, updatedAt: 1, ref: { source: 'account_provider_connection',
        agentTargetKey: 'codex', providerConnectionId: 'private-provider', modelId: 'private-model' },
    };
    preset.configuration = {
      mode: { value: 'code', updatedAtMs: 1 },
      model: { value: 'private-model', updatedAtMs: 1, selectionSource: 'explicit' },
      permissionIntent: { value: null, updatedAtMs: 1 },
      options: { reasoning_effort: { value: 'high', updatedAtMs: 1 } },
      providerEnvironment: { selection: { environmentId: 'private-environment' } },
    };
    const envelope = { v: 1 as const, state: 'released' as const, release: projectBotTemplateReleaseV1(source, metadata) };
    const frozen = freezeWave2StoreArtifactContentV1('botTemplate', {
      header: projectBotTemplateArtifactHeaderV1(envelope), body: JSON.stringify(envelope),
    });
    if (!frozen) throw new Error('portable publication was refused');
    expect(frozen.body.includes('private-')).toBe(false);
    expect(frozen.removed).toEqual(['model', 'environment']);
    expect(JSON.parse(frozen.body)).toMatchObject({ release: { content: { startsAs: { preset: {
      configuration: { model: { value: null }, mode: { value: 'code' },
        options: { reasoning_effort: { value: 'high' } } },
    } } } } });
  });

  it('keeps built-ins and carries a custom pet separately from its private Account identity', () => {
    const source = draft();
    if (source.state !== 'draft') throw new Error('fixture must be a draft');
    const fallback = { style: 'solid', body: 'cat', palette: 'lagoon', seed: 'source-face' } as const;
    source.content.identity.face = { ...fallback, pet: { kind: 'builtIn', petId: 'blink' } };
    expect(BotTemplateContentV1AuthoringSchema.parse(source.content).identity.face).toEqual(source.content.identity.face);
    expect(projectBotTemplateReleaseV1(source, metadata).content.identity.face).toEqual(source.content.identity.face);
    source.content.identity.face = { ...fallback, pet: { kind: 'accountPet', accountPetId: 'private-pet' } };
    expect(BotTemplateContentV1AuthoringSchema.safeParse(source.content).success).toBe(false);
    source.content = BotTemplateContentV1Schema.parse({ ...source.content, pet: { name: 'Capy', source: { kind: 'registry', sourceId: 'codex-pets', itemId: 'capy' } } });
    const released = projectBotTemplateReleaseV1(source, metadata);
    expect(BotTemplateContentV1AuthoringSchema.safeParse(released.content).success).toBe(true);
    expect(projectBotTemplateReleaseV1(source, metadata).content.pet).toEqual(source.content.pet);
    expect(projectBotTemplateReleaseV1(source, metadata).content.identity.face).toEqual(fallback);
    expect(source.content.identity.face.pet).toEqual({ kind: 'accountPet', accountPetId: 'private-pet' });
  });

  it('admits retained draft art when publishing without changing the stored draft reader', () => {
    const source = draft();
    if (source.state !== 'draft') throw new Error('fixture must be a draft');
    const shape = { v: 1 as const, fill: ['M20 0 L100 0 L100 80 L20 80 Z'], mouth: [60, 46, 0.8] as [number, number, number] };
    source.content.identity.face = { shape };
    expect(BotTemplateArtifactV1Schema.parse(source)).toEqual(source);
    const publication = () => ({ draftArtifactId: source.releaseArtifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      release: { v: 1, ...metadata, content: source.content } });
    expect(PluginPublicationBotTemplateSchema.parse(publication()).release.content.identity.face?.shape?.mouth).toEqual([45, 46, 0.8]);
    expect(projectBotTemplateReleaseV1(source, metadata).content.identity.face?.shape?.mouth).toEqual([45, 46, 0.8]);
    source.content.identity.face.shape = { ...shape, fill: ['M0 0 H90 V90 Z'] };
    expect(BotTemplateArtifactV1Schema.parse(source)).toEqual(source);
    expect(PluginPublicationBotTemplateSchema.safeParse(publication()).success).toBe(false);
    expect(() => projectBotTemplateReleaseV1(source, metadata)).toThrow();
  });

  it('reads the ordinary Artifact writer receipt with its body-derived header excerpt', () => {
    const source = draft();
    if (source.state !== 'draft') throw new Error('fixture must be a draft');
    const face = { body: 'tall', shape: { v: 1,
      fill: ['M 8 82 L 8 18 L 28 30 Q 45 15 62 30 L 82 18 L 82 82 Z'],
      stroke: [['M 20 75 Q 45 88 70 75', 2]], cut: ['M 13 24 L 22 30 L 13 35 Z'],
      mouth: [45, 55, 0.8], origin: 'custom',
    } };
    source.content = BotTemplateContentV1Schema.parse({ ...source.content,
      identity: { ...source.content.identity, face } });
    const released = { v: 1 as const, state: 'released' as const, release: projectBotTemplateReleaseV1(source, metadata) };
    for (const artifact of [source, released]) {
      const body = JSON.stringify(artifact);
      const header = withArtifactExcerptV1(projectBotTemplateArtifactHeaderV1(artifact), body);
      expect(header.face).toEqual(face);
      expect(readBotTemplateArtifactV1({ header, body })).toEqual(artifact);
    }
  });

  it('accepts optional Store copy lineage and publishedAs metadata on Bot template headers', () => {
    const source = draft();
    if (source.state !== 'draft') throw new Error('fixture must be a draft');
    const released = { v: 1 as const, state: 'released' as const, release: projectBotTemplateReleaseV1(source, metadata) };
    const body = JSON.stringify(released);
    const header = {
      ...projectBotTemplateArtifactHeaderV1(released),
      storeCopy: {
        lineage: {
          source: { sourceId: 'community', itemId: 'garden-bot', version: '1.0.0' },
          baseContentHash: 'a'.repeat(64),
        },
      },
      publishedAs: {
        indexUrl: 'https://store.happier.dev',
        listingId: 'garden-bot',
      },
    };
    expect(readBotTemplateArtifactV1({ header, body })).toEqual(released);
  });
  it('allows selected template headers while ordinary browsing still excludes them', () => {
    expect(artifactActionListSelectionV1({ kinds: ['bot_template.v1'] }).kinds).toEqual(['bot_template.v1']);
    expect(artifactActionListSelectionV1({}).browserListed).toBe(true);
  });
  it('projects only selected reusable content and never source addresses or private candidates', () => {
    const input = draft();
    if (input.state !== 'draft') throw new Error('fixture must be a draft');
    const release = projectBotTemplateReleaseV1(input, metadata);
    expect(BotTemplateReleaseV1Schema.parse(release)).toEqual(release);
    expect(release.content.memoryRules).toEqual([{ key: 'rule', text: 'Prefer native plants' }]);
    expect(JSON.stringify(release)).not.toMatch(/PRIVATE_FACT|private-source|private-memory|releaseArtifactId|sourceSessionRef/);
    expect(input.candidates.memoryRules[1]?.selected).toBe(false);
  });

  it('keeps skill bundle binary companions and excludes private skills', () => {
    const input = draft();
    if (input.state !== 'draft') throw new Error('fixture must be a draft');
    const entries = [{ path: 'SKILL.md', contentKind: 'utf8' as const,
      contentBase64: Buffer.from('---\nname: garden\ndescription: Garden guide\n---\nGarden advice').toString('base64') },
    { path: 'seed.bin', contentKind: 'binary' as const, contentBase64: 'AAEC/w==' }];
    input.candidates.skills = [
      { key: 'shared', title: 'Garden', bundleSchemaId: 'skills.skill_md_v1', entries, selection: 'as_is' },
      { key: 'private', title: 'PRIVATE_SKILL', bundleSchemaId: 'skills.skill_md_v1', entries, selection: 'private' },
    ];
    const release = projectBotTemplateReleaseV1(input, metadata);
    expect(release.content.startsAs.skills).toEqual([{ key: 'shared', title: 'Garden', bundleSchemaId: 'skills.skill_md_v1', entries }]);
    expect(JSON.stringify(release)).not.toContain('PRIVATE_SKILL');
  });

  it('admits only valid released content for sharing and keeps drafts out of generic inventory', () => {
    const input = draft();
    if (input.state !== 'draft') throw new Error('fixture must be a draft');
    const draftResource = { artifactId: 'draft', header: { v: 1, kind: 'bot_template.v1', state: 'draft',
      title: 'Garden', description: '' }, body: JSON.stringify(input) };
    expect(botTemplateArtifactSharingAdapterV1.canShare(draftResource)).toBe(false);
    const release = projectBotTemplateReleaseV1(input, metadata);
    const releasedResource = { artifactId: 'release', header: { v: 1, kind: 'bot_template.v1', state: 'released',
      title: 'Garden', description: '', version: '1.0.0', changelog: 'First release' },
    body: JSON.stringify({ v: 1, state: 'released', release }) };
    expect(readBotTemplateArtifactV1(releasedResource)?.state).toBe('released');
    expect(botTemplateArtifactSharingAdapterV1.canShare(releasedResource)).toBe(true);
    expect(getArtifactKindPolicyV1('bot_template.v1')).toMatchObject({ browserListed: false, publicLinkAllowed: false, peopleSharingAllowed: true });
    expect(getArtifactUseTargetV1(draftResource).canShare).toBe(false);
    expect(getArtifactUseTargetV1(releasedResource).canShare).toBe(true);
    expect(getArtifactUseTargetV1(draftResource, 'signed_in').publicLinkAllowed).toBe(false);
    expect(getArtifactUseTargetV1(releasedResource, 'signed_in').publicLinkAllowed).toBe(true);
    expect(getArtifactUseTargetV1(releasedResource).publicLinkAllowed).toBe(false);
  });

  it('preserves additional worked examples through the strict release reader', () => {
    const release = { ...metadata, v: 1, content: content() };
    expect(readBotTemplateReleaseV1(release).content).toEqual(release.content);

    const items = [{ request: 'Request A', reply: 'Reply A' }, { request: 'Request B', reply: 'Reply B' }];
    const readWithExamples = (moreExamples: unknown) =>
      readBotTemplateReleaseV1({ ...release, content: { ...release.content, moreExamples } });
    expect(readWithExamples({ items }).content.moreExamples).toEqual({ items });
    const withLabel = { label: 'Example label', caption: 'Who asks', items };
    expect(readWithExamples(withLabel).content.moreExamples).toEqual(withLabel);
    const withSources = { items: [{ ...items[0], sources: [{ kind: 'shop', name: 'A page' }] }] };
    expect(readWithExamples(withSources).content.moreExamples).toEqual(withSources);
    expect(() => readWithExamples({ items: [{ ...items[0], sources: [{ kind: 'elsewhere', name: 'A page' }] }] })).toThrowError('invalid_request');
    expect(() => readWithExamples({ items, extra: true })).toThrowError('invalid_request');
    expect(() => readWithExamples({ items: [{ ...items[0], extra: true }] })).toThrowError('invalid_request');
  });

  it('rejects source bindings, invalid bundles, duplicate keys and future content instead of silently dropping them', () => {
    const current = content();
    expect(BotTemplateContentV1Schema.safeParse({ ...current, sourceSessionId: 'private' }).success).toBe(false);
    expect(BotTemplateContentV1Schema.safeParse({ ...current, memoryRules: [
      { key: 'same', text: 'one' }, { key: 'same', text: 'two' },
    ] }).success).toBe(false);
    expect(BotTemplateContentV1Schema.safeParse({ ...current, startsAs: { ...current.startsAs, skills: [
      { key: 'bad', title: 'Bad', bundleSchemaId: 'skills.skill_md_v1', entries: [] },
    ] } }).success).toBe(false);
    expect(() => readBotTemplateReleaseV1({ ...metadata, v: 2, content: current })).toThrowError('update_required');
    expect(() => readBotTemplateReleaseV1({ ...metadata, version: '1.0', v: 1, content: current })).toThrowError('invalid_request');
  });

  it('reports unsupported authored versions through the shared Artifact reader and refuses sharing', () => {
    const header = { v: 1, kind: 'bot_template.v1', state: 'draft', title: 'Garden', description: '' };
    for (const resource of [
      { header: { ...header, v: 2 }, body: JSON.stringify(draft()) },
      { header, body: JSON.stringify({ ...draft(), v: 2 }) },
      { header, body: JSON.stringify({ ...draft(), content: { ...content(), v: 2 } }) },
    ]) {
      expect(() => readBotTemplateArtifactV1(resource)).toThrowError('update_required');
      expect(botTemplateArtifactSharingAdapterV1.canShare({ artifactId: 'future', ...resource })).toBe(false);
    }
    expect(() => readBotTemplateReleaseV1({ ...metadata, v: 1, content: { ...content(), v: 2 } })).toThrowError('update_required');
  });
});
