import { describe, it, expect } from 'vitest';
import { createAcpNativePermissionChoices, pickPermissionOutcome, pickPermissionOptionId } from '../permissionMapping';

describe('ACP permission mapping', () => {
  it('words an answer the Agent sent as a bare id or kind, and keeps a real label', () => {
    const labels = (options: Parameters<typeof createAcpNativePermissionChoices>[1]) =>
      createAcpNativePermissionChoices('ask', options).choices.map(({ id, label }) => [id, label]);
    expect(labels([
      { optionId: 'allow_once', kind: 'allow_once', name: 'allow_once' },
      { optionId: 'a', kind: 'allow_always', name: 'Allow_always' },
      { optionId: 'no-1', kind: 'reject_once', name: 'no-1' },
      { optionId: 'n', kind: 'reject_always', name: 'reject_always' },
    ])).toEqual([['allow_once', 'Allow once'], ['a', 'Always allow'], ['no-1', 'Deny'], ['n', 'Always deny']]);
    expect(labels([
      { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
      { optionId: 'edit', kind: 'allow_always', name: 'Allow all edits' },
    ])).toEqual([['reject', 'Reject'], ['edit', 'Allow all edits']]);
  });

  it('prefers allow_once by kind for approved', () => {
    const options = [
      { optionId: 'allow-once', kind: 'allow_once' },
      { optionId: 'reject-once', kind: 'reject_once' },
    ];
    expect(pickPermissionOptionId(options, 'approved')).toBe('allow-once');
    expect(pickPermissionOutcome(options, 'approved')).toEqual({ outcome: 'selected', optionId: 'allow-once' });
  });

  it('maps approved_for_session to allow_always by kind', () => {
    const options = [
      { optionId: 'ask', kind: 'allow_once' },
      { optionId: 'code', kind: 'allow_always' },
      { optionId: 'reject', kind: 'reject_once' },
    ];
    expect(pickPermissionOptionId(options, 'approved_for_session')).toBe('code');
  });

  it('falls back to allow_once when the provider offers no session-scoped option', () => {
    const options = [
      { optionId: 'allow-once', kind: 'allow_once' },
      { optionId: 'reject-once', kind: 'reject_once' },
    ];

    expect(pickPermissionOptionId(options, 'approved_for_session')).toBe('allow-once');
  });

  it('maps denied to reject-once optionId when kind missing', () => {
    const options = [
      { optionId: 'allow-once' },
      { optionId: 'reject-once' },
    ];
    expect(pickPermissionOptionId(options, 'denied')).toBe('reject-once');
  });

  it('maps abort to cancelled outcome', () => {
    const options = [
      { optionId: 'allow-once', kind: 'allow_once' },
      { optionId: 'reject-once', kind: 'reject_once' },
    ];
    expect(pickPermissionOutcome(options, 'abort')).toEqual({ outcome: 'cancelled' });
  });
});
