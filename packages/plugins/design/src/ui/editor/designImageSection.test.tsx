// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesignImageSection } from './designImageSection.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  host?.remove();
  host = null;
});

async function renderSection(props: Parameters<typeof DesignImageSection>[0]) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<DesignImageSection {...props} />);
  });
  return host;
}

describe('DesignImageSection focal presets', () => {
  it.each([
    ['0 0', 'Top left'],
    ['20px 30px', undefined],
    ['right 10% bottom 20%', undefined],
  ])('marks the preset accurately for %s', async (position, expected) => {
    const onPatch = vi.fn();
    const el = await renderSection({
      styles: { 'object-fit': 'cover', 'object-position': position },
      src: 'blob:test',
      box: { width: 100, height: 100 },
      onPatch,
    });
    const grid = el.querySelector('[aria-label="Focal point"]')!;
    const selected = [...grid.querySelectorAll('[aria-checked="true"]')];
    expect(selected.map(button => button.getAttribute('aria-label'))).toEqual(expected ? [expected] : []);
    if (!expected) {
      await act(async () => grid.querySelector<HTMLButtonElement>('[aria-label="Middle right"]')!.click());
      expect(onPatch).toHaveBeenCalledExactlyOnceWith({ 'object-position': '100% 50%' });
    }
  });
});

describe('DesignImageSection (U6 remove background)', () => {
  it('renders Remove background beside Replace and triggers onStart', async () => {
    const onReplace = vi.fn();
    const onStart = vi.fn();
    const el = await renderSection({
      styles: { 'object-fit': 'cover' },
      src: 'blob:test',
      box: { width: 200, height: 100 },
      onReplace,
      removeBackground: { onStart },
    });

    const replaceBtn = el.querySelector<HTMLButtonElement>('button[aria-label="Replace image"]');
    const removeBtn = [...el.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Remove background');
    expect(replaceBtn).not.toBeNull();
    expect(removeBtn).toBeDefined();
    expect(replaceBtn!.disabled).toBe(false);

    await act(async () => {
      removeBtn!.click();
    });
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('shows progress and Cancel while busy, disables Replace, and renders typed error alerts', async () => {
    const onCancel = vi.fn();
    const el = await renderSection({
      styles: {},
      src: 'blob:test',
      box: { width: 100, height: 100 },
      onReplace: vi.fn(),
      removeBackground: {
        busy: true,
        progressLabel: 'Removing background…',
        onStart: vi.fn(),
        onCancel,
      },
    });

    const replaceBtn = el.querySelector<HTMLButtonElement>('button[aria-label="Replace image"]');
    const cancelBtn = el.querySelector<HTMLButtonElement>('button[aria-label="Cancel background removal"]');
    expect(replaceBtn!.disabled).toBe(true);
    expect(cancelBtn).not.toBeNull();
    expect(el.querySelector('[role="status"]')?.textContent).toContain('Removing background…');

    await act(async () => {
      cancelBtn!.click();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);

    await act(async () => {
      root!.render(
        <DesignImageSection
          styles={{}}
          src="blob:test"
          box={{ width: 100, height: 100 }}
          onReplace={vi.fn()}
          removeBackground={{
            busy: false,
            error: 'Accept the model license in Local models before removing backgrounds.',
            onStart: vi.fn(),
          }}
        />,
      );
    });
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Accept the model license');
  });
});
