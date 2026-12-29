/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

// React Native Web is the platform under test: its tabIndex, key and press handling stay real.
vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const { AskUserQuestionChoices } = await import('./AskUserQuestionChoices');
const { QuestionFields } = await import('./QuestionFields');
const { normalizeAskUserQuestionInput } = await import('./askUserQuestionContent');

const CHOICES = [
  { label: 'Internal track', description: 'Covers the real install path.' },
  { label: 'Closed beta track', description: 'What the testers get.' },
  { label: 'Sideload the APK', description: '' },
];

let container: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  container = null;
  root = null;
});

async function renderQuestion(
  input: Readonly<{ multiSelect?: boolean; complete?: boolean }> = {},
) {
  const sent: number[] = [];
  function Harness() {
    const [selected, setSelected] = React.useState<ReadonlySet<number>>(
      new Set(),
    );
    return (
      <>
        <textarea data-testid="composer" />
        <AskUserQuestionChoices
          questionIndex={0}
          questionLabel="Which install track?"
          choices={CHOICES}
          multiSelect={input.multiSelect === true}
          selected={selected}
          recommendedIndex={1}
          canInteract
          inTray
          onToggle={(index) =>
            setSelected((current) => {
              if (!input.multiSelect) return new Set([index]);
              const next = new Set(current);
              if (next.has(index)) next.delete(index);
              else next.add(index);
              return next;
            })
          }
          onSubmitKey={() => {
            if (selected.size === 0 || input.complete === false) return false;
            sent.push(...selected);
            return true;
          }}
        />
      </>
    );
  }
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<Harness />));
  return sent;
}

function choice(index: number): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `[data-testid="ask-user-question.option:0:${index}"]`,
  );
  if (!element) throw new Error(`missing choice ${index}`);
  return element;
}

async function key(target: HTMLElement, value: string) {
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: value,
        bubbles: true,
        cancelable: true,
      }),
    );
    target.dispatchEvent(
      new KeyboardEvent('keyup', {
        key: value,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
}

describe('AskUserQuestionChoices from the keyboard', () => {
  it('moves and chooses with the arrows, one tab stop for the group, and sends the chosen answer with Enter', async () => {
    const sent = await renderQuestion();
    expect([0, 1, 2].map((index) => choice(index).tabIndex)).toEqual([
      0, -1, -1,
    ]);
    choice(0).focus();
    await key(choice(0), 'ArrowDown');
    expect(choice(1).getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(choice(1));
    expect([0, 1, 2].map((index) => choice(index).tabIndex)).toEqual([
      -1, 0, -1,
    ]);
    expect(sent).toEqual([]);
    await key(choice(1), 'Enter');
    expect(sent).toEqual([1]);
  });

  it('leaves Enter to the choice while the form is incomplete, so nothing is sent', async () => {
    const sent = await renderQuestion({ complete: false });
    choice(2).focus();
    await key(choice(2), ' ');
    expect(choice(2).getAttribute('aria-checked')).toBe('true');
    await key(choice(2), 'Enter');
    expect(sent).toEqual([]);
    expect(choice(2).getAttribute('aria-checked')).toBe('true');
  });

  it('never reads keys typed in the composer', async () => {
    const sent = await renderQuestion();
    const composer = document.querySelector<HTMLTextAreaElement>(
      '[data-testid="composer"]',
    )!;
    composer.focus();
    for (const value of ['ArrowDown', '1', ' ', 'Enter'])
      await key(composer, value);
    expect(
      [0, 1, 2].map((index) => choice(index).getAttribute('aria-checked')),
    ).toEqual(['false', 'false', 'false']);
    expect(sent).toEqual([]);
  });

  it.each([false, true])('includes explanations in the focused choice names (multiSelect=%s)', async (multiSelect) => {
    await renderQuestion({ multiSelect });
    choice(1).focus();
    expect(document.activeElement).toBe(choice(1));
    expect(choice(1).getAttribute('role')).toBe(multiSelect ? 'checkbox' : 'radio');
    expect(choice(1).getAttribute('aria-label')).toMatch(/^Closed beta track, \S/);
    expect(choice(1).getAttribute('aria-label')).toContain('What the testers get.');
    expect(choice(0).getAttribute('aria-label')).toBe('Internal track, Covers the real install path.');
    expect(choice(2).getAttribute('aria-label')).toBe('Sideload the APK');
  });

  it('reads a recorded choice together with the original typed answer without allowing edits', async () => {
    const input = normalizeAskUserQuestionInput({
      questions: [{ question: 'Which install track?', options: CHOICES, freeform: {} }],
    });
    if (!input) throw new Error('Invalid question fixture');
    const onChange = vi.fn();
    const onSubmitKey = vi.fn(() => true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(
      <QuestionFields
        questions={input.questions}
        form={{ selections: new Map([[0, new Set([1])]]), freeformAnswers: new Map(), notes: new Map(), busy: false, outcome: 'answered' }}
        canInteract={false}
        recorded
        replaced={{ selections: new Map(), freeformAnswers: new Map([[0, 'Use the preview build']]), notes: new Map() }}
        onChange={onChange}
        onSubmitKey={onSubmitKey}
      />,
    ));

    expect(choice(1).textContent).toContain('Closed beta track');
    expect(choice(1).getAttribute('aria-checked')).toBe('true');
    expect([0, 1, 2].map((index) => choice(index).getAttribute('aria-disabled'))).toEqual(['true', 'true', 'true']);
    expect(container.querySelector('[data-testid="ask-user-question.replaced:0"]')?.textContent).toBe('Use the preview build');
    expect(container.querySelector('[data-testid="ask-user-question.freeform:0"]')).toBeNull();
    await act(async () => choice(0).click());
    await key(choice(1), 'Enter');
    expect(onChange).not.toHaveBeenCalled();
    expect(onSubmitKey).not.toHaveBeenCalled();
  });

  it('lets each checkbox be toggled with Space and sends with Enter on a chosen one', async () => {
    const sent = await renderQuestion({ multiSelect: true });
    expect([0, 1, 2].map((index) => choice(index).tabIndex)).toEqual([0, 0, 0]);
    choice(0).focus();
    await key(choice(0), ' ');
    choice(2).focus();
    await key(choice(2), ' ');
    expect(
      [0, 1, 2].map((index) => choice(index).getAttribute('aria-checked')),
    ).toEqual(['true', 'false', 'true']);
    await key(choice(2), 'Enter');
    expect(sent).toEqual([0, 2]);
  });
});
