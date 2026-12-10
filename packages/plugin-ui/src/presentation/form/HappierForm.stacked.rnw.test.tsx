import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { HappierField, HappierForm } from './Fields.js';
import { HappierInputField } from './InputField.js';

const theme = createSurfaceContext().theme;
// More than four choices draw as a field select, not a segmented control.
const options = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta'].map(label => ({ value: label.toLowerCase(), label }));
const select = { path: 'pick', title: 'Pick one', widget: 'select' as const, required: true };

const boxMaxWidth = (container: HTMLElement, id: string) => {
  const trigger = container.querySelector<HTMLElement>(`[data-testid="${id}.trigger"]`)!;
  return getComputedStyle(trigger.firstElementChild as HTMLElement).maxWidth;
};

describe('a stacked form draws its fields as one column', () => {
  it('lets a select span the form like the text fields beside it, instead of holding to the beside-the-label width', async () => {
    const field = (id: string) => (
      <HappierInputField field={select} value="alpha" selection="alpha" options={options} theme={theme} onChange={() => {}} testID={id} />
    );
    const view = mountThroughReactNativeWeb(<>
      <HappierForm>{field('loose')}</HappierForm>
      <HappierForm stacked>{field('stacked')}</HappierForm>
    </>);
    try {
      expect(boxMaxWidth(view.container, 'loose')).toBe('280px');
      expect(boxMaxWidth(view.container, 'stacked')).not.toBe('280px');
    } finally { view.unmount(); }
  });
});

describe('a field that reserves its issue line', () => {
  const alerts = (container: HTMLElement) => container.querySelectorAll('[role="alert"]').length;
  const slots = (container: HTMLElement) => container.querySelectorAll('[data-testid="happier-field-issue-slot"]').length;

  it('holds the line its issue will take, and the issue then takes that line instead of adding one', async () => {
    const render = (issue?: string) => (
      <HappierField label="Name" required reserveIssue {...(issue === undefined ? {} : { issue })} theme={theme}><span /></HappierField>
    );
    const view = mountThroughReactNativeWeb(render());
    try {
      expect([alerts(view.container), slots(view.container)]).toEqual([0, 1]);
      await view.render(render('Fill this in to continue.'));
      expect([alerts(view.container), slots(view.container)]).toEqual([1, 0]);
    } finally { view.unmount(); }
  });

  it('adds nothing to a field that did not ask for it', async () => {
    const view = mountThroughReactNativeWeb(<HappierField label="Name" required theme={theme}><span /></HappierField>);
    try { expect(slots(view.container)).toBe(0); } finally { view.unmount(); }
  });
});
