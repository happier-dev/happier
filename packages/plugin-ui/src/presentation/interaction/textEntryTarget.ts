/**
 * Whether a keyboard event's target is somewhere the reader types: a text field, a select or an editable region.
 * A single-letter shortcut (J/K traversal, a focus key) leaves such a target alone. Web only; any other target is false.
 */
export function isHappierTextEntryTarget(target: unknown): boolean {
  return (
    typeof HTMLElement !== 'undefined' &&
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}
