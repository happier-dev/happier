import { act } from 'react';
import { describe, expect, it, onTestFinished } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { HappierChoiceField } from './ChoiceField.js';

const theme = createSurfaceContext().theme;

describe('choice field', () => {
  it('opens from ArrowDown without selecting a value', async () => {
    const view = mountThroughReactNativeWeb(<HappierChoiceField label="Team"
      options={[{ value: 'studio', label: 'Studio' }]} value="studio"
      onChange={() => { throw new Error('Opening must not change the selection'); }} theme={theme} testID="team" />);
    onTestFinished(() => view.unmount());
    const trigger = view.container.querySelector<HTMLElement>('[data-testid="team.trigger"]')!;
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(view.container.querySelector('[data-testid="team"]')).not.toBeNull();
  });

  it('keeps its reading while busy, replaces the caret with progress, and cannot open until settled', async () => {
    const renderField = (busy: boolean) => <HappierChoiceField
      label="Team" options={[{ value: 'studio', label: 'Fathom Studio' }, { value: 'solo', label: 'Solo' }]}
      value="studio" onChange={() => undefined} busy={busy} theme={theme} testID="team" />;
    const view = mountThroughReactNativeWeb(renderField(true));
    onTestFinished(() => view.unmount());
    const field = () => view.container.querySelector<HTMLElement>('[data-testid="team.trigger"]')!;
    expect(field().getAttribute('aria-busy')).toBe('true');
    expect(field().getAttribute('aria-disabled')).toBe('true');
    expect(field().textContent).toContain('Fathom Studio');
    expect(field().querySelector('[data-testid="team.spinner"]')).not.toBeNull();
    await act(async () => field().click());
    expect(view.container.querySelector('[data-testid="team"]')).toBeNull();
    await view.render(renderField(false));
    expect(field().getAttribute('aria-busy')).not.toBe('true');
    expect(field().querySelector('[data-testid="team.spinner"]')).toBeNull();
    await act(async () => field().click());
    expect(view.container.querySelector('[data-testid="team"]')).not.toBeNull();
  });
  it('leads its closed reading with the chosen value’s glyph (a compact kind select)', () => {
    const view = mountThroughReactNativeWeb(
      <HappierChoiceField
        label="Kind"
        options={[
          { value: 'http', label: 'HTTP' },
          { value: 'tcp', label: 'TCP' },
        ]}
        value="http"
        onChange={() => undefined}
        leading={<span data-testid="kind-glyph" />}
        theme={theme}
        testID="kind"
      />,
    );
    onTestFinished(() => view.unmount());
    const field = view.container.querySelector<HTMLElement>(
      '[data-testid="kind.trigger"]',
    )!;
    expect(field.querySelector('[data-testid="kind-glyph"]')).not.toBeNull();
    expect(field.textContent).toContain('HTTP');
  });
  it('keeps a quiet fact about the chosen value before its chevron, with a state dot when it names a state', () => {
    const view = mountThroughReactNativeWeb(
      <HappierChoiceField
        label="Machine"
        options={[{ value: 'vps-1', label: 'vps-1' }]}
        value="vps-1"
        onChange={() => undefined}
        fact={{ text: 'Online', state: 'success' }}
        theme={theme}
        testID="machine"
      />,
    );
    onTestFinished(() => view.unmount());
    const field = view.container.querySelector<HTMLElement>('[data-testid="machine.trigger"]')!;
    const fact = field.querySelector<HTMLElement>('[data-testid="machine.fact"]')!;
    expect(fact.textContent).toBe('Online');
    expect(fact.querySelector('[data-testid="machine.fact.state"]')).not.toBeNull();
    // The reading leads, the fact follows it, and the field's spoken name carries both.
    expect(field.textContent!.indexOf('vps-1')).toBeLessThan(field.textContent!.indexOf('Online'));
    expect(field.getAttribute('aria-label')).toBe('Machine: vps-1 · Online');
  });

  it('draws a plain fact without a dot ("default")', () => {
    const view = mountThroughReactNativeWeb(
      <HappierChoiceField
        label="Branch"
        options={[{ value: 'main', label: 'main' }]}
        value="main"
        onChange={() => undefined}
        fact={{ text: 'default' }}
        theme={theme}
        testID="branch"
      />,
    );
    onTestFinished(() => view.unmount());
    const fact = view.container.querySelector<HTMLElement>('[data-testid="branch.fact"]')!;
    expect(fact.textContent).toBe('default');
    expect(fact.querySelector('[data-testid="branch.fact.state"]')).toBeNull();
  });

  it('takes a chosen value off after it became unavailable, and never adds an unavailable one', async () => {
    const changes: unknown[] = [];
    const view = mountThroughReactNativeWeb(<HappierChoiceField label="Reviewers" multiple
      options={[{ value: 'codex', label: 'Codex' }, { value: 'pi', label: 'Pi', disabled: true }, { value: 'kilo', label: 'Kilo', disabled: true }]}
      value={['codex', 'pi']} onChange={(value) => changes.push(value)} theme={theme} testID="reviewers" />);
    onTestFinished(() => view.unmount());
    await act(async () => view.container.querySelector<HTMLElement>('[data-testid="reviewers.trigger"]')!.click());
    const row = (label: string) => [...view.container.querySelectorAll<HTMLElement>('[role="checkbox"]')]
      .find(node => node.textContent?.includes(label))!;
    await act(async () => row('Kilo').click());
    expect(changes).toEqual([]);
    await act(async () => row('Pi').click());
    expect(changes).toEqual([['codex']]);
  });

  it('ends its choices with one footer action that closes the choices and never selects a value', async () => {
    let created = 0;
    const changes: unknown[] = [];
    const view = mountThroughReactNativeWeb(<HappierChoiceField label="Folder"
      options={[{ value: 'drafts', label: 'Drafts' }]} value={undefined}
      footerAction={{ label: 'New folder…', onPress: () => { created++; } }}
      onChange={(value) => changes.push(value)} theme={theme} testID="folder" />);
    onTestFinished(() => view.unmount());
    const trigger = () => view.container.querySelector<HTMLElement>('[data-testid="folder.trigger"]')!;
    await act(async () => trigger().click());
    const footer = view.container.querySelector<HTMLElement>('[data-testid="folder.footer"]')!;
    expect(footer.textContent).toBe('New folder…');
    // The action is not one of the choices: it stands after them, outside the radio group.
    expect(view.container.querySelector('[data-testid="folder"]')!.contains(footer)).toBe(false);
    await act(async () => footer.click());
    expect(created).toBe(1);
    expect(changes).toEqual([]);
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
  });
});
