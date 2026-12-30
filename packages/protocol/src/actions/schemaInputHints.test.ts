import { describe, expect, it } from 'vitest';
import { z } from 'zod/mini';

import { normalizePluginActionInputHintsV2, overlayPluginActionAuthoredInputHintsV2, PluginActionInputHintsV2Schema } from '../plugins/actions/v2.js';
import { ActionInputHintsSchema } from './actionInputHints.js';
import { ACTION_ID_FAMILIES_V1 } from './actionIds.js';
import { getActionSpec } from './actionSpecs.js';
import { PROJECT_COMPUTE_EXEC_ACTION_ID_V1 } from './projectActionIdsV1.js';
import { completeActionInputHints } from './schemaInputHints.js';
import { projectPortableWorkflowDefinitionV1 } from '../registries/registryWorkflowPublicationV1.js';
import type { WorkflowDefinitionV1 } from '../workflows/workflowV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { seedInputByFieldHints } from '../inputs/inputFieldRuntime.js';
import { normalizeActionInputByFieldHints, resolveEffectiveActionInputFields } from './actionInputHintsRuntime.js';

describe('schema-derived Action input hints', () => {
  it('keeps typed controls when Automations introduce local schema references', () => {
    function widgets(actionId: Parameters<typeof getActionSpec>[0], paths: readonly string[]) {
      return Object.fromEntries(resolveEffectiveActionInputFields(getActionSpec(actionId), {})
        .filter(field => paths.includes(field.path))
        .map(({ path, widget }) => [path, widget]));
    }

    expect(widgets('launch_profiles.save', ['id', 'profile'])).toEqual({ id: 'text', profile: 'json' });
    expect(widgets('roles.override.set', ['canDelegateToOtherRoles', 'automations']))
      .toEqual({ canDelegateToOtherRoles: 'boolean', automations: 'json' });
    expect(widgets('secrets.shared.promote', ['resourceId', 'kind', 'accountGrants', 'expectedSettingsVersion']))
      .toEqual({ resourceId: 'text', kind: 'select', accountGrants: 'text_list', expectedSettingsVersion: 'integer' });
  });

  it.each(Object.entries(ACTION_ID_FAMILIES_V1))('lets recipients supply their own local values for %s Action inputs', (family, ids) => {
    const blocks: Extract<WorkflowDefinitionV1['blocks'][number], { kind: 'action' }>[] = [];
    for (const id of ids) {
      const spec = getActionSpec(id);
      const inputs = (spec.inputHints?.fields ?? []).filter(({ path, optionsSourceId, widget }) => {
        const field = path.split('.').at(-1)!;
        // Check the catalogue's identity and folder operands, including names with an owner/source prefix.
        return widget === 'secret' || path === spec.sessionTarget?.field || optionsSourceId === 'sessions.ids'
          || /(?:^|[a-z])(?:[Mm]achine|[Ss]ession|[Aa]ccount|[Cc]onnection|[Cc]redential|[Ff]older|[Tt]eam|[Pp]roject|[Ww]orkspace)Ids?$/u.test(field)
          || /^(?:cwd|directory|directoryHint|folderPath|projectRoot|workspaceRoot|workspaceRootPath|rootPath)$/u.test(field);
      });
      if (inputs.length === 0) continue;
      blocks.push({
        kind: 'action', id: spec.id, actionId: spec.id,
        input: Object.fromEntries(inputs.map(({ path }) => [path, { kind: 'literal', value: 'publisher-value' }])),
      });
    }
    if (family === 'project_execution') {
      expect(blocks.map(block => block.actionId)).toContain(PROJECT_COMPUTE_EXEC_ACTION_ID_V1);
    }
    const copy = projectPortableWorkflowDefinitionV1({ version: 1, inputs: [], defaults: {}, blocks });
    const exposed = copy.blocks.flatMap(block => block.kind === 'action'
      ? Object.keys(block.input).map(path => `${block.actionId}:${path}`) : []);
    expect(exposed).toEqual([]);
  });

  it('offers the declared Session target as named suggestions without changing ids, selectors or optionality', () => {
    const spec = getActionSpec('session.open');
    const field = resolveEffectiveActionInputFields(spec, {}).find(field => field.path === spec.sessionTarget?.field);
    expect(field).toMatchObject({ path: 'sessionId', widget: 'select', optionsSourceId: 'sessions.ids', allowCustomValue: true,
      title: 'Session id', prompt: 'Which session?', required: false });
    expect(spec.inputSchema.safeParse({ sessionId: 'custom-id' }).success).toBe(true);
    expect(spec.inputSchema.safeParse({ sessionId: { selector: 'workers', of: 'lead' } }).success).toBe(true);
    expect(spec.inputSchema.safeParse({ sessionTitle: 'Known title' }).success).toBe(true);
    expect(resolveEffectiveActionInputFields(getActionSpec('session.read_state.set'), {}).find(field => field.path === 'sessionId'))
      .toMatchObject({ widget: 'select', optionsSourceId: 'sessions.ids', allowCustomValue: true, required: true });
    // A many-Session batch write takes its Sessions as one id list.
    expect(resolveEffectiveActionInputFields(getActionSpec('session.attention.set'), {}).find(field => field.path === 'sessionIds'))
      .toMatchObject({ widget: 'text_list', required: true });
    // A structured participant editor owns its whole value, rather than an overlapping leaf control.
    const nested = getActionSpec('discussion.participant.policy.set');
    expect(nested.inputHints?.fields.find(field => field.path === 'participant')).toMatchObject({ widget: 'json' });
  });

  it('uses Session declarations rather than field names and retains authored non-target choices', () => {
    const base = getActionSpec('session.open');
    const inputHints = { fields: [{ path: 'sessionId', title: 'Session', widget: 'text' as const }] };
    expect(completeActionInputHints({ ...base, sessionTarget: undefined, contextualDefaults: undefined, inputHints }).inputHints?.fields[0])
      .toEqual(inputHints.fields[0]);
    const authored = { path: 'sessionId', title: 'Restricted Session', widget: 'select' as const,
      optionsSourceId: 'restricted.sessions', required: true };
    expect(completeActionInputHints({ ...base, inputHints: { fields: [authored] } }).inputHints?.fields[0]).toEqual(authored);
  });

  it('renders declared literal-union choices without dropping other typed configuration fields', () => {
    const hints = normalizePluginActionInputHintsV2(undefined, {
      type: 'object', additionalProperties: false, required: ['endpoint'],
      properties: {
        endpoint: { type: 'string' },
        addressing: { anyOf: [{ const: 'auto', type: 'string' }, { const: 'dns', type: 'string' }, { const: 'path', type: 'string' }] },
        enabled: { type: 'boolean' }, attempts: { type: 'integer' },
        advanced: { type: 'object', additionalProperties: false, properties: { label: { type: 'string' } } },
        mixed: { anyOf: [{ type: 'string' }, { type: 'number' }] },
      },
    });
    expect(hints?.fields).toEqual([
      { path: 'endpoint', title: 'Endpoint', widget: 'text', required: true },
      { path: 'addressing', title: 'Addressing', widget: 'select', options: [
        { value: 'auto', label: 'auto' }, { value: 'dns', label: 'dns' }, { value: 'path', label: 'path' }] },
      { path: 'enabled', title: 'Enabled', widget: 'boolean' },
      { path: 'attempts', title: 'Attempts', widget: 'integer' },
      { path: 'advanced', title: 'Advanced', widget: 'json' },
      { path: 'mixed', title: 'Mixed', widget: 'json' },
    ]);
  });

  it('seeds and hides fixed values without changing any editable field projection', () => {
    const properties = {
      endpoint: { type: 'string' as const },
      active: { type: 'boolean' as const },
      count: { type: 'integer' as const },
      mode: { anyOf: [{ const: 'auto' }, { const: 'manual' }] },
    };
    const baseline = normalizePluginActionInputHintsV2(undefined, { type: 'object', properties });
    const hints = normalizePluginActionInputHintsV2({ fields: [{ path: 'v', title: 'Version', widget: 'integer' }] },
      { type: 'object', required: ['v'], properties: { v: { const: 1 }, optionalFixed: { const: null }, ...properties } });
    const spec = { inputHints: hints };
    const draft = seedInputByFieldHints(spec, {});
    expect(draft).toEqual({ v: 1 });
    expect(seedInputByFieldHints(spec, { v: 2 })).toEqual({ v: 2 });
    const localized = overlayPluginActionAuthoredInputHintsV2(ActionInputHintsSchema.parse(hints), {
      fields: [{ path: 'v', title: { key: 'sample.version', fallback: 'Version' }, widget: 'integer' }],
    });
    expect(seedInputByFieldHints({ inputHints: normalizePluginActionInputHintsV2(localized) }, {})).toEqual({ v: 1 });
    expect(resolveEffectiveActionInputFields(spec, draft)).toEqual(resolveEffectiveActionInputFields({ inputHints: baseline }, {}));
    expect(resolveEffectiveActionInputFields(spec, { v: 2, optionalFixed: 'wrong' })).toEqual(
      resolveEffectiveActionInputFields({ inputHints: baseline }, {}));
  });

  it('keeps an authored choice whose only value selects an optional object', () => {
    const authored = { fields: [{ path: 'carrier.kind', title: 'Private image', widget: 'select' as const,
      options: [{ value: 'default-password', label: 'Default password' }] }] };
    const hints = normalizePluginActionInputHintsV2(authored, { type: 'object', properties: {
      carrier: { type: 'object', required: ['kind', 'user'], properties: { kind: { const: 'default-password' }, user: { type: 'string' } } },
    } });
    const inputHints = normalizePluginActionInputHintsV2(overlayPluginActionAuthoredInputHintsV2(ActionInputHintsSchema.parse(hints), authored));
    expect(seedInputByFieldHints({ inputHints }, {})).toEqual({});
    expect(resolveEffectiveActionInputFields({ inputHints }, {}).map(field => field.path)).toContain('carrier.kind');
  });

  it('keeps an authored optional choice with one value, and hides what nobody chooses', () => {
    const schema = { type: 'object' as const, required: ['access'], properties: {
      access: { type: 'string' as const, const: 'public' },
      all: { type: 'boolean' as const, const: true },
      format: { type: 'string' as const, const: 'yaml' },
      outcomeVersion: { type: 'number' as const, const: 1 },
    } };
    const authored = { fields: [
      { path: 'access', title: 'Access', widget: 'text' as const },
      { path: 'all', title: 'Every session', widget: 'boolean' as const },
      { path: 'format', title: 'Also as', widget: 'select' as const, options: [{ value: 'yaml', label: 'YAML' }] },
    ] };
    const completed = ActionInputHintsSchema.parse(normalizePluginActionInputHintsV2(authored, schema));
    for (const inputHints of [completed, normalizePluginActionInputHintsV2(overlayPluginActionAuthoredInputHintsV2(completed, authored))]) {
      const spec = { inputHints: ActionInputHintsSchema.parse(inputHints) };
      expect(seedInputByFieldHints(spec, {})).toEqual({ access: 'public' });
      // The switch names the one value it can hold, so a form leaves the key out when it is off.
      expect(resolveEffectiveActionInputFields(spec, {}).map(({ path, options }) => [path, options?.map(option => option.value)]))
        .toEqual([['all', [true]], ['format', ['yaml']]]);
    }
  });

  it.each([
    ['projects.inspect', 'reviewSetupConsent'],
    ['computer.target.select', 'agentConsent'],
    ['relay.runtime.personal_home.restore', 'personalHomeOperation.confirmOverwrite'],
    ['workflow.run.invocations.retry', 'acknowledgeUncertainPriorEffects'],
    ['sessions.runner.activation.create', 'authorizeUnattendedTeamAccess'],
    ['account.apiTokens.update', 'authorizeUnattendedTeamAccess'],
    ['approval.request.decide', 'bySettings'],
    ['teams.members.add', 'approveSeat'],
    ['teams.members.add', 'renewalShown'],
    ['teams.members.add', 'purchaseShown'],
    ['teams.members.role.set', 'approveSeat'],
    ['teams.members.role.set', 'renewalShown'],
    ['teams.members.role.set', 'purchaseShown'],
    ['teams.members.reactivate', 'approveSeat'],
    ['teams.members.reactivate', 'renewalShown'],
    ['teams.members.reactivate', 'purchaseShown'],
    ['teams.invitations.create', 'approveSeat'],
    ['home.policy.set', 'confirmWidening'],
    ['session.spawn_new', 'isolationOverride'],
  ] as const)('leaves the confirmation of %s off its form: %s', (actionId, path) => {
    expect(resolveEffectiveActionInputFields(getActionSpec(actionId), {}).map(field => field.path)).not.toContain(path);
  });

  it('brings the fixed value of an optional group once the person fills any of it', () => {
    const group = { type: 'object' as const, additionalProperties: false, required: ['v', 'mode'],
      properties: { v: { const: 1 }, mode: { type: 'string' as const, enum: ['inherit', 'restricted'] } } };
    const hints = normalizePluginActionInputHintsV2({ fields: [{ path: 'policy.mode', title: 'Policy', widget: 'select',
      options: [{ value: 'inherit', label: 'Inherit' }, { value: 'restricted', label: 'Restricted' }] }] },
    { type: 'object', properties: { policy: group } });
    const spec = { inputHints: ActionInputHintsSchema.parse(hints) };
    expect(resolveEffectiveActionInputFields(spec, {}).map(field => field.path)).toEqual(['policy.mode']);
    expect(normalizeActionInputByFieldHints(spec, {})).toEqual({});
    expect(normalizeActionInputByFieldHints(spec, { policy: { mode: 'inherit' } })).toEqual({ policy: { v: 1, mode: 'inherit' } });
  });

  it.each([
    ['session.export', 'all'],
    ['workflow.authoring.draft.save', 'asCopy'],
    ['plugins.dev.publish', 'githubOnly'],
    ['providers.connections.create_contribution', 'deployment.kind'],
    ['workflow.definition.export', 'format'],
    ['home.settings.set', 'discardPendingRestart'],
    ['machines.managed.bootstrap.retry', 'signInAgain'],
    ['execution.run.start', 'workspaceWrites'],
  ] as const)('offers the optional choice %s names as %s', (actionId, path) => {
    expect(resolveEffectiveActionInputFields(getActionSpec(actionId), {}).map(field => field.path)).toContain(path);
  });

  it.each([
    ['action.operations.get', 'waitForTerminal', { serverId: 'home', machineId: 'machine', operationId: 'operation' }],
    ['machines.storage.trash.restore', 'beside', { machineId: 'machine', entryIds: ['entry'] }],
    ['workflow.definition.list', 'includeRepo', {}],
    ['workflow.definition.list', 'repositoryOnly', {}],
    ['plugins.dev.publication.inspect', 'includeGithub', { projectRoot: '/plugin' }],
  ] as const)('offers the authored switch %s %s, and switched off means the same as left alone', (actionId, path, input) => {
    const spec = getActionSpec(actionId);
    expect(resolveEffectiveActionInputFields(spec, {}).find(field => field.path === path)).toMatchObject({ widget: 'boolean' });
    expect(spec.inputSchema.safeParse(input).success).toBe(true);
    expect(spec.inputSchema.safeParse({ ...input, [path]: false }).success).toBe(true);
  });

  it('seeds only the hidden constants required by the selected union arm', () => {
    const operation = { const: 'statement.run' };
    const hints = normalizePluginActionInputHintsV2(undefined, { anyOf: [
      { type: 'object', additionalProperties: false,
        properties: { operation, mode: { const: 'read' }, statement: { type: 'object' } },
        required: ['operation', 'mode', 'statement'] },
      { type: 'object', additionalProperties: false,
        properties: { operation, mode: { const: 'read' }, savedQuery: { type: 'object' } },
        required: ['operation', 'mode', 'savedQuery'] },
      { type: 'object', additionalProperties: false,
        properties: { operation, mode: { const: 'write' }, executionMode: { const: 'transaction' }, statements: { type: 'array' } },
        required: ['operation', 'mode', 'executionMode', 'statements'] },
    ] });
    const spec = { inputHints: ActionInputHintsSchema.parse(hints) };

    expect(seedInputByFieldHints(spec, { mode: 'write' })).toEqual({
      mode: 'write', operation: 'statement.run', executionMode: 'transaction',
    });
    expect(seedInputByFieldHints(spec, { mode: 'read' })).toEqual({ mode: 'read', operation: 'statement.run' });
    expect(resolveEffectiveActionInputFields(spec, { mode: 'write' }).map(field => field.path))
      .not.toContain('executionMode');
  });

  it('lets an Action with its own editor explicitly omit the host input form', () => {
    const schema = { type: 'object' as const, additionalProperties: false,
      properties: { title: { type: 'string' as const }, body: { type: 'string' as const } } };
    expect(normalizePluginActionInputHintsV2({ fields: [] }, schema)?.fields).toEqual([]);
    expect(normalizePluginActionInputHintsV2(undefined, schema)?.fields.map(field => field.path)).toEqual(['title', 'body']);
  });

  it.each([
    { title: 'Create a task' }, { description: 'Review task details' }, { submitLabel: 'Create' },
  ])('derives inputs when authored hints only customize form presentation: %j', (presentation) => {
    const authored = PluginActionInputHintsV2Schema.parse(presentation);
    const hints = normalizePluginActionInputHintsV2(authored, {
      type: 'object', additionalProperties: false, properties: { title: { type: 'string' } },
    });
    expect(hints).toEqual({ ...presentation,
      fields: [{ path: 'title', title: 'Title', widget: 'text' }] });
  });

  it('derives portable fields and choices without changing the executable input schema', () => {
    const schema = {
      type: 'object' as const,
      additionalProperties: false,
      required: ['repositoryId', 'enabled', 'attempts', 'mode', 'payload'],
      properties: {
        repositoryId: { type: 'string' as const, title: 'Repository', description: 'Exact repository identity.' },
        enabled: { type: 'boolean' as const },
        attempts: { type: 'integer' as const },
        ratio: { type: 'number' as const },
        endpoint: { type: 'string' as const, format: 'uri' as const },
        mode: { type: 'string' as const, enum: ['keep', 'replace'] },
        labels: { type: 'array' as const, items: { type: 'string' as const } },
        roles: { type: 'array' as const, items: { type: 'string' as const, enum: ['reader', 'writer'] } },
        payload: { anyOf: [{ type: 'string' as const }, { type: 'object' as const, additionalProperties: false }] },
        opaque: {},
        settings: { type: 'object' as const, additionalProperties: false, properties: { enabled: { type: 'boolean' as const } } },
      },
    };
    const hints = normalizePluginActionInputHintsV2(undefined, schema);
    expect(hints?.fields).toEqual([
      { path: 'repositoryId', title: 'Repository', description: 'Exact repository identity.', widget: 'text', required: true },
      { path: 'enabled', title: 'Enabled', widget: 'boolean', required: true },
      { path: 'attempts', title: 'Attempts', widget: 'integer', required: true },
      { path: 'ratio', title: 'Ratio', widget: 'number' },
      { path: 'endpoint', title: 'Endpoint', widget: 'url' },
      { path: 'mode', title: 'Mode', widget: 'select', required: true,
        options: [{ value: 'keep', label: 'keep' }, { value: 'replace', label: 'replace' }] },
      { path: 'labels', title: 'Labels', widget: 'text_list', listSeparator: 'newline' },
      { path: 'roles', title: 'Roles', widget: 'multiselect',
        options: [{ value: 'reader', label: 'reader' }, { value: 'writer', label: 'writer' }] },
      { path: 'payload', title: 'Payload', widget: 'json', required: true },
      { path: 'opaque', title: 'Opaque', widget: 'json' },
      { path: 'settings', title: 'Settings', widget: 'json' },
    ]);
    expect(ActionInputHintsSchema.parse(hints)).toEqual(hints);
  });

  it('retains authored localized semantics and nested fields without adding an overlapping parent editor', () => {
    const hints = normalizePluginActionInputHintsV2({
      title: { key: 'action.configure', fallback: 'Configure connection' },
      fields: [{ path: 'settings.enabled', title: 'Enable connection', widget: 'boolean',
        visibleWhen: { op: 'eq', path: 'mode', value: 'custom' } },
      { path: 'mode', title: 'Connection mode', widget: 'select', options: [{ value: 'custom', label: 'Custom connection' }] }],
    }, {
      type: 'object', additionalProperties: false,
      properties: {
        settings: { type: 'object', additionalProperties: false, required: ['enabled', 'label'],
          properties: { enabled: { type: 'boolean' }, label: { type: 'string' } } },
        mode: { type: 'string', enum: ['custom', 'automatic'] },
        revision: { type: 'integer' },
      },
    });
    expect(hints).toEqual({ title: 'Configure connection', fields: [
      { path: 'settings.enabled', title: 'Enable connection', widget: 'boolean', visibleWhen: { op: 'eq', path: 'mode', value: 'custom' } },
      { path: 'mode', title: 'Connection mode', widget: 'select', options: [{ value: 'custom', label: 'Custom connection' }] },
      { path: 'settings.label', title: 'Label', widget: 'text' },
      { path: 'revision', title: 'Revision', widget: 'integer' },
    ] });
  });

  it('offers root-union operands as JSON without claiming branch-only fields are always required', () => {
    const hints = normalizePluginActionInputHintsV2(undefined, {
      oneOf: [
        { type: 'object', additionalProperties: false, required: ['kind', 'entry'],
          properties: { kind: { const: 'pin' }, entry: { type: 'object', additionalProperties: false } } },
        { type: 'object', additionalProperties: false, required: ['kind', 'entries'],
          properties: { kind: { const: 'clear' }, entries: { type: 'array', items: { type: 'string' } } } },
      ],
    });
    expect(hints?.fields).toEqual([
      { path: 'kind', title: 'Kind', widget: 'json', required: true },
      { path: 'entry', title: 'Entry', widget: 'json' },
      { path: 'entries', title: 'Entries', widget: 'json' },
    ]);
  });

  it('presents the root-union arm the authored fields choose, with its own widgets, and leaves the other arms to complete inputs', () => {
    const hints = normalizePluginActionInputHintsV2({
      fields: [{ path: 'query', title: 'Search for', widget: 'text', required: true }],
    }, { anyOf: [
      { type: 'object', additionalProperties: false, required: ['connectionId', 'query'],
        properties: { connectionId: { type: 'string', minLength: 1 }, query: { type: 'string', minLength: 1 } } },
      { type: 'object', additionalProperties: false, required: ['destination'],
        properties: { destination: { type: 'object', additionalProperties: false } } },
    ] });
    expect(hints?.fields).toEqual([
      { path: 'query', title: 'Search for', widget: 'text', required: true },
      // An undeclared key reads in sentence case ("Connection id"), never a Title Case of its schema name.
      { path: 'connectionId', title: 'Connection id', widget: 'text', required: true },
    ]);
  });

  it('keeps empty inputs empty and refuses to reinterpret literal dotted keys as nested paths', () => {
    expect(normalizePluginActionInputHintsV2(undefined, { type: 'object', additionalProperties: false }))
      .toBeUndefined();
    const hints = normalizePluginActionInputHintsV2(undefined, {
      type: 'object', additionalProperties: false, properties: { 'literal.key': { type: 'string' }, normal: { type: 'string' } },
    });
    expect(hints?.fields.map(field => field.path)).toEqual(['normal']);
  });

  it('does not require a field when a root union admits an empty object', () => {
    const hints = normalizePluginActionInputHintsV2(undefined, { anyOf: [
      { type: 'object', additionalProperties: false, properties: { name: { type: 'string' } }, required: ['name'] },
      { type: 'object', additionalProperties: false },
    ] });
    expect(hints?.fields).toEqual([{ path: 'name', title: 'Name', widget: 'json' }]);
  });

  it('fills built-in Workflow operands beneath authored hints at the same catalog owner', () => {
    expect(getActionSpec('workflow.run.get').inputHints?.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'runId', widget: 'text', required: true }),
    ]));
  });

  it('prepares only demanded catalog inputs and delivers a changed schema to the real field consumer', () => {
    let preparedSchemas = 0;
    const base = getActionSpec('workflow.run.get');
    const rows = Array.from({ length: 1000 }, (_, index) => completeActionInputHints({
      ...base, inputHints: undefined, cli: undefined, surfaceBindings: undefined,
      inputSchema: lazyZodSchema(() => {
        preparedSchemas++;
        return z.strictObject({ [`operand${index}`]: z.string() });
      }),
    }));
    expect(preparedSchemas).toBe(0);
    const first = rows[0]!.inputHints;
    for (let index = 0; index < 1000; index++) expect(rows[0]!.inputHints).toBe(first);
    expect(preparedSchemas).toBe(1);
    expect(resolveEffectiveActionInputFields(rows[0]!, {})).toMatchObject([{ path: 'operand0', required: true }]);
    expect(resolveEffectiveActionInputFields(rows[1]!, {})).toMatchObject([{ path: 'operand1', required: true }]);
    expect(preparedSchemas).toBe(2);
  });
});
