import { describe, expect, it } from 'vitest';

import { PluginActionConfirmationV2Schema, PluginActionContributionV2Schema } from './v2.js';
import { pluginActionRequiresPresentUserIntent } from './invocation.js';

describe('PluginActionConfirmationV2Schema', () => {
  it('admits only reviewed fields declared by the Action input schema, including conditional array operands', () => {
    const action = {
      id: 'merge', title: 'Merge', execution: { target: 'daemon' },
      scopes: ['global'], surfaces: ['ui'], placementBindings: [], dangerLevel: 'writesRemote',
      inputSchema: { anyOf: [
        { type: 'object', properties: { kind: { type: 'string', const: 'normal' } }, additionalProperties: false },
        { type: 'object', properties: { kind: { type: 'string', const: 'withoutWaiting' },
          skippedRequirements: { type: 'array', items: { type: 'object', properties: {
            label: { type: 'string' }, id: { type: 'string' },
          }, additionalProperties: false } },
        }, additionalProperties: false },
      ] },
      confirmation: { title: 'Merge?', body: 'This cannot be undone.', inputFields: [
        { path: 'skippedRequirements.[].label', title: { key: 'merge.skipping', fallback: 'Skipping' } },
      ] },
    };
    expect(PluginActionContributionV2Schema.parse(action).confirmation).toEqual(action.confirmation);
    const variant = { when: { op: 'eq', path: 'kind', value: 'withoutWaiting' },
      title: 'Merge without waiting?', inputFields: action.confirmation.inputFields };
    const conditional = { ...action, confirmation: { ...action.confirmation, variant } };
    expect(PluginActionContributionV2Schema.parse(conditional).confirmation).toEqual(conditional.confirmation);
    expect(PluginActionContributionV2Schema.safeParse({ ...conditional, confirmation: {
      ...conditional.confirmation, variant: { ...variant, inputFields: [{ path: 'undeclared', title: 'Unknown' }] },
    } }).success).toBe(false);
    for (const path of ['undeclared', 'skippedRequirements.[].missing', 'skippedRequirements.label']) {
      expect(PluginActionContributionV2Schema.safeParse({ ...action, confirmation: {
        ...action.confirmation, inputFields: [{ path, title: 'Skipping' }],
      } }).success).toBe(false);
    }
    expect(PluginActionContributionV2Schema.safeParse({ ...action, inputSchema: undefined }).success).toBe(false);
    // Read-only review traversal does not grant wildcard editing/credential binding to form hints.
    expect(PluginActionContributionV2Schema.safeParse({ ...action, inputHints: { fields: [
      { path: 'skippedRequirements.[].label', title: 'Skipping', widget: 'text', visibleWhen: { op: 'truthy', path: 'kind' } },
    ] } }).success).toBe(false);
    expect(PluginActionConfirmationV2Schema.safeParse({ ...action.confirmation,
      inputFields: [{ path: 'skippedRequirements.[].label', title: 'Skipping', template: '{{input}}' }],
    }).success).toBe(false);
  });

  it('rejects declaring a Session destination or a credential editable at approval', () => {
    const action = {
      id: 'send', title: 'Send', execution: { target: 'daemon' },
      scopes: ['session'], surfaces: ['agent'], dangerLevel: 'writesRemote',
      sessionTarget: { field: 'sessionId', cardinality: 'one' },
      inputSchema: { type: 'object', additionalProperties: false, properties: {
        sessionId: { type: 'string' }, token: { type: 'string' }, text: { type: 'string' },
      } },
      inputHints: { fields: [{ path: 'token', title: 'Credential', widget: 'secret' }] },
    };
    const withEditable = (path: string) => ({
      ...action, confirmation: { title: 'Send?', inputFields: [{ path, title: 'Input', editable: true }] },
    });
    expect(PluginActionContributionV2Schema.safeParse(withEditable('text')).success).toBe(true);
    for (const path of ['sessionId', 'token']) {
      const result = PluginActionContributionV2Schema.safeParse(withEditable(path));
      expect(result.error?.issues).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: ['confirmation', 'inputFields', 0, 'editable'] }),
      ]));
    }
  });

  it('combines an input-sensitive default with a present-person UI exemption', () => {
    const action = PluginActionContributionV2Schema.parse({
      id: 'manage-links', title: 'Manage links', execution: { target: 'daemon' },
      scopes: ['global'], surfaces: ['ui', 'agent', 'mcp', 'cli'], placementBindings: [],
      dangerLevel: 'writesLocal', confirmation: { title: 'Change links?' },
      confirmationWhen: {
        default: { op: 'not', predicate: { op: 'eq', path: 'kind', value: 'list' } },
        presentUserUi: false,
      },
    });
    for (const surface of ['agent', 'mcp', 'cli', 'ui']) {
      expect(pluginActionRequiresPresentUserIntent(action, surface, { kind: 'list' }, 'account_automation')).toBe(false);
      expect(pluginActionRequiresPresentUserIntent(action, surface, { kind: 'attach' }, 'account_automation')).toBe(true);
    }
    expect(pluginActionRequiresPresentUserIntent(action, 'ui', { kind: 'attach' }, 'present_user')).toBe(false);
    expect(pluginActionRequiresPresentUserIntent(action, 'agent')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent({ ...action, approvalRequiredByActionSettings: true }, 'ui', { kind: 'list' }, 'present_user')).toBe(true);
    expect(PluginActionContributionV2Schema.safeParse({ ...action,
      confirmationWhen: { ...action.confirmationWhen, unknownAuthority: true },
    }).success).toBe(false);
  });

  it('keeps an explicit CLI default separate from human authority and per-Action Ask', () => {
    const action = PluginActionContributionV2Schema.parse({
      id: 'attach', title: 'Attach', execution: { target: 'daemon' },
      scopes: ['global'], surfaces: ['ui', 'cli', 'agent', 'mcp'], placementBindings: [],
      dangerLevel: 'writesLocal', confirmation: { title: 'Attach?' },
      confirmationWhen: { presentUserUi: false, cli: false },
    });
    expect(pluginActionRequiresPresentUserIntent(action, 'cli', {}, 'account_automation')).toBe(false);
    expect(pluginActionRequiresPresentUserIntent({ ...action, approvalRequiredByActionSettings: true },
      'cli', {}, 'account_automation')).toBe(true);
    for (const surface of ['agent', 'mcp', 'api', 'ui']) {
      expect(pluginActionRequiresPresentUserIntent(action, surface, {}, 'account_automation')).toBe(true);
    }
    expect(PluginActionContributionV2Schema.safeParse({ ...action,
      confirmationWhen: { presentUserUi: false, cli: false, unknownSurface: false },
    }).success).toBe(false);
  });

  it('defaults CLI local edits to Direct while retaining declared consequences and explicit Ask', () => {
    const policy = { dangerLevel: 'writesLocal' as const, confirmation: { title: 'Edit value?' } };
    for (const declaration of [policy, { ...policy, confirmationWhen: { presentUserUi: false } }]) {
      expect(pluginActionRequiresPresentUserIntent(declaration, 'cli', {}, 'account_automation')).toBe(false);
      expect(pluginActionRequiresPresentUserIntent({ ...declaration, approvalRequiredByActionSettings: true }, 'cli')).toBe(true);
      for (const surface of ['agent', 'mcp', 'api', 'ui', 'voice']) {
        expect(pluginActionRequiresPresentUserIntent(declaration, surface)).toBe(true);
      }
    }
    expect(pluginActionRequiresPresentUserIntent({ ...policy,
      confirmationWhen: { presentUserUi: false, cli: true } }, 'cli')).toBe(true);
    for (const dangerLevel of ['safe', 'writesRemote', 'externalSideEffect', 'destructive'] as const) {
      // Safe Actions can carry confirmation for confidential reads; effect
      // classification alone must not waive that disclosure decision.
      expect(pluginActionRequiresPresentUserIntent({ ...policy, dangerLevel }, 'cli')).toBe(true);
    }
  });

  it('keeps reversible own-UI confirmation separate from danger, settings and other requesters', () => {
    const action = PluginActionContributionV2Schema.parse({
      id: 'set-complete', title: 'Set completion', execution: { target: 'daemon' },
      scopes: ['global'], surfaces: ['ui', 'agent', 'mcp', 'cli', 'voice'], placementBindings: [],
      dangerLevel: 'writesLocal', confirmation: { title: 'Change completion?' },
      confirmationWhen: { presentUserUi: false },
    });
    expect(pluginActionRequiresPresentUserIntent(action, 'ui', undefined, 'present_user')).toBe(false);
    expect(pluginActionRequiresPresentUserIntent(action, 'ui', undefined, 'account_automation')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(action, 'ui')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(action, 'cli')).toBe(false);
    for (const surface of ['agent', 'mcp', 'api', 'voice', '']) {
      expect(pluginActionRequiresPresentUserIntent(action, surface)).toBe(true);
    }
    expect(pluginActionRequiresPresentUserIntent({ ...action, approvalRequiredByActionSettings: true }, 'ui', undefined, 'present_user')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent({ ...action, approvalRequiredByActionSettings: false }, 'agent')).toBe(false);
    const { confirmationWhen: _confirmationWhen, ...defaultAction } = action;
    for (const dangerLevel of ['writesLocal', 'writesRemote', 'externalSideEffect', 'destructive'] as const) {
      expect(pluginActionRequiresPresentUserIntent({ ...defaultAction, dangerLevel }, 'ui')).toBe(true);
    }
    expect(PluginActionContributionV2Schema.safeParse({ ...action,
      confirmationWhen: { presentUserUi: false, nonWaivable: true },
    }).success).toBe(false);
    const predicate = { op: 'eq', path: 'replace', value: true } as const;
    const scoped = { ...action, confirmationWhen: { presentUserUi: predicate } };
    expect(pluginActionRequiresPresentUserIntent(scoped, 'ui', { replace: false }, 'present_user')).toBe(false);
    expect(pluginActionRequiresPresentUserIntent(scoped, 'ui', { replace: true }, 'present_user')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(scoped, 'ui', undefined, 'present_user')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(scoped, 'agent', { replace: false }, 'account_automation')).toBe(true);
    // The incumbent flat form still classifies normalized reads on every surface.
    expect(pluginActionRequiresPresentUserIntent({ ...action, confirmationWhen: predicate }, 'agent', { replace: false })).toBe(false);
  });

  it('admits a warning-confirmed read without classifying it as a remote write', () => {
    const action = PluginActionContributionV2Schema.parse({
      id: 'sensitive/read', title: 'Read captured variables', description: 'Read a selected occurrence.',
      execution: { target: 'daemon' }, scopes: ['global'],
      surfaces: ['ui', 'agent', 'mcp', 'cli'], placementBindings: [], dangerLevel: 'safe',
      confirmation: { title: 'Reveal captured variables?', body: 'Captured values can contain credentials.' },
    });
    expect(action.dangerLevel).toBe('safe');
    expect(pluginActionRequiresPresentUserIntent(action, 'agent')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent({ ...action, approvalRequiredByActionSettings: false }, 'agent')).toBe(false);
    expect(pluginActionRequiresPresentUserIntent({ ...action, approvalRequiredByActionSettings: true }, 'agent')).toBe(true);
    const { confirmation: _confirmation, ...withoutConfirmation } = action;
    expect(PluginActionContributionV2Schema.safeParse({ ...withoutConfirmation, dangerLevel: 'writesRemote' }).success).toBe(false);
    expect(PluginActionContributionV2Schema.safeParse({ ...action, unrecognizedAuthority: true }).success).toBe(false);
  });

  it('accepts bounded localized presentation and an exact mounted review', () => {
    expect(PluginActionConfirmationV2Schema.parse({
      title: { key: 'automation.historyGapReset.title', fallback: 'Start a new baseline' },
      body: {
        key: 'automation.historyGapReset.body',
        fallback: 'Events in the history gap are not replayed.',
      },
      mountedReview: 'exact_input',
    })).toMatchObject({
      mountedReview: 'exact_input',
      title: { fallback: 'Start a new baseline' },
      body: { fallback: 'Events in the history gap are not replayed.' },
    });
    expect(PluginActionConfirmationV2Schema.safeParse({
      title: 'x'.repeat(1_025),
    }).success).toBe(false);
    expect(PluginActionConfirmationV2Schema.safeParse({
      title: 'Start a new baseline',
      body: 'x'.repeat(4_097),
    }).success).toBe(false);
  });
});
