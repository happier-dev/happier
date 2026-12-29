import { describe, expect, it } from 'vitest';

import { findCompiledActionCliCommand } from './compiledCommands';
import { composeActionCliInput, parseActionCliCommandInput } from './parseCommandInput';

function compose(path: readonly string[], args: readonly string[], session?: string) {
  const argv = session === undefined ? [...path, ...args] : [...path.slice(0, -1), session, path.at(-1)!, ...args];
  const command = findCompiledActionCliCommand(argv);
  if (!command) throw new Error(`Missing command: ${path.join(' ')}`);
  const parsed = parseActionCliCommandInput(command, argv);
  if (!parsed.ok) return parsed;
  return composeActionCliInput({
    parsed,
    canonicalSchema: command.spec.inputSchema,
    wholeInputSchema: command.wholeInputSchema,
    callerSchema: command.callerSchema,
    bindInput: command.spec.cli?.bindInput,
    context: { actionId: command.actionId, invocationId: 'mixed-input', commandPath: path, output: 'json' },
  });
}

function json(input: object): string[] {
  return ['--input-json', JSON.stringify(input)];
}

const copySource = {
  serverId: 'home',
  sessionId: 'source-session',
  itemId: 'source',
  expectedItemRevision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ',
};

type MixedInputCase = {
  name: string;
  path: readonly string[];
  session?: string;
  overlay: readonly string[];
  base: Record<string, unknown>;
  friendlyBase: readonly string[];
  complete: Record<string, unknown>;
  missing: RegExp;
  collision: Record<string, unknown>;
};

const mixedInputCases: readonly MixedInputCase[] = [
  {
    name: 'Board item set',
    path: ['session', 'board', 'item', 'set'],
    overlay: ['destination-session', 'copy'],
    base: { copySource },
    friendlyBase: ['--copy-source-json', JSON.stringify(copySource)],
    complete: { sessionId: 'destination-session', itemId: 'copy', copySource, expectedItemRevision: null },
    missing: /item|copySource/,
    collision: { sessionId: 'destination-session' },
  },
  ...Object.entries({ add: 'on', remove: 'off', reset: 'inherit' }).map(([verb, state]) => ({
    name: `Session capabilities ${verb}`,
    path: ['session', 'capabilities', verb],
    session: 'session-one',
    overlay: ['skill'],
    base: { id: 'my-skill' },
    friendlyBase: ['my-skill'],
    complete: { sessionId: 'session-one', kind: 'skill', id: 'my-skill', state },
    missing: /id/i,
    collision: { kind: 'skill' },
  })),
  ...['machine-install', 'machine-uninstall'].map(verb => ({
    name: `Skills ${verb}`,
    path: ['skills', verb],
    overlay: ['exact-skill-id'],
    base: { machineId: 'machine-one' },
    friendlyBase: ['--machine', 'machine-one'],
    complete: { skillId: 'exact-skill-id', machineId: 'machine-one' },
    missing: /machineId/,
    collision: { skillId: 'exact-skill-id' },
  })),
];

it('accepts a positive Artifact export body version from command-line flags', () => {
  const command = ['artifact', 'export'];
  const args = ['--artifact-id', 'report', '--path', 'report.md', '--body-version'];
  expect(compose(command, [...args, '2'])).toMatchObject({
    ok: true, input: { artifactId: 'report', path: 'report.md', bodyVersion: 2 },
  });
  expect(compose(command, [...args, '0'])).toMatchObject({ ok: false });
  expect(compose(command, [...args, '2.5'])).toMatchObject({ ok: false });
});

describe.each(mixedInputCases)('$name input', ({ path, overlay, base, friendlyBase, complete, missing, collision, session }) => {
  it('accepts input split between friendly arguments and canonical JSON', () => {
    const composed = compose(path, [...overlay, ...json(base)], session);
    expect(composed, JSON.stringify(composed)).toMatchObject({ ok: true, input: complete });
  });

  it('refuses missing required input with the missing field in the reason', () => {
    expect(compose(path, overlay, session)).toMatchObject({ ok: false, code: 'invalid_arguments', message: expect.stringMatching(missing) });
  });

  it('refuses a field supplied both ways', () => {
    expect(compose(path, [...overlay, ...json({ ...base, ...collision })], session))
      .toMatchObject({ ok: false, code: 'invalid_arguments', message: expect.stringMatching(/either.*--input-json.*not both/i) });
  });

  it('accepts friendly arguments alone', () => {
    expect(compose(path, [...overlay, ...friendlyBase], session)).toMatchObject({ ok: true, input: complete });
  });

  it('accepts canonical JSON alone', () => {
    expect(compose(path, json(complete), session)).toMatchObject({ ok: true, input: complete });
  });
});

it.each([
  { path: ['skills', 'auto'], state: { updatePolicy: 'auto' } },
  { path: ['skills', 'updates', 'apply'], state: { choices: { 'SKILL.md': 'mine' } } },
  { path: ['skills', 'delete'], state: {} },
  { path: ['skills', 'duplicate'], state: {} },
  { path: ['skills', 'updates', 'diff'], state: {} },
])('uses the canonical Skill id when binding options for $path', ({ path, state }) => {
  const skillId = 'exact-skill-id';
  const expectedRevision = '3:1';
  const args = path.at(-1) === 'apply' ? ['--keep-mine', 'SKILL.md'] : ['--expected-revision', expectedRevision];
  const base = path.at(-1) === 'apply' ? { skillId, expectedRevision } : { skillId };
  const revision = ['duplicate', 'diff'].includes(path.at(-1)!) ? {} : { expectedRevision };
  expect(compose(path, [...args, ...json(base)])).toMatchObject({ ok: true, input: { skillId, ...revision, ...state } });
});

it('joins the friendly Workflow retry operand to its canonical invocation', () => {
  const base = {
    runId: 'run-1', expectedRevision: 2, invocation: { recordId: 'attempt-2' },
    causalInvocationIds: ['attempt-2'], conversation: 'same_conversation',
  };
  const input = { kind: 'original' };
  expect(compose(['workflow', 'run', 'invocations', 'retry'], ['--retry-input-json', JSON.stringify(input), ...json(base)]))
    .toMatchObject({ ok: true, input: { ...base, input } });
});

it('assigns a fresh Workflow Run id when omitted and preserves an explicit retry id', () => {
  const path = ['workflow', 'run', 'start'];
  const base = { source: { kind: 'inline', definition: { version: 1, blocks: [{
    kind: 'step', id: 'check', document: { text: 'Check the work.', references: [], attachments: [] },
  }] } }, executionTarget: { kind: 'session' } };
  const first = compose(path, json(base));
  const second = compose(path, json(base));
  const uuid = expect.stringMatching(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);
  expect(first).toMatchObject({ ok: true, input: { ...base, runId: uuid } });
  expect(second).toMatchObject({ ok: true, input: { ...base, runId: uuid } });
  if (!first.ok || !second.ok) throw new Error('Workflow input did not compose');
  expect(second.input).not.toEqual(first.input);
  const runId = '12345678-4321-4123-a123-123456789012';
  expect(compose(path, json({ ...base, runId }))).toMatchObject({ ok: true, input: { ...base, runId } });
});

it('keeps canonical Follow rules when a friendly policy is also supplied', () => {
  const managerPolicy = { preset: 'quiet' };
  const composed = compose(['follow', 'preferences', 'set'], ['--manager-policy-json', JSON.stringify(managerPolicy),
    ...json({ defaultRules: { assigned: true, direct: false, team: false, group: false } })]);
  expect(composed, JSON.stringify(composed))
    .toMatchObject({ ok: true, input: { assigned: true, managerPolicy } });
});

it('uses a canonical Plugin id with friendly uninstall options and still requires confirmation for friendly data removal', () => {
  const base = json({ pluginId: 'example.notes' });
  const path = ['plugins', 'uninstall'];
  expect(compose(path, ['--delete-data', '--yes', ...base]))
    .toMatchObject({ ok: true, input: { pluginId: 'example.notes', deleteData: true } });
  expect(compose(path, ['--delete-data', ...base]))
    .toMatchObject({ ok: false, code: 'invalid_arguments', message: expect.stringContaining('--yes') });
});

it.each([
  { path: ['plugins', 'update'], source: { kind: 'installed', pluginId: 'example.notes' } },
  { path: ['plugins', 'marketplace', 'install'], source: { kind: 'marketplace', sourceId: 'market', pluginId: 'example.notes', version: '1.0.0' } },
])('uses a canonical Plugin source with friendly Machine selection for $path', ({ path, source }) => {
  const actual = compose(path, ['--machine', 'machine-one', ...json({ source })]);
  expect(actual, JSON.stringify(actual)).toMatchObject({ ok: true, input: { source, machineId: 'machine-one' } });
});

it('composes prepared binding flags like JSON and refuses a malformed binding patch', () => {
  const path = ['deployments', 'bindings', 'set'];
  const identity = { serverId: 'home', environmentId: 'environment', expectedRevision: 3 };
  const prepared = { ...identity, contentArtifactId: 'content', contentHeaderVersion: 1,
    contentBodyVersion: 2, referencedSavedSecretRevisions: [] };
  const flags = [...json({ serverId: 'home' }), '--environment-id', 'environment', '--expected-revision', '3'];
  expect(compose(path, json(prepared))).toMatchObject({ ok: true, input: prepared });
  expect(compose(path, [...flags, '--content-artifact-id', 'content', '--content-header-version', '1',
    '--content-body-version', '2', '--referenced-saved-secret-revisions-json', '[]'])).toMatchObject({ ok: true, input: prepared });
  expect(compose(path, [...flags, '--set-json', '[]', '--remove-json', '[]']))
    .toMatchObject({ ok: true, input: { ...identity, set: [], remove: [] } });
  expect(compose(path, [...flags, '--set-json', '[]'])).toMatchObject({ ok: false, code: 'invalid_parameters' });
});

it('joins an MCP sign-out account selector to its canonical Machine', () => {
  const machineId = 'machine-one';
  expect(compose(['mcp', 'servers', 'sign-out'], ['example-account', ...json({ machineId })]))
    .toMatchObject({ ok: true, input: { machineId, account: { accountId: 'example-account' }, cleanupGroupReferences: true } });
});
