/**
 * Where the person types, if anywhere: a form field (text field or select), an editable region, or a code editor
 * host that declares itself a textbox (Monaco on Chromium types through EditContext into a plain div with
 * role="textbox", which is neither contenteditable nor a form field). This is the one answer to that question.
 * Read from the element's own fields, not `instanceof`, so an element from another window or frame answers the
 * same. Web only; any other target is null.
 */
export type HappierTextEntryKind = 'field' | 'editable' | 'codeEditor';

export function readHappierTextEntryKind(target: unknown): HappierTextEntryKind | null {
  if (!target || typeof target !== 'object') return null;
  const element = target as { tagName?: unknown; isContentEditable?: unknown; closest?: unknown };
  const tagName = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : '';
  if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') return 'field';
  if (element.isContentEditable === true) return 'editable';
  if (typeof element.closest !== 'function') return null;
  const closest = (selector: string) => (element.closest as (selector: string) => { getAttribute?: (name: string) => string | null } | null).call(element, selector);
  // The nearest contenteditable decides, so a non-editable island inside an editable region stays non-editable.
  const editable = closest('[contenteditable]')?.getAttribute?.('contenteditable');
  if (editable != null && editable !== 'false') return 'editable';
  return closest('[role="textbox"]') != null ? 'codeEditor' : null;
}

/** Whether the person types here. A single-letter shortcut, J/K traversal or a focus key leaves such a target alone. */
export function isHappierTextEntryTarget(target: unknown): boolean {
  return readHappierTextEntryKind(target) !== null;
}
