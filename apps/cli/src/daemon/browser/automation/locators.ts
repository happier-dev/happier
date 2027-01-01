import { BROWSER_LOCATOR_READERS_RUNTIME, resolveBrowserLocatorElements, resolveBrowserPointerTarget, type BrowserAutomationTargetMode, type ParsedLocator } from '@happier-dev/protocol/browser/automation/locators';

/** Shared page-realm label extraction; response owners apply their wire projection afterwards. */
export function synthesizeLocatorNameExpression(element: string): string {
  return `(() => { ${BROWSER_LOCATOR_READERS_RUNTIME} return readName(${element}); })()`;
}

/** The wait read observes the first match, including read-only positions. */
export function synthesizeFirstLocatorReadExpression(locator: ParsedLocator): string {
  return `(${synthesizeLocatorElementsExpression(locator, true)}[0] || null)`;
}

export function synthesizeLocatorElementsExpression(locator: ParsedLocator, allowReadOnly = false): string {
  return `(() => { ${BROWSER_LOCATOR_READERS_RUNTIME} return (${resolveBrowserLocatorElements.toString()})(${JSON.stringify(locator)}, document, readName, readRole, newContextReader(), ${allowReadOnly}); })()`;
}

/** Shared page expression for command targets, including protected snapshot identities. */
export function synthesizeLocatorTargetExpression(locator: ParsedLocator, mode: BrowserAutomationTargetMode): string {
  return `(${resolveBrowserPointerTarget.toString()})(
    ${synthesizeLocatorElementsExpression(locator)}, el => getComputedStyle(el).visibility, ${JSON.stringify(mode)},
    ${JSON.stringify(locator)})`;
}

/** What the page functions below read; this package has no browser types. */
type PageElement = Readonly<{
  shadowRoot: Readonly<{ elementFromPoint?(x: number, y: number): PageElement | null }> | null;
  assignedSlot: PageElement | null;
  parentElement: PageElement | null;
  control?: PageElement | null;
  getRootNode(): Readonly<{ host?: PageElement }>;
  matches(selector: string): boolean;
}>;

/** The native hit is retargeted to the host at each open shadow boundary. */
function readBrowserHit(document: Readonly<{ elementFromPoint(x: number, y: number): PageElement | null }>, x: number, y: number): PageElement | null {
  let hit = document.elementFromPoint(x, y);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint?.(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  return hit;
}

export function synthesizeBrowserHitExpression(x: string, y: string): string {
  return `(${readBrowserHit.toString()})(document, ${x}, ${y})`;
}

function hitNamesClickTarget(hit: PageElement | null, target: PageElement, activatesLabel: boolean): boolean {
  // Interactive content inside a label receives its own click without activating the label's control.
  const interactive = 'a[href],audio[controls],button,details,embed,iframe,img[usemap],input,label,select,textarea,video[controls]';
  for (let element: PageElement | null = hit; element; element = element.assignedSlot ?? element.parentElement ?? element.getRootNode().host ?? null) {
    if (element === target) return true;
    if (activatesLabel && element.matches('label') && element.control === target) return true;
    if (activatesLabel && element.matches(interactive)) activatesLabel = false;
  }
  return false;
}

export function synthesizeBrowserClickHitCheck(x: string, y: string, activatesLabel: boolean): string {
  return `(${hitNamesClickTarget.toString()})(${synthesizeBrowserHitExpression(x, y)}, el, ${activatesLabel})`;
}
