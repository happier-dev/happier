import { readBrowserElementContext, readBrowserElementName, readBrowserElementRole, resolveBrowserLocatorElements, resolveBrowserPointerTarget, type ParsedLocator } from '@happier-dev/protocol/browser/automation/locators';

/** Shared page-realm label extraction; response owners apply their wire projection afterwards. */
export function synthesizeLocatorNameExpression(element: string): string {
  return `(${readBrowserElementName.toString()})(${element})`;
}

/** The wait read observes the first match, including read-only positions. */
export function synthesizeFirstLocatorReadExpression(locator: ParsedLocator): string {
  return `(${synthesizeLocatorElementsExpression(locator, true)}[0] || null)`;
}

export function synthesizeLocatorElementsExpression(locator: ParsedLocator, allowReadOnly = false): string {
  return `(${resolveBrowserLocatorElements.toString()})(${JSON.stringify(locator)}, document, ${readBrowserElementName.toString()}, ${readBrowserElementRole.toString()}, ${readBrowserElementContext.toString()}, ${allowReadOnly})`;
}

/** Shared page expression for command targets, including protected snapshot identities. */
export function synthesizeLocatorTargetExpression(locator: ParsedLocator, allowHidden: boolean, legacyFirstMatch = false, requireUniqueMatch = false): string {
  return `(${resolveBrowserPointerTarget.toString()})(
    ${synthesizeLocatorElementsExpression(locator)}, el => getComputedStyle(el).visibility, ${allowHidden},
    ${JSON.stringify(locator)}, ${legacyFirstMatch}, ${requireUniqueMatch})`;
}
