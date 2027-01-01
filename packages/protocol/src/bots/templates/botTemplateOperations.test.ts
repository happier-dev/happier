import { roleInstructionsFromTextV1 } from '../../prompts/roles/roleInstructionsV1.js';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../../profiles/v2/schema.js';
import { describe, expect, it } from 'vitest';
import { createActionExecutor } from '../../actions/actionExecutor.js';
import { createWorkBoardArtifactBoundary } from '../../boards/workBoardArtifactV1.testkit.js';
import { createBotTemplateActionExecuteV1, listSharedBotTemplateSummariesV1, readBotTemplateAuthorDraftV1 } from './botTemplateOperations.js';
import { listArtifactHeadersV1 } from '../../artifacts/artifactListSelectionV1.js';
import { normalizeActionsSettingsV1 } from '../../actions/actionSettings.js';
import { setSessionCapabilityV1 } from '../../actions/executor/sessionCapabilities.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../../actions/executor/types.js';
import { createSkillActionExecuteV1 } from '../../prompts/library/skills/skillActionOperations.js';
import { skillFileFromBytesV1 } from '../../prompts/library/skills/skillZipV1.js';
import { SKILL_ACTION_OUTPUT_SCHEMAS_V1 } from '../../prompts/library/skills/skillActionSchemasV1.js';
import { SkillReadResultV1Schema } from '../../prompts/library/skills/skillReadV1.js';
import { readSkillInLibrary, type PromptLibraryStoredArtifact } from '../../prompts/library/promptLibraryActionOperations.js';
import { projectBotTemplateArtifactHeaderV1, readBotTemplateArtifactV1 } from './botTemplateV1.js';
import { BotTemplateActionOutputSchemasV1, type BotTemplateActionIdV1 } from './botTemplateActionsV1.js';
import type { BotTemplateOperationPortV1 } from './botTemplateOperations.js';

const sourceSessionRef = { serverId: 'home', sessionId: 'source-bot' };
const content = { v: 1 as const, identity: { name: 'Helper', description: 'Reusable helper' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Helper', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Helper', instructions: roleInstructionsFromTextV1('Help with work.'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
  memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } };
const draftId = '7e23f798-230a-42f3-931f-e38b20736333';
const releaseId = '84a6bc9c-0418-44f6-a593-8a751bde13e0';
const teamOwner = { kind: 'team', teamId: 'draft-team' } as const;
function fixture(options?: { grant?: () => Promise<void>; signedInLink?: BotTemplateOperationPortV1['signedInLink']; ownerDisplayName?: string | null;
  resolvePluginRelease?: BotTemplateOperationPortV1['resolvePluginRelease']; recipient?: BotTemplateOperationPortV1['recipient'];
  readSourceMetadata?: () => Readonly<Record<string, unknown>>; teamAccess?: 'admin' | 'view' }) {
  const boundary = createWorkBoardArtifactBoundary();
  const events: string[] = [];
  let sourceRef: { serverId: string; artifactId: string } | null = null;
  const ids = [draftId, releaseId, 'ea7d91e5-2ced-4f4b-9148-cb7165f51a35', 'd62ee0d6-0e91-4c6a-9677-daf5b557cc91', '6db991e9-0ccd-4b6c-81b7-332124a17401'];
  const transport = boundary.forAccount('author');
  const projectAccess = (row: NonNullable<Awaited<ReturnType<typeof transport.read>>>) => {
    if (row.owner?.kind !== 'team' || !options?.teamAccess) return row;
    const { ownerAccountId: _accountOwner, ...teamRow } = row;
    return { ...teamRow, access: options.teamAccess, canManageGrants: options.teamAccess === 'admin' };
  };
  const execute = createBotTemplateActionExecuteV1({
    artifacts: { ...transport,
      read: async (id, readOptions) => {
        const row = await transport.read(id, readOptions);
        return row ? projectAccess({ ...row, ...(options?.ownerDisplayName === undefined ? {} : { ownerDisplayName: options.ownerDisplayName }) }) : null;
      },
      create: async input => {
        events.push(`create:${input.artifactId}`);
        return projectAccess(await transport.create(input));
      } },
    randomId: () => ids.shift()!, nowMs: () => 100,
    readDraftSource: async (_source, _context, messageIds) => ({ draftRef: sourceRef, metadata: options?.readSourceMetadata?.() ?? {},
      ...(messageIds ? { requests: messageIds.map(id => ({ id: `request:${id}`, requestText: `Follow ${id}.` })) } : {}) }),
    writeSourceDraftRef: async (_source, value) => { sourceRef = value; events.push(`ref:${value.artifactId}`); },
    grant: async input => { events.push(`grant:${input.artifactId}:${input.accessLevel}`); await options?.grant?.(); },
    ...(options?.signedInLink ? { signedInLink: options.signedInLink } : {}),
    ...(options?.resolvePluginRelease ? { resolvePluginRelease: options.resolvePluginRelease } : {}),
    ...(options?.recipient ? { recipient: options.recipient } : {}),
  });
  const executor = createActionExecutor({ botTemplateAction: args => execute(args), prepareBotTemplateRelease: execute.prepareRelease });
  const run = (id: BotTemplateActionIdV1, input: unknown) => executor.execute(id, input,
    { surface: 'ui', serverId: 'home', runtimeAccountId: 'author', authority: 'present_user',
      actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {} }), presentUserConfirmation: { actionId: id } });
  return { boundary, events, run };
}

describe('template Actions through the executor', () => {
  it('reads both saved Skills before either settles and reopens the draft in selection order', async () => {
    const records = new Map<string, PromptLibraryStoredArtifact>();
    let metadata: Readonly<Record<string, unknown>> = {};
    const readArtifact = async (id: string) => records.get(id) ?? null;
    const setSkill = (skillId: string, state: 'on' | 'off', context: ActionExecutorContext) =>
      setSessionCapabilityV1({ request: { kind: 'skill', id: skillId, state, sessionId: sourceSessionRef.sessionId }, context,
        port: { readSession: async () => ({ metadata, sessionRunning: false,
          agent: { vendorResume: 'supported', skillsLiveReload: 'supported' }, launchRestart: 'automatic' }),
        resolveItem: async ({ id }) => records.has(id) ? id : null,
        writeMetadata: async ({ update }) => { metadata = { ...update(metadata) }; return 'updated'; } } });
    const skillActionExecute: NonNullable<ActionExecutorDeps['skillActionExecute']> =
      ({ actionId, input, context }) => createSkillActionExecuteV1({
        store: {
          read: readArtifact,
          create: async input => {
            const artifactId = `skill-${records.size + 1}`;
            const revision = { headerVersion: 1, bodyVersion: 1 };
            records.set(artifactId, { id: artifactId, header: input.header, body: input.body, owned: true, access: 'owner', revision });
            return { artifactId, revision, acknowledgedBody: input.body };
          },
          update: async () => { throw new Error('Recreating a draft must leave the Skill library untouched'); },
        },
        skillRules: { serverId: 'home', assertCurrent: () => {}, ruleWriteContext: () => ({ newId: () => 'rule', nowMs: 1 }),
          listSkills: async () => [], readCatalog: async () => ({ catalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] } }),
          writeRecord: async () => { throw new Error('A source Bot selection must never gain Account reach'); } },
        includeInSession: (_sessionId, skillId) => setSkill(skillId, 'on', context), randomId: () => 'rule', nowMs: () => 1,
      })(actionId, input, { surface: context.surface ?? null, invocationServices: context.invocationServices }, context.signal);
    const skillsRead: NonNullable<ActionExecutorDeps['skillsRead']> = ({ signal, ...request }) =>
      readSkillInLibrary({ store: { read: readArtifact }, request, signal });
    let readSelectedSkill = skillsRead;
    const f = fixture({ readSourceMetadata: () => metadata, recipient: { content: {
      skillsRead: (request, readContext) => readSelectedSkill(request, readContext),
    },
      readSession: async () => ({ metadata, revision: 1 }),
      writeInstance: async () => { throw new Error('Recreate only writes a private draft'); } } });
    const context = { surface: 'ui', authority: 'present_user', serverId: 'home', runtimeAccountId: 'author' } as const;
    const createSkill = async (name: string) => {
      const entries = [{ path: 'SKILL.md', contentKind: 'utf8' as const,
        contentBase64: Buffer.from(`---\nname: ${name}\ndescription: Used in the recreate regression\n---\nUse ${name}.\n`).toString('base64') }];
      return SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.create'].parse(
        await skillActionExecute({ actionId: 'skills.create', input: { name, files: entries, where: { kind: 'replace', rules: [] } }, context }));
    };
    const first = await createSkill('older');
    const selected = await createSkill('selected');
    const alsoSelected = await createSkill('also-selected');
    await createSkill('elsewhere');
    expect(await setSkill(first.skillId, 'on', context)).toMatchObject({ ok: true, state: 'on' });
    expect(await f.run('template.draft', { sourceSessionRef, content })).toMatchObject({ ok: true, result: { draftArtifactId: draftId } });
    await f.boundary.transport.delete(draftId);
    expect(await setSkill(first.skillId, 'off', context)).toMatchObject({ ok: true, state: 'off' });
    expect(await setSkill(selected.skillId, 'on', context)).toMatchObject({ ok: true, state: 'on' });
    expect(await setSkill(alsoSelected.skillId, 'on', context)).toMatchObject({ ok: true, state: 'on' });
    const savedSkill = SkillReadResultV1Schema.parse(await skillsRead({ skillId: selected.skillId, includeFileContents: true }, context));
    const secondSavedSkill = SkillReadResultV1Schema.parse(await skillsRead({ skillId: alsoSelected.skillId, includeFileContents: true }, context));
    expect(savedSkill.skillMd).toContain('Use selected.');
    expect(secondSavedSkill.skillMd).toContain('Use also-selected.');
    const firstReadStarted = Promise.withResolvers<void>();
    const releaseFirstRead = Promise.withResolvers<void>();
    const secondReadFinished = Promise.withResolvers<void>();
    const started: string[] = [];
    readSelectedSkill = async (request, readContext) => {
      if ('skillId' in request) started.push(request.skillId);
      if ('skillId' in request && request.skillId === selected.skillId) {
        firstReadStarted.resolve();
        await releaseFirstRead.promise;
      }
      try {
        return await skillsRead(request, readContext);
      } finally {
        if ('skillId' in request && request.skillId === alsoSelected.skillId) secondReadFinished.resolve();
      }
    };
    const draftInput = { sourceSessionRef, content, candidates: { memoryRules: [], skills: [] } };
    const recreating = f.run('template.draft', draftInput);
    await Promise.race([firstReadStarted.promise, recreating]);
    const startedBeforeEitherSettled = [...started];
    if (startedBeforeEitherSettled.includes(alsoSelected.skillId)) await secondReadFinished.promise;
    releaseFirstRead.resolve();
    expect(await recreating).toMatchObject({ ok: true, result: { draftArtifactId: draftId, summary: { includes: { skills: 2 } } } });
    const stored = await f.boundary.forAccount('author').read(draftId);
    expect(stored && readBotTemplateArtifactV1(stored)).toMatchObject({ state: 'draft', candidates: {
      skills: [expect.objectContaining({ key: 'skill-1', title: 'selected', sourceSkillId: selected.skillId, entries: savedSkill.fileContents }),
        expect.objectContaining({ key: 'skill-2', title: 'also-selected', sourceSkillId: alsoSelected.skillId, entries: secondSavedSkill.fileContents })],
    } });
    expect(started).toEqual([selected.skillId, alsoSelected.skillId]);

    readSelectedSkill = skillsRead;
    const capture = await f.run('template.draft', { sourceSessionRef, messageIds: ['selection'] });
    const newId = 'd62ee0d6-0e91-4c6a-9677-daf5b557cc91';
    expect(capture).toMatchObject({ ok: true, result: { draftArtifactId: newId } });
    const newRow = await f.boundary.forAccount('author').read(newId);
    const newDraft = newRow && readBotTemplateArtifactV1(newRow);
    expect(newDraft).toMatchObject({ state: 'draft', candidates: {
      memoryRules: [{ selected: false, text: 'Follow selection.', sourceRef: 'request:selection' }],
      skills: [expect.objectContaining({ title: 'selected', selection: 'private', entries: savedSkill.fileContents }),
        expect.objectContaining({ title: 'also-selected', selection: 'private', entries: secondSavedSkill.fileContents })],
    } });
    if (newDraft?.state !== 'draft' || !newRow) throw new Error('Expected the new private draft');
    expect(newDraft.content.startsAs.role.workspaceWrites).toBe('allow');
    expect(newDraft.content.startsAs.role.name).toBe(newDraft.content.identity.name);
    expect(newDraft.candidates.skills.every(skill => !skill.sourceSkillId)).toBe(true);
    expect(await f.run('template.draft', { sourceSessionRef, draftArtifactId: newId, expectedRevision: newRow.revision,
      content: { ...newDraft.content, identity: { name: 'Edited', description: '' } }, candidates: newDraft.candidates })).toMatchObject({ ok: true });
    expect(await f.boundary.forAccount('author').read(draftId)).toEqual(stored);
    expect(f.events.filter(event => event.startsWith('ref:'))).toEqual([`ref:${draftId}`]);

    await f.boundary.transport.delete(draftId);
    records.delete(alsoSelected.skillId);
    expect(await f.run('template.draft', draftInput)).toMatchObject({ ok: false, errorCode: 'not_found' });
    expect(await f.boundary.forAccount('author').read(draftId)).toBeNull();
    expect(startedBeforeEitherSettled).toEqual([selected.skillId, alsoSelected.skillId]);
  });

  it("starts a first draft with the source Bot's own face and keeps what the author chose afterwards", async () => {
    const f = fixture({ readSourceMetadata: () => ({ botFace: { seed: 'harbor', body: 'cat', pet: { kind: 'accountPet', accountPetId: 'my-moss' } } }) });
    expect(await f.run('template.draft', { sourceSessionRef, content })).toMatchObject({ ok: true, result: {
      summary: { identity: { name: 'Helper', face: { seed: 'harbor', body: 'cat' } } } } });
    const readFace = async () => {
      const stored = await f.boundary.forAccount('author').read(draftId);
      const artifact = stored && readBotTemplateArtifactV1(stored);
      return artifact?.state === 'draft' ? artifact.content.identity.face : null;
    };
    // The person's own pet stays with them; the copy carries the face underneath.
    expect(await readFace()).toEqual({ seed: 'harbor', body: 'cat' });
    expect(await f.run('template.draft', { sourceSessionRef, content, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }))
      .toMatchObject({ ok: true });
    expect(await readFace()).toBeUndefined();
    // A copied template without a face doesn't take one from the Bot it is copied to.
    const copied = await f.run('template.draft', { sourceSessionRef, copy: true, content });
    expect(copied).toMatchObject({ ok: true, result: { summary: { identity: { name: 'Helper' } } } });
    expect(copied).not.toHaveProperty('result.summary.identity.face');
  });

  it('rejects malformed draft art and carries normalized art through release and recipient preview', async () => {
    const f = fixture();
    const shape = { v: 1, fill: ['M20 0 L100 0 L100 80 L20 80 Z'], mouth: [60, 46, 0.8] };
    const authored = { ...content, identity: { ...content.identity, face: { shape } } };
    expect(await f.run('template.draft', { sourceSessionRef, content: { ...authored,
      identity: { ...authored.identity, face: { shape: { ...shape, fill: ['M0 0 H90 V90 Z'] } } },
    } })).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(f.boundary.rows.size).toBe(0);
    expect(await f.run('template.draft', { sourceSessionRef, content: authored }))
      .toMatchObject({ ok: true, result: { summary: { identity: { face: { shape: { mouth: [45, 46, 0.8] } } } } } });
    expect(await f.run('template.release', { draftArtifactId: draftId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      version: '1.0.0', changelog: '' })).toMatchObject({ ok: true });
    expect(await f.run('template.preview', { source: { kind: 'artifact', serverId: 'home', artifactId: releaseId } }))
      .toMatchObject({ ok: true, result: { release: { content: { identity: { face: { shape: { mouth: [45, 46, 0.8] } } } } } } });
  });

  it.each(['template.updates.diff', 'template.updates.skip', 'template.follow.stop'] as const)(
    'preserves the missing-instance refusal for %s on an incomplete copy', async actionId => {
      const f = fixture({ recipient: {
        // The persisted Session boundary exposes a birth whose content setup did not finish.
        readSession: async () => ({ metadata: { work: { bot: true, createdAsBot: true } }, revision: 0 }),
        writeInstance: async () => { throw new Error('An update must not initialize the copy'); },
      } });
      expect(await f.run(actionId, { sessionRef: sourceSessionRef,
        ...(actionId === 'template.updates.skip' ? { version: '1.1.0' } : {}) }))
        .toMatchObject({ ok: false, errorCode: 'template_instance_unavailable' });
      expect(f.boundary.rows.size).toBe(0);
    });
  it('retains explicit UI snapshot CAS and refuses a different draft for the same Bot', async () => {
    const f = fixture();
    await f.run('template.draft', { sourceSessionRef, content });
    const reviewed = { sourceSessionRef, content, expectedRevision: { headerVersion: 1, bodyVersion: 1 } };
    expect(await f.run('template.draft', reviewed)).toMatchObject({ ok: true, result: {
      draftArtifactId: draftId, revision: { headerVersion: 2, bodyVersion: 2 },
    } });
    const current = f.boundary.rows.get(draftId);
    expect(await f.run('template.draft', { ...reviewed, content: { ...content, startsAs: { ...content.startsAs, role: { ...content.startsAs.role,
                instructions: roleInstructionsFromTextV1('Stale edit') } } } }))
      .toMatchObject({ ok: false, errorCode: 'version_mismatch' });
    expect(f.boundary.rows.get(draftId)).toEqual(current);
    expect(await f.run('template.draft', { ...reviewed, draftArtifactId: releaseId }))
      .toMatchObject({ ok: false, errorCode: 'invalid_request' });
    expect(f.boundary.rows.size).toBe(1);
  });
  it('saves a draft whose stored addresses carry another computer’s name for this Home', async () => {
    const f = fixture();
    const elsewhere = { ...sourceSessionRef, serverId: 'env_other-computer' };
    expect(await f.run('template.draft', { sourceSessionRef: elsewhere, content })).toMatchObject({ ok: true });
    expect(await f.run('template.draft', { sourceSessionRef, draftArtifactId: draftId, content,
      expectedRevision: { headerVersion: 1, bodyVersion: 1 } })).toMatchObject({ ok: true, result: { draftArtifactId: draftId, sourceSessionRef } });
    expect(f.boundary.rows.size).toBe(1);
  });
  it('does not recreate a deleted default draft when saving a reviewed revision', async () => {
    const f = fixture();
    const expectedRevision = { headerVersion: 1, bodyVersion: 1 };
    expect(await f.run('template.draft', { sourceSessionRef, content })).toMatchObject({
      ok: true, result: { draftArtifactId: draftId, revision: expectedRevision },
    });
    await f.boundary.transport.delete(draftId);
    const edited = { ...content, identity: { ...content.identity, name: 'Local edit' } };
    expect(await f.run('template.draft', {
      sourceSessionRef, draftArtifactId: draftId, expectedRevision, content: edited,
    })).toMatchObject({ ok: false, errorCode: 'artifact_not_found' });
    expect(await f.run('template.draft', { sourceSessionRef, expectedRevision, content: edited }))
      .toMatchObject({ ok: false, errorCode: 'artifact_not_found' });
    expect(await f.boundary.forAccount('author').read(draftId)).toBeNull();
  });

  it('returns a typed admission failure when the signed-in release draft is missing', async () => {
    const f = fixture({ signedInLink: async () => {} });
    await expect(f.run('template.release', { draftArtifactId: draftId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      version: '1.0.0', changelog: '', share: { recipients: [], signedInLink: true } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'artifact_not_found' });
    expect(f.events).toEqual([]);
  });
  it('refuses a signed-in release without transient delivery before writing or granting', async () => {
    const f = fixture();
    await f.run('template.draft', { sourceSessionRef, content });
    const before = [...f.events];
    expect(await f.run('template.release', { draftArtifactId: draftId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      version: '1.0.0', changelog: '', share: { recipients: [{ kind: 'account', accountId: 'recipient' }], signedInLink: true } }))
      .toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    expect(f.events).toEqual(before);
  });
  it('shares a reviewed release with Team principals and a signed-in link through the parent operation', async () => {
    const links: string[] = [];
    const f = fixture({ signedInLink: async ({ artifactId }) => { links.push(artifactId); } });
    await f.run('template.draft', { sourceSessionRef, content });
    const result = await f.run('template.release', { draftArtifactId: draftId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      version: '1.0.0', changelog: '', share: { recipients: [{ kind: 'team', teamId: 'team' }], signedInLink: true } });
    expect(result).toMatchObject({ ok: true, result: { artifactId: releaseId } });
    expect(links).toEqual([releaseId]);
    expect(f.events).toContain(`grant:${releaseId}:view`);
  });
  it('projects received released summaries from one structural page and keeps sparse query continuation', async () => {
    const calls: unknown[] = [];
    const header = { v: 1, kind: 'bot_template.v1', state: 'released', title: 'Garden',
      description: 'Native plants', version: '1.2.3', changelog: '' };
    const items = [
      { artifactId: 'released', header, ownerAccountId: 'author', ownerDisplayName: 'Maya', createdAt: 1, updatedAt: 3 },
      { artifactId: 'draft', header: { v: 1, kind: 'bot_template.v1', state: 'draft', title: 'Draft', description: '' }, ownerAccountId: 'author', createdAt: 1, updatedAt: 2 },
      { artifactId: 'unknown-author', // A newer version may have added a field.
        header: { ...header, title: 'Tree', addedLater: { value: 1 } }, ownerAccountId: 'other', createdAt: 1, updatedAt: 1 },
    ];
    const list: Parameters<typeof listSharedBotTemplateSummariesV1>[0]['list'] = options => listArtifactHeadersV1({ options,
      encodeCursor: item => item.artifactId, readPage: async request => { calls.push(request);
        return { items, nextCursor: 'unknown-author', kindCoverage: { status: 'complete', unclassifiedCount: 0 } }; } });
    const result = await listSharedBotTemplateSummariesV1({ serverId: 'home', list, limit: 3 });
    expect(result.items).toEqual([
      { source: { kind: 'artifact', serverId: 'home', artifactId: 'released' }, ownerAccountId: 'author', ownerDisplay: 'Maya',
        identity: { name: 'Garden', description: 'Native plants' }, version: '1.2.3' },
      { source: { kind: 'artifact', serverId: 'home', artifactId: 'unknown-author' }, ownerAccountId: 'other', ownerDisplay: null,
        identity: { name: 'Tree', description: 'Native plants' }, version: '1.2.3' },
    ]);
    expect(result.nextCursor).toBe('unknown-author');
    expect(calls).toEqual([{ audience: 'received', kinds: ['bot_template.v1'], limit: 3 }]);
    const searched = await listSharedBotTemplateSummariesV1({ serverId: 'home', list, limit: 3, query: 'absent' });
    expect(searched).toMatchObject({ items: [], nextCursor: 'unknown-author', coverage: 'complete' });
    expect((await listSharedBotTemplateSummariesV1({ serverId: 'home', list, query: 'plants' })).items).toHaveLength(2);
  });
  it('does not invent Artifact owner or sharing facts for a plugin release', async () => {
    const release = { v: 1 as const, version: '1.0.0', releasedAtMs: 1, changelog: '',
      content: { ...content, identity: { ...content.identity, madeFromName: 'Carried source name' } } };
    const f = fixture({ resolvePluginRelease: async source => ({ source, release }) });
    const source = { kind: 'plugin', registryItem: { sourceId: 'npm', itemId: 'helper', version: '1.0.0' }, contributionId: 'template' };
    const result = await f.run('template.preview', { source });
    expect(result).toMatchObject({ ok: true, result: { release } });
    if (result.ok) {
      expect(result.result).not.toHaveProperty('presentation');
      expect(result.result).not.toHaveProperty('requesterAuthorship');
    }
    expect(f.boundary.reads).toEqual([]);
  });
  it.each(['Maya Rowan', null, undefined])('previews only admitted owner presentation, without treating carried identity as authorship (%s)', async ownerDisplayName => {
    const f = fixture({ ownerDisplayName });
    const authored = { ...content, identity: { ...content.identity, name: 'Carried Bot name', madeFromName: 'Carried source name' } };
    await f.run('template.draft', { sourceSessionRef, content: authored });
    await f.run('template.release', { draftArtifactId: draftId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      version: '1.2.3', changelog: '' });
    const reads = f.boundary.reads.length;
    const result = await f.run('template.preview', { source: { kind: 'artifact', serverId: 'home', artifactId: releaseId } });
    expect(result).toMatchObject({ ok: true, result: { release: { version: '1.2.3' },
      presentation: { shared: false, ...(ownerDisplayName === undefined ? {} : { ownerDisplayName }) } } });
    if (result.ok) expect(Reflect.get(result.result as object, 'presentation')).toEqual({ shared: false,
      ...(ownerDisplayName === undefined ? {} : { ownerDisplayName }) });
    expect(f.boundary.reads.slice(reads)).toEqual([releaseId]);
  });
  it('previews a granted release without deriving execution authority from carried identity', async () => {
    const f = fixture();
    await f.run('template.draft', { sourceSessionRef, content: { ...content,
      identity: { ...content.identity, name: 'author', madeFromName: 'author' } } });
    await f.run('template.release', { draftArtifactId: draftId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      version: '1.0.0', changelog: '' });
    f.boundary.rows.set(releaseId, { ...f.boundary.rows.get(releaseId)!, ownerAccountId: 'other', access: 'view' });
    const reads = f.boundary.reads.length;
    const result = await f.run('template.preview', { source: { kind: 'artifact', serverId: 'home', artifactId: releaseId } });
    expect(result).toMatchObject({ ok: true, result: { release: { version: '1.0.0' } } });
    if (result.ok) expect(result.result).not.toHaveProperty('requesterAuthorship');
    expect(f.boundary.reads.slice(reads)).toEqual([releaseId]);
  });
  it('downloads the exact binary companion without creating recipient content', async () => {
    const f = fixture();
    const portable = { ...content, startsAs: { ...content.startsAs, skills: [{ key: 'guide', title: 'Guide', bundleSchemaId: 'skills.skill_md_v1', entries: [
      { path: 'SKILL.md', contentBase64: 'LS0tCm5hbWU6IGd1aWRlCmRlc2NyaXB0aW9uOiBndWlkZQotLS0KSGVscC4=', contentKind: 'utf8' },
      { path: 'images/example.bin', contentBase64: 'AAH//g==', contentKind: 'binary' },
    ] }] } };
    await f.run('template.draft', { sourceSessionRef, content: portable });
    await f.run('template.release', { draftArtifactId: draftId, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, version: '1.0.0', changelog: '' });
    const before = [...f.events];
    const source = { kind: 'artifact', serverId: 'home', artifactId: releaseId };
    expect(await f.run('template.export_file', { source, skillKey: 'guide', path: 'images/example.bin' }))
      .toMatchObject({ ok: true, result: { fileName: 'example.bin', contentBase64: 'AAH//g==', contentKind: 'binary' } });
    expect(await f.run('template.export_file', { source, skillKey: 'guide', path: '../private' }))
      .toMatchObject({ ok: false, errorCode: 'not_found' });
    expect(f.events).toEqual(before);
  });
  it('allows agent drafting by default and routes release and explicit draft Ask through ordinary approval', async () => {
    const executor = createActionExecutor({});
    const context = { surface: 'agent' as const, authority: 'account_automation' as const, serverId: 'home' };
    expect(await executor.prepare('template.draft', { sourceSessionRef, content }, context)).toMatchObject({ kind: 'ready' });
    const input = { draftArtifactId: draftId, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, version: '1.0.0', changelog: '',
      share: { recipients: [{ kind: 'account', accountId: 'recipient' }] } };
    expect(await executor.execute('template.release', input, context)).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    expect(await executor.execute('template.draft', { sourceSessionRef, content }, { ...context,
      actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: { 'template.draft': { approvalRequiredSurfaces: ['agent'] } } }) }))
      .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
  });
  it('captures one release approval containing the reviewed revision and named grant operands', async () => {
    const requests: unknown[] = [];
    const executor = createActionExecutor({ approvalsCreate: async ({ request }) => {
      requests.push(request); return { artifactId: 'approval', request };
    } });
    const input = { draftArtifactId: draftId, expectedRevision: { headerVersion: 4, bodyVersion: 6 }, version: '1.2.3', changelog: 'Reviewed notes',
      share: { recipients: [{ kind: 'account', accountId: 'recipient' }] } };
    const result = await executor.execute('template.release', input, { surface: 'agent', authority: 'account_automation', serverId: 'home',
      actionCaller: { kind: 'host' }, actionRequestId: 'template-release-review', defaultSessionMachineId: 'machine',
      serverIdentityId: 'srv_home', runtimeAccountId: 'author', defaultSessionId: 'source-bot' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ actionId: 'template.release', actionArgs: input });
  });
  it('opens a released preview with one addressed read and no recipient writes', async () => {
    const f = fixture();
    await f.run('template.draft', { sourceSessionRef, content });
    await f.run('template.release', { draftArtifactId: draftId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      version: '1.0.0', changelog: 'First release' });
    const before = [...f.events];
    const reads = f.boundary.reads.length;
    const source = { kind: 'artifact', serverId: 'home', artifactId: releaseId };
    expect(await f.run('template.preview', { source })).toMatchObject({ ok: true,
      result: { source, release: { version: '1.0.0', content }, revision: { headerVersion: 1, bodyVersion: 1 } } });
    expect(f.boundary.reads.slice(reads)).toEqual([releaseId]);
    expect(f.events).toEqual(before);
    expect(await f.run('template.preview', { source: { ...source, artifactId: draftId } }))
      .toMatchObject({ ok: false, errorCode: 'invalid_request' });
    expect(await f.run('template.preview', { source: { ...source, serverId: 'other-home' } }))
      .toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
  });
  it('creates one Team-owned Bot draft through the existing Session-bound Action', async () => {
    const f = fixture({ teamAccess: 'admin' });
    const candidates = { roleSourceId: 'private-original-role', skills: [],
      memoryRules: [
        { key: 'secret', text: 'Private memory', sourceRef: 'private-memory-ref', selected: false, personal: true },
        { key: 'reviewed', text: 'Reviewed memory', sourceRef: 'reviewed-memory-ref', selected: true, personal: false },
      ] };
    expect(await f.run('template.draft', { sourceSessionRef, content, candidates, owner: teamOwner }))
      .toMatchObject({ ok: true, result: { draftArtifactId: draftId, sourceSessionRef } });
    expect(f.events).toEqual([`ref:${draftId}`, `create:${draftId}`]);
    const created = await f.boundary.transport.read(draftId);
    expect(created).toMatchObject({ owner: teamOwner, header: { state: 'draft' } });
    expect(readBotTemplateArtifactV1(created!)).toMatchObject({ state: 'draft', sourceSessionRef,
      content: { ...content, memoryRules: [{ key: 'reviewed', text: 'Reviewed memory' }] } });
    expect(created?.body).not.toMatch(/Private memory|private-original-role|memory-ref/);
    expect(await f.boundary.transport.read(releaseId)).toBeNull();
  });

  it('copies a Bot as an addressed Team draft without replacing its Session draft', async () => {
    const f = fixture({ teamAccess: 'admin' });
    expect(await f.run('template.draft', { sourceSessionRef, content })).toMatchObject({ ok: true });
    const original = await f.boundary.transport.read(draftId);
    f.events.length = 0;

    const copied = await f.run('template.draft', { copy: true, sourceSessionRef, content, owner: teamOwner });
    expect(copied).toMatchObject({ ok: true });
    if (!copied.ok) throw new Error(copied.error);
    const copy = BotTemplateActionOutputSchemasV1['template.draft'].parse(copied.result);
    expect(copy.draftArtifactId).not.toBe(draftId);
    expect(copy.sourceSessionRef).toEqual(sourceSessionRef);
    expect(f.events).toEqual([`create:${copy.draftArtifactId}`]);
    expect(f.boundary.updates).toEqual([]);
    const created = await f.boundary.transport.read(copy.draftArtifactId);
    expect(created).toMatchObject({ owner: teamOwner, header: { state: 'draft' } });
    const draft = readBotTemplateArtifactV1(created!);
    expect(draft).toMatchObject({ state: 'draft', sourceSessionRef, content });
    if (draft?.state !== 'draft') throw new Error('The copied Artifact must contain a draft');
    expect(await f.boundary.transport.read(draft.releaseArtifactId)).toBeNull();

    const edited = { draftArtifactId: copy.draftArtifactId, expectedRevision: copy.revision,
      content: { ...content, identity: { ...content.identity, name: 'Team copy' } },
      candidates: { roleSourceId: 'private-editor-role', memoryRules: [], skills: [] } };
    expect(await f.run('template.draft', { ...edited, sourceSessionRef: { ...sourceSessionRef, sessionId: 'other-bot' } }))
      .toMatchObject({ ok: false, errorCode: 'invalid_request' });
    expect(await f.run('template.draft', { ...edited, sourceSessionRef })).toMatchObject({ ok: true,
      result: { draftArtifactId: copy.draftArtifactId, revision: { headerVersion: 2, bodyVersion: 2 } } });
    expect(f.boundary.updates).toEqual([copy.draftArtifactId]);
    const reopened = await f.boundary.transport.read(copy.draftArtifactId);
    expect(readBotTemplateArtifactV1(reopened!)).toMatchObject({ content: { identity: { name: 'Team copy' } } });
    expect(reopened?.body).not.toContain('private-editor-role');
    expect(await f.boundary.transport.read(draftId)).toEqual(original);
    expect(await f.run('template.draft', { ...edited, sourceSessionRef }))
      .toMatchObject({ ok: false, errorCode: 'version_mismatch' });
    expect(await f.run('template.draft', { sourceSessionRef, content })).toMatchObject({ ok: true,
      result: { draftArtifactId: draftId } });
  });

  it('opens Team draft authoring only to Home-admitted managers and preserves the release boundary', async () => {
    const f = fixture({ teamAccess: 'admin' });
    expect(await f.run('template.draft', { sourceSessionRef, content, owner: teamOwner })).toMatchObject({ ok: true });
    const row = await f.boundary.transport.read(draftId);
    expect(readBotTemplateAuthorDraftV1({ ...row!, owner: teamOwner, access: 'admin', canManageGrants: true }))
      .toMatchObject({ state: 'draft' });
    expect(() => readBotTemplateAuthorDraftV1({ ...row!, owner: teamOwner, access: 'view', canManageGrants: false }))
      .toThrow(expect.objectContaining({ code: 'artifact_access_forbidden' }));
    expect(await f.run('template.release', { draftArtifactId: draftId, expectedRevision: row!.revision,
      version: '1.0.0', changelog: '' })).toMatchObject({ ok: false, errorCode: 'artifact_access_forbidden' });
    expect(await f.boundary.transport.read(releaseId)).toBeNull();
  });

  it('writes the private source pointer before creating a draft and releases only portable content', async () => {
    const f = fixture();
    const drafted = await f.run('template.draft', { sourceSessionRef, content });
    expect(drafted).toMatchObject({ ok: true, result: { draftArtifactId: draftId, revision: { headerVersion: 1, bodyVersion: 1 } } });
    expect(f.events).toEqual([`ref:${draftId}`, `create:${draftId}`]);
    expect(f.boundary.reads).toEqual([]);
    const released = await f.run('template.release', { draftArtifactId: draftId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      version: '1.0.0', changelog: 'First release', share: { recipients: [{ kind: 'account', accountId: 'recipient' }] } });
    expect(released).toMatchObject({ ok: true, result: { artifactId: releaseId, reused: false, release: { version: '1.0.0', content } } });
    expect(f.boundary.reads).toEqual([draftId, releaseId]);
    const row = f.boundary.rows.get(releaseId)!;
    expect(typeof row.body).toBe('string');
    expect(JSON.parse(String(row.body))).toEqual({ v: 1, state: 'released', release: { v: 1, version: '1.0.0', changelog: 'First release', releasedAtMs: 100, content } });
    expect(row).toHaveProperty('savedBy', null);
    expect(row.header).not.toHaveProperty('sourceSessionRef');
    expect(f.events.at(-1)).toBe(`grant:${releaseId}:view`);
  });

  it('keeps a nameless General copy editable but refuses to release it until named', async () => {
    const f = fixture();
    const entries = (markdown: string) => [skillFileFromBytesV1('SKILL.md', new TextEncoder().encode(markdown))];
    const original = entries('---\nname: original\n---\nOriginal instructions');
    const invalid = entries('---\ndescription: Help with reviews\n---\nCheck the changed files.');
    const candidates = (entries: ReturnType<typeof skillFileFromBytesV1>[]) => ({ memoryRules: [], skills: [{
      key: 'guide', title: 'Private guide', bundleSchemaId: 'skills.skill_md_v1', entries: original, selection: 'general_copy',
      generalCopy: { title: 'Review guide', entries },
    }] });
    const firstRevision = { headerVersion: 1, bodyVersion: 1 };
    expect(await f.run('template.draft', { sourceSessionRef, content, candidates: candidates(invalid) }))
      .toMatchObject({ ok: true, result: { draftArtifactId: draftId, revision: firstRevision } });
    const draft = await f.boundary.transport.read(draftId);
    expect(draft && readBotTemplateArtifactV1(draft)).toMatchObject({ state: 'draft', candidates: candidates(invalid) });
    const releaseInput = { draftArtifactId: draftId, version: '1.0.0', changelog: '',
      share: { recipients: [{ kind: 'account', accountId: 'recipient' }] } };
    expect(await f.run('template.release', { ...releaseInput, expectedRevision: firstRevision })).toMatchObject({
      ok: false, errorCode: 'invalid_skill_name',
      details: { skillKey: 'guide', skillTitle: 'Review guide', entryPath: 'SKILL.md' },
    });
    expect(await f.boundary.transport.read(releaseId)).toBeNull();
    expect(f.events).toEqual([`ref:${draftId}`, `create:${draftId}`]);

    const corrected = entries('---\nname: reviews\ndescription: Help with reviews\n---\nCheck the changed files.');
    const secondRevision = { headerVersion: 2, bodyVersion: 2 };
    expect(await f.run('template.draft', { sourceSessionRef, content, candidates: candidates(corrected), expectedRevision: firstRevision }))
      .toMatchObject({ ok: true, result: { revision: secondRevision } });
    expect(await f.run('template.release', { ...releaseInput, expectedRevision: secondRevision })).toMatchObject({
      ok: true, result: { release: { content: { startsAs: { skills: [{ key: 'guide', title: 'Review guide', entries: corrected }] } } } },
    });
  });

  it('retains a Store listing locator on its same draft and release Artifacts through normal saves', async () => {
    const f = fixture();
    const author = f.boundary.forAccount('author');
    const draftPublishedAs = { indexUrl: 'https://index.invalid', listingId: 'draft-listing' };
    const releasePublishedAs = { indexUrl: 'https://index.invalid', listingId: 'release-listing' };
    await f.run('template.draft', { sourceSessionRef, content });
    const originalDraft = await author.read(draftId);
    if (!originalDraft || typeof originalDraft.body !== 'string') throw new Error('The Artifact test boundary must create the draft');
    const publishedDraft = await author.update({ artifactId: draftId, expectedRevision: originalDraft.revision,
      header: { ...originalDraft.header, publishedAs: draftPublishedAs }, body: originalDraft.body });
    expect(publishedDraft).toEqual({ ok: true, revision: { headerVersion: 2, bodyVersion: 2 } });
    if (!publishedDraft.ok) throw new Error('The Artifact test boundary must acknowledge the draft locator update');

    const saved = await f.run('template.draft', { sourceSessionRef, content: { ...content,
      firstTask: 'Keep publishing from this listing.' }, expectedRevision: publishedDraft.revision });
    expect(saved).toMatchObject({ ok: true, result: { revision: { headerVersion: 3, bodyVersion: 3 } } });
    const reopenedDraft = await author.read(draftId);
    expect(reopenedDraft?.header).toMatchObject({ publishedAs: draftPublishedAs });
    expect(readBotTemplateArtifactV1(reopenedDraft!)).toMatchObject({ state: 'draft' });

    const firstRelease = await f.run('template.release', { draftArtifactId: draftId,
      expectedRevision: reopenedDraft!.revision, version: '1.0.0', changelog: 'First publication' });
    expect(firstRelease).toMatchObject({ ok: true, result: { revision: { headerVersion: 1, bodyVersion: 1 } } });
    const originalRelease = await author.read(releaseId);
    if (!originalRelease || typeof originalRelease.body !== 'string') throw new Error('The Artifact test boundary must create the release');
    expect(originalRelease.header).not.toHaveProperty('publishedAs');
    const publishedRelease = await author.update({ artifactId: releaseId, expectedRevision: originalRelease.revision,
      header: { ...originalRelease.header, publishedAs: releasePublishedAs }, body: originalRelease.body });
    expect(publishedRelease).toEqual({ ok: true, revision: { headerVersion: 2, bodyVersion: 2 } });
    if (!publishedRelease.ok) throw new Error('The Artifact test boundary must acknowledge the release locator update');

    const nextRelease = await f.run('template.release', { draftArtifactId: draftId,
      expectedRevision: reopenedDraft!.revision, version: '1.0.1', changelog: 'Next publication' });
    expect(nextRelease).toMatchObject({ ok: true, result: { artifactId: releaseId, reused: false,
      revision: { headerVersion: 3, bodyVersion: 3 } } });
    const reopenedRelease = await author.read(releaseId);
    expect(reopenedRelease?.header).toMatchObject({ publishedAs: releasePublishedAs });
    expect(readBotTemplateArtifactV1(reopenedRelease!)).toMatchObject({ state: 'released', release: { version: '1.0.1' } });
    expect(JSON.parse(String(reopenedRelease!.body))).not.toHaveProperty('publishedAs');
  });

  it('refuses a non-owner incumbent returned by same-id draft creation', async () => {
    const f = fixture();
    const draft = { v: 1 as const, state: 'draft' as const, sourceSessionRef, releaseArtifactId: releaseId,
      content, candidates: { memoryRules: [], skills: [] } };
    f.boundary.rows.set(draftId, { artifactId: draftId, header: projectBotTemplateArtifactHeaderV1(draft),
      body: JSON.stringify(draft), revision: { headerVersion: 1, bodyVersion: 1 }, access: 'view', shared: false });
    expect(await f.run('template.draft', { sourceSessionRef, content }))
      .toMatchObject({ ok: false, errorCode: 'artifact_access_forbidden' });
  });

  it('rejects stale reviewed revisions before writing or granting and reuses an unchanged release', async () => {
    const f = fixture();
    await f.run('template.draft', { sourceSessionRef, content });
    const input = { draftArtifactId: draftId, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, version: '1.0.0', changelog: '' };
    expect(await f.run('template.release', input)).toMatchObject({ ok: true });
    const writes = [...f.events];
    expect(await f.run('template.release', input)).toMatchObject({ ok: true, result: { reused: true, release: { version: '1.0.0' } } });
    expect(f.events).toEqual(writes);
    expect(await f.run('template.release', { ...input, expectedRevision: { headerVersion: 2, bodyVersion: 2 } }))
      .toMatchObject({ ok: false, errorCode: 'version_mismatch' });
    expect(f.events).toEqual(writes);
  });

  it('keeps reviewed version and notes aligned with publication when content is unchanged', async () => {
    const f = fixture();
    await f.run('template.draft', { sourceSessionRef, content });
    const input = { draftArtifactId: draftId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      version: '1.0.0', changelog: 'First release' };
    await f.run('template.release', input);
    expect(await f.run('template.release', { ...input, changelog: 'Unreviewed replacement notes' }))
      .toMatchObject({ ok: false, errorCode: 'bot_template_release_version_required' });
    expect(await f.run('template.release', { ...input, version: '0.9.0' }))
      .toMatchObject({ ok: false, errorCode: 'bot_template_release_version_required' });
    const next = { ...input, version: '1.1.0', changelog: 'A deliberate new publication' };
    expect(await f.run('template.release', next)).toMatchObject({ ok: true, result: {
      reused: false, release: { version: next.version, changelog: next.changelog, content } } });
    const revision = f.boundary.rows.get(releaseId)!.revision;
    expect(await f.run('template.release', next)).toMatchObject({ ok: true, result: {
      reused: true, revision, release: { version: next.version, changelog: next.changelog } } });
    expect(f.boundary.rows.get(releaseId)!.revision).toEqual(revision);
  });

  it('preserves the reviewed publication timestamp in the released portable bytes', async () => {
    const f = fixture();
    await f.run('template.draft', { sourceSessionRef, content });
    const input = { draftArtifactId: draftId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      version: '1.0.0', changelog: 'Reviewed publication', releasedAtMs: 54321 };
    expect(await f.run('template.release', input)).toMatchObject({ ok: true, result: {
      reused: false, release: { releasedAtMs: input.releasedAtMs, version: input.version, changelog: input.changelog, content } } });
    expect(JSON.parse(String(f.boundary.rows.get(releaseId)!.body)).release.releasedAtMs).toBe(input.releasedAtMs);
    expect(await f.run('template.release', { ...input, releasedAtMs: 54322 }))
      .toMatchObject({ ok: false, errorCode: 'bot_template_release_version_required' });
  });

  it('keeps content operations usable when a headless host has no presenter', async () => {
    const f = fixture();
    expect(await f.run('template.draft', { sourceSessionRef, content })).toMatchObject({ ok: true });
    expect(await f.run('template.open', { sourceSessionRef, draftArtifactId: draftId }))
      .toMatchObject({ ok: false, errorCode: 'surface_unavailable' });
  });

  it('preserves typed grant failures and retries the same release without another write', async () => {
    let refused = true;
    const f = fixture({ grant: async () => { if (refused) throw Object.assign(new Error('refused'), { code: 'artifact_e2ee_to_plain_forbidden' }); } });
    await f.run('template.draft', { sourceSessionRef, content });
    const input = { draftArtifactId: draftId, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, version: '1.0.0', changelog: '',
      share: { recipients: [{ kind: 'account', accountId: 'recipient' }] } };
    expect(await f.run('template.release', input)).toMatchObject({ ok: false, errorCode: 'artifact_e2ee_to_plain_forbidden' });
    refused = false;
    expect(await f.run('template.release', input)).toMatchObject({ ok: true, result: { artifactId: releaseId, reused: true } });
    expect(f.events.filter(event => event === `create:${releaseId}`)).toHaveLength(1);
  });

  it('keeps an existing release intact while privately editing and requires a newer SemVer for changed content', async () => {
    const f = fixture();
    await f.run('template.draft', { sourceSessionRef, content });
    const input = { draftArtifactId: draftId, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, version: '1.0.0', changelog: '' };
    await f.run('template.release', input);
    const releasedBody = f.boundary.rows.get(releaseId)!.body;
    const changed = { ...content, startsAs: { ...content.startsAs, role: { ...content.startsAs.role,
                instructions: roleInstructionsFromTextV1('New reusable instructions') } } };
    await f.run('template.draft', { sourceSessionRef, draftArtifactId: draftId, expectedRevision: input.expectedRevision, content: changed });
    expect(f.boundary.rows.get(releaseId)!.body).toEqual(releasedBody);
    expect(await f.run('template.release', { ...input, expectedRevision: { headerVersion: 2, bodyVersion: 2 } }))
      .toMatchObject({ ok: false, errorCode: 'bot_template_release_version_required' });
    expect(await f.run('template.release', { ...input, expectedRevision: { headerVersion: 2, bodyVersion: 2 }, version: '1.0.1' }))
      .toMatchObject({ ok: true, result: { release: { version: '1.0.1', content: changed } } });
  });
});
