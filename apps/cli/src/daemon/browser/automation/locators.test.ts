import { describe, expect, it } from 'vitest';
import { parseLocator } from '@happier-dev/protocol';

import { synthesizeFirstLocatorReadExpression } from './locators';

type FakeElement = Readonly<{
  tagName: string;
  textContent: string;
  children: readonly FakeElement[];
  getAttribute(name: string): string | null;
}>;

function fakeElement(input: Readonly<{
  tagName: string;
  textContent: string;
  attributes?: Readonly<Record<string, string>>;
  children?: readonly FakeElement[];
}>): FakeElement {
  return {
    tagName: input.tagName.toUpperCase(),
    textContent: input.textContent,
    children: input.children ?? [],
    getAttribute(name) {
      return input.attributes?.[name] ?? null;
    },
  };
}

function executeElementExpression(expression: string, documentValue: Readonly<{ querySelectorAll(selector: string): readonly FakeElement[] }>): unknown {
  return Function('document', `return ${expression};`)(documentValue);
}

describe('serialized browser locators', () => {
  it('distinguishes checkbox, radio, and textbox roles with the same accessible name', () => {
    const checkbox = fakeElement({ tagName: 'input', textContent: '', attributes: { type: 'checkbox', 'aria-label': 'Choice' } });
    const radio = fakeElement({ tagName: 'input', textContent: '', attributes: { type: 'radio', 'aria-label': 'Choice' } });
    const textbox = fakeElement({ tagName: 'input', textContent: '', attributes: { type: 'email', 'aria-label': 'Choice' } });
    const documentValue = { querySelectorAll: (selector: string) => selector === '*' ? [checkbox, radio, textbox] : [] };

    for (const [role, node] of [['checkbox', checkbox], ['radio', radio], ['textbox', textbox]] as const) {
      const expression = synthesizeFirstLocatorReadExpression(parseLocator('role=' + role + '[name="Choice"]'));
      expect(executeElementExpression(expression, documentValue)).toBe(node);
    }
    const missing = synthesizeFirstLocatorReadExpression(parseLocator('role=radio[name="Other"]'));
    expect(executeElementExpression(missing, documentValue)).toBeNull();
  });

  it('forwards a CSS selector to the document and resolves test ids by attribute', () => {
    const link = fakeElement({ tagName: 'a', textContent: 'Next', attributes: { 'data-testid': 'next' } });
    const other = fakeElement({ tagName: 'a', textContent: 'Other', attributes: { 'data-testid': 'other' } });
    const documentValue = {
      querySelectorAll(selector: string) {
        if (selector === '[data-testid]') return [other, link];
        return selector === 'nav > a[href="/next"]' ? [link] : [];
      },
    };

    for (const locator of ['nav > a[href="/next"]', 'data-testid=next']) {
      const expression = synthesizeFirstLocatorReadExpression(parseLocator(locator));
      expect(executeElementExpression(expression, documentValue)).toBe(link);
    }
    const missing = synthesizeFirstLocatorReadExpression(parseLocator('.does-not-exist'));
    expect(executeElementExpression(missing, documentValue)).toBeNull();
  });

  it('synthesizes text= expression that returns the descendant owner instead of html/body aggregate text', () => {
    const button = fakeElement({ tagName: 'button', textContent: 'Continue', attributes: { id: 'continue' } });
    const main = fakeElement({ tagName: 'main', textContent: 'Choose an action Continue', children: [button] });
    const body = fakeElement({ tagName: 'body', textContent: 'Welcome Choose an action Continue', children: [main] });
    const html = fakeElement({ tagName: 'html', textContent: 'Welcome Choose an action Continue', children: [body] });
    const documentValue = {
      querySelectorAll(selector: string) {
        return selector === '*' ? [html, body, main, button] : [];
      },
    };

    const expression = synthesizeFirstLocatorReadExpression(parseLocator('text=Continue'));

    expect(executeElementExpression(expression, documentValue)).toBe(button);
  });
});
