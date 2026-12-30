import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { z } from '../../zodRuntimePolicy.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { SKILL_ACTION_INPUT_SCHEMAS_V1 as inputs, SKILL_ACTION_OUTPUT_SCHEMAS_V1 as outputs, SkillFileInputV1Schema, SkillFileChangeV1Schema,
  SkillInstallSourceV1Schema, SkillUpdateCandidateV1Schema, type SkillLibraryActionIdV1, type SkillFileInputV1 } from '../../prompts/library/skills/skillActionSchemasV1.js';
import { SKILL_MACHINE_ACTION_INPUT_SCHEMAS_V1 as machineInputs, SKILL_MACHINE_ACTION_OUTPUT_SCHEMAS_V1 as machineOutputs,
  type SkillMachineActionIdV1 } from '../../prompts/library/skills/skillActionSchemasV1.js';
import { AgentIdV1Schema } from '../../agents/agentIdV1.js';
import { SkillReadInputV1Schema, SkillReadResultV1Schema } from '../../prompts/library/skills/skillReadV1.js';
import { decodeBase64 } from '../../crypto/base64.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';

// Review history keeps readable text and file metadata, never executable encoded bytes.
const reviewedFile = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.omit(SkillFileInputV1Schema, { contentBase64: true }), {
  sizeBytes: z.number().check(z.int(), z.nonnegative()), content: z.optional(z.string()),
})));
const reviewedFileInputs = {
  'skills.create': lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(inputs['skills.create'], { files: z.array(reviewedFile) }))),
  'skills.update': lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(inputs['skills.update'], { files: z.optional(z.array(z.union([
    z.strictObject({ kind: z.literal('upsert'), file: reviewedFile }), SkillFileChangeV1Schema._zod.def.options[1],
  ]))) }))),
  'skills.install': lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(inputs['skills.install'], { source: z.union([
    SkillInstallSourceV1Schema._zod.def.options[0], SkillInstallSourceV1Schema._zod.def.options[1],
    z.strictObject({ kind: z.literal('upload'), files: z.array(reviewedFile) }),
  ]) }))),
  'skills.updates.apply': lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(inputs['skills.updates.apply'], {
    candidate: z.optional((<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(SkillUpdateCandidateV1Schema, {
      baseFiles: z.array(reviewedFile), files: z.array(reviewedFile),
    }))),
  }))),
};

function skillReviewFields(id: SkillLibraryActionIdV1): NonNullable<PreNormalizedActionSpec['inputHints']>['fields'] {
  switch (id) {
    case 'skills.create': return [{ path: 'name', title: 'Name', widget: 'text', required: true },
      { path: 'description', title: 'Description', widget: 'textarea' }, { path: 'files', title: 'Files', widget: 'json', required: true },
      { path: 'where', title: 'Where it is on', widget: 'json' }];
    case 'skills.update': return [{ path: 'skillId', title: 'Skill', widget: 'text', required: true },
      { path: 'expectedRevision', title: 'Reviewed revision', widget: 'text', required: true },
      { path: 'name', title: 'Name', widget: 'text' }, { path: 'description', title: 'Description', widget: 'textarea' },
      { path: 'files', title: 'File changes', widget: 'json' }, { path: 'updatePolicy', title: 'Updates', widget: 'select', options: [
        { value: 'manual', label: 'Review updates' }, { value: 'auto', label: 'Update automatically' }, { value: 'pinned', label: 'Keep this version' },
      ] }];
    case 'skills.install': return [{ path: 'source', title: 'Source', widget: 'json', required: true },
      { path: 'selectPaths', title: 'Selected folders', widget: 'text_list', listSeparator: 'comma' }, { path: 'where', title: 'Where it is on', widget: 'json' },
      { path: 'dryRun', title: 'Preview only', widget: 'boolean' }];
    case 'skills.found.adopt': return [{ path: 'machineId', title: 'Machine', widget: 'text', required: true },
      { path: 'items', title: 'Found skills', widget: 'json', required: true }, { path: 'where', title: 'Where it is on', widget: 'json' }];
    case 'skills.duplicate': return [{ path: 'skillId', title: 'Skill', widget: 'text', required: true }];
    case 'skills.delete': return [{ path: 'skillId', title: 'Skill', widget: 'text', required: true },
      { path: 'expectedRevision', title: 'Reviewed revision', widget: 'text', required: true }];
    case 'skills.updates.apply': return [{ path: 'skillId', title: 'Skill', widget: 'text', required: true },
      { path: 'expectedRevision', title: 'Reviewed revision', widget: 'text', required: true },
      { path: 'candidate', title: 'Candidate files', widget: 'json' },
      { path: 'choices', title: 'File choices', widget: 'json' }, { path: 'hunkChoices', title: 'Text choices', widget: 'json' }];
    default: return [];
  }
}

/** The deciding user reads file contents; ordinary observations retain only identity. */
function reviewSkillFile(file: SkillFileInputV1) {
  const bytes = decodeBase64(file.contentBase64);
  return { path: file.path, contentKind: file.contentKind, sizeBytes: bytes.byteLength,
    ...(file.unixMode === undefined ? {} : { unixMode: file.unixMode }),
    ...(file.contentKind === 'utf8' ? { content: new TextDecoder().decode(bytes) } : {}) };
}

function projectSkillApprovalInput(id: SkillLibraryActionIdV1, raw: unknown) {
  if (id === 'skills.create') {
    const input = inputs[id].parse(raw);
    return { ...input, files: input.files.map(reviewSkillFile) };
  }
  if (id === 'skills.update') {
    const input = inputs[id].parse(raw);
    return { ...input, ...(input.files ? { files: input.files.map(change => change.kind === 'upsert'
      ? { ...change, file: reviewSkillFile(change.file) } : change) } : {}) };
  }
  if (id === 'skills.install') {
    const input = inputs[id].parse(raw);
    return { ...input, source: input.source.kind === 'upload'
      ? { ...input.source, files: input.source.files.map(reviewSkillFile) } : input.source };
  }
  if (id === 'skills.updates.apply') {
    const input = inputs[id].parse(raw);
    return { ...input, ...(input.candidate ? { candidate: {
      baseFiles: input.candidate.baseFiles.map(reviewSkillFile), files: input.candidate.files.map(reviewSkillFile),
    } } : {}) };
  }
  return inputs[id].parse(raw);
}

function skillSpec<TId extends SkillLibraryActionIdV1>(id: TId, title: string, description: string, read = false): PreNormalizedActionSpec & Readonly<{ id: TId; inputSchema: (typeof inputs)[TId]; outputSchema: (typeof outputs)[TId] }> {
  const project = (raw: unknown) => { const input = readRecord(raw); return {
    ...(typeof input.skillId === 'string' ? { skillId: input.skillId } : {}), ...(typeof input.revision === 'string' ? { revision: input.revision } : {}),
    ...(typeof input.ok === 'boolean' ? { ok: input.ok } : {}), ...(typeof input.incomplete === 'string' ? { incomplete: input.incomplete } : {}),
  }; };
  return { id, title, approval: { result: read ? 'none' : 'required' },
    ...(id === 'skills.delete' ? { confirmVerb: { key: 'common.delete', fallback: 'Delete' }, irreversible: true as const } : {}),
    approvalPolicy: id === 'skills.delete' ? { uiConfirmation: 'policy' } : read ? {} : { uiConfirmation: 'direct' },
    safety: read ? 'safe' : 'danger', sideEffectClass: read ? 'read' : 'write', changesAccount: !read, requiredAuthority: 'account_automation', executionPlacement: 'account', placements: [],
    surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: true, voice: false },
    bindings: { rpcMethod: id, mcpToolName: id.replaceAll('.', '_') }, inputSchema: inputs[id], outputSchema: outputs[id], inputHints: { description, fields: skillReviewFields(id) },
    projectObservationInput: project,
    // Create returns a content-free acknowledgment (or its deferred approval receipt).
    // Preserve it for both the tool transcript and the settled approval's saved-skill card.
    ...(id === 'skills.create' ? {} : { projectObservationOutput: project }),
    approvalPresentation: { summary: () => null, projectInput: raw => projectSkillApprovalInput(id, raw),
      inputSchema: id === 'skills.create' ? reviewedFileInputs['skills.create']
        : id === 'skills.update' ? reviewedFileInputs['skills.update']
          : id === 'skills.install' ? reviewedFileInputs['skills.install']
            : id === 'skills.updates.apply' ? reviewedFileInputs['skills.updates.apply'] : inputs[id],
      ...(!read ? { retainInputOnSettlement: true as const } : {}) },
    cli: { acceptsServerId: true, commands: [{ path: id.split('.'), visibility: 'canonical' }] } };
}
const itemCli = z.strictObject({ itemId: z.string().check(z.minLength(1)), from: z.optional(z.string()), expectedRevision: z.optional(z.string()),
  keepMine: z.optional(z.array(z.string())), takeTheirs: z.optional(z.array(z.string())) });
function itemCliBinding(raw: unknown) { const input = readRecord(raw); return { skillId: input.itemId,
  ...(input.expectedRevision ? { expectedRevision: input.expectedRevision } : {}) }; }
function identityCliBinding(raw: unknown) { return { skillId: readRecord(raw).itemId }; }

function machineSkillSpec<TId extends Exclude<SkillMachineActionIdV1, 'skills.found.list'>>(id: TId, title: string): PreNormalizedActionSpec & Readonly<{
  id: TId; inputSchema: (typeof machineInputs)[TId]; outputSchema: (typeof machineOutputs)[TId];
}> {
  return {
    id, title, approval: { result: 'required' },
    approvalPolicy: id === 'skills.machine.uninstall' ? { uiConfirmation: 'policy' } : { uiConfirmation: 'direct' },
    approvalPresentation: { retainInputOnSettlement: true },
    safety: 'danger', sideEffectClass: 'write', changesAccount: true,
    requiredAuthority: 'account_automation', executionPlacement: 'machine', placements: [],
    surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: true, voice: false },
    bindings: { rpcMethod: id, mcpToolName: id.replaceAll('.', '_') },
    inputSchema: machineInputs[id], outputSchema: machineOutputs[id], inputHints: {
      description: id === 'skills.machine.install'
        ? 'Copy this library Skill to the Agent’s native folders on the selected Machine.'
        : 'Remove the copies of this library Skill that Happier installed on the selected Machine.',
      fields: [
      { path: 'skillId', title: 'Skill', widget: 'text', required: true },
      { path: 'machineId', title: 'Machine', widget: 'text', required: true },
      ...(id === 'skills.machine.install' ? [{ path: 'agents', title: 'Agents', widget: 'text_list' as const, listSeparator: 'comma' as const }]
        : [{ path: 'force', title: 'Remove modified files', widget: 'boolean' as const }]),
    ] },
  };
}
const machineSkillCliInput = z.strictObject({ itemId: z.string().check(z.minLength(1)), machineId: z.string().check(z.minLength(1)) });
const machineInstallCliInput = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(machineSkillCliInput, { agents: z.optional(z.array(AgentIdV1Schema)) }));
const machineUninstallCliInput = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(machineSkillCliInput, { force: z.optional(z.boolean()) }));

function createSkillActionSpecsV1() {
  return [
  { id: 'skills.found.list', title: 'Find skills on a machine',
    description: 'Read native skill folders discovered by the machine’s agent contributions.',
    approval: { result: 'none' }, approvalPolicy: {}, safety: 'safe', sideEffectClass: 'read',
    requiredAuthority: 'account_automation', executionPlacement: 'machine', placements: [],
    surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: true, voice: false },
    bindings: { rpcMethod: 'skills.found.list', mcpToolName: 'skills_found_list' },
    inputSchema: machineInputs['skills.found.list'], outputSchema: machineOutputs['skills.found.list'], inputHints: { description: 'See the Agent skill folders Happier found on the Machine.', fields: [] },
    cli: { acceptsServerId: true, flagAliases: [{ path: 'machineId', aliases: ['--machine'] }, { path: 'directory', aliases: ['--dir'] }],
      commands: [{ path: ['skills', 'found', 'list'], visibility: 'canonical' }] } },
  { ...skillSpec('skills.found.read', 'Read a skill found on a machine',
    'Inspect the files of a skill discovered on a machine.', true), returnsContent: 'files', cli: { acceptsServerId: true,
    inputSchema: z.strictObject({ itemId: z.string().check(z.minLength(1)), machineId: z.string().check(z.minLength(1)) }),
    bindInput: (raw: unknown) => { const input = readRecord(raw); return { machineId: input.machineId, path: input.itemId }; },
    flagAliases: [{ path: 'machineId', aliases: ['--machine'] }],
    commands: [{ path: ['skills', 'found', 'show'], positionals: ['itemId'], visibility: 'canonical' }] } },
  { ...skillSpec('skills.found.adopt', 'Add found skills to the library',
    'Copy selected skills from a machine into your account’s library.'), cli: { acceptsServerId: true,
    inputSchema: z.strictObject({ names: z.array(z.string().check(z.minLength(1))).check(z.minLength(1)), machineId: z.string().check(z.minLength(1)), off: z.optional(z.boolean()) }),
    bindInput: (raw: unknown) => { const input = readRecord(raw); return { machineId: input.machineId, items: [],
      ...(input.off ? { where: { kind: 'replace', rules: [] } } : {}) }; },
    flagAliases: [{ path: 'machineId', aliases: ['--machine'] }],
    commands: [{ path: ['skills', 'adopt'], variadicPositional: 'names', visibility: 'canonical' }] } },
  { ...machineSkillSpec('skills.machine.install', 'Also install a skill on a machine'),
    description: 'Copy a library skill into the agents’ native user folders for use outside Happier.',
    cli: { acceptsServerId: true, inputSchema: machineInstallCliInput,
      flagAliases: [{ path: 'machineId', aliases: ['--machine'] }, { path: 'agents', aliases: ['--agent'] }],
      bindInput: (raw: unknown) => { const input = readRecord(raw); return {
        skillId: input.itemId, machineId: input.machineId, ...(input.agents === undefined ? {} : { agents: input.agents }),
      }; },
      commands: [{ path: ['skills', 'machine-install'], positionals: ['itemId'], visibility: 'canonical' }] } },
  { ...machineSkillSpec('skills.machine.uninstall', 'Remove a skill from a machine'),
    description: 'Remove only this library skill’s receipted installs from the machine.',
    cli: { acceptsServerId: true, inputSchema: machineUninstallCliInput,
      flagAliases: [{ path: 'machineId', aliases: ['--machine'] }],
      bindInput: (raw: unknown) => { const input = readRecord(raw); return {
        skillId: input.itemId, machineId: input.machineId, ...(input.force === undefined ? {} : { force: input.force }),
      }; },
      commands: [{ path: ['skills', 'machine-uninstall'], positionals: ['itemId'], visibility: 'canonical' }] } },
  // The app's plugin-library supplier reads these Account Actions through a
  // Machine executor; it is an interactive Account root, not a Session caller.
  { ...skillSpec('skills.list', 'List skills',
    'See the skills in your account library.', true), cli: { acceptsServerId: true,
    inputSchema: z.strictObject({ query: z.optional(z.string()), state: z.optional(z.enum(['in-use', 'off', 'updates', 'attention'])) }),
    bindInput: (raw: unknown) => { const input = readRecord(raw); return { ...input, ...(input.state ? { state: input.state === 'in-use' ? 'in_use' : input.state === 'attention' ? 'needs_attention' : input.state } : {}) }; },
    commands: [{ path: ['skills', 'list'], visibility: 'canonical' as const }] } },
  { id: 'skills.read', returnsContent: 'none', title: 'Read a skill', description: 'Read a library skill and its supporting files. Supply exactly one of skillId (the complete listed id, including its namespace) or name (the delivered short name or complete id); never both. A name read requires a delivered skill in the selected session. Session-bound tools default sessionId to the current session. Optional file selects a supporting path; includeFileContents: true returns all supporting bytes.',
    contextualDefaults: { sessionId: 'current_session' },
    approval: { result: 'none' }, approvalPolicy: {}, safety: 'safe', sideEffectClass: 'read', requiredAuthority: 'account_automation', executionPlacement: 'account', executionPlacements: ['account', 'session'],
    executionPlacementForInput: (raw: unknown) => SkillReadInputV1Schema.parse(raw).sessionId ? 'session' : 'account', placements: [],
    surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: true, voice: false }, bindings: { rpcMethod: 'skills.read', mcpToolName: 'skills_read' },
    toolExposure: { cli: 'direct' }, inputSchema: SkillReadInputV1Schema, outputSchema: SkillReadResultV1Schema, inputHints: { description: 'Read the selected Skill and its instructions.', fields: [
      { path: 'includeFileContents', title: 'Include file contents', widget: 'boolean' }] },
    cli: { acceptsServerId: true, inputSchema: z.strictObject({ itemId: z.string(), file: z.optional(z.string()) }),
      bindInput: (raw: unknown) => { const input = readRecord(raw); return { skillId: input.itemId, ...(input.file ? { file: input.file } : {}) }; },
      commands: [{ path: ['skills', 'show'], positionals: ['itemId'], visibility: 'canonical' }, { path: ['skills', 'read'], visibility: 'alias' }] } },
  { ...skillSpec('skills.create', 'Create a skill',
    'Add a new skill to your library from its instructions and files.'), cli: { acceptsServerId: true,
    inputSchema: z.strictObject({ name: z.string(), from: z.string(), off: z.optional(z.boolean()) }),
    bindInput: (raw: unknown) => { const input = readRecord(raw); return { name: input.name, files: [], ...(input.off ? { where: { kind: 'replace', rules: [] } } : {}) }; },
    commands: [{ path: ['skills', 'create'], positionals: ['name'], visibility: 'canonical' }] } },
  { ...skillSpec('skills.update', 'Update a skill',
    'Change a skill’s details or files in your library.'), cli: { acceptsServerId: true, inputSchema: itemCli,
    bindInput: (raw: unknown, ctx) => ({ ...itemCliBinding(raw), ...(ctx.commandPath?.at(-1) === 'auto' ? { updatePolicy: 'auto' }
      : ctx.commandPath?.at(-1) === 'pin' ? { updatePolicy: 'pinned' } : ctx.commandPath?.at(-1) === 'unpin' ? { updatePolicy: 'manual' } : {}) }),
    commands: [{ path: ['skills', 'update'], visibility: 'canonical' }, ...(['edit', 'auto', 'pin', 'unpin'] as const).map(leaf => ({ path: ['skills', leaf], positionals: ['itemId'], visibility: 'canonical' as const }))] } },
  { ...skillSpec('skills.duplicate', 'Duplicate a skill',
    'Make a separate copy of a skill in your library.'), cli: { acceptsServerId: true, inputSchema: itemCli, bindInput: identityCliBinding, commands: [{ path: ['skills', 'duplicate'], positionals: ['itemId'], visibility: 'canonical' }] } },
  { ...skillSpec('skills.delete', 'Delete a skill',
    'Remove a skill from your library.'), cli: { acceptsServerId: true, inputSchema: itemCli, bindInput: itemCliBinding, commands: [{ path: ['skills', 'delete'], positionals: ['itemId'], visibility: 'canonical' }] } },
  { ...skillSpec('skills.install', 'Add a skill',
    'Add a skill to your library from a registry, Git repository or uploaded files.'),
    titleKey: 'capabilities.skills.addSkill',
    safetyForInput: (raw: unknown) => readRecord(raw).dryRun === true ? 'safe' : 'danger',
    cli: { acceptsServerId: true,
    inputSchema: z.strictObject({ source: z.string(), refs: SkillInstallSourceV1Schema._zod.def.options[1].shape.refs,
      path: z.optional(z.array(z.string())), dryRun: z.optional(z.boolean()), off: z.optional(z.boolean()) }),
    bindInput: (raw: unknown) => { const input = readRecord(raw); return { source: { kind: 'link', url: input.source, ...(input.refs ? { refs: input.refs } : {}) },
      ...(input.path ? { selectPaths: input.path } : {}), ...(input.dryRun ? { dryRun: true } : {}), ...(input.off ? { where: { kind: 'replace', rules: [] } } : {}) }; },
    commands: [{ path: ['skills', 'install'], positionals: ['source'], visibility: 'canonical' }] } },
  { ...skillSpec('skills.export', 'Export skills',
    'Prepare selected library skills and their files for export.', true), returnsContent: 'download', cli: { acceptsServerId: true,
    inputSchema: z.strictObject({ names: z.array(z.string()).check(z.minLength(1)), out: z.string() }), bindInput: (raw: unknown) => ({ skillIds: readRecord(raw).names }),
    commands: [{ path: ['skills', 'export'], variadicPositional: 'names', visibility: 'canonical' }] } },
  { ...skillSpec('skills.updates.diff', 'Review a skill update',
    'Compare a library skill with an update from its source.', true), returnsContent: 'none', cli: { acceptsServerId: true, inputSchema: itemCli, bindInput: identityCliBinding,
    commands: [{ path: ['skills', 'updates', 'diff'], positionals: ['itemId'], visibility: 'canonical' }] } },
  { ...skillSpec('skills.updates.apply', 'Apply a skill update',
    'Update a library skill using the source changes you reviewed.'), cli: { acceptsServerId: true, inputSchema: itemCli, bindInput: (raw: unknown) => {
    const input = raw as Partial<z.infer<typeof itemCli>>;
    return { ...itemCliBinding(input), choices: Object.fromEntries([...(input.keepMine ?? []).map(path => [path, 'mine']), ...(input.takeTheirs ?? []).map(path => [path, 'theirs'])]) }; },
    commands: [{ path: ['skills', 'updates', 'apply'], positionals: ['itemId'], visibility: 'canonical' }] } },
] as const satisfies readonly PreNormalizedActionSpec[];
}

export const SKILL_ACTION_SPECS_V1: ReturnType<typeof createSkillActionSpecsV1> = lazyActionSpecArray(createSkillActionSpecsV1);
