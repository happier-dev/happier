import { expect, it, onTestFinished } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { HappierField, HappierTextField } from './Fields.js';

const context = createSurfaceContext();
/** The computed colour of a CSS colour string, for comparing a fixture's hex with an element's rgb(). */
function computed(color: string): string {
  const probe = document.createElement('i');
  probe.style.color = color;
  document.body.append(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return value;
}

it('draws a field hint under its control in the meta role and quiet ink, and describes the control with it', () => {
  const view = mountThroughReactNativeWeb(
    <HappierField label="Start command" hint="Railpack found Next.js 15" theme={context.theme} testID="field">
      <HappierTextField label="Start command" value="pnpm start" onChangeText={() => {}} theme={context.theme} testID="input" />
    </HappierField>,
  );
  onTestFinished(() => view.unmount());
  const field = view.container.querySelector<HTMLElement>('[data-testid="field"]')!;
  const hint = Array.from(field.querySelectorAll<HTMLElement>('div')).find((node) => node.textContent === 'Railpack found Next.js 15' && node.children.length === 0)!;
  const input = view.container.querySelector<HTMLInputElement>('input')!;
  // After the control, never before it.
  expect(input.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(hint.style.fontSize).toBe('12px');
  expect(hint.style.lineHeight).toBe('16px');
  expect(getComputedStyle(hint).color).toBe(computed(context.theme.colors.mutedText));
  expect(input.getAttribute('aria-describedby')).toBe(hint.id);
});

it('draws a bare text field as the one field box: the field fill inside a hairline, at the control height', () => {
  const view = mountThroughReactNativeWeb(
    <HappierTextField label="Port" value="3000" onChangeText={() => {}} theme={context.theme} testID="port" />,
  );
  onTestFinished(() => view.unmount());
  const input = view.container.querySelector<HTMLInputElement>('input')!;
  // The box: the nearest ancestor that draws a border.
  let box: HTMLElement | null = input.parentElement;
  while (box && (Number.parseFloat(getComputedStyle(box).borderTopWidth) || 0) === 0) box = box.parentElement;
  expect(box).not.toBeNull();
  expect(getComputedStyle(box!).borderTopWidth).toBe('1px');
  expect(getComputedStyle(box!).minHeight).toBe('32px');
  expect(getComputedStyle(box!).backgroundColor).not.toBe(getComputedStyle(box!).borderTopColor);
});

it('reads provider field descriptions in the same meta role as field hints', () => {
  const view = mountThroughReactNativeWeb(
    <HappierField label="vCPUs" description="Number of virtual CPUs for this sandbox." theme={context.theme} testID="field" />,
  );
  onTestFinished(() => view.unmount());
  const description = view.container.querySelector<HTMLElement>('[id^="happier-field-description-"]')!;
  expect(description.style.fontSize).toBe('12px');
  expect(description.style.lineHeight).toBe('16px');
});
