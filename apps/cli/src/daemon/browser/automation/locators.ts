import { readBrowserElementName, readBrowserElementRole, resolveBrowserLocatorElements, type ParsedLocator } from '@happier-dev/protocol/browser/automation/locators';

/** Shared page-realm label extraction; response owners apply their wire projection afterwards. */
export function synthesizeLocatorNameExpression(element: string): string {
  return `(${readBrowserElementName.toString()})(${element})`;
}

/** The page read reports the role that a role locator finds. */
export function synthesizeLocatorRoleExpression(element: string): string {
  return `(${readBrowserElementRole.toString()})(${element})`;
}

export function synthesizeLocatorElementExpression(locator: ParsedLocator): string {
  return `(${synthesizeLocatorElementsExpression(locator)}[0] || null)`;
}

export function synthesizeLocatorElementsExpression(locator: ParsedLocator): string {
  return `(${resolveBrowserLocatorElements.toString()})(${JSON.stringify(locator)}, document, ${readBrowserElementName.toString()}, ${readBrowserElementRole.toString()})`;
}
