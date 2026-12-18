// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { freezeRegistryWorkflowV1 } from '@happier-dev/protocol/registries';
import { freezePublishedDesignTemplateV1 } from '../../../../packages/plugins/design/src/artifacts/publishedDesignContentV1';

import { renderCommunityListingMarkdown } from '../../../ui/sources/components/store/catalog/communityListingMarkdown.ts';
import { mountCommunityPayloadPreview } from './storeCommunityPreview.js';

describe('renderCommunityListingMarkdown', () => {
  it('projects canonical tilde code fences without enabling listing images', () => {
    const html = renderCommunityListingMarkdown([
      '~~~ts',
      'const deployment = "safe";',
      '~~~',
      '',
      '![Remote preview](https://images.example.test/preview.png)',
    ].join('\n'));

    expect(html).toContain('<pre><code>const deployment = &quot;safe&quot;;</code></pre>');
    expect(html).not.toContain('<img');
  });

  it('renders rich Markdown safely while neutralizing raw HTML and unsafe URLs', () => {
    const md = [
      '## Release checklist',
      '',
      'Use **bold**, *italic*, `code`, and [docs](https://docs.happier.dev/store).',
      '',
      '- First item',
      '- Second item',
      '',
      '<script>alert(1)</script><img src=x onerror=alert(2)>',
      '<option>Continue</option>',
      '[bad](javascript:alert(3))',
    ].join('\n');

    const html = renderCommunityListingMarkdown(md);
    expect(html).toContain('<h3>Release checklist</h3>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>italic</em>');
    expect(html).toContain('<code>code</code>');
    expect(html).toContain('href="https://docs.happier.dev/store"');
    expect(html).toContain('<ul><li>First item</li><li>Second item</li></ul>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;option&gt;Continue&lt;/option&gt;');
    expect(html).not.toContain('javascript:');
  });
});

// jsdom lays nothing out, so the browser's size observer has nothing to report.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

describe('mountCommunityPayloadPreview', () => {
  it('mounts the shared Workflow viewer from a live Community version payload', async () => {
    const payload = freezeRegistryWorkflowV1({
      version: '3',
      definition: {
        version: 1,
        inputs: [],
        defaults: {},
        blocks: [{
          kind: 'wait',
          id: 'approve',
          name: 'Confirm production deploy',
          document: { text: 'Ship it?', references: [], attachments: [] },
        }],
      },
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onRefusal = vi.fn();
    const dispose = await mountCommunityPayloadPreview({
      container: host,
      item: { slug: 'item-community-deploy-flow', title: 'Deploy flow', version: '3', kind: 'workflow' },
      readPayload: async () => ({
        summary: { sourceId: 'builtin:happier-community', kind: 'workflow', itemId: 'deploy-flow', title: 'Deploy flow', version: '3' },
        payload,
        fetchedAt: 1,
      }),
      onRefusal,
    });
    try {
      expect(onRefusal).not.toHaveBeenCalled();
      expect(host.textContent).toContain('Confirm production deploy');
    } finally {
      dispose();
      host.remove();
    }
  }, 30_000);

  it('mounts the shared Design preview viewer from a live Community version payload', async () => {
    window.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const work = {
      v: 1,
      kind: 'design_work.v1',
      roots: ['frame'],
      nodes: { frame: { kind: 'frame', title: 'Hero Card', children: [] } },
      frames: {
        frame: {
          frameId: 'frame',
          frameRevision: 1,
          stylesheet: '',
          styles: {},
          layerTree: {
            roots: ['heading'],
            nodes: {
              heading: { kind: 'element', namespace: 'html', tag: 'h1', attributes: {}, styles: {}, children: ['copy'] },
              copy: { kind: 'text', text: 'Live Community Design' },
            },
          },
        },
      },
      viewports: [],
      themeModes: [],
      assets: [],
    };
    const bytes = freezePublishedDesignTemplateV1(work, undefined);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onRefusal = vi.fn();
    const dispose = await mountCommunityPayloadPreview({
      container: host,
      item: { slug: 'item-community-hero-kit', title: 'Hero Kit', version: '1', kind: 'designTemplate' },
      readPayload: async () => ({
        summary: { sourceId: 'builtin:happier-community', kind: 'designTemplate', itemId: 'hero-kit', title: 'Hero Kit', version: '1' },
        payload: { kind: 'designTemplate', version: '1', contentBase64: encodeBase64(bytes) },
        fetchedAt: 1,
      }),
      onRefusal,
    });
    try {
      expect(onRefusal).not.toHaveBeenCalled();
      expect(host.querySelector('.design-preview')).not.toBeNull();
      expect(host.textContent).toContain('Hero Card');
    } finally {
      dispose();
      host.remove();
    }
  }, 30_000);

  it('refuses content before mounting when the version endpoint returns restricted', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onRefusal = vi.fn();
    const dispose = await mountCommunityPayloadPreview({
      container: host,
      item: { slug: 'item-community-deploy-flow', title: 'Deploy flow', version: '3', kind: 'workflow' },
      readPayload: async () => ({ status: 'restricted', reason: 'Under review' }),
      onRefusal,
    });
    try {
      expect(onRefusal).toHaveBeenCalledWith({ status: 'restricted', reason: 'Under review' });
      expect(host.children.length).toBe(0);
    } finally {
      dispose();
      host.remove();
    }
  });
});
