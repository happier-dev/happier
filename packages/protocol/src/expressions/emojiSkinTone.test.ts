import { describe, expect, it } from 'vitest';

import { applyEmojiSkinTone } from './emojiSkinTone.js';

describe('applyEmojiSkinTone', () => {
  it('tones a hand or person and replaces a modifier or presentation selector already present', () => {
    expect(applyEmojiSkinTone('👋', 'medium')).toBe('👋🏽');
    expect(applyEmojiSkinTone('👋🏿', 'light')).toBe('👋🏻');
    expect(applyEmojiSkinTone('✌️', 'dark')).toBe('✌🏿');
    expect(applyEmojiSkinTone('🧑‍💻', 'mediumDark')).toBe('🧑🏾‍💻');
  });

  it('leaves emoji that take no modifier, multi-person families and the default tone unchanged', () => {
    expect(applyEmojiSkinTone('🚀', 'dark')).toBe('🚀');
    expect(applyEmojiSkinTone('❤️', 'light')).toBe('❤️');
    expect(applyEmojiSkinTone('👨‍👩‍👧', 'medium')).toBe('👨‍👩‍👧');
    expect(applyEmojiSkinTone('👍', 'default')).toBe('👍');
  });
});
