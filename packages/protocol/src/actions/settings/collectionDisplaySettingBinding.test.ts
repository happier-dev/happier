import { describe, expect, it } from 'vitest';

import { AccountSettingsSchema } from '../../account/settings/accountSettings.js';
import { artifactCollectionDisplayStorageBinding, resolveSessionRowLayout } from './collectionDisplaySettingBinding.js';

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
