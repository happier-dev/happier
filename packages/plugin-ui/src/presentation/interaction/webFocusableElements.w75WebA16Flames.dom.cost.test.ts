// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  findFirstWebFocusableElement,
  hasWebFocusableElement,
  isEligibleFocusTarget,
  listWebFocusableElements,
} from './webFocusableElements';

describe('W75-WEB-A16 Flame #7 — webFocusableElements cost & semantics', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('avoids Element.prototype.closest CSS walks and skips getComputedStyle when checkVisibility or cheap guards decide eligibility', () => {
    const modal = document.createElement('div');
    const hiddenBranch = document.createElement('div');
    hiddenBranch.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 20; i += 1) {
      const btn = document.createElement('button');
      btn.textContent = `hidden-${i}`;
      hiddenBranch.appendChild(btn);
    }

    const visibleBranch = document.createElement('div');
    const buttons: HTMLButtonElement[] = [];
    for (let i = 0; i < 40; i += 1) {
      const btn = document.createElement('button');
      btn.textContent = `btn-${i}`;
      if (i % 5 === 0) btn.style.display = 'none';
      if (i % 7 === 0) btn.style.visibility = 'hidden';
      // Simulate Chromium checkVisibility({ checkVisibilityCSS: true }) on every button.
      Object.defineProperty(btn, 'checkVisibility', {
        configurable: true,
        value: () => btn.style.display !== 'none' && btn.style.visibility !== 'hidden',
      });
      visibleBranch.appendChild(btn);
      buttons.push(btn);
    }

    modal.append(hiddenBranch, visibleBranch);
    document.body.appendChild(modal);

    const closestSpy = vi.spyOn(Element.prototype, 'closest');
    const computedStyleSpy = vi.spyOn(window, 'getComputedStyle');

    const eligible = listWebFocusableElements(modal);
    const expectedCount = buttons.filter((b) => b.style.display !== 'none' && b.style.visibility !== 'hidden').length;
    expect(eligible).toHaveLength(expectedCount);
    expect(findFirstWebFocusableElement(modal)).toBe(eligible[0]);
    expect(hasWebFocusableElement(modal)).toBe(true);

    // Zero CSS selector closest() scans and zero getComputedStyle() allocations!
    expect(closestSpy).toHaveBeenCalledTimes(0);
    expect(computedStyleSpy).toHaveBeenCalledTimes(0);

    // Hidden container exits immediately without inspecting any child.
    modal.setAttribute('inert', '');
    expect(listWebFocusableElements(modal)).toEqual([]);
    expect(findFirstWebFocusableElement(modal)).toBeNull();
    expect(closestSpy).toHaveBeenCalledTimes(0);
    expect(computedStyleSpy).toHaveBeenCalledTimes(0);
  });

  it('preserves getComputedStyle fallback and exact visibility/disabled/inert semantics when checkVisibility is absent', () => {
    const container = document.createElement('div');
    const okBtn = document.createElement('button');
    const hiddenStyleBtn = document.createElement('button');
    hiddenStyleBtn.style.visibility = 'hidden';
    const disabledAriaBtn = document.createElement('button');
    disabledAriaBtn.setAttribute('aria-disabled', 'true');
    const inertWrap = document.createElement('div');
    inertWrap.setAttribute('inert', '');
    const inertBtn = document.createElement('button');
    inertWrap.appendChild(inertBtn);
    const cssHiddenBtn = document.createElement('button');
    cssHiddenBtn.className = 'css-hidden';
    container.append(okBtn, hiddenStyleBtn, disabledAriaBtn, inertWrap, cssHiddenBtn);
    document.body.appendChild(container);

    const realGetComputedStyle = window.getComputedStyle.bind(window);
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
      if ((el as Element).classList?.contains('css-hidden')) {
        return { display: 'none', visibility: 'visible' } as CSSStyleDeclaration;
      }
      return realGetComputedStyle(el);
    });

    expect(isEligibleFocusTarget(okBtn)).toBe(true);
    expect(isEligibleFocusTarget(hiddenStyleBtn)).toBe(false);
    expect(isEligibleFocusTarget(disabledAriaBtn)).toBe(false);
    expect(isEligibleFocusTarget(inertBtn)).toBe(false);
    expect(isEligibleFocusTarget(cssHiddenBtn)).toBe(false);
    // Inline visibility:hidden, aria-disabled, and inert must short-circuit BEFORE getComputedStyle.
    expect(spy).toHaveBeenCalledTimes(2);
  });
});
