import { act } from 'react';
import { Text } from 'react-native';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { HappierFieldBoxChevron, HappierFieldBoxTrigger } from './FieldBox.js';
import { HappierField, HappierTextField, HappierToggle } from './Fields.js';

/**
 * R4-2 (UI-FIDELITY-R4-DEPLOY-1213 review, f-d12): a draft's Setup under its "Deploy with these?" ask showed its
 * values through the `disabled` look, faded to half ink, so the person could not read what they were approving.
 * A read-only field shows its value at full ink with no affordance: no caret, no press, no edit, and says it is
 * read-only. `disabled` keeps its meaning: a field that cannot be used right now recedes.
 */
const context = createSurfaceContext();
const FIELD_BOX = {
  borderColor: 'rgb(200, 200, 200)',
  backgroundColor: 'rgb(255, 255, 255)',
  edge: null,
  focusRing: null,
} as const;

function recedes(node: HTMLElement | null): boolean {
  for (let current = node; current !== null; current = current.parentElement) {
    if (Number(getComputedStyle(current).opacity || '1') < 1) return true;
  }
  return false;
}

const CARET = 'rgb(1, 2, 3)';
function drawsCaret(container: HTMLElement): boolean {
  return Array.from(container.querySelectorAll<HTMLElement>('*')).some((node) => getComputedStyle(node).borderRightColor === CARET);
}

function mountSelect(state: 'readOnly' | 'disabled', onPress: () => void) {
  const view = mountThroughReactNativeWeb(
    <HappierField
      label="Who may deploy"
      theme={context.theme}
      testID="field"
      {...{ [state]: true }}
    >
      <HappierPressable
        testID="trigger"
        accessibilityLabel="Who may deploy"
        onPress={onPress}
        {...{ [state]: true }}
      >
        <HappierFieldBoxTrigger
          colors={FIELD_BOX}
          trailing={
            <HappierFieldBoxChevron open={false} color={CARET} />
          }
        >
          <Text testID="value">Project managers</Text>
        </HappierFieldBoxTrigger>
      </HappierPressable>
    </HappierField>,
  );
  onTestFinished(() => view.unmount());
  return view;
}

describe('a read-only field', () => {
  it('shows a chosen value at full ink with no caret, offers no press, and says it is read-only', () => {
    const onPress = vi.fn();
    const view = mountSelect('readOnly', onPress);
    const value = view.container.querySelector<HTMLElement>(
      '[data-testid="value"]',
    )!;
    const trigger = view.container.querySelector<HTMLElement>(
      '[data-testid="trigger"]',
    )!;
    expect(recedes(value)).toBe(false);
    expect(drawsCaret(view.container)).toBe(false);
    act(() => trigger.click());
    expect(onPress).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-readonly')).toBe('true');
    expect(trigger.getAttribute('aria-disabled')).toBeNull();
    // Nothing to do there: it is not a tab stop, and the pointer does not offer a press over it.
    expect(trigger.getAttribute('tabindex')).toBe('-1');
    expect(getComputedStyle(trigger).cursor).not.toBe('pointer');
    // The label is the field's own, unchanged.
    expect(
      view.container.querySelector('[data-testid="field"]')!.textContent,
    ).toContain('Who may deploy');
  });

  it('keeps a text value at full ink and not editable inside it', () => {
    const view = mountThroughReactNativeWeb(
      <HappierField
        label="Environment"
        theme={context.theme}
        readOnly
        testID="field"
      >
        <HappierTextField
          label="Environment"
          value="Production"
          onChangeText={() => {}}
          theme={context.theme}
          testID="input"
        />
      </HappierField>,
    );
    onTestFinished(() => view.unmount());
    const input = view.container.querySelector<HTMLInputElement>('input')!;
    expect(recedes(input)).toBe(false);
    expect(input.readOnly).toBe(true);
    expect(input.getAttribute('aria-disabled')).toBeNull();
  });

  it('keeps a switch at full ink and refuses its change inside it', () => {
    const onChange = vi.fn();
    const view = mountThroughReactNativeWeb(
      <HappierField label="Production" theme={context.theme} readOnly testID="field">
        <HappierToggle label="Production" value onChange={onChange} theme={context.theme} testID="toggle" />
      </HappierField>,
    );
    onTestFinished(() => view.unmount());
    const toggle = view.container.querySelector<HTMLElement>('[data-testid="toggle"]')!;
    expect(recedes(toggle)).toBe(false);
    act(() => toggle.click());
    expect(onChange).not.toHaveBeenCalled();
    expect(toggle.getAttribute('aria-readonly')).toBe('true');
  });

  it('leaves disabled meaning what it did: the field recedes and its control refuses', () => {
    const onPress = vi.fn();
    const view = mountSelect('disabled', onPress);
    const value = view.container.querySelector<HTMLElement>(
      '[data-testid="value"]',
    )!;
    const trigger = view.container.querySelector<HTMLElement>(
      '[data-testid="trigger"]',
    )!;
    expect(recedes(value)).toBe(true);
    expect(drawsCaret(view.container)).toBe(true);
    act(() => trigger.click());
    expect(onPress).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-disabled')).toBe('true');
  });
});
