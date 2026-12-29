import { normalizeBrowserAutomationLocator } from '@happier-dev/protocol/browser/automation/locators';
import type { JsonObject } from '@happier-dev/protocol/json/strictJsonValue';

export type WorkflowControlKind = 'button' | 'link' | 'field' | 'checkbox' | 'choice' | 'list' | 'tab' | 'heading' | 'menuItem'
    | 'picture' | 'text' | 'testId' | 'selector' | 'other';

const ROLE_KINDS: Readonly<Record<string, WorkflowControlKind>> = {
    button: 'button', link: 'link', textbox: 'field', searchbox: 'field', spinbutton: 'field', checkbox: 'checkbox', switch: 'checkbox',
    radio: 'choice', option: 'choice', combobox: 'list', listbox: 'list', tab: 'tab', heading: 'heading',
    menuitem: 'menuItem', menuitemcheckbox: 'menuItem', menuitemradio: 'menuItem', img: 'picture',
};

/** A control as a person knows it. `name` is null when the step points at it only by something in the page's code. */
export type WorkflowControlWords = Readonly<{ kind: WorkflowControlKind; name: string | null; context: string | null; raw: string }>;

export function describeWorkflowLocator(locator: string | JsonObject): WorkflowControlWords {
    const raw = typeof locator === 'string' ? locator : JSON.stringify(locator);
    const parsed = normalizeBrowserAutomationLocator({ locator });
    switch (parsed?.strategy) {
        case 'role': return { kind: ROLE_KINDS[parsed.role] ?? 'other', name: parsed.name?.trim() || null, context: parsed.context?.trim() || null, raw };
        case 'text': return { kind: 'text', name: parsed.text, context: null, raw };
        case 'testid': return { kind: 'testId', name: null, context: null, raw: parsed.testId };
        case 'css': case 'read-only': return { kind: 'selector', name: null, context: null, raw: parsed.selector };
        default: return { kind: 'other', name: null, context: null, raw };
    }
}
