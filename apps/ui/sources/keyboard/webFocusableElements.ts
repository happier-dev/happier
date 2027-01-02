export { findFirstWebFocusableElement, isEligibleFocusTarget, listWebFocusableElements } from '@happier-dev/plugin-ui/presentation/webFocusableElements';

/** Composite menu and listbox rows have their own ARIA roles on web. */
export const WEB_MENU_ROW_SELECTOR = '[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"],[role="option"]';

