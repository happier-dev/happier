// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// The in-app text size is device-local storage, outside the row.
vi.mock('@/sync/store/hooks', () => ({ useLocalSetting: () => 1 }));

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
});

it('starts a file name beside its icon, above the kind', async () => {
  const { FileMentionSuggestion } = await import('./AgentInputSuggestionView');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<View testID="row" style={{ width: 400 }}><FileMentionSuggestion fileName="heron.ts" filePath="" /></View>));
  const layout = await measureWebLayout(host, { viewport: { width: 500, height: 200 }, texts: ['heron.ts', 'File'] });
  expect(layout.textRects('heron.ts')[0]?.textFragments?.[0]?.left).toBeCloseTo(layout.textRects('File')[0]!.textFragments![0]!.left, 0);
});
