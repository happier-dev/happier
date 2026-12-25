import { describe, expect, it } from 'vitest';

import { AccountSettingsSchema } from '../../account/settings/accountSettings.js';
import { artifactCollectionDisplayStorageBinding, collectionDisplayStorageBinding, resolveSessionRowLayout } from './collectionDisplaySettingBinding.js';

describe('Sessions library display', () => {
  it('round-trips the Sessions grouping without touching sidebar or workflow preferences', () => {
    const binding = collectionDisplayStorageBinding;
    const settings = AccountSettingsSchema.parse({
      sessionListLayoutV1: 'recent_activity',
      collectionDisplayPreferencesV1: { workflowRun: { groupBy: 'workflow' } },
    });
    expect(binding.read(settings)).toMatchObject({ sessions: { groupBy: 'none' } });
    const parsed = binding.parse({ kind: 'sessions', groupBy: 'sectionsAndFolders' });
    expect(parsed.success).toBe(true);
    if (!parsed.success) throw new Error('Expected Sessions display intent');
    const updated = AccountSettingsSchema.parse({ ...settings, ...binding.mutate(settings, parsed.value) });
    expect(binding.read(updated)).toMatchObject({
      sessions: { groupBy: 'sectionsAndFolders' },
      sessionWork: { groupBy: 'recent_activity' },
      workflowRun: { groupBy: 'workflow' },
    });
    expect(binding.mutate(updated, parsed.value)).toEqual({});
  });
});

describe('agent picker display', () => {
  it('keeps the one agent picker\'s list or grid beside the workflow library\'s own', () => {
    const binding = collectionDisplayStorageBinding;
    const settings = AccountSettingsSchema.parse({ collectionDisplayPreferencesV1: { workflow: { presentation: 'grid' } } });
    const parsed = binding.parse({ kind: 'participantPicker', presentation: 'table' });
    expect(parsed.success).toBe(true);
    if (!parsed.success) throw new Error('Expected agent picker display intent');
    const updated = AccountSettingsSchema.parse({ ...settings, ...binding.mutate(settings, parsed.value) });
    expect(updated.collectionDisplayPreferencesV1).toMatchObject({
      participantPicker: { presentation: 'table' }, workflow: { presentation: 'grid' },
    });
    expect(binding.mutate(updated, parsed.value)).toEqual({});
  });
});

describe('session row presets', () => {
  it('right-align progress, pull request and changes out of the box', () => {
    expect(resolveSessionRowLayout({ preset: 'compact' }).top).toEqual([
      'title',
      'spacer',
      'progress',
      'status',
    ]);
    expect(resolveSessionRowLayout({ preset: 'calm' }).middle).toEqual([
      'currentWork',
      'spacer',
      'progress',
    ]);
    const detailed = resolveSessionRowLayout({ preset: 'detailed' });
    expect(detailed.middle).toEqual(['currentWork', 'spacer', 'progress']);
    expect(detailed.bottom).toEqual([
      'branch',
      'spacer',
      'pullRequest',
      'changes',
    ]);
  });

  it('fills slots a saved custom layout misses without adding a spacer the person never placed', () => {
    const layout = resolveSessionRowLayout({
      preset: 'custom',
      custom: {
        top: ['title', 'status'],
        middle: ['currentWork'],
        bottom: [],
        hidden: [
          'project',
          'machine',
          'branch',
          'engine',
          'pullRequest',
          'changes',
          'latestMessage',
          'tags',
        ],
        keepLines: false,
      },
    });
    expect(layout.middle).toEqual(['currentWork', 'progress']);
  });
});

describe('the count of working Agents as a row part', () => {
  it.each(['compact', 'calm', 'detailed'] as const)('stays hidden in %s', (preset) => {
    expect(resolveSessionRowLayout({ preset }).hidden).toContain('agents');
  });

  it('stays hidden in a custom layout saved before it existed, and shows where a person placed it', () => {
    const { hidden, ...lanes } = resolveSessionRowLayout({ preset: 'calm' });
    const older = hidden.filter((slot) => slot !== 'agents');
    expect(resolveSessionRowLayout({ preset: 'custom', custom: { ...lanes, hidden: older } }).hidden).toContain('agents');
    const placed = resolveSessionRowLayout({ preset: 'custom', custom: { ...lanes, middle: ['currentWork', 'spacer', 'agents', 'progress'], hidden: older } });
    expect(placed.middle).toContain('agents');
    expect(placed.hidden).not.toContain('agents');
  });
});

describe('Artifact view Action address', () => {
  it('reads an unchosen view as unset, never as a value its own write refuses', () => {
    const binding = artifactCollectionDisplayStorageBinding;
    const unchosen = AccountSettingsSchema.parse({});
    expect(binding.read(unchosen)).toBeUndefined();
    const chosen = AccountSettingsSchema.parse({ collectionDisplayPreferencesV1: { artifact: { presentation: 'grid' } } });
    const read = binding.read(chosen);
    expect(binding.parse(read)).toMatchObject({ success: true });
  });
});
