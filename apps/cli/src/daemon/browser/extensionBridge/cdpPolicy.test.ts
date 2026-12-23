import { describe, expect, it } from 'vitest';
import { evaluateExtensionCdpPolicy, isAllowedExtensionNavigationUrl } from '@happier-dev/protocol/browser/policy/extensionCdpPolicy';

import {
  assertAllowedExtensionNavigationUrl,
  assertExtensionCdpCommandAllowed,
  CdpPolicyViolationError,
} from './cdpPolicy';

describe('extensionBridge cdpPolicy', () => {
  describe('CDP method blocklist', () => {
    it.each([
      'Browser.close',
      'Browser.getVersion',
      'Browser.setDownloadBehavior',
      'Target.createTarget',
      'Target.attachToTarget',
      'Target.closeTarget',
      'Target.getTargets',
      'Target.setDiscoverTargets',
      'SystemInfo.getInfo',
      'SystemInfo.getProcessInfo',
      'Network.getCookies',
      'Network.getAllCookies',
      'Storage.getCookies',
    ])('unconditionally blocks %s with cdp_method_blocked', (method) => {
      const decision = evaluateExtensionCdpPolicy({ method });
      expect(decision.allowed).toBe(false);
      if (!decision.allowed) {
        expect(decision.code).toBe('cdp_method_blocked');
      }

      expect(() => assertExtensionCdpCommandAllowed({ method })).toThrowError(CdpPolicyViolationError);
      try {
        assertExtensionCdpCommandAllowed({ method });
      } catch (error) {
        expect(error).toBeInstanceOf(CdpPolicyViolationError);
        expect((error as CdpPolicyViolationError).code).toBe('cdp_method_blocked');
      }
    });

    it('rejects empty or malformed method names fail-closed', () => {
      for (const method of ['', '   ', 'Page', '.navigate', 'Page.', 'Page. getFrameTree']) {
        const decision = evaluateExtensionCdpPolicy({ method });
        expect(decision.allowed).toBe(false);
        if (!decision.allowed) {
          expect(decision.code).toBe('cdp_method_blocked');
        }
      }
    });

    it.each([
      { method: 'Page.captureScreenshot', params: { format: 'png' } },
      { method: 'DOMSnapshot.captureSnapshot', params: { computedStyles: [] } },
      { method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x: 10, y: 20 } },
      { method: 'Runtime.evaluate', params: { expression: '1 + 1' } },
      { method: 'Emulation.setFocusEmulationEnabled', params: { enabled: true } },
      { method: 'Network.enable', params: {} },
    ])('allows safe page-scoped CDP method $method', (command) => {
      expect(evaluateExtensionCdpPolicy(command)).toEqual({ allowed: true });
      expect(() => assertExtensionCdpCommandAllowed(command)).not.toThrow();
    });
  });

  describe('URL scheme allowlist', () => {
    it.each([
      'http://localhost:3000/dashboard',
      'https://example.com/app?tab=1#section',
      'HTTP://EXAMPLE.COM',
      'about:blank',
      '  about:blank  ',
    ])('allows %s for navigation and Page.navigate', (url) => {
      expect(isAllowedExtensionNavigationUrl(url)).toBe(true);
      expect(() => assertAllowedExtensionNavigationUrl(url)).not.toThrow();
      expect(evaluateExtensionCdpPolicy({ method: 'Page.navigate', params: { url } })).toEqual({
        allowed: true,
      });
    });

    it.each([
      'file:///etc/hosts',
      'chrome://settings',
      'chrome-extension://abcdefghijklmnop/popup.html',
      'edge://settings',
      'brave://wallet',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'blob:https://example.com/1234',
      'view-source:https://example.com',
      'about:srcdoc',
      'about:config',
      'ftp://example.com/file.txt',
      '',
      'not a valid url',
    ])('blocks %s with url_scheme_blocked', (url) => {
      expect(isAllowedExtensionNavigationUrl(url)).toBe(false);
      expect(() => assertAllowedExtensionNavigationUrl(url)).toThrowError(CdpPolicyViolationError);

      const decision = evaluateExtensionCdpPolicy({ method: 'Page.navigate', params: { url } });
      expect(decision.allowed).toBe(false);
      if (!decision.allowed) {
        expect(decision.code).toBe('url_scheme_blocked');
      }
    });

    it('blocks Page.navigate when url param is missing or non-string', () => {
      for (const params of [undefined, {}, { url: 123 }, { url: null }]) {
        const decision = evaluateExtensionCdpPolicy({
          method: 'Page.navigate',
          params: params as Record<string, unknown> | undefined,
        });
        expect(decision.allowed).toBe(false);
        if (!decision.allowed) {
          expect(decision.code).toBe('url_scheme_blocked');
        }
      }
    });
  });
});
