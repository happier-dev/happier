import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const routeParams = vi.hoisted(() => ({
  value: {} as Record<string, string | string[] | undefined>,
}));

vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({ params: () => routeParams.value }).module;
});

// Load the route during collection, outside the behavior deadlines.
const { WorkspaceRouteBody } = await import('./source-control');

afterEach(() => {
  routeParams.value = {};
  standardCleanup();
});

async function redirectHref() {
  const screen = await renderScreen(React.createElement(WorkspaceRouteBody));
  return screen.findAll((node) => (node.type as unknown) === 'Redirect')[0]
    ?.props.href;
}

describe('/settings/source-control', () => {
  it('opens Reviews for a saved link to a preference that moved there', async () => {
    for (const setting of [
      'sourceControl.explainChanges',
      'sourceControl.reviewQualityAggregation',
    ]) {
      routeParams.value = { setting };
      expect(await redirectHref()).toBe(`/settings/reviews?setting=${setting}`);
    }
  });

  it('stays here for its own preferences and without one', async () => {
    for (const params of [{}, { setting: 'files.trackAgentEdits' }]) {
      routeParams.value = params;
      expect(await redirectHref()).toBeUndefined();
    }
  });
});
