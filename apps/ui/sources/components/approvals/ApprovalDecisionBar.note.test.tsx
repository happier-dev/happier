import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { t } from '@/text';
import { ApprovalDecisionBar } from './ApprovalDecisionBar';

describe('ApprovalDecisionBar footer note slot', () => {
  it('renders the disabled-primary reason in the existing note slot when note is provided', async () => {
    const screen = await renderScreen(
      <ApprovalDecisionBar
        testID="approvals.actions"
        note="Check the items above before approving."
        noteTestID="approvals.approve-disabled-note"
        approve={{
          testID: 'approvals.approve',
          label: 'Deploy',
          disabled: true,
          accessibilityHint: 'Check the items above before approving.',
          onPress: vi.fn(),
        }}
        reject={{
          testID: 'approvals.reject',
          label: 'Deny',
          onPress: vi.fn(),
        }}
      />,
    );

    const noteNode = screen.findByTestId('approvals.approve-disabled-note');
    expect(noteNode).not.toBeNull();
    expect(screen.getTextContent()).toContain('Check the items above before approving.');
  });

  it('says no with the word the Inbox uses, wherever the request is shown', async () => {
    const screen = await renderScreen(<ApprovalDecisionBar testID="approvals.actions"
      approve={{ testID: 'approvals.approve', onPress: vi.fn() }} reject={{ testID: 'approvals.reject', onPress: vi.fn() }} />);
    expect(screen.getTextContent()).toContain(t('common.decline'));
  });

  it('retains the irreversible note when irreversible is true and no override note is provided', async () => {
    const screen = await renderScreen(
      <ApprovalDecisionBar
        testID="approvals.actions"
        irreversible
        approve={{
          testID: 'approvals.approve',
          label: 'Delete',
          onPress: vi.fn(),
        }}
        reject={{
          testID: 'approvals.reject',
          label: 'Deny',
          onPress: vi.fn(),
        }}
      />,
    );

    expect(screen.findByTestId('approvals.irreversible-note')).not.toBeNull();
  });
});
