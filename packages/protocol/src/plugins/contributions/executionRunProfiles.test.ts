import { describe, expect, it } from 'vitest';
import { resolveEffectiveInputFields } from '../../inputs/inputFieldRuntime.js';
import { PluginContributesV2Schema } from './v2.js';

import {
  PluginExecutionRunProfileActionReferenceV2Schema,
  ExecutionRunProfileDescriptorSchema,
  ExecutionRunProfileEstimateSchema,
  PluginExecutionRunProfileContributionV2Schema,
} from './executionRunProfiles.js';

describe('PluginExecutionRunProfileActionReferenceV2Schema', () => {
  it('accepts contribution Action references', () => {
    expect(PluginExecutionRunProfileActionReferenceV2Schema.parse({
      kind: 'contributionAction', action: 'publish',
    })).toEqual({ kind: 'contributionAction', action: 'publish' });
  });

  it('rejects bare and undeclared host action references', () => {
    expect(PluginExecutionRunProfileActionReferenceV2Schema.safeParse('publish').success).toBe(false);
    expect(PluginExecutionRunProfileActionReferenceV2Schema.safeParse({
      kind: 'hostAction', actionId: 'reviews.comments.create',
    }).success).toBe(false);
  });
});

describe('PluginExecutionRunProfileContributionV2Schema', () => {
  const profile = {
    id: 'review',
    intent: 'review',
    title: 'Review',
    promptAsset: 'review-prompt',
    compatibleAgents: ['reviewer'],
    defaults: { retention: 'ephemeral', runClass: 'bounded', io: 'streaming' },
  };

  it('requires the execution intent owned by the contributed profile', () => {
    expect(PluginExecutionRunProfileContributionV2Schema.parse(profile)).toEqual(profile);
    const { intent: _intent, ...withoutIntent } = profile;
    expect(PluginExecutionRunProfileContributionV2Schema.safeParse(withoutIntent).success).toBe(false);
  });

  it('conveys a local count Action from the profile declaration to Machine inventory', () => {
    const declaration = {
      ...profile,
      actions: [{ kind: 'contributionAction', action: 'count' }],
      estimateAction: 'count',
    };
    const accepted = PluginExecutionRunProfileContributionV2Schema.parse(declaration);
    expect(ExecutionRunProfileDescriptorSchema.parse({
      ...accepted, id: 'example.review/review', sourceCustody: null, available: true,
    })).toMatchObject({ estimateAction: 'count' });
    expect(ExecutionRunProfileEstimateSchema.parse({ count: 4975, unit: 'files' })).toEqual({ count: 4975, unit: 'files' });
    expect(ExecutionRunProfileEstimateSchema.safeParse({ count: -1, unit: 'files' }).success).toBe(false);
    expect(PluginExecutionRunProfileContributionV2Schema.safeParse({
      ...declaration, estimateAction: 'other',
    }).success).toBe(false);
  });

  it('requires the plugin Action behind a count to be read-only', () => {
    const executionRunProfiles = [{ ...profile, estimateAction: 'count',
      actions: [{ kind: 'contributionAction', action: 'count' }] }];
    const count = { id: 'count', title: 'Count', scopes: ['global'], surfaces: ['plugin'],
      execution: { target: 'daemon' }, dangerLevel: 'safe' };
    const refusal = PluginContributesV2Schema.safeParse({ executionRunProfiles, actions: [count] });
    expect(refusal.error?.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ['executionRunProfiles', 0, 'estimateAction'] }),
    ]));
    expect(PluginContributesV2Schema.safeParse({ executionRunProfiles, actions: [{ ...count, readOnly: true }] }).success).toBe(true);
  });

  it('retains declared controls and recursively closed option objects', () => {
    const optionsSchema = {
      type: 'object', additionalProperties: false,
      properties: {
        mode: { type: 'string', title: 'Review mode', enum: ['review', 'audit'] },
        targets: { type: 'array', items: {
          type: 'object', additionalProperties: false,
          properties: { path: { type: 'string' } }, required: ['path'],
        } },
      },
    };
    expect(PluginExecutionRunProfileContributionV2Schema.parse({ ...profile, optionsSchema }))
      .toEqual({ ...profile, optionsSchema });
  });

  it('retains only explicitly declared public option controls through serialization', () => {
    const declaration = {
      ...profile,
      optionsSchema: {
        type: 'object', additionalProperties: false,
        properties: {
          effort: { type: 'string', enum: ['fast', 'deep'] },
          executablePath: { type: 'string', title: 'Executable path' },
        },
      },
      optionsInputHints: { fields: [{
        path: 'effort', title: { key: 'review.effort', fallback: 'Effort' }, widget: 'select',
        options: [{ value: 'fast', label: 'Fast' }, { value: 'deep', label: 'Deep' }],
      }] },
    };
    const parsed = PluginExecutionRunProfileContributionV2Schema.parse(JSON.parse(JSON.stringify(declaration)));
    expect(parsed.optionsInputHints).toEqual(declaration.optionsInputHints);
    expect(resolveEffectiveInputFields({ inputHints: parsed.optionsInputHints }, {}).map(field => field.path))
      .toEqual(['effort']);
  });

  it.each([
    { optionsSourceId: 'host.options' },
    { connectedAccountOptions: true },
  ])('rejects host option producers in profile presentation: %j', source => {
    expect(PluginExecutionRunProfileContributionV2Schema.safeParse({
      ...profile,
      optionsInputHints: { fields: [{ path: 'effort', title: 'Effort', widget: 'select', ...source }] },
    }).success).toBe(false);
  });

  it.each([
    ['non-object root', { type: 'string' }],
    ['open root', { type: 'object', additionalProperties: true }],
    ['open nested object', { type: 'object', additionalProperties: false,
      properties: { target: { type: 'object', properties: { path: { type: 'string' } } } } }],
    ['open array item', { type: 'object', additionalProperties: false,
      properties: { targets: { type: 'array', items: { type: 'object', additionalProperties: true } } } }],
    ['open union arm', { type: 'object', additionalProperties: false,
      properties: { target: { anyOf: [{ type: 'string' }, { type: 'object', additionalProperties: true }] } } }],
    ['invalid schema type', { type: 'object', additionalProperties: false, properties: { mode: { type: 'unsupported' } } }],
  ])('rejects %s in option declarations', (_name, optionsSchema) => {
    expect(PluginExecutionRunProfileContributionV2Schema.safeParse({ ...profile, optionsSchema }).success).toBe(false);
  });
});
