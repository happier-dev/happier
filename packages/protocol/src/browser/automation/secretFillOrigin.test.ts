import { describe, expect, it } from 'vitest';
import { z } from '../../zodRuntimePolicy.js';
import { SecretFillScopeV1Schema } from '../../computer/v1.js';
import { BrowserFocusedCredentialTargetV1Schema } from '../context/v1.js';
import { BrowserAutomationSecretFillRequestV1Schema } from './v1.js';

const olderBrowserFill = z.extend(SecretFillScopeV1Schema, {
  ...BrowserFocusedCredentialTargetV1Schema.shape,
  submit: z.optional(z.strictObject({ controlId: z.string(), locator: z.string(), label: z.string(), consequence: z.string() })),
});
const field = {
  serverId: 'home', machineId: 'computer', purpose: 'Workflow',
  browserSessionId: 'browser', viewId: 'view', tabId: 'tab', origin: 'https://example.test',
  frameId: 'frame', documentId: 'document', navigationGeneration: 1,
  field: { fieldId: 'field', focusId: 'field', locator: '#password' },
};
const run = {
  ...field,
  executionOrigin: { kind: 'run', runId: 'run', invocationRecordId: 'invocation' },
  savedSecretReference: { ref: 'a-secret' },
};
const session = { ...field, sessionId: 'coding-session' };

describe('confidential Browser fill execution origin', () => {
  it('still reads stored Session operands', () => {
    expect(BrowserAutomationSecretFillRequestV1Schema.parse(olderBrowserFill.parse(session))).toEqual(session);
  });

  it('fails closed in an older strict reader and never accepts a mixed origin', () => {
    expect(BrowserAutomationSecretFillRequestV1Schema.parse(run)).toEqual(run);
    expect(olderBrowserFill.safeParse(run).success).toBe(false);
    const mixed = { ...run, sessionId: session.sessionId };
    expect(olderBrowserFill.safeParse(mixed).success).toBe(false);
    expect(BrowserAutomationSecretFillRequestV1Schema.safeParse(mixed).success).toBe(false);
  });
});
