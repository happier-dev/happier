import { act, useState, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import {
  HappierInputField,
  type HappierInputFieldDescriptor,
} from './InputField.js';
import { HappierInputPickerProvider, type HappierInputPickerPort, type HappierInputPickerResult } from './inputPicker.js';
import { PluginUiPresentationHostProviderInternal, type PluginUiPresentationHost } from '../../presentationHost/context.js';

const theme = createSurfaceContext().theme;
const metric: HappierInputFieldDescriptor = {
  path: 'metric',
  title: 'Metric',
  widget: 'select',
};
const two = [
  { value: 'tokens', label: 'Tokens' },
  { value: 'cost', label: 'Cost' },
];
const segmentedIn = (element: ReactNode) =>
  mountThroughReactNativeWeb(element).container.querySelector(
    '[data-testid="metric.segmented"]',
  );

describe('a confidential field the host declares multiline', () => {
  it('takes a pasted document in a several-line box that keeps its text out of autocorrect', () => {
    const document = '{\n  "findings": []\n}';
    const view = mountThroughReactNativeWeb(<HappierInputField
      field={{ path: 'document', title: 'Saved review document', widget: 'secret', multiline: true, required: true }}
      value={document} frame="none" theme={theme} onChange={() => {}} testID="document" />);
    try {
      const box = view.container.querySelector<HTMLTextAreaElement>('textarea');
      expect(box?.value).toBe(document);
      expect(box?.getAttribute('autocorrect')).toBe('off');
      expect(box?.getAttribute('autocapitalize')).toBe('none');
      expect(view.container.querySelector('input[type="password"]')).toBeNull();
    } finally { view.unmount(); }
  });
});

describe('a switch', () => {
  it.each([
    { options: undefined, off: false },
    { options: [{ value: true, label: 'true' }], off: undefined },
  ])('writes $off when it is switched off (options: $options)', async ({ options, off }) => {
    const changes = vi.fn();
    function Everything() {
      const [value, setValue] = useState<unknown>(undefined);
      return <HappierInputField field={{ path: 'all', title: 'Everything', widget: 'boolean', ...(options ? { options } : {}) }}
        value={value} onChange={next => { changes(next); setValue(next); }} frame="none" theme={theme} />;
    }
    const view = mountThroughReactNativeWeb(<Everything />);
    try {
      const press = () => act(async () => { view.container.querySelector<HTMLElement>('[role="switch"]')?.click(); });
      await press();
      await press();
      await press();
      expect(changes.mock.calls).toEqual([[true], [off], [true]]);
    } finally { view.unmount(); }
  });
});

describe('a list typed into one text field', () => {
  it.each([
    { separator: undefined, typed: '22, 8088', items: ['22', '8088'] },
    { separator: 'newline' as const, typed: 'a.example\nb.example', items: ['a.example', 'b.example'] },
  ])('keeps the separator while the next item is typed ($typed)', async ({ separator, typed, items }) => {
    const changes = vi.fn();
    let replace: (next: readonly string[]) => void = () => {};
    function Ports() {
      const [value, setValue] = useState<unknown>([]);
      replace = setValue;
      return <HappierInputField field={{ path: 'ports', title: 'Ports', widget: 'text_list', ...(separator ? { listSeparator: separator } : {}) }}
        value={value} onChange={next => { changes(next); setValue(next); }} frame="none" theme={theme} testID="ports" />;
    }
    const view = mountThroughReactNativeWeb(<Ports />);
    try {
      const box = () => view.container.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea')!;
      const write = (text: string) => act(async () => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box()), 'value')!.set!.call(box(), text);
        box().dispatchEvent(new Event('input', { bubbles: true }));
      });
      for (const key of typed) await write(box().value + key);
      expect(box().value).toBe(typed);
      expect(changes).toHaveBeenLastCalledWith(items);
      // A value from outside replaces what was typed.
      await act(async () => replace(['443']));
      expect(box().value).toBe('443');
    } finally { view.unmount(); }
  });
});

describe('controlled typed values', () => {
  it.each([
    { widget: 'integer', unit: 'milliseconds', typed: '0.05', parsed: 180_000, replacement: 7_200_000, display: '2' },
    { widget: 'json', typed: '[{"name":"size","value":"small"}]', parsed: [{ name: 'size', value: 'small' }],
      replacement: ['updated'], display: '[\n  "updated"\n]' },
  ] as const)('keeps $widget editing text and emits the parsed value', async ({ widget, typed, parsed, replacement, display, ...unit }) => {
    const changes = vi.fn();
    let replace: (next: unknown) => void = () => {};
    function Editor() {
      const [value, setValue] = useState<unknown>(widget === 'json' ? [] : undefined);
      replace = setValue;
      return <HappierInputField field={{ path: 'input', title: 'Input', widget, ...unit }}
        value={value} onChange={next => { changes(next); setValue(next); }} frame="none" theme={theme} />;
    }
    const view = mountThroughReactNativeWeb(<Editor />);
    try {
      const box = view.container.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea')!;
      await act(async () => box.focus());
      for (let index = 0; index < typed.length; index += 1) {
        await act(async () => {
          Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value')!.set!.call(box, box.value + typed[index]);
          box.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(box.value).toBe(typed.slice(0, index + 1));
      }
      expect(changes).toHaveBeenLastCalledWith(parsed);
      await act(async () => replace(structuredClone(parsed)));
      expect(box.value).toBe(typed);
      await act(async () => replace(replacement));
      expect(box.value).toBe(display);
      await act(async () => replace(parsed));
      expect(box.value).toBe(widget === 'json' ? JSON.stringify(parsed, null, 2) : typed);
      await act(async () => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value')!.set!.call(box, typed + ' ');
        box.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(box.value).toBe(typed + ' ');
      await act(async () => box.blur());
      expect(box.value).toBe(widget === 'json' ? JSON.stringify(parsed, null, 2) : typed);
    } finally { view.unmount(); }
  });
});

describe('one typed field decides how a fixed choice is drawn, for every form', () => {
  it('keeps an authored short select segmented when it declares a placeholder', async () => {
    const render = (value?: string) => <HappierInputField field={{ ...metric, placeholder: 'Choose a metric' }}
      value={value} selection={value} options={two} frame="none" theme={theme}
      onChange={() => {}} testID="metric" />;
    const view = mountThroughReactNativeWeb(render());
    const radios = () => [...view.container.querySelectorAll('[data-testid="metric.segmented"] [role="radio"]')];
    try {
      expect(radios().map(radio => radio.getAttribute('aria-checked'))).toEqual(['false', 'false']);
      await view.render(render('cost'));
      expect(radios().map(radio => radio.getAttribute('aria-checked'))).toEqual(['false', 'true']);
    } finally { view.unmount(); }
  });

  it('emits a suggested or manually confirmed choice once, without emitting typed prefixes', async () => {
    const changes = vi.fn();
    function Profile() {
      const [value, setValue] = useState('work');
      return <HappierInputField field={{ path: 'profileId', title: 'Profile', widget: 'select', allowCustomValue: true }}
        value={value} selection={value} options={[{ value: 'work', label: 'Work' }, { value: 'personal', label: 'Personal' }]}
        onChange={next => { changes(next); setValue(String(next)); }} frame="none" theme={theme} testID="profile" />;
    }
    const view = mountThroughReactNativeWeb(<Profile />);
    try {
      const trigger = () => view.container.querySelector<HTMLElement>('[data-testid="profile.trigger"]')!;
      expect(trigger()).not.toBeNull();
      await act(async () => trigger().click());
      const personal = [...view.container.querySelectorAll<HTMLElement>('[role="radio"]')].find(row => row.textContent === 'Personal')!;
      await act(async () => personal.click());
      expect(changes).toHaveBeenLastCalledWith('personal');
      await act(async () => trigger().click());
      const input = () => view.container.querySelector<HTMLInputElement>('input[aria-label="Profile"]')!;
      const typeValue = async (value: string) => {
        await act(async () => {
          const field = input();
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
          field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(input().value).toBe(value);
      };
      for (const prefix of ['n', 'new-', 'new-profile']) {
        await typeValue(prefix);
      }
      expect(changes.mock.calls).toEqual([['personal']]);
      await act(async () => input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
      expect(changes.mock.calls).toEqual([['personal'], ['new-profile']]);
      expect(trigger().textContent).toContain('new-profile');

      await act(async () => trigger().click());
      await typeValue('discarded');
      await act(async () => trigger().click());
      await act(async () => trigger().click());
      expect(input().value).toBe('new-profile');
      await typeValue('applied-profile');
      const apply = [...view.container.querySelectorAll<HTMLElement>('[role="button"],button')]
        .find(button => button.textContent === 'Apply')!;
      await act(async () => apply.click());
      expect(changes.mock.calls).toEqual([['personal'], ['new-profile'], ['applied-profile']]);
    } finally { view.unmount(); }
  });
  it('offers an empty inventory action only when there is nothing to choose', async () => {
    const connect = vi.fn();
    const props = { field: metric, value: undefined, options: [], onChange: vi.fn(),
      optionsEmptyAction: <button onClick={connect}>Connect a source</button>,
      frame: 'none' as const, theme, testID: 'metric' };
    const view = mountThroughReactNativeWeb(<HappierInputField {...props} optionsStatus="ready" />);
    const button = () => [...view.container.querySelectorAll<HTMLElement>('[role="button"],button')]
      .find(item => item.textContent === 'Connect a source');
    const box = () => view.container.querySelector('[data-testid="metric.trigger"]');
    try {
      expect(button()).toBeDefined();
      // Nothing to choose and a next step: the empty line and its action stand alone, with no dead field box above.
      expect(box()).toBeNull();
      expect(view.container.querySelector('[aria-live="polite"]')?.textContent?.trim()).toBeTruthy();
      await act(async () => button()!.click());
      expect(connect).toHaveBeenCalledOnce();
      expect(props.onChange).not.toHaveBeenCalled();
      await view.render(<HappierInputField {...props} optionsStatus="ready" disabled />);
      expect(button()).toBeUndefined();
      // Without an offered step the field box stays and reads the (empty) answer.
      expect(box()?.getAttribute('aria-disabled')).toBe('true');
      await view.render(<HappierInputField {...props} optionsStatus="loading" />);
      expect(button()).toBeUndefined();
      await view.render(<HappierInputField {...props} optionsStatus="failed" />);
      expect(button()).toBeUndefined();
      await view.render(<HappierInputField {...props} optionsStatus="ready" options={two} />);
      expect(button()).toBeUndefined();
    } finally { view.unmount(); }
  });
  it('keeps a field with a footer action openable while it has nothing to choose yet', async () => {
    const create = vi.fn();
    const view = mountThroughReactNativeWeb(<HappierInputField field={metric} value={undefined} options={[]}
      optionsStatus="ready" choiceFooterAction={{ label: 'New folder…', onPress: create }}
      onChange={vi.fn()} frame="none" theme={theme} testID="metric" />);
    try {
      const box = view.container.querySelector<HTMLElement>('[data-testid="metric.trigger"]')!;
      expect(box.getAttribute('aria-disabled')).not.toBe('true');
      await act(async () => box.click());
      await act(async () => view.container.querySelector<HTMLElement>('[data-testid="metric.footer"]')!.click());
      expect(create).toHaveBeenCalledOnce();
    } finally { view.unmount(); }
  });
  it('explains pending and empty choices and withdraws the notice when choices arrive', async () => {
    const props = { field: { path: 'session', title: 'Session', widget: 'select' as const }, value: undefined,
      options: [], onChange: () => {}, frame: 'none' as const, theme, testID: 'session' };
    const view = mountThroughReactNativeWeb(<HappierInputField {...props} optionsStatus="ready" />);
    try {
      const empty = view.container.querySelector('[aria-live="polite"]')?.textContent?.trim();
      expect(empty).toBeTruthy();
      await view.render(<HappierInputField {...props} optionsStatus="loading" />);
      const pending = view.container.querySelector('[aria-live="polite"]')?.textContent?.trim();
      expect(pending).toBeTruthy();
      expect(pending).not.toBe(empty);
      expect(view.container.querySelector('[data-testid="session.trigger"]')?.getAttribute('aria-disabled')).toBe('true');
      await view.render(<HappierInputField {...props} optionsStatus="ready" options={[{ value: 'session', label: 'Project session' }]} />);
      expect(view.container.querySelector('[aria-live="polite"]')).toBeNull();
    } finally { view.unmount(); }
  });
  it('keeps new-name entry available with empty, pending, or failed suggestions', async () => {
    const props = { field: { path: 'profileId', title: 'Profile', widget: 'select' as const, allowCustomValue: true },
      value: 'new-profile', selection: 'new-profile', options: [], onChange: vi.fn(), frame: 'none' as const,
      theme, testID: 'profile', controlTestID: 'profile-name' };
    const view = mountThroughReactNativeWeb(<HappierInputField {...props} optionsStatus="ready" />);
    try {
      await act(async () => view.container.querySelector<HTMLElement>('[data-testid="profile.trigger"]')!.click());
      for (const optionsStatus of ['ready', 'loading', 'failed'] as const) {
        await view.render(<HappierInputField {...props} optionsStatus={optionsStatus} />);
        const input = view.container.querySelector<HTMLInputElement>('[data-testid="profile-name"]')!;
        expect(input.value).toBe('new-profile');
        expect(input.disabled).toBe(false);
        expect(view.container.querySelector('[aria-live="polite"]')).toBeNull();
      }
    } finally { view.unmount(); }
  });
  it('offers structured advisory choices without a free-text control', async () => {
    const field = { ...metric, allowCustomValue: true, inputType: { pluginId: 'com.acme.inputs', localId: 'metric' } };
    const onChange = vi.fn();
    const option = { value: { id: 'cost' }, label: 'Cost' };
    const view = mountThroughReactNativeWeb(<HappierInputField field={field} value={undefined}
      options={[option]} onChange={onChange} frame="none" theme={theme} testID="metric" />);
    try {
      await act(async () => view.container.querySelector<HTMLElement>('[data-testid="metric.trigger"]')!.click());
      expect(view.container.querySelector('input')).toBeNull();
      const choice = Array.from(view.container.querySelectorAll<HTMLElement>('[role="radio"]'))
        .find(node => node.textContent === option.label);
      await act(async () => choice!.click());
      expect(onChange).toHaveBeenCalledExactlyOnceWith(option.value);
    } finally { view.unmount(); }
  });
  it('keeps an admitted picker open while its field refreshes choices', async () => {
    let finish!: (result: HappierInputPickerResult) => void;
    const pending = new Promise<HappierInputPickerResult>(resolve => { finish = resolve; });
    const port: HappierInputPickerPort = {
      describe: () => ({ label: 'Browse…' }),
      pick: vi.fn(() => pending),
    };
    const field = { ...metric, inputType: { pluginId: 'com.acme.inputs', localId: 'metric' } };
    const onChange = vi.fn();
    const render = (optionsStatus: 'ready' | 'loading', options: typeof two) =>
      <HappierInputPickerProvider port={port}>
        <HappierInputField field={field} value={undefined} options={options} optionsStatus={optionsStatus}
          onChange={onChange} frame="none" theme={theme} testID="metric" />
      </HappierInputPickerProvider>;
    const view = mountThroughReactNativeWeb(render('ready', two));
    try {
      await act(async () => view.container.querySelector<HTMLElement>('[data-testid="metric-picker"]')!.click());
      expect(port.pick).toHaveBeenCalledOnce();
      await view.render(render('loading', []));
      await view.render(render('ready', [...two, { value: 'time', label: 'Time' }]));
      await act(async () => finish({ status: 'selected', value: 'tokens' }));
      expect(onChange).toHaveBeenCalledExactlyOnceWith('tokens');
    } finally { view.unmount(); }
  });
  it('says why when the host takes an open picker away', async () => {
    const message = 'The plugin was updated.';
    const pick: HappierInputPickerPort['pick'] = request => new Promise(resolve =>
      request.signal.addEventListener('abort', () => resolve({ status: 'error', message })));
    const field = { ...metric, inputType: { pluginId: 'com.acme.inputs', localId: 'metric' } };
    const render = (port: HappierInputPickerPort, value?: string) =>
      <HappierInputPickerProvider port={port}>
        <HappierInputField field={field} value={value} options={two} optionsStatus="ready"
          onChange={vi.fn()} frame="none" theme={theme} testID="metric" />
      </HappierInputPickerProvider>;
    const view = mountThroughReactNativeWeb(render({ describe: () => ({ label: 'Browse…' }), pick }));
    try {
      await act(async () => view.container.querySelector<HTMLElement>('[data-testid="metric-picker"]')!.click());
      await view.render(render({ describe: () => null, pick: async () => ({ status: 'cancelled' }) }));
      await act(async () => {});
      expect(view.container.textContent).toContain(message);
      // Choosing from the field's own list answers it.
      await view.render(render({ describe: () => null, pick: async () => ({ status: 'cancelled' }) }, 'tokens'));
      expect(view.container.textContent).not.toContain(message);
    } finally { view.unmount(); }
  });
  it('does not offer a picker whose choices failed to load: Browse waits for Retry', async () => {
    const port: HappierInputPickerPort = {
      describe: () => ({ label: 'Browse…' }),
      pick: async () => ({ status: 'cancelled' }),
    };
    const field = { path: 'participant', title: 'Participant', widget: 'select' as const,
      inputType: { pluginId: 'com.acme.inputs', localId: 'participant' } };
    const render = (status: 'ready' | 'failed') => <HappierInputPickerProvider port={port}>
      <HappierInputField field={field} value={undefined} options={[]} optionsStatus={status}
        optionsNotice={<></>} onChange={() => {}} frame="none" theme={theme} testID="participant" />
    </HappierInputPickerProvider>;
    const trigger = (view: ReturnType<typeof mountThroughReactNativeWeb>) =>
      view.container.querySelector('[data-testid="participant-picker"]');
    const view = mountThroughReactNativeWeb(render('ready'));
    try {
      expect(trigger(view)?.textContent).toContain('Browse…');
      expect(trigger(view)?.getAttribute('aria-disabled')).not.toBe('true');
      await view.render(render('failed'));
      expect(trigger(view)?.getAttribute('aria-disabled')).toBe('true');
    } finally { view.unmount(); }
  });
  it('keeps the declared all answer and explains why its empty inventory cannot be opened', async () => {
    const view = mountThroughReactNativeWeb(
      <HappierInputField
        field={{ path: 'agents', title: 'Agents', widget: 'multiselect', placeholder: 'All agents', required: false }}
        value={[]}
        selection={[]}
        options={[]}
        optionsStatus="ready"
        onChange={() => {}}
        frame="none"
        theme={theme}
        testID="agents"
      />,
    );
    try {
      expect(view.container.textContent).toContain('All agents');
      expect(view.container.querySelector('[aria-live="polite"]')?.textContent?.trim()).toBeTruthy();
      // An empty set has nothing to open: the field reads its answer and does not offer a blank list.
      expect(view.container.querySelector('[data-testid="agents.trigger"]')?.getAttribute('aria-disabled')).toBe('true');
      await view.render(<HappierInputField
        field={{ path: 'agents', title: 'Agents', widget: 'multiselect', placeholder: 'All agents', required: false }}
        value={[]} selection={[]} options={[{ value: 'codex', label: 'Codex' }]} optionsStatus="ready"
        onChange={() => {}} frame="none" theme={theme} testID="agents" />);
      expect(view.container.querySelector('[aria-live="polite"]')).toBeNull();
      expect(view.container.querySelector('[data-testid="agents.trigger"]')?.getAttribute('aria-disabled')).not.toBe('true');
    } finally { view.unmount(); }
  });
  it('draws two to four short choices as one segmented control and pins the pressed value', () => {
    const onChange = vi.fn();
    const view = mountThroughReactNativeWeb(
      <HappierInputField
        field={metric}
        value="tokens"
        selection="tokens"
        options={two}
        onChange={onChange}
        frame="none"
        theme={theme}
        testID="metric"
      />,
    );
    const group = view.container.querySelector(
      '[data-testid="metric.segmented"]',
    )!;
    expect(group).not.toBeNull();
    const segments = [...group.querySelectorAll<HTMLElement>('[role="radio"]')];
    expect(segments.map((segment) => segment.textContent)).toEqual([
      'Tokens',
      'Cost',
    ]);
    expect(
      segments.map((segment) => segment.getAttribute('aria-checked')),
    ).toEqual(['true', 'false']);
    act(() => {
      segments[1]!.click();
    });
    expect(onChange).toHaveBeenLastCalledWith('cost');
  });

  it('hangs a field\'s floating choices from the drawn box, not from the wider press row around it', async () => {
    const anchors: unknown[] = [];
    const host: PluginUiPresentationHost = {
      renderMarkdown: () => null, renderCodeBlock: () => null, renderIcon: () => null,
      // The host's popover is the platform boundary; record what the field anchors it to.
      renderPopover: (input) => { anchors.push(input.anchorRef.current); return null; },
    };
    const five = ['a', 'b', 'c', 'd', 'e'].map((value) => ({ value, label: value.toUpperCase() }));
    const view = mountThroughReactNativeWeb(<PluginUiPresentationHostProviderInternal host={host}>
      <HappierInputField field={metric} value={undefined} options={five} onChange={() => {}} frame="none" theme={theme} testID="metric" />
    </PluginUiPresentationHostProviderInternal>);
    try {
      const trigger = view.container.querySelector<HTMLElement>('[data-testid="metric.trigger"]')!;
      await act(async () => { trigger.click(); });
      const anchor = anchors.at(-1) as HTMLElement | undefined;
      expect(anchor).toBeInstanceOf(HTMLElement);
      // The box sits inside the press target; the menu matches its width, so it is never the row itself.
      expect(anchor).not.toBe(trigger);
      expect(trigger.contains(anchor!)).toBe(true);
      expect(anchor!.textContent).toContain(trigger.textContent?.trim().slice(0, 3) ?? '');
    } finally { view.unmount(); }
  });

  it('spans a framed field\'s choice box under its label on a phone, and keeps the desktop cap where the form is wide', () => {
    const five = ['a', 'b', 'c', 'd', 'e'].map((value) => ({ value, label: value.toUpperCase() }));
    const view = mountThroughReactNativeWeb(
      <HappierInputField field={metric} value={undefined} options={five} onChange={() => {}} theme={theme} testID="metric" />,
    );
    try {
      const handler = (node: Element) => Reflect.get(node, '__reactLayoutHandler') as ((event: unknown) => void) | undefined;
      const frame = view.container.querySelector<HTMLElement>('[data-testid="metric"]')!;
      expect(handler(frame), 'a framed field measures the room its control has beneath the label').toBeDefined();
      const box = () => view.container.querySelector<HTMLElement>('[data-testid="metric.trigger"]')!.firstElementChild as HTMLElement;
      act(() => handler(frame)!({ nativeEvent: { layout: { x: 0, y: 0, width: 640, height: 80 } } }));
      expect(box().style.maxWidth).not.toBe('');
      expect(box().style.alignSelf).not.toBe('stretch');
      // A phone dialog: the box spans the field like its text inputs, so its menu covers the row edge to edge.
      act(() => handler(frame)!({ nativeEvent: { layout: { x: 0, y: 0, width: 288, height: 80 } } }));
      expect(box().style.alignSelf).toBe('stretch');
      expect(box().style.maxWidth).toBe('');
    } finally { view.unmount(); }
  });

  it('keeps a list for choices that explain themselves, carry long labels, number five or more, or take several values', () => {
    const described = two.map((option) => ({
      ...option,
      description: `${option.label} per day`,
    }));
    const five = ['a', 'b', 'c', 'd', 'e'].map((value) => ({
      value,
      label: value.toUpperCase(),
    }));
    const long = [
      { value: 'auto', label: 'Best available cost' },
      { value: 'reported', label: 'Reported by agents' },
    ];
    expect(
      segmentedIn(
        <HappierInputField
          field={metric}
          value="auto"
          selection="auto"
          options={long}
          onChange={() => {}}
          frame="none"
          theme={theme}
          testID="metric"
        />,
      ),
    ).toBeNull();
    expect(
      segmentedIn(
        <HappierInputField
          field={metric}
          value="tokens"
          selection="tokens"
          options={described}
          onChange={() => {}}
          frame="none"
          theme={theme}
          testID="metric"
        />,
      ),
    ).toBeNull();
    expect(
      segmentedIn(
        <HappierInputField
          field={metric}
          value="a"
          selection="a"
          options={five}
          onChange={() => {}}
          frame="none"
          theme={theme}
          testID="metric"
        />,
      ),
    ).toBeNull();
    expect(
      segmentedIn(
        <HappierInputField
          field={{ ...metric, widget: 'multiselect' }}
          value={[]}
          selection={[]}
          options={two}
          onChange={() => {}}
          frame="none"
          theme={theme}
          testID="metric"
        />,
      ),
    ).toBeNull();
  });
});
