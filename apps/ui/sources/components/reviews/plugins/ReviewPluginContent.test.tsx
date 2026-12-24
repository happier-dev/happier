import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { ReviewFindingPluginContent } from './ReviewPluginContent';

vi.mock('@/components/ui/text/Text', async () =>
  (await import('@/dev/testkit/mocks/uiText')).createUiTextModuleMock());

describe('ReviewFindingPluginContent', () => {
  it('keeps a tool’s own data one press away when nothing presents it', async () => {
    const extension = { verdict: 'request_changes', kind: 'panel', topic: 'Security',
      sources: ['member-1'], sourceLabels: ['Security reviewer'],
      members: [{ id: 'member-1', state: 'completed' }] };
    const screen = await renderScreen(<ReviewFindingPluginContent reviewId="review-1" commentId="comment-1"
      serverId="home-1" extensions={{ 'happier.review.roborev': extension }} />);

    expect(screen.getTextContent()).not.toContain('request_changes');
    await screen.pressByTestIdAsync('review-finding-extension-fallback:happier.review.roborev');
    expect(screen.getTextContent()).toContain('happier.review.roborev');
    expect(screen.getTextContent()).toContain('request_changes');
    expect(screen.getTextContent()).toContain('Security reviewer');
    expect(screen.getTextContent()).toContain('completed');
  });

  it('renders no fallback for findings without extension data', async () => {
    const screen = await renderScreen(<ReviewFindingPluginContent reviewId="review-1" commentId="comment-1"
      serverId="home-1" extensions={{}} />);
    expect(screen.getTextContent()).toBe('');
  });
});
