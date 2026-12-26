/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';
import { installAgentInputCommonModuleMocks } from './agentInputTestHelpers';

installWebLayoutBridge();
vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);
vi.mock(
  '@/components/ui/forms/MultiTextInput',
  async () => import('@/components/ui/forms/MultiTextInput.web'),
);
installAgentInputCommonModuleMocks({
  reactNative: async () => import('@/platform/shims/reactNativeWebShim'),
});
vi.doMock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } =
    await import('@/dev/testkit/mocks/reanimated');
  const mock = createReanimatedModuleMock();
  const rn =
    await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    );
  const hosts = { View: rn.View, ScrollView: rn.ScrollView, Text: rn.Text };
  return { ...mock, ...hosts, default: { ...mock.default, ...hosts } };
});
const { installSessionPaneRuntimeTestHarness } =
  await import('@/components/sessions/panes/sessionPaneRuntimeTestHarness');
const runtime = installSessionPaneRuntimeTestHarness();
const { AgentInput } = await import('./AgentInput');
const { projectAgentInputAttachmentRowItems } = await import('./agentInputContracts');

let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  container?.remove();
  container = null;
});

/** The window the composer reads its phone/desktop decision from, as a browser at that width reports it. */
function setWindowWidth(width: number) {
  // react-native-web reads the window from the document element when there is no visual viewport (jsdom).
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    value: width,
  });
  Object.defineProperty(document.documentElement, 'clientHeight', {
    configurable: true,
    value: 844,
  });
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: width,
  });
  window.dispatchEvent(new Event('resize'));
}

async function measureEmptyComposer(width: number) {
  setWindowWidth(width);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const suggestions = async () => [];
  await act(async () => {
    root!.render(
      <runtime.Wrapper>
        <div style={{ width, padding: '0 16px', boxSizing: 'border-box' }}>
          <AgentInput
            sessionId="s1"
            value=""
            placeholder="Message"
            onChangeText={() => {}}
            onSend={() => {}}
            connectionStatus={{ text: 'Ready', color: 'gray', dotColor: 'gray' }}
            autocompleteKinds={[]}
            autocompleteSuggestions={suggestions}
          />
        </div>
      </runtime.Wrapper>,
    );
  });
  const layout = await measureWebLayout(container, {
    viewport: { width, height: 844 },
    settle: (replay) => act(replay),
  });
  const card = layout.rect('agent-input-material-surface');
  const field = layout.rect('session-composer-input');
  const statusLine = layout.rect('agent-input-connection-line');
  return { contentInset: field.left - card.left, statusLineOffset: statusLine.left - field.left };
}

describe('the empty composer at rest, as a browser lays it out', () => {
  it('on a 390 phone puts its content 12 in from the card, so the card stands on 16 and its content on 28 (lab D13)', async () => {
    const { contentInset } = await measureEmptyComposer(390);
    expect(contentInset).toBeGreaterThanOrEqual(11.5);
    expect(contentInset).toBeLessThanOrEqual(12.5);
  });

  it('on a 390 phone starts the status line above the card on the same content line (lab: status row on 28)', async () => {
    const { statusLineOffset } = await measureEmptyComposer(390);
    expect(Math.abs(statusLineOffset)).toBeLessThanOrEqual(0.5);
  });

  it('keeps the desktop anatomy: content 16 in from the card at 1024, whose light edge draws no line', async () => {
    const { contentInset } = await measureEmptyComposer(1024);
    expect(contentInset).toBeGreaterThanOrEqual(15.5);
    expect(contentInset).toBeLessThanOrEqual(16.5);
  });
});

describe('a phone composer whose Send is named', () => {
  it('gives "Create automation" a full row under the chips, so every chip keeps the card\'s width', async () => {
    const width = 390;
    setWindowWidth(width);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    const suggestions = async () => [];
    await act(async () => {
      root!.render(
        <runtime.Wrapper>
          <div style={{ width, padding: '0 16px', boxSizing: 'border-box' }}>
            <AgentInput
              value="Check the inbox"
              placeholder="Message"
              onChangeText={() => {}}
              onSend={() => {}}
              submitLabel="Create automation"
              onMachineClick={() => {}}
              machineName="Unnamed machine"
              onPathClick={() => {}}
              currentPath="/repo"
              autocompleteKinds={[]}
              autocompleteSuggestions={suggestions}
            />
          </div>
        </runtime.Wrapper>,
      );
    });
    const layout = await measureWebLayout(container, {
      viewport: { width, height: 844 },
      settle: (replay) => act(replay),
    });
    const card = layout.rect('agent-input-material-surface');
    const send = layout.rect('new-session-composer-send');
    const lastChip = layout.rect('agent-input-path-chip');
    expect(send.top).toBeGreaterThanOrEqual(lastChip.bottom);
    expect(send.width).toBeGreaterThanOrEqual(card.width - 48);
    expect(Math.abs((send.left - card.left) - (card.right - send.right))).toBeLessThanOrEqual(2);
  });
});

it('fits a selected long folder in the phone composer and keeps the end of its path readable', async () => {
    const width = 390;
    const folder = '/projects/' + 'a-long-parent-directory/'.repeat(8) + 'maple-checkout';
    setWindowWidth(width);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
        root!.render(
            <runtime.Wrapper>
                <div style={{ width, padding: '0 16px', boxSizing: 'border-box' }}>
                    <AgentInput value="" placeholder="Message" onChangeText={() => {}} onSend={() => {}}
                        machineName="Builder" onMachineClick={() => {}}
                        currentPath={folder} onPathClick={() => {}} onRemoveFolder={() => {}}
                        autocompleteKinds={[]} autocompleteSuggestions={async () => []} />
                </div>
            </runtime.Wrapper>,
        );
    });
    const layout = await measureWebLayout(container, {
        viewport: { width, height: 844 },
        settle: replay => act(replay),
        texts: [folder],
    });
    const card = layout.rect('agent-input-material-surface');
    const chip = layout.rect('agent-input-path-chip');
    expect(chip.right).toBeLessThanOrEqual(card.right);
    expect(chip.receivesPointer).toBe(true);
    expect(layout.rect('agent-input-machine-chip').receivesPointer).toBe(true);

    const [label] = layout.textRects(folder);
    const [pathRun] = label.textFragments ?? [];
    // The full path run is wider than the chip; its right edge (the final folder) must still fit.
    expect(pathRun.width).toBeGreaterThan(chip.width);
    expect(pathRun.right).toBeLessThanOrEqual(chip.right);
});

it('keeps Start as Code beside the full Agent chip at a 390px viewport', async () => {
    const width = 390;
    setWindowWidth(width);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
        root!.render(
            <runtime.Wrapper>
                <div style={{ width, padding: '0 16px', boxSizing: 'border-box' }}>
                    <AgentInput value="" placeholder="Message" onChangeText={() => {}} onSend={() => {}}
                        agentType="codex" onAgentClick={() => {}}
                        profileSelectionLabel="Code" onProfileClick={() => {}}
                        autocompleteKinds={[]} autocompleteSuggestions={async () => []} />
                </div>
            </runtime.Wrapper>,
        );
    });
    const layout = await measureWebLayout(container, {
        viewport: { width, height: 844 },
        settle: replay => act(replay),
    });
    const startAs = layout.rect('agent-input-profile-chip');
    const agent = layout.rect('agent-input-agent-chip');
    const card = layout.rect('agent-input-material-surface');
    expect(startAs.right).toBeLessThanOrEqual(agent.left);
    expect(Math.abs(startAs.top - agent.top)).toBeLessThanOrEqual(1);
    expect(agent.right).toBeLessThanOrEqual(card.right);
    expect(agent.clipped).toBe(false);
});

describe("a file that couldn't be uploaded, as a browser lays its chip out", () => {
  const reason = "Couldn't upload · Not available on someone else’s computer yet";
  async function measureFailedChip(width: number) {
    setWindowWidth(width);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => { root!.render(
      <runtime.Wrapper>
        <div style={{ width, padding: '0 16px', boxSizing: 'border-box' }}>
          <AgentInput value="" placeholder="Message" onChangeText={() => {}} onSend={() => {}} autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
            attachmentRowItems={projectAgentInputAttachmentRowItems({ transferAttachments: [{
              key: 'note', label: 'note.txt', status: 'error', error: reason, onRemove: () => {} }] })} />
        </div>
      </runtime.Wrapper>); });
    const layout = await measureWebLayout(container, { viewport: { width, height: 844 }, settle: (replay) => act(replay) });
    return { reason: layout.rect('agent-input-attachment-error:note'), remove: layout.rect('agent-input-attachment-remove:note'),
      card: layout.rect('agent-input-material-surface') };
  }

  it('gives the reason the free width of a wide composer', async () => {
    const chip = await measureFailedChip(1024);
    // The whole sentence is about twice the 200 px it used to be cut at.
    expect(chip.reason.width).toBeGreaterThan(260);
    expect(chip.remove.left).toBeGreaterThanOrEqual(chip.reason.right);
  });

  it('keeps the remove control in the card on a phone, where the reason is cut', async () => {
    const chip = await measureFailedChip(390);
    expect(chip.remove.right).toBeLessThanOrEqual(chip.card.right);
    expect(chip.reason.right).toBeLessThanOrEqual(chip.remove.left);
  });
});
