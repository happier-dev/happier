import type { ReactNode } from 'react';
import { act } from 'react';
import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import {
  createHostApiStub,
  createSurfaceContext,
} from '../surfaceFixture.testSupport.js';
import type { PluginUiPresentationHost } from '../presentationHost/context.js';
import { PluginUiProviderInternal } from './PluginUiProvider.js';
import { Checkbox, Item, List } from './index.js';

function mountInHost(
  children: ReactNode,
  host: Partial<PluginUiPresentationHost> = {},
) {
  const context = createSurfaceContext();
  const presentationHost = {
    renderMarkdown: () => null,
    renderPopover: () => null,
    renderIcon: () => null,
    renderCheckboxMark: ({ state, size }: { state: string; size: string }) => (
      <i data-testid="host-mark" data-state={state} data-size={size} />
    ),
    ...host,
  } as unknown as PluginUiPresentationHost;
  return mountThroughReactNativeWeb(
    <PluginUiProviderInternal
      hostApi={createHostApiStub(context)}
      context={context}
      presentationHost={presentationHost}
    >
      {children}
    </PluginUiProviderInternal>,
  );
}

const byTestId = (root: HTMLElement, id: string) =>
  root.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe('Checkbox', () => {
  it('is one named checkbox in the host mark: checked, unchecked and a partly checked group', () => {
    const changes: boolean[] = [];
    const mount = mountInHost(
      <>
        <Checkbox
          testID="on"
          checked
          label="Viewed"
          accessibilityLabel="confirm.ts, viewed on GitHub"
          onChange={(next) => {
            changes.push(next);
          }}
        />
        <Checkbox
          testID="off"
          checked={false}
          label="Viewed"
          size="compact"
          onChange={(next) => {
            changes.push(next);
          }}
        />
        <Checkbox
          testID="group"
          checked="mixed"
          label="Select all"
          onChange={(next) => {
            changes.push(next);
          }}
        />
      </>,
    );
    try {
      const on = byTestId(mount.container, 'on')!;
      expect(on.getAttribute('role')).toBe('checkbox');
      expect(on.getAttribute('aria-checked')).toBe('true');
      expect(on.getAttribute('aria-label')).toBe(
        'confirm.ts, viewed on GitHub',
      );
      expect(
        on
          .querySelector('[data-testid="host-mark"]')
          ?.getAttribute('data-state'),
      ).toBe('checked');
      const off = byTestId(mount.container, 'off')!;
      expect(off.getAttribute('aria-checked')).toBe('false');
      expect(off.getAttribute('aria-label')).toBe('Viewed');
      expect(
        off
          .querySelector('[data-testid="host-mark"]')
          ?.getAttribute('data-size'),
      ).toBe('compact');
      const group = byTestId(mount.container, 'group')!;
      expect(group.getAttribute('aria-checked')).toBe('mixed');
      act(() => {
        on.click();
        off.click();
        group.click();
      });
      // Checked clears, unchecked checks, and a partly checked group checks the whole group.
      expect(changes).toEqual([false, true, true]);
    } finally {
      mount.unmount();
    }
  });

  it('carries its hint inside the control, so it presses and turns off with the box', () => {
    const changes: boolean[] = [];
    const mount = mountInHost(
      <>
        <Checkbox
          testID="save"
          checked={false}
          label="Also save as a preset"
          hint="next time it is one press"
          onChange={(next) => {
            changes.push(next);
          }}
        />
        <Checkbox
          testID="save-off"
          checked={false}
          disabled
          label="Also save as a preset"
          hint="next time it is one press"
          onChange={(next) => {
            changes.push(next);
          }}
        />
      </>,
    );
    try {
      const hintOf = (id: string) => Array.from(byTestId(mount.container, id)!.querySelectorAll<HTMLElement>('*'))
        .find((node) => node.children.length === 0 && node.textContent === 'next time it is one press');
      const hint = hintOf('save');
      // The disabled control is one element: the hint sits inside what is turned off, not beside it.
      expect(hintOf('save-off')).toBeDefined();
      expect(hint).toBeDefined();
      // The name stays the label; the hint is not read as part of it.
      expect(byTestId(mount.container, 'save')!.getAttribute('aria-label')).toBe('Also save as a preset');
      act(() => {
        hint!.click();
        hintOf('save-off')!.click();
      });
      expect(changes).toEqual([true]);
    } finally {
      mount.unmount();
    }
  });

  it('shows a pending save as a busy box that ignores presses, and a disabled box refuses them', () => {
    const changes: boolean[] = [];
    const mount = mountInHost(
      <>
        <Checkbox
          testID="saving"
          checked={false}
          pending
          label="Viewed"
          onChange={(next) => {
            changes.push(next);
          }}
        />
        <Checkbox
          testID="off"
          checked={false}
          disabled
          label="Unavailable"
          onChange={(next) => {
            changes.push(next);
          }}
        />
      </>,
    );
    try {
      const saving = byTestId(mount.container, 'saving')!;
      expect(saving.getAttribute('aria-busy')).toBe('true');
      expect(saving.getAttribute('aria-checked')).toBe('false');
      expect(byTestId(mount.container, 'saving-pending')).not.toBeNull();
      expect(saving.querySelector('[data-testid="host-mark"]')).toBeNull();
      const off = byTestId(mount.container, 'off')!;
      expect(off.getAttribute('aria-disabled')).toBe('true');
      act(() => {
        saving.click();
        off.click();
      });
      expect(changes).toEqual([]);
    } finally {
      mount.unmount();
    }
  });

  it('keeps an unknown box in place without drawing or announcing it', () => {
    const mount = mountInHost(
      <Checkbox
        testID="file"
        checked={null}
        label="Viewed"
        onChange={() => {}}
      />,
    );
    try {
      expect(mount.container.querySelector('[role="checkbox"]')).toBeNull();
      const reserved = byTestId(mount.container, 'file-unknown')!;
      expect(reserved.getAttribute('aria-hidden')).toBe('true');
      expect(reserved.querySelector('[data-testid="host-mark"]')).toBeNull();
      // The label still takes its width, so the row does not move when the answer arrives.
      expect(reserved.textContent).toBe('Viewed');
    } finally {
      mount.unmount();
    }
  });

  it('aligns the drawn box to the content edge with eight pixels before its label', () => {
    const mount = mountInHost(
      <Checkbox testID="edge" checked={false} label="Viewed" onChange={() => {}} />,
      { renderCheckboxMark: undefined },
    );
    try {
      const body = byTestId(mount.container, 'edge')!.firstElementChild as HTMLElement;
      expect(Number.parseFloat(getComputedStyle(body).paddingLeft) || 0).toBe(0);
      expect(Number.parseFloat(getComputedStyle(body).gap)).toBe(8);
      const slot = body.firstElementChild as HTMLElement;
      // The fallback's 13px ink box sits in an 18px em: cancel the 2.5px inset on both sides.
      expect(Number.parseFloat(getComputedStyle(slot).marginLeft)).toBe(-2.5);
      expect(Number.parseFloat(getComputedStyle(slot).marginRight)).toBe(-2.5);
    } finally { mount.unmount(); }
  });

  it('wraps a long label onto further lines beside the box instead of cutting it off', () => {
    const label = 'I understand this publishes it publicly as Ada Lovelace, and that people can copy it.';
    const mount = mountInHost(
      <Checkbox testID="consent" checked={false} label={label} onChange={() => {}} />,
    );
    try {
      const body = byTestId(mount.container, 'consent')!.firstElementChild as HTMLElement;
      const labelItem = body.children[1] as HTMLElement;
      // The label is the row item that gives way to a narrow footer, and its words wrap rather than ellipsize.
      expect(getComputedStyle(labelItem).flexShrink).toBe('1');
      const words = [...labelItem.querySelectorAll<HTMLElement>('*'), labelItem]
        .find(node => node.textContent === label && ![...node.children].some(child => child.textContent === label))!;
      expect(getComputedStyle(words).whiteSpace).not.toBe('nowrap');
      expect(getComputedStyle(words).textOverflow).not.toBe('ellipsis');
    } finally { mount.unmount(); }
  });

  it('draws its own box without a host mark', () => {
    const mount = mountInHost(
      <Checkbox testID="plain" checked label="Viewed" onChange={() => {}} />,
      { renderCheckboxMark: undefined },
    );
    try {
      const plain = byTestId(mount.container, 'plain')!;
      expect(plain.getAttribute('aria-checked')).toBe('true');
      expect(plain.querySelector('[data-testid="host-mark"]')).toBeNull();
    } finally {
      mount.unmount();
    }
  });

  it('as a row accessory outside the row press, toggles without opening the row', () => {
    const events: string[] = [];
    const mount = mountInHost(
      <List
        accessibilityLabel="Files"
        sections={[{ key: 'files', data: ['src/a.ts'] }]}
        keyForItem={(path) => path}
        renderItem={(path) => (
          <Item
            title={path}
            onPress={() => {
              events.push('row');
            }}
            accessoryOutsidePressable
            accessory={
              <Checkbox
                testID="mark"
                checked={false}
                label="Viewed"
                onChange={(next) => {
                  events.push(`viewed:${String(next)}`);
                }}
              />
            }
          />
        )}
      />,
    );
    try {
      act(() => {
        byTestId(mount.container, 'mark')!.click();
      });
      expect(events).toEqual(['viewed:true']);
    } finally {
      mount.unmount();
    }
  });
});
