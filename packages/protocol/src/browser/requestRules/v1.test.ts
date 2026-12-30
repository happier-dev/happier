import { describe, expect, it } from 'vitest';
import { BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS } from '../../actions/specs/browser.js';

describe('prepared Browser answers Action', () => {
  const valid = {
    browserSessionId: 'ledger-run',
    rules: { v: 1, services: [
      { id: 'quotes', name: 'Quotes', origins: ['https://*.quotes.test'], mode: 'answers',
        answers: [{ method: 'GET', path: '/quote', status: 200, headers: {},
          body: { encoding: 'utf8', data: '{"total":12}' } }], recordingFile: 'fixtures/quotes.har' },
      { id: 'billing', name: 'Billing', origins: ['https://billing.test:8443'], mode: 'block' },
    ] },
  };

  it('accepts a Workspace fixture and refuses two services claiming the same normalized origin', () => {
    const schema = Reflect.get(BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS, 'browser.requestRules.set');
    expect(schema?.safeParse(valid).success).toBe(true);
    expect(schema.safeParse({ ...valid, rules: { ...valid.rules, services: [
      ...valid.rules.services,
      { id: 'duplicate', name: 'Duplicate', origins: ['https://BILLING.test:8443'], mode: 'passThrough' },
    ] } }).success).toBe(false);
  });
  it('accepts unanswered pass only on a service with answers mode', () => {
    const schema = Reflect.get(BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS, 'browser.requestRules.set');
    const parse = (mode: string) => schema.safeParse({ ...valid, rules: { ...valid.rules, services: [
      { ...valid.rules.services[0], mode, unanswered: 'pass' },
    ] } });
    expect(parse('answers')).toMatchObject({ success: true, data: { rules: { services: [{ unanswered: 'pass' }] } } });
    for (const mode of ['block', 'passThrough']) {
      expect(parse(mode)).toMatchObject({ success: false, error: {
        issues: expect.arrayContaining([expect.objectContaining({ path: ['rules', 'services', 0, 'unanswered'] })]),
      } });
    }
  });
});
