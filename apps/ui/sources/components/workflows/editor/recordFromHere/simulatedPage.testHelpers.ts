import { BrowserAutomationActionRequestV1Schema, BrowserAutomationActionResultV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { BrowserDiagnosticsElementPickerResultV1Schema } from '@happier-dev/protocol/browser/diagnostics/v1';

type Field = { name: string; value: string; secret?: true };
/** The page behind the Browser Actions: what stands on it, and what it does when it is pressed. */
export function simulatePage() {
  const page = {
    lines: ['Rename', 'Dining out'], fields: [{ name: 'Name', value: '' }, { name: 'Password', value: '', secret: true }] as Field[], focused: null as Field | null,
    at: { 10: { locator: 'role=button[name="Save"]', name: 'Save' }, 20: { locator: 'label=Name', name: 'Name' }, 30: { locator: 'label=Password', name: 'Password' },
      40: { locator: 'read-only=div > span', name: '' } } as Record<number, { locator: string; name: string }>,
    onTap: (_locator: string | null) => {}, tapStatus: 'succeeded', requests: [] as { actionId: string; payload: Record<string, unknown> }[], generation: 1, away: false,
  };
  const execute = async (actionId: string, input: Record<string, unknown>) => {
    if (page.away) throw new Error('connection lost');
    if (actionId === 'browser.diagnostics.elementPicker.start') {
      const found = page.at[(input.point as { x: number }).x];
      return { ok: true as const, result: BrowserDiagnosticsElementPickerResultV1Schema.parse({ v: 1, pickerRequestId: input.pickerRequestId, viewId: input.viewId,
        navigationGeneration: input.navigationGeneration, tier: 'cdp', status: found ? 'selected' : 'cancelled', audited: true,
        ...(found ? { selectorPath: found.locator, ...(found.name ? { accessibleName: found.name } : {}) } : {}) }) };
    }
    const request = BrowserAutomationActionRequestV1Schema.parse(input);
    const payload = request.payload as Record<string, unknown>;
    page.requests.push({ actionId, payload });
    const answer = (extra: Record<string, unknown> = {}) => ({ ok: true as const, result: BrowserAutomationActionResultV1Schema.parse({ v: 1, automationRequestId: request.automationRequestId, status: 'succeeded',
      durationMs: 1, adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: true, navigationGenerationBefore: request.navigationGeneration, navigationGenerationAfter: page.generation,
      controlEpochBefore: 0, controlEpochAfter: 0, ...extra }) });
    const locator = typeof payload.locator === 'string' ? payload.locator : null;
    if (actionId === 'browser.automation.waitFor') return answer({ resultSummary: { text: page.lines.join('\n') } });
    if (actionId === 'browser.automation.check') {
      const expect_ = payload.expect as { kind: string; value?: string };
      if (expect_.kind === 'visible') { const met = page.lines.includes(locator!.slice('text='.length)); return answer({ check: { met, expected: 'visible', observed: met ? 'visible' : 'nothing' } }); }
      const field = locator === ':focus' ? page.focused : page.fields.find(({ name }) => `label=${name}` === locator);
      if (field?.secret) return answer({ check: { met: false, expected: 'a value', observed: 'a protected value', reason: 'protected element' } });
      return answer({ check: field && field.value === expect_.value ? { met: true, expected: expect_.value, observed: field.value } : { met: false, expected: expect_.value ?? '', observed: field?.value ?? '', reason: 'the value was different' } });
    }
    if (actionId === 'browser.automation.tap' && page.tapStatus !== 'succeeded') return answer({ status: page.tapStatus });
    page.focused = page.fields.find(({ name }) => `label=${name}` === locator) ?? null;
    page.onTap(locator);
    return answer();
  };
  return { page, execute };
}
