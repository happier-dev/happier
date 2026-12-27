// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { freezeWave2StoreArtifactContentV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { freezeRegistryWorkflowV1 } from '@happier-dev/protocol/registries';
import { freezePublishedDesignSystemV1, freezePublishedDesignTemplateV1 } from '../../../../packages/plugins/design/src/artifacts/publishedDesignContentV1';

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
  it.each([
    { scenario: 'with frontmatter', frontmatter: '---\nname: garden-notes\ndescription: Organize garden notes\n---\n\n' },
    { scenario: 'without frontmatter', frontmatter: '' },
  ])('discloses a published Skill $scenario as readable text with every bundled file named', async ({ frontmatter }) => {
    const encodeText = (text) => encodeBase64(new TextEncoder().encode(text));
    const skillMd = frontmatter + 'Use the label meadow for new garden notes.';
    const notes = 'Group notes by season.\nKeep the original dates.';
    const image = Uint8Array.of(0xff, 0x00, 0xfe, 0x01);
    const imageBytes = encodeBase64(image);
    const header = { v: 1, kind: 'prompt_bundle.v2', title: 'Garden notes', bundleSchemaId: 'skills.skill_md_v1' };
    const frozen = freezeWave2StoreArtifactContentV1('promptBundle', {
      header,
      body: JSON.stringify({
        v: 1,
        createdAtMs: 1,
        updatedAtMs: 1,
        entries: [
          { path: 'SKILL.md', contentKind: 'utf8', contentBase64: encodeText(skillMd) },
          { path: 'references/notes.md', contentKind: 'utf8', contentBase64: encodeText(notes) },
          { path: 'assets/garden.png', contentKind: 'binary', contentBase64: imageBytes },
        ],
      }),
    });
    expect(frozen).not.toBeNull();

    const host = document.createElement('div');
    const dispose = await mountCommunityPayloadPreview({
      container: host,
      item: { slug: 'item-community-garden-notes', title: 'Garden notes', version: '1', kind: 'promptBundle' },
      readPayload: async () => ({
        payload: { kind: 'promptBundle', version: '1', artifactKind: header.kind, ...frozen },
      }),
    });
    try {
      const disclosure = host.querySelector('details');
      disclosure.open = true;
      const text = disclosure.querySelector('pre').textContent;
      expect(text).toContain(skillMd);
      expect(text).toContain(notes);
      expect(text).toContain('references/notes.md');
      expect(text).toContain('assets/garden.png');
      expect(text).not.toContain(imageBytes);
      expect(text).not.toContain(new TextDecoder().decode(image));
      expect(text).not.toContain('contentBase64');
    } finally {
      dispose();
    }
  });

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

  it('opens the exact published Design System and inspects its dark specimen tokens', async () => {
    const bytes = freezePublishedDesignSystemV1({
      v: 1, kind: 'design_system.v1',
      designMarkdown: '## Layout\nAllow room for the title.',
      tokenModes: [
        { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-accent': '#234567' } },
        { id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-accent': '#abcdef' } },
      ],
      provenance: [], specimens: [], assets: [],
    }, undefined);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const dispose = await mountCommunityPayloadPreview({
      container: host,
      item: { slug: 'item-community-night-sky', title: 'Night Sky', version: '1', kind: 'designSystem' },
      readPayload: async () => ({
        summary: { sourceId: 'builtin:happier-community', kind: 'designSystem', itemId: 'night-sky', title: 'Night Sky', version: '1' },
        payload: { kind: 'designSystem', state: 'published', version: '1', contentBase64: encodeBase64(bytes) },
        fetchedAt: 1,
      }),
    });
    try {
      const tab = label => Array.from(host.querySelectorAll('button[role="tab"]'))
        .find(button => button.textContent.trim() === label);
      await vi.waitFor(() => expect(tab('Tokens')).toBeDefined());
      tab('Tokens').click();
      tab('Dark').click();
      await vi.waitFor(() => expect(host.textContent).toContain('#abcdef'));
      expect(host.textContent).not.toContain('#234567');
      expect(host.querySelector('button[aria-label="Back"]')).toBeNull();
      expect(host.textContent).not.toContain('Save design system');
      Array.from(host.querySelectorAll('button[role="tab"]'))
        .find(button => /^Soul/u.test(button.textContent.trim())).click();
      await vi.waitFor(() => expect(host.textContent).toContain('Allow room for the title.'));
      expect(host.textContent).not.toContain('from undefined');
    } finally {
      dispose();
      host.remove();
    }
  }, 30_000);

  it('shows the named images from the exact Asset Pack and can reveal the rest', async () => {
    const contentBase64 = encodeBase64(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"/>'));
    const items = Array.from({ length: 13 }, (_, index) => ({
      id: `asset-${index}`, label: `Shade ${index + 1}`, mediaType: 'image/svg+xml', contentBase64,
    }));
    const host = document.createElement('div');
    document.body.appendChild(host);
    const dispose = await mountCommunityPayloadPreview({
      container: host,
      item: { slug: 'item-community-shades', title: 'Shades', version: '1', kind: 'asset' },
      readPayload: async () => ({
        summary: { sourceId: 'builtin:happier-community', kind: 'asset', itemId: 'shades', title: 'Shades', version: '1' },
        payload: { kind: 'asset', version: '1', itemType: 'icon', items },
        fetchedAt: 1,
      }),
    });
    try {
      await vi.waitFor(() => expect(host.querySelectorAll('img')).toHaveLength(12));
      const first = host.querySelector('img');
      expect(first.getAttribute('src')).toBe(`data:image/svg+xml;base64,${contentBase64}`);
      expect(host.querySelector('figcaption')?.textContent).toBe('Shade 1');
      expect(host.textContent).not.toContain('Shade 13');
      host.querySelector('button').click();
      await vi.waitFor(() => expect(host.querySelectorAll('img')).toHaveLength(13));
      expect(host.textContent).toContain('Shade 13');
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

  it('reports an unreadable version to its caller instead of rejecting or mounting', async () => {
    const host = document.createElement('div');
    const onFailure = vi.fn();
    const unavailable = new Error('Community version 503');
    const dispose = await mountCommunityPayloadPreview({
      container: host,
      item: { slug: 'item-community-deploy-flow', title: 'Deploy flow', version: '3', kind: 'workflow' },
      readPayload: async () => { throw unavailable; },
      onFailure,
    });
    expect(onFailure).toHaveBeenCalledWith(unavailable);
    expect(host.children.length).toBe(0);
    dispose();
  });
});
