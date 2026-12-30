import { describe, expect, it } from 'vitest';
import * as browserCapabilitiesModule from './browserCapabilities.js';

type BrowserCapabilitiesModule = typeof import('./browserCapabilities.js');

async function loadBrowserCapabilitiesModule(): Promise<BrowserCapabilitiesModule> {
  return browserCapabilitiesModule;
}

describe('browser capabilities payload', () => {
  it('defaults browser target support to disabled and empty', async () => {
    const mod = await loadBrowserCapabilitiesModule();

    const result = mod?.BrowserCapabilitiesSchema.safeParse({});

    expect(result?.success).toBe(true);
    if (result?.success) {
      expect(result.data.viewTargets.enabled).toBe(false);
      expect(result.data.viewTargets.supportedTargetKinds).toEqual([]);
      expect(result.data.internal.enabled).toBe(false);
      expect(result.data.sidecar.enabled).toBe(false);
      expect(result.data.diagnostics.enabled).toBe(false);
      expect(result.data.diagnostics.bodyCapture).toBe('unavailable');
      expect(result.data.context.enabled).toBe(false);
      expect(result.data.context.supportedContextKinds).toEqual([]);
      expect(result.data.context.text).toEqual({});
      expect(result.data.automation.enabled).toBe(false);
      expect(result.data.automation.injectedPage.available).toBe(false);
      expect(result.data.automation.eval.enabled).toBe(false);
      expect(result.data.automation.timeline.maxEntriesPerView).toBe(500);
      expect(result.data.recording.enabled).toBe(false);
      expect(result.data.recording.supportedCaptureKinds).toEqual([]);
      expect(result.data.recording.attachmentsEnabled).toBe(false);
      expect(result.data.recording).not.toHaveProperty('maxDurationMs');
      expect(result.data.recording).not.toHaveProperty('maxBytes');
      expect(result.data.recording).toHaveProperty('cursorOverlaySupported', false);
      expect(result.data.recording.maxFps).toBe(12);
    }
  });

  it('accepts known browser view target kinds only', async () => {
    const mod = await loadBrowserCapabilitiesModule();

    const result = mod?.BrowserCapabilitiesSchema.safeParse({
      viewTargets: {
        enabled: true,
        supportedTargetKinds: ['localServicePreview', 'externalUrl'],
      },
    });

    expect(result?.success).toBe(true);

    const unknown = mod?.BrowserCapabilitiesSchema.safeParse({
      viewTargets: {
        enabled: true,
        supportedTargetKinds: ['rawCdp', 'externalUrl'],
      },
    });

    // Left out, not refused: a newer Home's new kind must not make the whole Home unreadable.
    expect(unknown?.data?.viewTargets.supportedTargetKinds).toEqual(['externalUrl']);
  });

  it('ignores future top-level browser capability sections without rejecting the feature payload', async () => {
    const mod = await loadBrowserCapabilitiesModule();

    const result = mod?.BrowserCapabilitiesSchema.safeParse({
      viewTargets: {
        enabled: true,
        supportedTargetKinds: ['externalUrl'],
      },
      futureCapturePipeline: {
        enabled: true,
      },
    });

    expect(result?.success).toBe(true);
    if (result?.success) {
      expect(result.data.viewTargets.enabled).toBe(true);
      expect(result.data.viewTargets.supportedTargetKinds).toEqual(['externalUrl']);
      expect(result.data).not.toHaveProperty('futureCapturePipeline');
    }
  });

  it('parses diagnostics and context details as capabilities, not gates', async () => {
    const mod = await loadBrowserCapabilitiesModule();

    const result = mod?.BrowserCapabilitiesSchema.safeParse({
      diagnostics: {
        enabled: true,
        available: true,
        supportedFamilies: ['console', 'network', 'proxyTunnel'],
        supportedFidelities: ['previewProxy', 'injectedPage'],
        retention: {
          consoleEntriesPerView: 1000,
          networkEntriesPerView: 500,
          maxBytesPerView: 8_388_608,
          maxBatchIntervalMs: 100,
        },
        bodyCapture: 'unavailable',
        payloadCapture: 'unavailable',
      },
      context: {
        enabled: true,
        available: true,
        supportedContextKinds: ['browserPageReference', 'browserScreenshot', 'browserNetworkSummary'],
        screenshot: {
          supported: true,
          requiresAttachmentUploads: true,
          maxWidth: 1920,
          maxHeight: 1080,
          maxBytes: 5_000_000,
        },
        text: {
          maxSelectionChars: 2048,
          maxSummaryChars: 8192,
        },
        disabledReasons: [],
      },
    });

    expect(result?.success).toBe(true);
    if (result?.success) {
      expect(result.data.diagnostics.supportedFamilies).toEqual(['console', 'network', 'proxyTunnel']);
      expect(result.data.diagnostics.bodyCapture).toBe('unavailable');
      expect(result.data.context.screenshot.requiresAttachmentUploads).toBe(true);
    }
  });

  it('parses automation details as capability facts, not feature gates', async () => {
    const mod = await loadBrowserCapabilitiesModule();
    const capabilityVersion = `1.0.0-private.${'build'.repeat(20)}`;

    const result = mod?.BrowserCapabilitiesSchema.safeParse({
      automation: {
        enabled: true,
        available: true,
        supportedActions: ['snapshot', 'click', 'type', 'waitFor'],
        supportedFidelities: ['nativeWebView', 'injectedPage'],
        supportedAdapterKinds: ['localPreview'],
        maxActionTimeoutMs: 15_000,
        timeline: {
          maxEntriesPerView: 250,
          retentionMs: 300_000,
        },
        injectedPage: {
          enabled: true,
          available: true,
          capabilityVersion,
        },
        eval: {
          enabled: false,
          available: false,
          requiresDiagnosticsInteraction: true,
        },
      },
    });

    expect(result?.success).toBe(true);
    if (result?.success) {
      expect(result.data.automation.supportedActions).toEqual(['snapshot', 'click', 'type', 'waitFor']);
      expect(result.data.automation.injectedPage.capabilityVersion).toBe(capabilityVersion);
      expect(result.data.automation.eval.requiresDiagnosticsInteraction).toBe(true);
    }
  });

  it('retains normalized recording MIME types longer than 128 characters', () => {
    // RFC 6838 §4.2 allows a subtype up to 127 characters; this vendor subtype has 124.
    const mimeType = `application/vnd.${'a'.repeat(120)}`;
    const parsed = browserCapabilitiesModule.BrowserCapabilitiesSchema.parse({
      recording: { supportedMimeTypes: [`  ${mimeType}  `, 'video/webm'] },
    });

    expect(parsed.recording.supportedMimeTypes).toEqual([mimeType, 'video/webm']);
  });

  it('rejects an empty recording MIME type after trimming', () => {
    const parsed = browserCapabilitiesModule.BrowserRecordingCapabilitiesSchema.safeParse({
      supportedMimeTypes: [' \n\t '],
    });

    expect(parsed.success).toBe(false);
  });

  it('parses recording details as fail-closed capabilities, not gates or transport bytes', async () => {
    const mod = await loadBrowserCapabilitiesModule();

    const result = mod?.BrowserCapabilitiesSchema.safeParse({
      recording: {
        enabled: true,
        attachmentsEnabled: true,
        available: true,
        supportedCaptureKinds: ['cdpScreencast', 'streamFrameCapture'],
        supportedMimeTypes: ['video/webm', 'video/mp4'],
        supportedAdapterKinds: ['chromiumSidecar', 'streamedBrowserSurface'],
        maxFps: 12,
        audioSupported: false,
        cursorOverlaySupported: true,
        actionTimelineChaptersSupported: true,
        supportedRetentionClasses: ['preSend', 'attached'],
        disabledReasons: [],
      },
    });

    expect(result?.success).toBe(true);
    if (result?.success) {
      expect(result.data.recording.supportedCaptureKinds).toEqual(['cdpScreencast', 'streamFrameCapture']);
      expect(result.data.recording).not.toHaveProperty('maxBytes');
      expect(JSON.stringify(result.data.recording)).not.toContain('base64');
    }
  });
});
