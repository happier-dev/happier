/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { installAgentInputCommonModuleMocks } from '../agentInputTestHelpers';

installWebLayoutBridge();
vi.mock('socket.io-client', async (importOriginal) =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// Vitest's resolver selects the native files; choose the real web owners exactly as Metro does.
vi.mock('@/components/ui/forms/MultiTextInput', async () => import('@/components/ui/forms/MultiTextInput.web'));
vi.mock('./AgentInputDocumentPreviewText', async () => import('./AgentInputDocumentPreviewText.web'));
installAgentInputCommonModuleMocks({ reactNative: async () => import('@/platform/shims/reactNativeWebShim') });
vi.doMock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
  const mock = createReanimatedModuleMock();
  const rn = await vi.importActual<typeof import('react-native-web')>('react-native-web');
  const hosts = { View: rn.View, ScrollView: rn.ScrollView, Text: rn.Text };
  return { ...mock, ...hosts, default: { ...mock.default, ...hosts } };
});
const { installSessionPaneRuntimeTestHarness } = await import('@/components/sessions/panes/sessionPaneRuntimeTestHarness');
const runtime = installSessionPaneRuntimeTestHarness();
const { AgentInput } = await import('../AgentInput');
const { AgentInputDocumentPreview } = await import('./AgentInputDocumentPreview');

// The editor's paragraphs take their margins from the App's own stylesheet.
const appStyles = document.createElement('style');
appStyles.textContent = readFileSync(resolve(process.cwd(), 'sources/theme.css'), 'utf8');
document.head.append(appStyles);

let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  container?.remove();
  container = null;
});

const ONE_LINE = 'Run the checks.';
const MANY_LINES = 'Run the whole test suite on the branch and read every failure. Say in plain words what broke, which change '
  + 'caused it and who should look at it first. Leave out tests that were red before this branch.';

/** Where the prompt's text stands in its card, its type, and where the line below the prompt starts. */
async function measurePrompt(state: 'resting' | 'writing', input: Readonly<{ width: number; value: string; panel: 'embedded' | 'document' }>) {
  for (const [target, key] of [[document.documentElement, 'clientWidth'], [window, 'innerWidth']] as const) {
    Object.defineProperty(target, key, { configurable: true, value: input.width });
  }
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 844 });
  window.dispatchEvent(new Event('resize'));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const inputExpansion = { expanded: false, collapsedMaxHeight: 240, onToggle: () => {} };
  const suggestions = async () => [];
  await act(async () => {
    root!.render(
      <runtime.Wrapper>
        <div data-testid="card" style={{ width: input.width, padding: 16, boxSizing: 'border-box' }}>
          {state === 'resting' ? (
            <AgentInputDocumentPreview value={input.value} references={[]} placeholder="Message" onActivate={() => {}}
              embedded={input.panel === 'embedded'} inputMaxHeight={240} inputExpansion={inputExpansion} />
          ) : (
            <AgentInput value={input.value} placeholder="Message" onChangeText={() => {}} panelPresentation={input.panel}
              contentPaddingHorizontal={0} inputMaxHeight={240} inputExpansion={inputExpansion}
              autocompleteKinds={[]} autocompleteSuggestions={suggestions} />
          )}
          <div data-testid="below">Next</div>
        </div>
      </runtime.Wrapper>,
    );
  });
  const layout = await measureWebLayout(container, {
    viewport: { width: input.width, height: 844 }, settle: (replay) => act(replay), texts: [input.value],
  });
  const card = layout.rect('card');
  const text = layout.textRects(input.value)[0]?.textFragments ?? [];
  const measured = {
    left: text[0]!.left - card.left,
    top: text[0]!.top - card.top,
    lines: new Set(text.map((line) => Math.round(line.top))).size,
    letterHeight: text[0]!.height,
    below: layout.rect('below').top - card.top,
  };
  await act(async () => { root?.unmount(); });
  root = null;
  container.remove();
  return measured;
}

describe('a written prompt at rest and once it is pressed, as a browser lays them out', () => {
  it.each([
    { name: 'a step prompt in its card on a desktop', width: 720, value: ONE_LINE, panel: 'embedded' as const },
    { name: 'a long step prompt in its card on a desktop', width: 720, value: MANY_LINES, panel: 'embedded' as const },
    { name: 'a long step prompt in a card as wide as a phone', width: 390, value: MANY_LINES, panel: 'embedded' as const },
    { name: 'a prompt in its own document card', width: 720, value: ONE_LINE, panel: 'document' as const },
  ])('keeps the first letter, the lines and what stands below in place: $name', async (input) => {
    const resting = await measurePrompt('resting', input);
    const writing = await measurePrompt('writing', input);
    expect(resting.lines).toBe(writing.lines);
    for (const edge of ['left', 'top', 'letterHeight', 'below'] as const) {
      expect(Math.abs(resting[edge] - writing[edge]), `${edge}: ${resting[edge]} at rest, ${writing[edge]} while writing`).toBeLessThanOrEqual(0.5);
    }
  });
});
