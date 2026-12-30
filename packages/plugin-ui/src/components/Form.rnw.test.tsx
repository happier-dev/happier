import { act, useState } from 'react';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import type { ActionInputHints } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiActionBinding } from '@happier-dev/plugin-sdk/ui';

import { HAPPIER_FIELD_BOX_METRICS } from '../presentation/form/FieldBox.js';
import { HAPPIER_SMALL_BUTTON_HEIGHT } from '../presentation/interaction/buttonChrome.js';
import { HAPPIER_SWITCH_METRICS } from '../presentation/form/Switch.js';
import { HappierPageRowFieldLayoutContext } from '../presentation/layout/pageRowField.js';
import { resolveHappierTypeScale } from '../presentation/text/typeScale.js';
import { HappierSelect, HappierValidationMessage } from '../presentation/form/Fields.js';
import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext, SURFACE_THEME_FIXTURE } from '../surfaceFixture.testSupport.js';
import { Form, Item, Select } from './index.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import {
  PluginUiPresentationHostProviderInternal,
  type PluginUiPresentationHost,
} from '../presentationHost/context.js';
import type { FormProps } from './Form.js';
import { HappierUiPaletteProvider } from '../environment/context.js';
import type { HappierUiPalette } from '../environment/types.js';

const hints: ActionInputHints = {
  title: 'Connect provider',
  description: 'Configure the provider connection.',
  submitLabel: 'Connect',
  fields: [
    { path: 'name', title: 'Name', widget: 'text', required: true },
    { path: 'token', title: 'Token', widget: 'secret', required: true },
    {
      path: 'mode',
      title: 'Mode',
      widget: 'select',
      options: [
        { value: 'poll', label: 'Polling' },
        { value: 'webhook', label: 'Webhook' },
      ],
    },
    {
      path: 'endpoint',
      title: 'Endpoint',
      widget: 'url',
      visibleWhen: { op: 'eq', path: 'mode', value: 'webhook' },
      requiredWhen: { op: 'eq', path: 'mode', value: 'webhook' },
    },
    { path: 'enabled', title: 'Enabled', widget: 'boolean' },
  ],
};

const defaultChromeHints: ActionInputHints = { fields: [] };

function mountForm(element: React.ReactElement, context = createSurfaceContext()) {
  return mountThroughReactNativeWeb(
    <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      {element}
    </PluginUiProvider>,
  );
}

describe('canonical Action Form presentation', () => {
  it('keeps fields and Cancel usable while submission requires a completed draft', async () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    function DraftForm() {
      const [value, setValue] = useState<Record<string, unknown>>({});
      return <Form hints={{ submitLabel: 'Run', fields: [{ path: 'name', title: 'Name', widget: 'text', required: true }] }}
        value={value} onChange={setValue} onSubmit={onSubmit} onCancel={onCancel}
        submitDisabled={typeof value.name !== 'string' || value.name.length === 0} />;
    }
    const mount = mountForm(<DraftForm />);
    try {
      const input = mount.container.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
      const button = (title: string) => [...mount.container.querySelectorAll<HTMLElement>('[role="button"]')]
        .find(node => node.textContent === title)!;
      expect(input.getAttribute('aria-disabled')).not.toBe('true');
      expect(button('Run').getAttribute('aria-disabled')).toBe('true');
      expect(button('Cancel').getAttribute('aria-disabled')).not.toBe('true');
      await act(async () => { button('Run').click(); });
      expect(onSubmit).not.toHaveBeenCalled();
      await act(async () => { button('Cancel').click(); });
      expect(onCancel).toHaveBeenCalledOnce();
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'release');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(button('Run').getAttribute('aria-disabled')).not.toBe('true');
      await act(async () => { button('Run').click(); });
      expect(onSubmit).toHaveBeenCalledWith({ name: 'release' });
    } finally { mount.unmount(); }
  });

  it('renders and submits author defaults once while preserving explicit values and later replacements', async () => {
    const defaultHints: FormProps['hints'] = { fields: [
      { path: 'settings.name', title: 'Name', widget: 'text', defaultValue: 'Daily report' },
      { path: 'settings.label', title: 'Label', widget: 'text', defaultValue: 'Fallback label' },
      { path: 'settings.count', title: 'Count', widget: 'integer', defaultValue: 5 },
      { path: 'enabled', title: 'Enabled', widget: 'boolean', defaultValue: true },
      { path: 'scheduled', title: 'Scheduled', widget: 'boolean', defaultValue: true },
      { path: 'details', title: 'Details', widget: 'text', visibleWhen: { op: 'truthy', path: 'scheduled' } },
    ] };
    const initial = { settings: { label: '', count: 0 }, enabled: false };
    const seeded = { settings: { name: 'Daily report', label: '', count: 0 }, enabled: false, scheduled: true };
    const onChange = vi.fn();
    const onSubmit = vi.fn();
    const context = createSurfaceContext();
    const renderForm = (value: FormProps['value'], key = 'first') => (
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <Form key={key} hints={defaultHints} value={value} onChange={onChange} onSubmit={onSubmit} />
      </PluginUiProvider>
    );
    const mount = mountThroughReactNativeWeb(renderForm(initial));
    const input = (label: string) => mount.container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
    const submit = () => mount.container.querySelector<HTMLElement>('[role="button"]')?.click();

    expect(input('Name')?.value).toBe('Daily report');
    expect(input('Label')?.value).toBe('');
    expect(input('Count')?.value).toBe('0');
    expect([...mount.container.querySelectorAll('[role="switch"]')].map(node => node.getAttribute('aria-checked')))
      .toEqual(['false', 'true']);
    expect(input('Details')).not.toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    await mount.render(renderForm({ settings: { ...initial.settings }, enabled: false }));
    expect(input('Name')?.value).toBe('Daily report');
    await act(async () => { submit(); });
    expect(onSubmit).toHaveBeenLastCalledWith(seeded);
    expect(initial).toEqual({ settings: { label: '', count: 0 }, enabled: false });

    await act(async () => { mount.container.querySelectorAll<HTMLElement>('[role="switch"]')[1]?.click(); });
    const edited = { ...seeded, scheduled: false };
    expect(onChange).toHaveBeenLastCalledWith(edited);
    await mount.render(renderForm({ ...edited, settings: { ...edited.settings, name: '' } }));
    expect(input('Name')?.value).toBe('');
    expect(input('Details')).toBeNull();
    await act(async () => { submit(); });
    expect(onSubmit).toHaveBeenLastCalledWith({ ...edited, settings: { ...edited.settings, name: '' } });

    await mount.render(renderForm({}));
    expect(input('Name')?.value).toBe('');
    await act(async () => { submit(); });
    expect(onSubmit).toHaveBeenLastCalledWith({});
    await mount.render(renderForm({}, 'reopened'));
    expect(input('Name')?.value).toBe('Daily report');
    mount.unmount();
  });

  it('uses the optional prompt for visible and accessible field labels, falling back to the noun title', () => {
    const mount = mountForm(<Form hints={{ fields: [
      { path: 'repository', title: 'Repository', prompt: 'Which repository?', widget: 'text' },
      { path: 'branch', title: 'Branch', widget: 'text' },
    ] }} value={{}} onChange={() => undefined} onSubmit={() => undefined} />);
    expect(mount.container.textContent).toContain('Which repository?');
    expect(mount.container.querySelectorAll('input')[0]?.getAttribute('aria-label')).toBe('Which repository?');
    expect(mount.container.querySelectorAll('input')[1]?.getAttribute('aria-label')).toBe('Branch');
    mount.unmount();
  });
  it('marks no field in an all-required form and only the optional ones in a mixed form, never with an asterisk', () => {
    const allRequired = mountForm(<Form hints={{ fields: [
      { path: 'name', title: 'Name', widget: 'text', required: true },
      { path: 'region', title: 'Region', widget: 'text', required: true },
    ] }} value={{}} onChange={() => undefined} onSubmit={() => undefined} />);
    expect(allRequired.container.textContent).not.toContain('*');
    expect(allRequired.container.textContent?.toLowerCase()).not.toContain('optional');
    // Requiredness stays in the semantics even though nothing is drawn for it.
    expect([...allRequired.container.querySelectorAll('input')].map(input => input.getAttribute('aria-required'))).toEqual(['true', 'true']);
    allRequired.unmount();

    const context = createSurfaceContext({ locale: 'es', translations: { 'happier.plugin-ui.form.optional': 'Opcional' } });
    const mixed = mountForm(<Form hints={{ fields: [
      { path: 'name', title: 'Name', widget: 'text', required: true },
      { path: 'branch', title: 'Branch', widget: 'text' },
    ] }} value={{}} onChange={() => undefined} onSubmit={() => undefined} />, context);
    expect(mixed.container.textContent).not.toContain('*');
    const marks = [...mixed.container.querySelectorAll<HTMLElement>('*')].filter(node => node.children.length === 0 && node.textContent?.includes('Opcional'));
    expect(marks).toHaveLength(1);
    // The mark belongs to the optional field's label, after its name.
    expect(marks[0]!.parentElement?.textContent).toMatch(/^Branch\s*Opcional$/);
    mixed.unmount();
  });
  it('resolves direct field chrome through the plugin catalog', () => {
    const context = createSurfaceContext({
      translations: {
        'acme.search': 'Rechercher',
        'acme.filter': 'Filtrer par titre',
      },
    });
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <Form.TextField
          label="Search"
          labelKey="acme.search"
          placeholder="Filter by title"
          placeholderKey="acme.filter"
          value=""
          onChange={() => undefined}
        />
      </PluginUiProvider>,
    );

    expect(mount.container.querySelector('input')?.getAttribute('aria-label')).toBe('Rechercher');
    expect(mount.container.querySelector('input')?.getAttribute('placeholder')).toBe('Filtrer par titre');
    mount.unmount();
  });

  it('accepts only host-pre-resolved field options and exposes no option-loading callback', () => {
    expectTypeOf<FormProps>().not.toHaveProperty('resolveOptions');
  });

  it('preserves the host-selected live-region policy for validation feedback', () => {
    const mount = mountThroughReactNativeWeb(
      <HappierValidationMessage
        message="Unable to save"
        accessibilityLiveRegion="polite"
        theme={SURFACE_THEME_FIXTURE}
      />,
    );

    expect(mount.container.querySelector('[role="alert"]')?.getAttribute('aria-live')).toBe('polite');
    mount.unmount();
  });

  it('renders localized host-owned default submit and cancel chrome with accessible names', () => {
    const context = createSurfaceContext({
      locale: 'es',
      translations: {
        'happier.plugin-ui.form.submit': 'Enviar',
        'happier.plugin-ui.form.cancel': 'Cancelar',
      },
    });
    const mount = mountForm(
      <Form
        hints={defaultChromeHints}
        value={{}}
        onChange={() => undefined}
        onSubmit={() => undefined}
        onCancel={() => undefined}
      />,
      context,
    );

    const buttons = [...mount.container.querySelectorAll<HTMLElement>('[role="button"]')];
    const submit = buttons.find((node) => node.textContent === 'Enviar');
    const cancel = buttons.find((node) => node.textContent === 'Cancelar');

    expect(submit, 'expected the localized submit action').toBeDefined();
    expect(cancel, 'expected the localized cancel action').toBeDefined();
    expect(submit?.getAttribute('aria-label') ?? submit?.textContent).toBe('Enviar');
    expect(cancel?.getAttribute('aria-label') ?? cancel?.textContent).toBe('Cancelar');
    mount.unmount();
  });

  it('falls back to English framework action labels when the host map has no localized defaults', () => {
    const mount = mountForm(
      <Form
        hints={defaultChromeHints}
        value={{}}
        onChange={() => undefined}
        onSubmit={() => undefined}
        onCancel={() => undefined}
      />,
    );

    expect(mount.container.textContent).toContain('Submit');
    expect(mount.container.textContent).toContain('Cancel');
    mount.unmount();
  });

  it('keeps explicit author action labels ahead of localized framework defaults', () => {
    const context = createSurfaceContext({
      locale: 'es',
      translations: {
        'happier.plugin-ui.form.submit': 'Enviar',
        'happier.plugin-ui.form.cancel': 'Cancelar',
      },
    });
    const props = {
      hints: { ...defaultChromeHints, submitLabel: 'Save note' },
      value: {},
      onChange: () => undefined,
      onSubmit: () => undefined,
      onCancel: () => undefined,
      cancelLabel: 'Discard note',
    } satisfies FormProps;
    const mount = mountForm(<Form {...props} />, context);

    expect(mount.container.textContent).toContain('Save note');
    expect(mount.container.textContent).toContain('Discard note');
    expect(mount.container.textContent).not.toContain('Enviar');
    expect(mount.container.textContent).not.toContain('Cancelar');
    mount.unmount();
  });

  it('uses canonical predicates and keeps secret input masked', async () => {
    let value: Record<string, unknown> = { mode: 'poll', enabled: true };
    const onChange = vi.fn((next: Record<string, unknown>) => { value = next; });
    const mount = mountForm(<Form hints={hints} value={value} onChange={onChange} onSubmit={() => undefined} />);

    expect(mount.container.querySelector('[role="form"]')).not.toBeNull();
    expect(mount.container.textContent).not.toContain('Endpoint');
    const secret = mount.container.querySelector<HTMLInputElement>('input[type="password"]');
    expect(secret).not.toBeNull();

    const webhook = [...mount.container.querySelectorAll<HTMLElement>('[role="radio"]')]
      .find((node) => node.textContent === 'Webhook');
    await act(async () => { webhook?.click(); });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ mode: 'webhook' }));

    await mount.render(
      <PluginUiProvider hostApi={createHostApiStub(createSurfaceContext())} context={createSurfaceContext()}>
        <Form hints={hints} value={value} onChange={onChange} onSubmit={() => undefined} />
      </PluginUiProvider>,
    );
    expect(mount.container.textContent).toContain('Endpoint');
    expect(mount.container.querySelector('[aria-required="true"]')).not.toBeNull();
    mount.unmount();
  });

  it('names a titled public form for assistive technology', () => {
    const mount = mountForm(
      <Form hints={hints} value={{}} onChange={() => undefined} onSubmit={() => undefined} />,
    );

    expect(mount.container.querySelector('[role="form"]')?.getAttribute('aria-label')).toBe('Connect provider');
    mount.unmount();
  });

  it('submits normalized current input and exposes boolean switch semantics', async () => {
    const value = { name: 'Alerts', token: 'secret', mode: 'poll', enabled: true };
    const onSubmit = vi.fn(async () => undefined);
    const mount = mountForm(<Form hints={hints} value={value} onChange={() => undefined} onSubmit={onSubmit} />);

    expect(mount.container.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true');
    const submit = [...mount.container.querySelectorAll<HTMLElement>('[role="button"]')]
      .find((node) => node.textContent === 'Connect');
    await act(async () => { submit?.click(); });
    expect(onSubmit).toHaveBeenCalledWith(value);

    mount.unmount();
  });

  it('uses one pending form fact for a returned submit promise and keeps cancellation reachable', async () => {
    let settle: () => void = () => {};
    const pending = new Promise<void>((resolve) => { settle = resolve; });
    const onSubmit = vi.fn(() => pending);
    const onCancel = vi.fn();
    const value = { name: 'Alerts', token: 'secret', mode: 'poll', enabled: true };
    const mount = mountForm(<Form
      hints={hints}
      value={value}
      onChange={() => undefined}
      onSubmit={onSubmit}
      onCancel={onCancel}
    />);

    const name = mount.container.querySelector<HTMLInputElement>('input[aria-label="Name"]');
    const option = mount.container.querySelector<HTMLElement>('[role="radio"]');
    const submit = [...mount.container.querySelectorAll<HTMLElement>('[role="button"]')]
      .find((node) => node.textContent === 'Connect');
    const cancel = [...mount.container.querySelectorAll<HTMLElement>('[role="button"]')]
      .find((node) => node.textContent === 'Cancel');

    await act(async () => { submit?.click(); });

    expect(onSubmit).toHaveBeenCalledWith(value);
    expect(mount.container.querySelector('[role="form"]')?.getAttribute('aria-busy')).toBe('true');
    expect(name?.getAttribute('aria-disabled')).toBe('true');
    expect(option?.getAttribute('aria-disabled')).toBe('true');
    expect(submit?.getAttribute('aria-busy')).toBe('true');
    expect(cancel?.getAttribute('aria-disabled')).not.toBe('true');

    await act(async () => { cancel?.click(); });
    expect(onCancel).toHaveBeenCalledOnce();

    await act(async () => {
      settle();
      await pending;
    });

    expect(mount.container.querySelector('[role="form"]')?.getAttribute('aria-busy')).not.toBe('true');
    expect(name?.getAttribute('aria-disabled')).not.toBe('true');
    expect(option?.getAttribute('aria-disabled')).not.toBe('true');
    mount.unmount();
  });

  it('treats an explicit busy declaration as the same pending form fact without disabling cancellation', () => {
    const mount = mountForm(<Form
      hints={hints}
      value={{ name: 'Alerts', token: 'secret', mode: 'poll', enabled: true }}
      onChange={() => undefined}
      onSubmit={() => undefined}
      onCancel={() => undefined}
      busy
    />);

    const name = mount.container.querySelector<HTMLInputElement>('input[aria-label="Name"]');
    const option = mount.container.querySelector<HTMLElement>('[role="radio"]');
    const cancel = [...mount.container.querySelectorAll<HTMLElement>('[role="button"]')]
      .find((node) => node.textContent === 'Cancel');

    expect(mount.container.querySelector('[role="form"]')?.getAttribute('aria-busy')).toBe('true');
    expect(name?.getAttribute('aria-disabled')).toBe('true');
    expect(option?.getAttribute('aria-disabled')).toBe('true');
    expect(cancel?.getAttribute('aria-disabled')).not.toBe('true');
    mount.unmount();
  });

  it('links invalid text, selection, and toggle controls to their live issue feedback', () => {
    const mount = mountForm(<Form
      hints={hints}
      value={{ name: '', token: '', mode: 'poll', enabled: true }}
      onChange={() => undefined}
      onSubmit={() => undefined}
      issues={{
        name: 'Enter a name.',
        mode: 'Choose how to connect.',
        enabled: 'Confirm whether the provider is enabled.',
      }}
    />);

    const controls = [
      mount.container.querySelector<HTMLElement>('input[aria-label="Name"]'),
      mount.container.querySelector<HTMLElement>('[role="radio"]'),
      mount.container.querySelector<HTMLElement>('[role="switch"]'),
    ];
    for (const control of controls) {
      expect(control, 'expected an invalid field control').not.toBeNull();
      expect(control?.getAttribute('aria-invalid')).toBe('true');
      const issueId = control?.getAttribute('aria-errormessage');
      expect(issueId).toBeTruthy();
      const issue = mount.container.ownerDocument.getElementById(issueId!);
      expect(issue?.getAttribute('role')).toBe('alert');
      expect(issue?.getAttribute('aria-live')).toBe('polite');
    }

    mount.unmount();
  });

  it('associates field descriptions with text, selection, and toggle controls', () => {
    const mount = mountForm(
      <>
        <Form.Field label="Name" description="Shown to collaborators.">
          <Form.TextField label="Name" value="" onChange={() => undefined} />
        </Form.Field>
        <Form.Field label="Mode" description="Controls refresh behavior.">
          <Form.Select
            label="Mode"
            options={[{ value: 'poll', label: 'Polling' }]}
            value="poll"
            onChange={() => undefined}
          />
        </Form.Field>
        <Form.Field label="Enabled" description="Allows background refresh.">
          <Form.Toggle label="Enabled" value onChange={() => undefined} />
        </Form.Field>
      </>,
    );

    for (const control of [
      mount.container.querySelector<HTMLElement>('input[aria-label="Name"]'),
      mount.container.querySelector<HTMLElement>('[role="radiogroup"]'),
      mount.container.querySelector<HTMLElement>('[role="switch"]'),
    ]) {
      const descriptionId = control?.getAttribute('aria-describedby');
      expect(descriptionId).toBeTruthy();
      expect(mount.container.ownerDocument.getElementById(descriptionId!)?.textContent).not.toBe('');
    }
    mount.unmount();
  });

  it('keeps an Action-bound Toggle unavailable without a physical-control host', async () => {
    const prepare = vi.fn(() => null);
    const onSettled = vi.fn();
    const binding: PluginUiActionBinding<boolean> = {
      action: 'acme.sync.set-enabled',
      accessibilityLabel: 'Change sync availability',
      prepare,
      onSettled,
    };
    const context = createSurfaceContext();
    const hostApi = createHostApiStub(context);
    const renderToggle = (value: boolean) => (
      <PluginUiProvider hostApi={hostApi} context={context}>
        <Form.Toggle label="Enable sync" value={value} action={binding} />
      </PluginUiProvider>
    );
    const mount = mountThroughReactNativeWeb(renderToggle(false));
    try {
      const toggle = () => mount.container.querySelector<HTMLElement>('[role="switch"]')!;
      expect(toggle().getAttribute('aria-disabled')).toBe('true');
      expect(toggle().getAttribute('aria-label')).toBe('Change sync availability');
      expect(toggle().getAttribute('aria-checked')).toBe('false');
      await mount.render(renderToggle(true));
      expect(toggle().getAttribute('aria-checked')).toBe('true');
      await act(async () => { toggle().click(); });
      expect(prepare).not.toHaveBeenCalled();
      expect(onSettled).not.toHaveBeenCalled();
    } finally { mount.unmount(); }
  });

  it('names a Toggle independently of its field label', () => {
    const mount = mountForm(
      <Form.Toggle label="Enable sync" accessibilityLabel="Change sync availability"
        value={false} onChange={() => undefined} />,
    );
    try {
      expect(mount.container.querySelector('[role="switch"]')?.getAttribute('aria-label'))
        .toBe('Change sync availability');
    } finally { mount.unmount(); }
  });

  it('shows what a standalone Toggle is for, and leaves a Field or a row to name its own', () => {
    const mount = mountForm(
      <>
        <Form.Toggle label="Create missing labels" value={false} onChange={() => undefined} />
        <Form.Field label="Open as draft"><Form.Toggle label="Open as draft" value={false} onChange={() => undefined} /></Form.Field>
        <Item title="Pin issue" accessory={<Form.Toggle label="Pin issue" value={false} onChange={() => undefined} />} />
      </>,
    );
    try {
      for (const label of ['Create missing labels', 'Open as draft', 'Pin issue']) {
        expect([label, mount.container.textContent?.split(label).length]).toEqual([label, 2]);
      }
    } finally { mount.unmount(); }
  });

  it('draws a standalone text field\'s visible label once, and leaves an enclosing Field to name its own', () => {
    const visibleTexts = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('div[dir="auto"], span')]
      .filter(node => node.children.length === 0).map(node => node.textContent ?? '');
    const standalone = mountForm(
      <Form.TextField label="Site URL" value="" onChange={() => undefined} testID="site-url" />,
    );
    const wrapped = mountForm(
      <Form.Field label="Site name">
        <Form.TextField label="Site name" value="" onChange={() => undefined} />
      </Form.Field>,
    );
    try {
      expect(visibleTexts(standalone.container).filter(text => text === 'Site URL')).toHaveLength(1);
      expect(standalone.container.querySelector('[data-testid="site-url"]')?.tagName).toBe('INPUT');
      expect(visibleTexts(wrapped.container).filter(text => text === 'Site name')).toHaveLength(1);
    } finally {
      standalone.unmount();
      wrapped.unmount();
    }
  });

  it('names a standalone field-box Select above its box, and leaves an enclosing Field to name its own', () => {
    const visibleTexts = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('div[dir="auto"], span')]
      .filter(node => node.children.length === 0).map(node => node.textContent ?? '');
    const options = [{ value: 'a', label: 'Studio Mac' }, { value: 'b', label: 'dev-box-2' }];
    const standalone = mountForm(
      <Form.Select label="History Machine" presentation="field" options={options} value="a" onChange={() => undefined} />,
    );
    const wrapped = mountForm(
      <Form.Field label="Runs on">
        <Form.Select label="Runs on" presentation="field" options={options} value="a" onChange={() => undefined} />
      </Form.Field>,
    );
    try {
      expect(visibleTexts(standalone.container)).toContain('History Machine');
      expect(visibleTexts(standalone.container)).toContain('Studio Mac');
      expect(visibleTexts(wrapped.container).filter(text => text === 'Runs on')).toHaveLength(1);
    } finally {
      standalone.unmount();
      wrapped.unmount();
    }
  });

  it('draws visible focus chrome around a Toggle', async () => {
    const mount = mountForm(
      <Form.Toggle label="Enable sync" value={false} onChange={() => undefined} />,
    );
    const toggle = mount.container.querySelector<HTMLElement>('[role="switch"]');
    expect(toggle).not.toBeNull();
    // The ring rides the drawn track (the switch's drawn child, beside its invisible hit frame), not the hit area.
    const track = toggle!.querySelector<HTMLElement>(':scope > :not([data-happier-hit-area])')!;
    expect(getComputedStyle(track).outlineStyle).not.toBe('solid');

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      toggle?.focus();
    });

    expect(getComputedStyle(track).outlineStyle).toBe('solid');
    expect(getComputedStyle(track).outlineOffset).toBe('2px');
    // One ring: the hit box drops the browser's own.
    expect(getComputedStyle(toggle!).outlineStyle).toBe('none');
    mount.unmount();
  });

  it('gives a single-select radiogroup one shared roving tab stop', async () => {
    function SelectHarness() {
      const [value, setValue] = useState('poll');
      return (
        <HappierSelect
          label="Connection mode"
          options={[
            { value: 'poll', label: 'Polling' },
            { value: 'webhook', label: 'Webhook' },
          ]}
          value={value}
          onChange={(next) => {
            if (typeof next === 'string') setValue(next);
          }}
          theme={SURFACE_THEME_FIXTURE}
        />
      );
    }

    const mount = mountThroughReactNativeWeb(<SelectHarness />);
    let radios = Array.from(mount.container.querySelectorAll<HTMLElement>('[role="radio"]'));
    expect(radios.map((radio) => radio.getAttribute('tabindex'))).toEqual(['0', '-1']);

    await act(async () => {
      radios[0]?.focus();
      radios[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });

    radios = Array.from(mount.container.querySelectorAll<HTMLElement>('[role="radio"]'));
    expect(document.activeElement).toBe(radios[1]);
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['false', 'true']);
    expect(radios.map((radio) => radio.getAttribute('tabindex'))).toEqual(['-1', '0']);
    mount.unmount();
  });

  it('exposes Select requiredness on the owning group', () => {
    const mount = mountThroughReactNativeWeb(
      <HappierSelect
        label="Connection mode"
        required
        options={[{ value: 'poll', label: 'Polling' }]}
        value="poll"
        onChange={() => undefined}
        theme={SURFACE_THEME_FIXTURE}
      />,
    );

    expect(mount.container.querySelector('[role="radiogroup"]')?.getAttribute('aria-required')).toBe('true');
    mount.unmount();
  });

  it('does not give object-valued standalone choices duplicate React keys', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const mount = mountThroughReactNativeWeb(
      <HappierSelect
        label="Connected account"
        options={[
          { value: { accountId: 'one' }, label: 'First account' },
          { value: { accountId: 'two' }, label: 'Second account' },
        ]}
        value={undefined}
        onChange={() => undefined}
        theme={SURFACE_THEME_FIXTURE}
      />,
    );

    try {
      expect(error.mock.calls.some((call) => call.some((value) => String(value).includes('same key')))).toBe(false);
    } finally {
      mount.unmount();
      error.mockRestore();
    }
  });

  it('rejects semantically duplicate options through the canonical comparator', () => {
    expect(() => mountThroughReactNativeWeb(
      <HappierSelect
        label="Connected account"
        options={[
          {
            value: { service: { pluginId: 'acme', localId: 'github' }, accountId: 'one' },
            label: 'First account',
          },
          {
            value: { service: { pluginId: 'acme', localId: 'github' }, accountId: 'one' },
            label: 'Duplicate account',
          },
        ]}
        value={undefined}
        onChange={() => undefined}
        isEqual={(left, right) => left.accountId === right.accountId
          && left.service.pluginId === right.service.pluginId
          && left.service.localId === right.service.localId}
        theme={SURFACE_THEME_FIXTURE}
      />,
    )).toThrow(/duplicate values/u);
  });

  it('keeps exact Connected Account option values semantically selected and captions accessible on RNW', async () => {
    const account = {
      service: { pluginId: 'com.acme.accounts', localId: 'service' },
      accountId: 'account-1',
    };
    const accountHints: ActionInputHints = {
      fields: [{
        path: 'credentialRef',
        title: 'Connected account',
        widget: 'select',
        options: [{
          value: account,
          label: 'Work account',
          description: 'Connected through Acme',
        }],
      }],
    };
    const mount = mountForm(<Form
      hints={accountHints}
      value={{ credentialRef: { ...account, service: { ...account.service } } }}
      onChange={() => undefined}
      onSubmit={() => undefined}
    />);

    // The compact choice field names the reading and opens its rows in place.
    const trigger = mount.container.querySelector<HTMLElement>('[aria-label^="Connected account:"]');
    expect(trigger?.textContent).toContain('Work account');
    await act(async () => { trigger?.click(); });
    const option = [...mount.container.querySelectorAll<HTMLElement>('[role="radio"]')]
      .find((node) => node.textContent?.includes('Work account'));
    expect(option?.getAttribute('aria-checked')).toBe('true');
    expect(option?.getAttribute('aria-label')).toBe('Work account: Connected through Acme');
    mount.unmount();
  });

  it('marks each choice of an open multiple select with the checkbox mark', async () => {
    const host = {
      renderMarkdown: () => null, renderCodeBlock: () => null, renderIcon: () => null, renderPopover: () => null,
      renderCheckboxMark: ({ state }: Readonly<{ state: string }>) => <i data-mark={state} />,
    } as unknown as PluginUiPresentationHost;
    const options = [{ value: 'api', label: 'acme/api' }, { value: 'web', label: 'acme/web' }];
    const mount = mountForm(<PluginUiPresentationHostProviderInternal host={host}>
      <Select label="Repositories" multiple value={['web']} options={options} onChange={() => undefined} />
    </PluginUiPresentationHostProviderInternal>);
    expect([...mount.container.querySelectorAll('[role="checkbox"]')].map(option =>
      [option.textContent, option.querySelector('[data-mark]')?.getAttribute('data-mark')]))
      .toEqual([['acme/api', 'unchecked'], ['acme/web', 'checked']]);
    mount.unmount();
  });

  it('lets a required max-one multiselect replace its selection instead of deadlocking', async () => {
    function RequiredEngineSelection() {
      const [value, setValue] = useState<Record<string, unknown>>({ engineIds: ['claude'] });
      return (
        <Form
          hints={{
            fields: [{
              path: 'engineIds',
              title: 'Review engines',
              widget: 'multiselect',
              required: true,
              maxSelections: 1,
              options: [
                { value: 'claude', label: 'Claude' },
                { value: 'codex', label: 'Codex' },
              ],
            }],
          }}
          value={value}
          onChange={setValue}
          onSubmit={() => undefined}
        />
      );
    }

    const mount = mountForm(<RequiredEngineSelection />);
    await act(async () => { mount.container.querySelector<HTMLElement>('[aria-label^="Review engines:"]')?.click(); });
    const claude = [...mount.container.querySelectorAll<HTMLElement>('[role="checkbox"]')]
      .find((option) => option.textContent?.includes('Claude'));
    const codex = [...mount.container.querySelectorAll<HTMLElement>('[role="checkbox"]')]
      .find((option) => option.textContent?.includes('Codex'));

    expect(claude?.getAttribute('aria-checked')).toBe('true');
    expect(claude?.getAttribute('aria-disabled')).toBe('true');
    expect(codex?.getAttribute('aria-disabled')).not.toBe('true');

    await act(async () => { codex?.click(); });

    expect(claude?.getAttribute('aria-checked')).toBe('false');
    expect(codex?.getAttribute('aria-checked')).toBe('true');
    mount.unmount();
  });

  it('keeps the effective selection cap at or above the required floor', async () => {
    const changes = vi.fn();
    const mount = mountForm(
      <HappierSelect
        label="Review engines"
        multiple
        required
        minimumSelections={2}
        maxSelections={1}
        options={[
          { value: 'claude', label: 'Claude' },
          { value: 'codex', label: 'Codex' },
          { value: 'gemini', label: 'Gemini' },
        ]}
        value={['claude', 'codex']}
        onChange={changes}
        theme={SURFACE_THEME_FIXTURE}
      />,
    );
    const gemini = [...mount.container.querySelectorAll<HTMLElement>('[role="checkbox"]')]
      .find((option) => option.textContent?.includes('Gemini'));

    await act(async () => { gemini?.click(); });

    expect(changes).toHaveBeenCalledWith(['codex', 'gemini']);
    mount.unmount();
  });

  it('uses one semantic selection set for a required multiselect with duplicate controlled values', async () => {
    const changes = vi.fn();
    const mount = mountForm(
      <HappierSelect
        label="Review engines"
        multiple
        required
        options={[{ value: 'claude', label: 'Claude' }]}
        value={['claude', 'claude']}
        onChange={changes}
        theme={SURFACE_THEME_FIXTURE}
      />,
    );
    const claude = mount.container.querySelector<HTMLElement>('[role="checkbox"]');

    expect(claude?.getAttribute('aria-checked')).toBe('true');
    expect(claude?.getAttribute('aria-disabled')).toBe('true');
    await act(async () => { claude?.click(); });
    expect(changes).not.toHaveBeenCalled();
    mount.unmount();
  });

  it('enforces a multi-selection floor against semantic values rather than duplicate entries', async () => {
    const changes = vi.fn();
    const mount = mountForm(
      <HappierSelect
        label="Review engines"
        multiple
        minimumSelections={2}
        options={[
          { value: 'claude', label: 'Claude' },
          { value: 'codex', label: 'Codex' },
        ]}
        value={['claude', 'claude', 'codex']}
        onChange={changes}
        theme={SURFACE_THEME_FIXTURE}
      />,
    );
    const options = [...mount.container.querySelectorAll<HTMLElement>('[role="checkbox"]')];

    expect(options.every((option) => option.getAttribute('aria-disabled') === 'true')).toBe(true);
    await act(async () => { options[0]?.click(); });
    expect(changes).not.toHaveBeenCalled();
    mount.unmount();
  });

  it('deduplicates custom-equal selections before floor, cap, and emission while preserving unknown values', async () => {
    type Choice = Readonly<{ id: string; revision: number }>;
    const changes = vi.fn();
    const stale: Choice = { id: 'stale', revision: 1 };
    const firstA: Choice = { id: 'a', revision: 1 };
    const retainedA: Choice = { id: 'a', revision: 2 };
    const b: Choice = { id: 'b', revision: 1 };
    const mount = mountForm(
      <HappierSelect<Choice>
        label="Review engines"
        multiple
        minimumSelections={2}
        maxSelections={3}
        options={[
          { value: retainedA, label: 'A' },
          { value: b, label: 'B' },
        ]}
        value={[stale, firstA, retainedA]}
        isEqual={(left, right) => left.id === right.id}
        keyForOption={(option) => option.value.id}
        onChange={changes}
        theme={SURFACE_THEME_FIXTURE}
      />,
    );
    const optionB = [...mount.container.querySelectorAll<HTMLElement>('[role="checkbox"]')]
      .find((option) => option.textContent?.includes('B'));

    await act(async () => { optionB?.click(); });

    expect(changes).toHaveBeenCalledWith([stale, retainedA, b]);
    mount.unmount();
  });

  it('exposes a zero optional selection cap as unavailable choices', () => {
    const changes = vi.fn();
    const mount = mountForm(
      <HappierSelect
        label="Review engines"
        multiple
        maxSelections={0}
        options={[{ value: 'claude', label: 'Claude' }]}
        value={[]}
        onChange={changes}
        theme={SURFACE_THEME_FIXTURE}
      />,
    );
    const claude = mount.container.querySelector<HTMLElement>('[role="checkbox"]');

    expect(claude?.getAttribute('aria-disabled')).toBe('true');
    claude?.click();
    expect(changes).not.toHaveBeenCalled();
    mount.unmount();
  });

  it('clears a stale controlled selection when the selection cap is zero', async () => {
    const changes = vi.fn();
    const mount = mountForm(
      <HappierSelect
        label="Review engines"
        multiple
        maxSelections={0}
        options={[
          { value: 'claude', label: 'Claude' },
          { value: 'codex', label: 'Codex' },
        ]}
        value={['claude', 'codex']}
        onChange={changes}
        theme={SURFACE_THEME_FIXTURE}
      />,
    );
    const claude = [...mount.container.querySelectorAll<HTMLElement>('[role="checkbox"]')]
      .find((option) => option.textContent?.includes('Claude'));

    await act(async () => { claude?.click(); });

    expect(changes).toHaveBeenCalledWith([]);
    mount.unmount();
  });

  it('scales text-entry metrics with the projected 200% text preference', () => {
    function readTextMetrics(textScale: number) {
      const mount = mountForm(
        <Form.TextField label="Name" value="" onChange={() => undefined} testID="scaled-field" />,
        createSurfaceContext({ textScale }),
      );
      try {
        const input = mount.container.querySelector<HTMLInputElement>('[data-testid="scaled-field"]');
        expect(input).not.toBeNull();
        return { fontSize: input!.style.fontSize, lineHeight: input!.style.lineHeight };
      } finally {
        mount.unmount();
      }
    }

    const regular = readTextMetrics(1);
    expect(readTextMetrics(2)).toEqual({
      fontSize: `${Number.parseFloat(regular.fontSize) * 2}px`,
      lineHeight: `${Number.parseFloat(regular.lineHeight) * 2}px`,
    });
  });
});

describe('plugin-ui text entry behaviour', () => {
  function mountTextField(element: React.ReactElement) {
    return mountForm(element);
  }

  function fieldOf(mount: ReturnType<typeof mountForm>, testID: string) {
    return mount.container.querySelector<HTMLInputElement>(`[data-testid="${testID}"]`);
  }

  it('keeps prose entry defaults for an ordinary field and quiet defaults for a secret', () => {
    const mount = mountTextField(
      <>
        <Form.TextField label="Name" value="" onChange={() => undefined} testID="prose-field" />
        <Form.TextField label="Token" value="" secure onChange={() => undefined} testID="secret-field" />
      </>,
    );

    // The derived defaults are the protected behaviour: an author who declares
    // nothing keeps prose capitalization, and a secret is never capitalized or
    // corrected even when the author declares nothing either.
    expect(fieldOf(mount, 'prose-field')?.getAttribute('autocapitalize')).toBe('sentences');
    expect(fieldOf(mount, 'prose-field')?.getAttribute('autocorrect')).toBe('on');
    expect(fieldOf(mount, 'secret-field')?.getAttribute('autocapitalize')).toBe('none');
    expect(fieldOf(mount, 'secret-field')?.getAttribute('autocorrect')).toBe('off');
    mount.unmount();
  });

  it('lets a search field own its capitalization and correction', () => {
    const mount = mountTextField(
      <Form.TextField
        label="Search"
        value=""
        onChange={() => undefined}
        autoCapitalize="none"
        autoCorrect={false}
        testID="search-field"
      />,
    );

    expect(fieldOf(mount, 'search-field')?.getAttribute('autocapitalize')).toBe('none');
    expect(fieldOf(mount, 'search-field')?.getAttribute('autocorrect')).toBe('off');
    mount.unmount();
  });

  it('places the caret where the author says it is rather than at the end of the value', () => {
    const mount = mountTextField(
      <Form.TextField
        label="Search"
        value="happier"
        onChange={() => undefined}
        selection={{ start: 2, end: 5 }}
        testID="search-field"
      />,
    );

    const input = fieldOf(mount, 'search-field');
    expect(input?.selectionStart).toBe(2);
    expect(input?.selectionEnd).toBe(5);
    mount.unmount();
  });

  it('submits a search on Enter but stays quiet while an IME composition is open', async () => {
    const onSubmitEditing = vi.fn();
    const mount = mountTextField(
      <Form.TextField
        label="Search"
        value="happier"
        onChange={() => undefined}
        onSubmitEditing={onSubmitEditing}
        testID="search-field"
      />,
    );
    const input = fieldOf(mount, 'search-field');

    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter',
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }));
    });
    expect(onSubmitEditing).not.toHaveBeenCalled();

    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(onSubmitEditing).toHaveBeenCalledTimes(1);
    mount.unmount();
  });

  it('reports the reader-moved caret as a portable selection, not a host event', async () => {
    const onSelectionChange = vi.fn();
    const mount = mountTextField(
      <Form.TextField
        label="Search"
        value="happier"
        onChange={() => undefined}
        onSelectionChange={onSelectionChange}
        testID="search-field"
      />,
    );
    const input = fieldOf(mount, 'search-field');

    await act(async () => {
      input?.focus();
      input?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      input?.setSelectionRange(1, 3);
      input?.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });

    // The author receives the caret itself; the platform's event never leaks.
    expect(onSelectionChange).toHaveBeenCalledWith({ start: 1, end: 3 });
    mount.unmount();
  });
});

describe('standalone Select presentation', () => {
  function mountWithMenuHost(element: React.ReactElement) {
    const context = createSurfaceContext();
    const host = {
      renderMarkdown: () => null,
      renderCodeBlock: () => null,
      renderIcon: () => null,
      renderPopover: (input: Parameters<PluginUiPresentationHost['renderPopover']>[0]) => (
        input.open ? input.content({ requestClose: () => input.onRequestClose(), maxHeight: 400 }) : null
      ),
    } as unknown as PluginUiPresentationHost;
    return mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <PluginUiPresentationHostProviderInternal host={host}>{element}</PluginUiPresentationHostProviderInternal>
      </PluginUiProvider>,
    );
  }
  const orderOptions = [
    { value: 'newest', label: 'Newest' },
    { value: 'oldest', label: 'Oldest' },
    { value: 'smart', label: 'Smart' },
  ] as const;

  it.each(['menu', 'field'] as const)('keeps an empty %s Select disabled and recovers when choices arrive', async (presentation) => {
    const onChange = vi.fn();
    let updateOptions!: (options: typeof orderOptions | readonly []) => void;
    function Harness() {
      const [options, setOptions] = useState<typeof orderOptions | readonly []>([]);
      updateOptions = setOptions;
      return <Form.Select label="Order" presentation={presentation} options={options} onChange={onChange} />;
    }
    const mount = mountWithMenuHost(<Harness />);
    const trigger = () => mount.container.querySelector<HTMLElement>('[aria-label="Order"]');
    expect(trigger()?.getAttribute('aria-disabled')).toBe('true');
    await act(async () => { trigger()?.click(); });
    expect(mount.container.querySelector('[role="menu"]')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => { updateOptions(orderOptions); });
    expect(trigger()?.getAttribute('aria-disabled')).not.toBe('true');
    await act(async () => { trigger()?.click(); });
    expect(mount.container.querySelectorAll('[role="menuitemradio"]')).toHaveLength(orderOptions.length);
    // A refreshed source may withdraw its last option while the menu is open.
    await act(async () => { updateOptions([]); });
    expect(trigger()?.getAttribute('aria-disabled')).toBe('true');
    expect(mount.container.querySelector('[role="menuitemradio"]')).toBeNull();
    mount.unmount();
  });

  it('names a standalone inline Select visibly, and a Select inside a Field only once', () => {
    const standalone = mountForm(
      <Form.Select label="Order" value="newest" options={orderOptions} onChange={() => undefined} />,
    );
    // A reader who cannot tell a source tile from a state tile needs the name
    // on screen, not only in the accessibility tree.
    expect(standalone.container.textContent).toContain('Order');
    standalone.unmount();

    const fielded = mountForm(
      <Form.Field label="Order">
        <Form.Select label="Order" value="newest" options={orderOptions} onChange={() => undefined} />
      </Form.Field>,
    );
    expect(fielded.container.textContent?.match(/Order/gu)).toHaveLength(1);
    fielded.unmount();
  });

  it('presents a menu Select as one labelled trigger that opens the shared menu', async () => {
    const onChange = vi.fn();
    function Harness() {
      const [value, setValue] = useState<string>('newest');
      return (
        <Form.Select
          label="Order"
          presentation="menu"
          value={value}
          options={orderOptions}
          onChange={(next) => { onChange(next); setValue(next as string); }}
        />
      );
    }
    const mount = mountWithMenuHost(<Harness />);

    // Closed: one compact trigger that states the current choice, no tiles.
    expect(mount.container.querySelectorAll('[role="radio"], [role="menuitemradio"]')).toHaveLength(0);
    const trigger = mount.container.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    expect(trigger?.textContent).toContain('Order');
    expect(trigger?.textContent).toContain('Newest');
    // A toolbar picker reads like the toolbar's other pickers (Views, Filters): quiet words with a caret, not a
    // button face, so a sort order beside them is not the loudest thing in the row.
    expect(getComputedStyle(trigger!).minHeight).not.toBe(`${HAPPIER_SMALL_BUTTON_HEIGHT}px`);
    expect(trigger!.querySelectorAll('[aria-hidden="true"]').length).toBeGreaterThan(0);

    await act(async () => { trigger?.click(); });
    const items = [...mount.container.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(items.map((item) => item.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);

    await act(async () => { items[2]?.click(); });
    expect(onChange).toHaveBeenLastCalledWith('smart');
    expect(mount.container.querySelector('[aria-haspopup="menu"]')?.textContent).toContain('Smart');
    mount.unmount();
  });

  it('gives back the room of a text that became shorter', async () => {
    // A browser reports a text box's content as never shorter than the box itself; jsdom lays nothing out.
    const lines = (box: HTMLTextAreaElement) => 24 * box.value.split('\n').length;
    const scrollHeight = vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLTextAreaElement) {
      return Math.max(Number.parseFloat(this.style.height) || 0, lines(this));
    });
    function Note() {
      const [value, setValue] = useState('');
      return <Form.TextField label="Note" presentation="document" minLines={2} multiline value={value} onChange={setValue} />;
    }
    const mount = mountWithMenuHost(<Note />);
    const box = mount.container.querySelector('textarea')!;
    const type = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box, value);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await type('one\ntwo\nthree\nfour\nfive');
    expect(box.style.height).toBe('120px');
    await type('one\ntwo\nthree');
    expect(box.style.height).toBe('72px');
    mount.unmount();
    scrollHeight.mockRestore();
  });

  it('presents a chip Select as its choice alone, named by its field, and opens the shared menu', async () => {
    const onChange = vi.fn();
    const mount = mountWithMenuHost(
      <Form.Select label="Order" presentation="chip" value="newest" options={orderOptions} onChange={onChange} />,
    );
    const trigger = mount.container.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    expect(trigger?.textContent).toBe('Newest');
    expect(trigger?.getAttribute('aria-label')).toBe('Order: Newest');
    await act(async () => { trigger?.click(); });
    await act(async () => { mount.container.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[2]?.click(); });
    expect(onChange).toHaveBeenLastCalledWith('smart');
    mount.unmount();
  });

  it('keeps a multi-select menu open while toggling and enforces the same selection floor', async () => {
    function Harness() {
      const [value, setValue] = useState<readonly string[]>(['github']);
      return (
        <Form.Select
          label="Source"
          presentation="menu"
          multiple
          minimumSelections={1}
          value={value}
          options={[{ value: 'github', label: 'GitHub' }, { value: 'sentry', label: 'Sentry' }]}
          onChange={(next) => { setValue(next as readonly string[]); }}
        />
      );
    }
    const mount = mountWithMenuHost(<Harness />);
    await act(async () => { mount.container.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.click(); });
    let items = [...mount.container.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')];
    // The last remaining selection under a floor cannot be removed — the same
    // rule the inline presentation enforces, from the same owner.
    expect(items[0]?.getAttribute('aria-disabled')).toBe('true');

    await act(async () => { items[1]?.click(); });
    items = [...mount.container.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')];
    expect(items.map((item) => item.getAttribute('aria-checked'))).toEqual(['true', 'true']);
    expect(mount.container.querySelector('[aria-haspopup="menu"]')?.textContent).toContain('2');
    mount.unmount();
  });
});

describe('shared control visuals (D6)', () => {
  it('keeps selected descriptions and unavailable reasons in compact segmented choices', async () => {
    const onChange = vi.fn();
    function Harness() {
      const [value, setValue] = useState('list');
      return <Form.Select label="View" presentation="segmented" compact value={value}
        options={[
          { value: 'list', label: 'List', icon: 'list', description: 'One item per row' },
          { value: 'board', label: 'Board', icon: 'board', description: 'Grouped by stage' },
          { value: 'table', label: 'Table', unavailableReason: 'Needs a wider view', accessibilityLabel: 'Detailed table' },
          { value: 'map', label: 'Map', unavailableReason: 'Choose a project first' },
        ]}
        onChange={(next) => { onChange(next); setValue(String(next)); }} />;
    }
    const mount = mountForm(<Harness />);
    try {
      expect(mount.container.textContent).toContain('One item per row');
      expect(mount.container.textContent).toContain('Table: Needs a wider view');
      expect(mount.container.textContent).toContain('Map: Choose a project first');
      const radios = [...mount.container.querySelectorAll<HTMLElement>('[role="radio"]')];
      expect(radios[2]?.getAttribute('aria-disabled')).toBe('true');
      expect(radios[2]?.getAttribute('aria-label')).toBe('Detailed table, Needs a wider view');
      await act(async () => { radios[2]?.click(); radios[1]?.click(); });
      expect(onChange.mock.calls).toEqual([['board']]);
      expect(mount.container.textContent).toContain('Grouped by stage');
      expect(mount.container.textContent).not.toContain('One item per row');
    } finally { mount.unmount(); }
  });
  const HOST_PALETTE: HappierUiPalette = {
    page: '#fafafa',
    sheet: '#ffffff',
    sheetBorder: '#e0e0e0',
    rowDivider: '#eeeeee',
    groupDivider: '#0d0e0f',
    controlBorder: '#abcdef',
    fieldBackground: '#fdfdfd',
    placeholder: '#999999',
    selection: '#111111',
    switchTrackOn: '#123456',
    switchTrackOff: '#654321',
    switchThumb: '#fedcba',
    segmentTrack: '#e1e1e1',
    segmentThumb: '#fefefe',
    navigationSelected: '#e8e8e8',
    navigationHover: '#efefef',
  };

  const fieldOrderOptions = [
    { value: 'newest', label: 'Newest' },
    { value: 'oldest', label: 'Oldest' },
    { value: 'smart', label: 'Smart' },
  ] as const;

  function mountWithPalette(element: React.ReactElement) {
    const context = createSurfaceContext();
    const host = {
      renderMarkdown: () => null,
      renderCodeBlock: () => null,
      renderIcon: () => null,
      renderPopover: (input: Parameters<PluginUiPresentationHost['renderPopover']>[0]) => (
        input.open ? input.content({ requestClose: () => input.onRequestClose(), maxHeight: 400 }) : null
      ),
    } as unknown as PluginUiPresentationHost;
    return mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <PluginUiPresentationHostProviderInternal host={host}>
          <HappierUiPaletteProvider palette={HOST_PALETTE}>{element}</HappierUiPaletteProvider>
        </PluginUiPresentationHostProviderInternal>
      </PluginUiProvider>,
    );
  }

  it('draws a Toggle with the shared switch geometry in the host switch colours', async () => {
    function Harness() {
      const [value, setValue] = useState(true);
      return <Form.Toggle label="Enable sync" value={value} onChange={setValue} />;
    }
    const mount = mountWithPalette(<Harness />);
    const toggle = mount.container.querySelector<HTMLElement>('[role="switch"]');
    const track = toggle?.querySelector<HTMLElement>(':scope > :not([data-happier-hit-area])') ?? null;
    const thumb = track?.firstElementChild as HTMLElement | null;
    // Plugin and core controls consume the same switch geometry and host colours.
    expect(getComputedStyle(track!).width).toBe(`${HAPPIER_SWITCH_METRICS.default.trackWidth}px`);
    expect(getComputedStyle(track!).height).toBe(`${HAPPIER_SWITCH_METRICS.default.trackHeight}px`);
    expect(getComputedStyle(thumb!).height).toBe(`${HAPPIER_SWITCH_METRICS.default.thumbSize}px`);
    expect(getComputedStyle(track!).backgroundColor).toBe('rgb(18, 52, 86)');
    expect(getComputedStyle(thumb!).backgroundColor).toBe('rgb(254, 220, 186)');

    await act(async () => {
      toggle?.focus();
      toggle?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    expect(toggle?.getAttribute('aria-checked')).toBe('false');
    expect(getComputedStyle(track!).backgroundColor).toBe('rgb(101, 67, 33)');
    mount.unmount();
  });

  it('stands a field Select\'s choices and a menu Select on the host\'s menu lift, and floats them flat without one', async () => {
    const lift = { boxShadow: '0px 6px 18px rgba(1, 2, 3, 0.25)' };
    const liftedAncestor = (item: HTMLElement | undefined): HTMLElement | null => {
      for (let node = item?.parentElement ?? null; node; node = node.parentElement) {
        if (getComputedStyle(node).boxShadow.includes('rgba(1, 2, 3')) return node;
      }
      return null;
    };
    for (const presentation of ['field', 'menu'] as const) {
      for (const palette of [{ ...HOST_PALETTE, menuLift: lift }, HOST_PALETTE]) {
        const context = createSurfaceContext();
        const host = {
          renderMarkdown: () => null,
          renderCodeBlock: () => null,
          renderIcon: () => null,
          renderPopover: (input: Parameters<PluginUiPresentationHost['renderPopover']>[0]) => (
            input.open ? input.content({ requestClose: () => input.onRequestClose(), maxHeight: 400 }) : null
          ),
        } as unknown as PluginUiPresentationHost;
        const mount = mountThroughReactNativeWeb(
          <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
            <PluginUiPresentationHostProviderInternal host={host}>
              <HappierUiPaletteProvider palette={palette}>
                <Form.Select label="Order" presentation={presentation} value="newest" options={fieldOrderOptions} onChange={() => undefined} />
              </HappierUiPaletteProvider>
            </PluginUiPresentationHostProviderInternal>
          </PluginUiProvider>,
        );
        try {
          await act(async () => { mount.container.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.click(); });
          const item = mount.container.querySelector<HTMLElement>('[role="menuitemradio"]') ?? undefined;
          expect(item, `${presentation} choices open`).toBeDefined();
          if ('menuLift' in palette) expect(liftedAncestor(item), `${presentation} stands on the menu lift`).not.toBeNull();
          else expect(liftedAncestor(item), `${presentation} floats flat`).toBeNull();
        } finally { mount.unmount(); }
      }
    }
  });

  it('keeps a closed field Select from replanning its choices while the form around it changes (ui-refinements r15 P2 #1)', async () => {
    // The Triage Actions editor: renaming re-renders the Launch profile and Prompt selects with unchanged catalogs and
    // values. A closed Select names its choice from the plan it already has; rows are built only while the menu is open.
    let optionReads = 0;
    const catalog = (prefix: string) => Array.from({ length: 40 }, (_, index) => {
      const id = `${prefix}-${index}`;
      return { label: `${prefix} ${index}`, get value() { optionReads += 1; return id; } };
    });
    const profiles = catalog('profile');
    const prompts = catalog('prompt');
    let rename!: (name: string) => void;
    function Editor() {
      const [name, setName] = useState('Review');
      rename = setName;
      return (
        <>
          <Form.TextField label="Name" presentation="field" value={name} onChange={setName} />
          <Form.Select label="Launch profile" presentation="field" value="profile-3" options={profiles} onChange={() => undefined} testID="profile" />
          <Form.Select label="Prompt" presentation="field" value="prompt-7" options={prompts} onChange={() => undefined} testID="prompt" />
        </>
      );
    }
    const mount = mountWithPalette(<Editor />);
    const triggers = () => [...mount.container.querySelectorAll<HTMLElement>('[aria-haspopup="menu"]')];
    expect(triggers().map((trigger) => trigger.textContent)).toEqual(['profile 3', 'prompt 7']);
    optionReads = 0;
    for (const name of ['Review b', 'Review bo', 'Review bot']) await act(async () => { rename(name); });
    expect(optionReads, 'option values the closed selects read while the name changed').toBe(0);
    expect(triggers().map((trigger) => trigger.textContent)).toEqual(['profile 3', 'prompt 7']);
    // Opening still lists every choice with the held one checked.
    await act(async () => { triggers()[0]?.click(); });
    const rows = [...mount.container.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(rows).toHaveLength(40);
    expect(rows[3]?.getAttribute('aria-checked')).toBe('true');
    mount.unmount();
  });

  it('opens a field Select menu at its field box width without visiting its rows (ui-refinements r15 P3 #3)', async () => {
    // The field Select declares its plain rows; Overlay no longer walks them for a subtitle to choose the menu width.
    let subtitleReads = 0;
    const widths: unknown[] = [];
    const context = createSurfaceContext();
    const host = {
      renderIcon: () => null,
      renderPopover: (input: Readonly<{ open: boolean; width?: unknown }>) => {
        if (input.open) widths.push(input.width);
        return null;
      },
    } as unknown as PluginUiPresentationHost;
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <PluginUiPresentationHostProviderInternal host={host}>
          <Form.Select label="Launch profile" presentation="field" value="newest" options={fieldOrderOptions} onChange={() => undefined} />
        </PluginUiPresentationHostProviderInternal>
      </PluginUiProvider>,
    );
    Object.defineProperty(Object.prototype, 'subtitle', { configurable: true, get() { subtitleReads += 1; return undefined; } });
    try {
      await act(async () => { mount.container.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.click(); });
      expect(widths.at(-1)).toBe('anchor');
      expect(subtitleReads, 'menu rows visited to choose the width').toBe(0);
    } finally {
      delete (Object.prototype as { subtitle?: unknown }).subtitle;
      mount.unmount();
    }
  });

  it('presents a field Select as a field box naming the chosen option that opens the shared menu', async () => {
    const onChange = vi.fn();
    function Harness() {
      const [value, setValue] = useState<string | undefined>(undefined);
      return (
        <Form.Select
          label="Order"
          presentation="field"
          value={value}
          options={fieldOrderOptions}
          onChange={(next) => { onChange(next); setValue(next as string); }}
        />
      );
    }
    // Placed in a page row, as a configuration row's accessory.
    const mount = mountWithPalette(
      <HappierPageRowFieldLayoutContext.Provider value={{ maxWidthPx: null, stacked: false }}><Harness /></HappierPageRowFieldLayoutContext.Provider>,
    );

    // The row title names the field, so the box shows only the choice — or asks for one.
    let trigger = mount.container.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    expect(trigger?.getAttribute('aria-label')).toBe('Order');
    expect(trigger?.textContent).toBe('Choose…');
    expect(mount.container.textContent).not.toContain('Order');
    const box = trigger?.firstElementChild as HTMLElement | null;
    expect(getComputedStyle(box!).borderTopColor).toBe('rgb(171, 205, 239)');

    await act(async () => { trigger?.click(); });
    const items = [...mount.container.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(items.map((item) => item.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false']);
    await act(async () => { items[1]?.click(); });

    expect(onChange).toHaveBeenLastCalledWith('oldest');
    trigger = mount.container.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    expect(trigger?.textContent).toBe('Oldest');
    expect(trigger?.getAttribute('aria-label')).toBe('Order: Oldest');
    mount.unmount();
  });

  it('names how many are chosen in a multiple field Select, not a bare number', async () => {
    const mount = mountWithPalette(
      <Form.Select
        label="Offer it on"
        presentation="field"
        multiple
        value={['newest', 'oldest', 'smart']}
        options={fieldOrderOptions}
        onChange={() => undefined}
      />,
    );

    const trigger = mount.container.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    expect(trigger?.textContent).toBe('3 selected');
    mount.unmount();
  });

  it('presents a segmented Select as a labelled radiogroup with arrow-key selection', async () => {
    const onChange = vi.fn();
    function Harness() {
      const [value, setValue] = useState<string>('newest');
      return (
        <Form.Select
          label="Order"
          presentation="segmented"
          value={value}
          options={[
            { value: 'newest', label: 'Newest' },
            { value: 'oldest', label: 'Oldest', disabled: true },
            { value: 'smart', label: 'Smart' },
          ]}
          onChange={(next) => { onChange(next); setValue(next as string); }}
        />
      );
    }
    const mount = mountWithPalette(<Harness />);

    const group = mount.container.querySelector<HTMLElement>('[role="radiogroup"]');
    expect(group?.getAttribute('aria-label')).toBe('Order');
    let radios = [...mount.container.querySelectorAll<HTMLElement>('[role="radio"]')];
    expect(radios.map((radio) => radio.textContent)).toEqual(['Newest', 'Oldest', 'Smart']);
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    expect(radios.map((radio) => radio.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
    expect(getComputedStyle(group!).backgroundColor).toBe('rgb(225, 225, 225)');

    // The unavailable segment is skipped, and focus follows the selection.
    await act(async () => {
      radios[0]?.focus();
      radios[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    radios = [...mount.container.querySelectorAll<HTMLElement>('[role="radio"]')];
    expect(onChange).toHaveBeenLastCalledWith('smart');
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true']);
    expect(document.activeElement).toBe(radios[2]);

    await act(async () => { radios[0]?.click(); });
    expect(onChange).toHaveBeenLastCalledWith('newest');
    mount.unmount();
  });

  it('leads a segmented option with its icon, decorative, inside the option\'s own press target', () => {
    // No presentation host: the portable glyph stands in for the host's icon renderer.
    const mount = mountForm(
      <Form.Select
        label="View"
        presentation="segmented"
        value="list"
        options={[
          { value: 'list', label: 'List', icon: 'list', testID: 'view-list' },
          { value: 'board', label: 'Board', icon: 'board', testID: 'view-board' },
        ]}
        onChange={() => undefined}
      />,
    );
    const radios = [...mount.container.querySelectorAll<HTMLElement>('[role="radio"]')];
    // The icon is decorative: each option is still named by its words alone.
    expect(radios.map((radio) => radio.textContent)).toEqual(['List', 'Board']);
    for (const radio of radios) {
      const icon = radio.querySelector<HTMLElement>('[aria-hidden="true"]');
      expect(icon).not.toBeNull();
      const words = [...radio.querySelectorAll('[dir="auto"]')].at(-1)!;
      expect(icon!.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    mount.unmount();
  });

  it('shows a compact segmented option as its icon alone, still named and chosen by its label', async () => {
    const onChange = vi.fn();
    function Harness() {
      const [value, setValue] = useState<string>('list');
      return (
        <Form.Select
          label="View"
          presentation="segmented"
          compact
          value={value}
          options={[
            { value: 'list', label: 'List', icon: 'list' },
            { value: 'board', label: 'Board', icon: 'board' },
            // No icon: nothing could stand in for the words, so this option keeps them.
            { value: 'table', label: 'Table' },
          ]}
          onChange={(next) => { onChange(next); setValue(next as string); }}
        />
      );
    }
    const mount = mountForm(<Harness />);
    expect(mount.container.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe('View');
    let radios = [...mount.container.querySelectorAll<HTMLElement>('[role="radio"]')];
    // The label leaves the screen but stays the option's accessible name.
    expect(radios.map((radio) => radio.textContent)).toEqual(['', '', 'Table']);
    expect(radios.map((radio) => radio.getAttribute('aria-label'))).toEqual(['List', 'Board', 'Table']);
    expect(radios.map((radio) => radio.querySelector('[aria-hidden="true"]') !== null)).toEqual([true, true, false]);

    await act(async () => { radios[1]?.click(); });
    radios = [...mount.container.querySelectorAll<HTMLElement>('[role="radio"]')];
    expect(onChange).toHaveBeenLastCalledWith('board');
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    mount.unmount();
  });

  it('rejects a multiple-choice segmented Select', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => mountForm(
      <Form.Select
        label="Sources"
        presentation="segmented"
        multiple
        value={['a']}
        options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]}
        onChange={() => undefined}
      />,
    )).toThrow(/segmented/u);
    error.mockRestore();
  });

  function setInputValue(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('presents a field TextField as the page field box, named by the row it sits in', () => {
    const mount = mountWithPalette(
      <Form.TextField label="Display name" presentation="field" value="" placeholder="Review bot" onChange={() => undefined} testID="name-field" />,
    );
    const input = mount.container.querySelector<HTMLInputElement>('[data-testid="name-field"]')!;
    expect(input.getAttribute('aria-label')).toBe('Display name');
    // The row title names the field: the field draws no visible label of its own.
    expect(mount.container.textContent).not.toContain('Display name');
    const box = input.parentElement!;
    expect(getComputedStyle(box).borderTopColor).toBe('rgb(171, 205, 239)');
    expect(getComputedStyle(box).backgroundColor).toBe('rgb(253, 253, 253)');
    expect(box.style.borderTopLeftRadius).toBe(`${HAPPIER_FIELD_BOX_METRICS.radiusPx}px`);
    // A field's text is the label role (plan §4.1), at the row title's size.
    const label = resolveHappierTypeScale('label', 'web');
    expect(input.style.fontSize).toBe(`${label.fontSize}px`);
    expect(input.style.lineHeight).toBe(`${label.lineHeight}px`);
    mount.unmount();
  });

  it('keeps a field TextField draft local and commits it once when focus leaves', async () => {
    const onCommit = vi.fn();
    const onChange = vi.fn();
    const mount = mountWithPalette(
      <Form.TextField
        label="Retries"
        presentation="field"
        kind="integer"
        value="3"
        onChange={onChange}
        onCommit={onCommit}
        testID="retries-field"
      />,
    );
    const input = mount.container.querySelector<HTMLInputElement>('[data-testid="retries-field"]')!;

    await act(async () => { setInputValue(input, '1a2'); });
    // The draft keeps only digits and stays in the field while typing.
    expect(input.value).toBe('12');
    expect(onChange).toHaveBeenLastCalledWith('12');
    expect(onCommit).not.toHaveBeenCalled();

    await act(async () => { input.dispatchEvent(new FocusEvent('blur')); input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith('12');

    // An emptied number returns to the saved value instead of committing nothing.
    await act(async () => { setInputValue(input, ''); });
    await act(async () => { input.dispatchEvent(new FocusEvent('blur')); input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('3');
    mount.unmount();
  });

  it('draws a field TextField\'s leading and trailing marks inside the box, around a value that stays editable and named', async () => {
    const onChange = vi.fn();
    const mount = mountWithPalette(
      <Form.TextField label="Shortcut" presentation="field" value="release-notes" onChange={onChange} testID="shortcut-field"
        leading={<span data-testid="shortcut-slash">/</span>} trailing={<span data-testid="shortcut-end">⌘</span>} />,
    );
    const input = mount.container.querySelector<HTMLInputElement>('[data-testid="shortcut-field"]')!;
    const slash = mount.container.querySelector<HTMLElement>('[data-testid="shortcut-slash"]')!;
    const end = mount.container.querySelector<HTMLElement>('[data-testid="shortcut-end"]')!;
    expect(slash).not.toBeNull();
    expect(end).not.toBeNull();
    // One bordered box holds the mark, the value and the end mark, in reading order.
    const box = [...mount.container.querySelectorAll<HTMLElement>('div')].find((node) =>
      getComputedStyle(node).borderTopColor === 'rgb(171, 205, 239)' && node.contains(input))!;
    expect(box.contains(slash) && box.contains(end)).toBe(true);
    expect(slash.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(input.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The field keeps its name; the marks are decoration.
    expect(input.getAttribute('aria-label')).toBe('Shortcut');
    await act(async () => { setInputValue(input, 'release'); });
    expect(onChange).toHaveBeenLastCalledWith('release');
    mount.unmount();
  });

  it('draws a form TextField\'s trailing mark even without a leading one', () => {
    const mount = mountWithPalette(
      <Form.TextField label="Query" value="" onChange={() => undefined} testID="query-field" trailing={<span data-testid="query-end">⌘K</span>} />,
    );
    expect(mount.container.querySelector('[data-testid="query-end"]')).not.toBeNull();
    mount.unmount();
  });

  it('shows a field TextField refusal beneath the box and announces it', () => {
    const mount = mountWithPalette(
      <Form.TextField label="Endpoint" presentation="field" value="ftp://x" onChange={() => undefined} error="Use an https:// address." testID="endpoint-field" />,
    );
    const input = mount.container.querySelector<HTMLInputElement>('[data-testid="endpoint-field"]')!;
    const alert = mount.container.querySelector<HTMLElement>('[role="alert"]');
    expect(alert?.textContent).toBe('Use an https:// address.');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    mount.unmount();
  });
});
