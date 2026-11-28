// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);

const { TriggerRow } = await import('./TriggerRow');

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

it("offers a failed outcome's recovery as its own control beside the row, never inside the row's button", async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const openRow = vi.fn();
  const openRun = vi.fn();
  try {
    await act(async () =>
      root.render(
        <TriggerRow
          testID="nightly"
          title="Nightly smoke test"
          qualifier="Every day 02:00"
          glyph="calendar"
          enabled
          outcome={{ text: 'Failed 9h ago', tone: 'danger' }}
          onToggle={() => {}}
          onPress={openRow}
          outcomeAction={{
            label: 'Open run',
            onPress: openRun,
            testID: 'nightly-open-run',
          }}
        />,
      ),
    );
    const action = host.querySelector<HTMLElement>(
      '[data-testid="nightly-open-run"]',
    );
    const row = host.querySelector<HTMLElement>('[data-testid="nightly"]');
    expect(action).not.toBeNull();
    expect(row).not.toBeNull();
    // A button inside the row's button is invalid HTML and steals or swallows the row's activation.
    expect(row!.contains(action)).toBe(false);
    await act(async () => action!.click());
    expect(openRun).toHaveBeenCalledTimes(1);
    expect(openRow).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
