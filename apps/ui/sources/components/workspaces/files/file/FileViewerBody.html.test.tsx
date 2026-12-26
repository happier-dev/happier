import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installHostedHtmlSandbox } from '@/dev/testkit/harness/hostedHtmlSandbox';
import { resolveFileViewerKind } from '@/scm/utils/filePresentation';

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock();
});

import { FileViewerBody } from './FileViewerBody';

const platform = Platform.OS;
afterEach(() => {
  Object.defineProperty(Platform, 'OS', {
    configurable: true,
    value: platform,
  });
  vi.unstubAllGlobals();
});

const html = '<h1>Agent report</h1><script>document.title = "ran"</script>';

let sandbox: ReturnType<typeof installHostedHtmlSandbox>;

async function renderHtmlBody(heldText: string | null) {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  sandbox = installHostedHtmlSandbox();
  return renderScreen(
    <FileViewerBody
      viewer={resolveFileViewerKind({ path: 'reports/index.html' })}
      title="index.html"
      source={{ kind: 'unavailable' } as never}
      heldText={heldText}
      isActive
      findSurfaceId="find"
      testID="file-viewer-body"
    />,
    sandbox.renderOptions,
  );
}

describe('FileViewerBody HTML preview', () => {
  it('hands the held HTML only to an opaque sandbox page, as Artifacts do', async () => {
    const screen = await renderHtmlBody(html);
    const { frame, received } = await sandbox.open(screen.root, 'file-viewer-body:htmlPreview');
    // Scripts run, but in an opaque origin: no Happier storage, cookies or credentials.
    expect(frame.props).toMatchObject({ sandbox: 'allow-scripts', referrerPolicy: 'no-referrer', title: 'index.html' });
    const page = new URL(frame.props.src);
    expect(`${page.origin}${page.pathname}`).toBe('https://app.example.test/mcp-app-sandbox.html');
    // The file's content never enters the frame's address; only the ready sandbox page receives it.
    expect(frame.props.src).not.toContain('Agent');
    expect(received).toMatchObject({ mode: 'hosted-html', sandbox: 'allow-scripts', title: 'index.html' });
    expect(received.html).toContain('<h1>Agent report</h1>');
    expect(received.html).toContain('connect-src data:;');
  });

  it('shows the failure state, not an empty frame, when the guest fails', async () => {
    const screen = await renderHtmlBody(html);
    const { frame } = await sandbox.open(screen.root, 'file-viewer-body:htmlPreview');
    await act(async () => { frame.props.onError(); });
    expect(
      screen.findByTestId('file-viewer-body:htmlPreviewFailed'),
    ).not.toBeNull();
    expect(screen.tree.root.findAllByType('iframe')).toHaveLength(0);
  });
});
