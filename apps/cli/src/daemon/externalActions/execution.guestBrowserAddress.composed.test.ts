import { afterEach, expect, it, vi } from 'vitest';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { createBrowserDaemonRuntimeActionExecutor } from '../browser/actions/runtimeActionExecutor';
import type { BrowserAutomationRoutes } from '../browser/automation/routes';
import { onAnotherPersonsMachine } from './anotherPersonsMachine.testkit';

afterEach(() => { vi.restoreAllMocks(); resetServerFeaturesClientForTests(); });

const navigation = (url: string) => ({ v: 1, automationRequestId: 'navigation', browserSessionId: 'own-browser', viewId: 'view',
  navigationGeneration: 0, requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'guest-agent' }, actionKind: 'navigate', payload: { url }, timeoutMs: 30_000 });

/** The person signs the Action themselves, without any Session: the Home sees no address and hands the call to this Machine. */
it.each(['use', 'manage'] as const)('decides a signed navigation on another person\'s computer by its address (%s)', async role => {
  const opened: string[] = [];
  // The browser itself is the boundary.
  const automation = { dispatch: async (_actionId: string, input: { payload: { url: string } }) => {
    opened.push(input.payload.url);
    return { v: 1, status: 'succeeded', automationRequestId: 'navigation', durationMs: 1, adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: false,
      navigationGenerationBefore: 0, navigationGenerationAfter: 1, controlEpochBefore: 0, controlEpochAfter: 0 };
  } } as unknown as BrowserAutomationRoutes;
  await onAnotherPersonsMachine({ mode: 'plain', ask: async () => ({ request: {}, header: {} }), signedActionIds: ['browser.automation.navigate'],
    runtimeActionExecute: createBrowserDaemonRuntimeActionExecutor({ automation, featureGate: { isEnabled: () => true, refresh: async () => {} } }),
  }, async machine => {
    const navigate = async (url: string) => await machine.deliver(await machine.sealAction('browser.automation.navigate', navigation(url), role));
    const privileged = ['file:///owner/private.txt', 'view-source:file:///owner/private.txt', 'chrome://version/'];
    for (const url of privileged) {
      const answer = await navigate(url);
      if (role === 'use') expect(answer, JSON.stringify(answer)).toMatchObject({ ok: false, errorCode: 'access_denied' });
    }
    expect(opened).toEqual(role === 'use' ? [] : privileged);
    const pages = ['https://example.test/', 'about:blank'];
    for (const url of pages) { const answer = await navigate(url); expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true }); }
    expect(opened).toEqual(role === 'use' ? pages : [...privileged, ...pages]);
  });
}, 120_000);
