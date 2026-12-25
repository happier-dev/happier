import { describe, expect, it } from 'vitest';

import {
  buildAuggiePermissionIntentArgs,
} from './permissionArgs.js';

describe('Auggie permission args', () => {
  it('consumes each canonical native permission intent without a second alias field', () => {
    expect(buildAuggiePermissionIntentArgs('default')).toContain('view:allow');
    expect(buildAuggiePermissionIntentArgs('read-only')).toContain('save-file:deny');
    expect(buildAuggiePermissionIntentArgs('safe-yolo')).toContain('save-file:allow');
    expect(buildAuggiePermissionIntentArgs('yolo')).toContain('web-search:allow');
    expect(buildAuggiePermissionIntentArgs('plan')).toContain('launch-process:deny');
    expect(buildAuggiePermissionIntentArgs(null)).toContain('view:allow');
  });

  it('denies every tool of a Session that allows none, and only there', () => {
    const args = buildAuggiePermissionIntentArgs('read-only', { allowedTools: [], unlistedTools: 'deny' });
    expect(args).toEqual(expect.arrayContaining(['view:deny', 'web-search:deny', 'sub-agent-test-engineer:deny', 'save-file:deny']));
    expect(args.some(arg => /:(?:allow|ask-user)$/.test(arg))).toBe(false);
    expect(buildAuggiePermissionIntentArgs('read-only', { allowedTools: ['Read'], unlistedTools: 'deny' }))
      .toEqual(buildAuggiePermissionIntentArgs('read-only'));
  });
});
