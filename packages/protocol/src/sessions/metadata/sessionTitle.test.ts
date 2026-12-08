import { describe, expect, it } from 'vitest';

import { buildPromptPlanV1, renderSessionInputPromptPlanV1 } from '../../prompts/promptPlanV1.js';
import { HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1 } from '../../prompts/systemPromptBaseV1.js';
import { hasSessionTitleInMetadata, readSessionTitleInMetadata } from './sessionTitle';

describe('Session title metadata', () => {
  it('reads the current title before a retained name and preserves authored spelling', () => {
    const metadata = { summary: { text: '  Second notes: KEEP This Name  ' }, name: 'Old name' };
    expect(readSessionTitleInMetadata(metadata)).toBe('Second notes: KEEP This Name');
    expect(hasSessionTitleInMetadata(metadata)).toBe(true);
    expect(readSessionTitleInMetadata({ summary: { text: ' ' }, name: 'Retained name' })).toBe('Retained name');
  });

  it('does not promote display projections or folders into authored titles', () => {
    for (const metadata of [null, {}, { summaryText: 'A transient dictated request', path: '/project' }]) {
      expect(readSessionTitleInMetadata(metadata)).toBeNull();
      expect(hasSessionTitleInMetadata(metadata)).toBe(false);
    }
  });

  it('skips a previously saved native preview of Happier title guidance', () => {
    const framedPrompt = renderSessionInputPromptPlanV1(buildPromptPlanV1({ modality: 'coding', blocks: [
      { id: 'coding.base', scope: 'session', text: HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1 },
    ] }));
    const text = framedPrompt.replace(/\s+/gu, ' ').slice(0, 200);
    expect(readSessionTitleInMetadata({ summary: { text } })).toBeNull();
    expect(readSessionTitleInMetadata({ summary: { text }, name: 'Retained name' })).toBe('Retained name');
    const authored = '# Session title: review naming conventions';
    expect(readSessionTitleInMetadata({ summary: { text: authored } })).toBe(authored);
  });
});
