import { describe, expect, it } from 'vitest';

import {
  PUSH_NOTIFICATION_ACTION_IDS,
  isNotificationReadyQuickPromptAction,
  readNotificationReadyQuickPrompt,
  readNotificationReadyQuickPrompts,
  resolveReadyQuickPromptCategoryId,
} from './pushNotificationActions.js';

describe('ready notification quick prompts', () => {
  it('derives one stable category per configured prompt set', () => {
    const prompts = [
      { label: 'テスト実行して', prompt: 'テストを実行して' },
      { label: 'コミットして完了', prompt: 'コミットして完了' },
    ];
    const categoryId = resolveReadyQuickPromptCategoryId(prompts);
    expect(categoryId).toMatch(/^happier\.readyQuickPrompts\.v1\.[0-9a-f]{8}\.2$/);
    expect(resolveReadyQuickPromptCategoryId(prompts)).toBe(categoryId);
    expect(resolveReadyQuickPromptCategoryId([prompts[0]])).not.toBe(categoryId);
    expect(resolveReadyQuickPromptCategoryId([])).toBeNull();
    expect(resolveReadyQuickPromptCategoryId(null)).toBeNull();
  });

  it('normalizes and bounds untrusted prompt payloads', () => {
    const prompts = readNotificationReadyQuickPrompts([
      { label: 'テスト実行して', prompt: '  テストを実行して  ' },
      { label: '', prompt: 'ignored' },
      { label: 'コミットして完了', prompt: 'コミットして完了' },
      { label: 'extra', prompt: 'extra' },
      { label: 'too long', prompt: 'x'.repeat(500) },
    ]);
    expect(prompts).toHaveLength(3);
    expect(prompts[0]).toEqual({ label: 'テスト実行して', prompt: 'テストを実行して' });
    expect(prompts[2]).toEqual({ label: 'extra', prompt: 'extra' });
    expect(readNotificationReadyQuickPrompts([{ label: 'too long', prompt: 'x'.repeat(500) }])[0]!.prompt)
      .toHaveLength(200);
  });

  it('reads the prompt selected by an action identifier', () => {
    const prompts = [
      { label: 'テスト実行して', prompt: 'テストを実行して' },
      { label: 'コミットして完了', prompt: 'コミットして完了' },
    ];
    expect(isNotificationReadyQuickPromptAction(PUSH_NOTIFICATION_ACTION_IDS.readyQuickPrompt2V1)).toBe(true);
    expect(isNotificationReadyQuickPromptAction(PUSH_NOTIFICATION_ACTION_IDS.permissionAllowV1)).toBe(false);
    expect(readNotificationReadyQuickPrompt(prompts, PUSH_NOTIFICATION_ACTION_IDS.readyQuickPrompt2V1))
      .toEqual({ label: 'コミットして完了', prompt: 'コミットして完了' });
    expect(readNotificationReadyQuickPrompt(prompts, PUSH_NOTIFICATION_ACTION_IDS.readyQuickPrompt3V1)).toBeNull();
  });
});
