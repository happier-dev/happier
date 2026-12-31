// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { PublicShareReviewCommentInputV1Schema } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseMarkdown } from 'react-native-enriched-markdown/src/web/parseMarkdown';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { View } from 'react-native';
import { createMarkdownReviewAnchorsV1 } from '../../../../server/sources/app/api/routes/share/markdownReviewAnchors';
import { disposePublicShareViewerContent, renderPublicShareViewer } from '../../../../server/sources/app/api/routes/share/publicShareViewerClient';
import { locatePublicReviewPinInMarkdown, mapMarkdownSourceToRenderedRange } from '../markdown/rendering/markdownSelectionSource';
import { buildDocGuestThreads, type DocPassageMarginMessage } from './docPassageMargin';
import { renderPublicTextHtml } from './publicTextHtml';
import { MarkdownWorkspaceFileLinksContext } from '../markdown/rendering/MarkdownLinkPolicyContext';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock().module;
});
// The web portal is outside the test renderer. Mount its real media viewer in the tree.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);

const { ArtifactPassageSelection } = await import('./ArtifactPassageSelection');
const markdown = 'Keep the original retry key across retries.';
let home: Awaited<ReturnType<typeof activateStorageAccountScope>> | null = null;
let body: HTMLDivElement;
let frames: Map<number, FrameRequestCallback>;

beforeEach(async () => {
  home = await activateStorageAccountScope({ serverId: 'home', accountId: 'alice' });
  body = document.createElement('div');
  body.textContent = markdown;
  document.body.append(body);
  let nextFrame = 0;
  frames = new Map();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  // jsdom supplies real DOM text/ranges/events, but no layout engine. Only
  // browser geometry is modeled; the production mapper and click listener run.
  vi.spyOn(body, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 50, 600, 30));
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: function (this: Range) {
    return [new DOMRect(100 + this.startOffset * 8, 50, (this.endOffset - this.startOffset) * 8, 20)];
  } });
});

afterEach(() => {
  standardCleanup();
  document.getSelection()?.removeAllRanges();
  home?.dispose();
  home = null;
  body.remove();
  Reflect.deleteProperty(Range.prototype, 'getClientRects');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mountPassages(width: number, attach?: NonNullable<Parameters<typeof ArtifactPassageSelection>[0]['margin']>['attach'],
  startComment?: (passage: unknown) => void, scope?: Parameters<typeof ArtifactPassageSelection>[0]['scope'], readOnly?: boolean) {
  // `moved`: a passage that changed after its comment; it has no place in the body and is never marked.
  const onFocus = vi.fn();
  const onOpen = vi.fn();
  const onOpenThreadList = vi.fn();
  const screen = await renderScreen(<ArtifactPassageSelection artifactId="runbook" markdown={markdown} scope={scope} readOnly={readOnly}
    revision={{ headerVersion: 1, bodyVersion: 1 }} margin={{
      passages: [
        { id: 'paragraph', location: { state: 'exact', range: { start: 0, end: markdown.length } } },
        { id: 'quote', location: { state: 'exact', range: { start: 9, end: 26 } } },
        { id: 'moved', location: { state: 'detached' } },
      ],
      focusedId: null, onFocus, onOpen, onOpenThreadList, renderCard: id => <View testID={`card:${id}`} />, attach, startComment,
    }} />, { createNodeMock: () => body });
  await act(async () => {
    screen.findAllByType('View').find(node => typeof node.props.onLayout === 'function')!.props.onLayout({
      nativeEvent: { layout: { width, height: 100, x: 0, y: 0 } },
    });
  });
  await act(async () => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(callback => callback(0));
  });
  expect(screen.findAllHostsByTestId('artifact:passage-mark:paragraph')).toHaveLength(1);
  expect(screen.findAllHostsByTestId('artifact:passage-mark:quote')).toHaveLength(1);
  const click = async (offset: number) => act(async () => {
    body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 100 + offset * 8, clientY: 60 }));
  });
  return { screen, click, onFocus, onOpen, onOpenThreadList };
}

describe('Document pictures', () => {
  it('opens the picture viewer only on Load and labels unsupported Document pictures', async () => {
    const { Modal, ModalProvider } = await import('@/modal');
    const url = 'https://example.test/favicon.ico';
    const screen = await renderScreen(
      <ModalProvider>
        <ArtifactPassageSelection artifactId="report" revision={{ headerVersion: 1, bodyVersion: 1 }}
          markdown={`${markdown}\n\n![Happier icon](${url})\n\n![SHELF test icon two](./second.png)`} />
      </ModalProvider>
    );
    expect(screen.findByTestId('markdown-image-picture')).toBeNull();
    expect(screen.findByTestId('media-stage-image')).toBeNull();
    expect(screen.getTextContent()).toContain('Image · SHELF test icon two');
    await screen.pressByTestIdAsync('markdown-load-remote-images');
    await vi.waitFor(() => expect(screen.findByTestId('media-stage-image')?.props.source).toEqual({ uri: url }));
    expect(screen.getTextContent()).toContain('Happier icon');
    await act(async () => Modal.hideAll());
    expect(screen.findByTestId('media-stage-image')).toBeNull();
    expect(screen.findByTestId('markdown-image-picture')).toBeNull();
    expect(screen.findByTestId('markdown-load-remote-images')).toBeTruthy();
  });
});

describe('web passage click routing', () => {
  it.each([1000, 400])('opens Conversations rather than the first overlapping thread at width %s', async width => {
    const { click, onFocus, onOpen, onOpenThreadList } = await mountPassages(width);
    await click(12);
    expect(onOpenThreadList).toHaveBeenCalledOnce();
    expect(onFocus).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it.each([1000, 400])('keeps unique-thread clicks and leaves a noncollapsed text selection alone at width %s', async width => {
    const { screen, click, onFocus, onOpen, onOpenThreadList } = await mountPassages(width);
    await click(3);
    expect(width === 1000 ? onFocus : onOpen).toHaveBeenCalledWith('paragraph');
    expect(width === 1000 ? onOpen : onFocus).not.toHaveBeenCalled();
    onFocus.mockClear();
    onOpen.mockClear();
    const selected = document.createRange();
    selected.setStart(body.firstChild!, 9);
    selected.setEnd(body.firstChild!, 26);
    document.getSelection()!.addRange(selected);
    await act(async () => { document.dispatchEvent(new Event('selectionchange')); });
    expect(screen.findAllHostsByTestId('artifact:passage-comment')).toHaveLength(1);
    await click(12);
    expect(onFocus).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
    expect(onOpenThreadList).not.toHaveBeenCalled();
    expect(document.getSelection()!.toString()).toBe(markdown.slice(9, 26));
    await act(async () => {
      document.getSelection()!.removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    });
    await click(60);
    expect(onFocus).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
    expect(onOpenThreadList).not.toHaveBeenCalled();
  });
});

describe('web text that is only read', () => {
  it('keeps its marks and their cards, and offers nothing for a selection', async () => {
    const { screen, click, onFocus } = await mountPassages(1000, undefined, undefined, undefined, true);
    const selected = document.createRange();
    selected.setStart(body.firstChild!, 9);
    selected.setEnd(body.firstChild!, 26);
    document.getSelection()!.addRange(selected);
    await act(async () => { document.dispatchEvent(new Event('selectionchange')); });
    expect(screen.findAllHostsByTestId('artifact:passage-comment')).toHaveLength(0);
    document.getSelection()!.removeAllRanges();
    await click(3);
    expect(onFocus).toHaveBeenCalledWith('paragraph');
  });
});

describe('web passage comment button', () => {
  it.each([
    { name: 'above the selection where there is room', from: 60, top: 60 - 44 },
    { name: 'below the selection in the first lines, never over the selected words', from: 0, top: 0 + 40 + 8 },
  ])('stands $name', async ({ from, top }) => {
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [
      new DOMRect(172, 50 + from, 100, 20), new DOMRect(100, 70 + from, 60, 20)] });
    const { screen } = await mountPassages(1000);
    const selected = document.createRange();
    selected.setStart(body.firstChild!, 9);
    selected.setEnd(body.firstChild!, 26);
    document.getSelection()!.addRange(selected);
    await act(async () => { document.dispatchEvent(new Event('selectionchange')); });
    const anchor = screen.findAll(node => typeof node.type === 'string' && node.props.style?.[1]?.top !== undefined
      && node.findAll(child => child.props?.testID === 'artifact:passage-comment').length > 0)[0];
    expect(anchor?.props.style[1].top).toBe(top);
  });
});

describe('web passage re-attachment', () => {
  it('hands the selection, captured at the current revision, to the thread being re-attached instead of starting a comment', async () => {
    const complete = vi.fn();
    const { screen } = await mountPassages(1000, { discussionId: 'thread-1', complete });
    const selected = document.createRange();
    selected.setStart(body.firstChild!, 9);
    selected.setEnd(body.firstChild!, 26);
    document.getSelection()!.addRange(selected);
    await act(async () => { document.dispatchEvent(new Event('selectionchange')); });
    const action = screen.findAllHostsByTestId('artifact:passage-comment')[0]!;
    expect(screen.getTextContent()).toContain('Attach here');
    await act(async () => { action.props.onPress(); });
    expect(complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0]![0]).toMatchObject({
      ref: { kind: 'doc', artifactId: 'runbook', serverId: 'home' },
      revision: { headerVersion: 1, bodyVersion: 1 },
      range: { start: 9, end: 26 },
      quote: markdown.slice(9, 26),
    });
  });
});

describe('web inline comment', () => {
  it('starts the comment beside its passage in the margin instead of opening a page', async () => {
    const startComment = vi.fn();
    const { screen } = await mountPassages(1000, undefined, startComment);
    const selected = document.createRange();
    selected.setStart(body.firstChild!, 9);
    selected.setEnd(body.firstChild!, 26);
    document.getSelection()!.addRange(selected);
    await act(async () => { document.dispatchEvent(new Event('selectionchange')); });
    await act(async () => { screen.findAllHostsByTestId('artifact:passage-comment')[0]!.props.onPress(); });
    expect(startComment).toHaveBeenCalledOnce();
    expect(startComment.mock.calls[0]![0]).toMatchObject({ range: { start: 9, end: 26 }, quote: markdown.slice(9, 26) });
  });

  it('names the Home the document was opened on in the passage it hands over, not the current one', async () => {
    const startComment = vi.fn();
    const { screen } = await mountPassages(1000, undefined, startComment, { serverId: 'other-home', accountId: 'alice-on-other' });
    const selected = document.createRange();
    selected.setStart(body.firstChild!, 9);
    selected.setEnd(body.firstChild!, 26);
    document.getSelection()!.addRange(selected);
    await act(async () => { document.dispatchEvent(new Event('selectionchange')); });
    await act(async () => { screen.findAllHostsByTestId('artifact:passage-comment')[0]!.props.onPress(); });
    expect(startComment.mock.calls[0]![0]).toMatchObject({ ref: { kind: 'doc', artifactId: 'runbook', serverId: 'other-home' } });
  });
});

describe('web changed passages without a margin', () => {
  it('shows the changed passage\'s own card above the body, and no placed thread, where no margin fits', async () => {
    const { screen } = await mountPassages(400);
    expect(screen.findAllHostsByTestId('artifact:passage-margin')).toHaveLength(0);
    expect(screen.findAllHostsByTestId('artifact:passage-changed')).toHaveLength(1);
    expect(screen.findAllHostsByTestId('card:moved')).toHaveLength(1);
    expect(screen.findAllHostsByTestId('card:paragraph')).toHaveLength(0);
    expect(screen.findAllHostsByTestId('card:quote')).toHaveLength(0);
  });

  it('leaves the changed passage to the margin when the margin fits, so its card is drawn once', async () => {
    const { screen } = await mountPassages(1000);
    expect(screen.findAllHostsByTestId('artifact:passage-changed')).toHaveLength(0);
    expect(screen.findAllHostsByTestId('card:moved')).toHaveLength(1);
  });

  it('hands a narrow selection to the thread being re-attached through the same capture', async () => {
    const complete = vi.fn();
    const { screen } = await mountPassages(400, { discussionId: 'moved', complete });
    const selected = document.createRange();
    selected.setStart(body.firstChild!, 9);
    selected.setEnd(body.firstChild!, 26);
    document.getSelection()!.addRange(selected);
    await act(async () => { document.dispatchEvent(new Event('selectionchange')); });
    await act(async () => { screen.findAllHostsByTestId('artifact:passage-comment')[0]!.props.onPress(); });
    expect(complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0]![0]).toMatchObject({ range: { start: 9, end: 26 }, quote: markdown.slice(9, 26) });
  });
});

describe('web comments column', () => {
  async function mountColumn(width: number) {
    const margin = (passages: readonly string[], idle: React.ReactNode) => ({
      passages: passages.map(id => ({ id, location: { state: 'exact' as const, range: { start: 0, end: markdown.length } } })),
      focusedId: null, onFocus: vi.fn(), onOpen: vi.fn(), renderCard: (id: string) => <View testID={`card:${id}`} />, idle,
    });
    const element = (passages: readonly string[], idle: React.ReactNode) => <ArtifactPassageSelection artifactId="runbook" markdown={markdown}
      revision={{ headerVersion: 1, bodyVersion: 1 }} margin={margin(passages, idle)} />;
    const screen = await renderScreen(element([], <View testID="idle:loading" />), { createNodeMock: () => body });
    await act(async () => {
      screen.findAllByType('View').find(node => typeof node.props.onLayout === 'function')!.props.onLayout({
        nativeEvent: { layout: { width, height: 100, x: 0, y: 0 } },
      });
    });
    // The body's box: its own frame's flattened style and the row it stands in.
    const bodyBox = () => {
      const frame = screen.findAllHostsByTestId('artifact:passage-body')[0];
      return JSON.stringify([frame?.props.style, frame?.parent?.props.style]);
    };
    const rerender = async (passages: readonly string[], idle: React.ReactNode) => act(async () => { screen.update(element(passages, idle)); });
    return { screen, bodyBox, rerender };
  }

  it('keeps the column and the body where they are from loading to threads and to none on a wide layout', async () => {
    const { screen, bodyBox, rerender } = await mountColumn(1000);
    expect(screen.findAllHostsByTestId('artifact:passage-margin')).toHaveLength(1);
    expect(screen.findAllHostsByTestId('idle:loading')).toHaveLength(1);
    const loading = bodyBox();

    await rerender(['paragraph'], null);
    expect(screen.findAllHostsByTestId('artifact:passage-margin')).toHaveLength(1);
    expect(screen.findAllHostsByTestId('card:paragraph')).toHaveLength(1);
    expect(screen.findAllHostsByTestId('idle:loading')).toHaveLength(0);
    expect(bodyBox()).toBe(loading);

    await rerender([], <View testID="idle:empty" />);
    expect(screen.findAllHostsByTestId('artifact:passage-margin')).toHaveLength(1);
    expect(screen.findAllHostsByTestId('idle:empty')).toHaveLength(1);
    expect(screen.findAllHostsByTestId('card:paragraph')).toHaveLength(0);
    expect(bodyBox()).toBe(loading);
  });

  it('has no column where it does not fit beside the body', async () => {
    const { screen } = await mountColumn(400);
    expect(screen.findAllHostsByTestId('artifact:passage-margin')).toHaveLength(0);
    expect(screen.findAllHostsByTestId('idle:loading')).toHaveLength(0);
  });
});

describe('web comments column first paint', () => {
  it('stands beside the body from the first commit, before any layout event', async () => {
    const wideNode = document.createElement('div');
    vi.spyOn(wideNode, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 100));
    const screen = await renderScreen(<ArtifactPassageSelection artifactId="runbook" markdown={markdown}
      revision={{ headerVersion: 1, bodyVersion: 1 }} margin={{ passages: [], focusedId: null, onFocus: vi.fn(), onOpen: vi.fn(),
        renderCard: () => null, idle: <View testID="idle:loading" /> }} />, { createNodeMock: () => wideNode });
    expect(screen.findAllHostsByTestId('artifact:passage-margin')).toHaveLength(1);
    expect(screen.findAllHostsByTestId('idle:loading')).toHaveLength(1);
  });
});

describe('web changed passages keep the body in place', () => {
  it('puts the changed passage card after the body where no margin fits, so the body never moves down', async () => {
    const { screen } = await mountPassages(400);
    const order = screen.findAll(node => typeof node.type === 'string' && (node.props.testID === 'artifact:passage-body' || node.props.testID === 'artifact:passage-changed'))
      .map(node => node.props.testID);
    expect([...new Set(order)]).toEqual(['artifact:passage-body', 'artifact:passage-changed']);
  });
});

type TextNode = Readonly<{ children: ReadonlyArray<TextNode | string> }>;
const textOf = (node: TextNode): string => node.children.map(child => typeof child === 'string' ? child : textOf(child)).join('');

describe('web painted suggestion', () => {
  it('preserves a reference link and its source selection when a later paragraph is painted', async () => {
    const destination = 'https://example.test/guide';
    const doc = `Read the [guide][handbook] first.\n\nA replay shows two rows.\n\n[handbook]: ${destination}`;
    const start = doc.indexOf('two rows');
    const { planDocSuggestionPaint } = await import('./docSuggestionPaint');
    const paint = planDocSuggestionPaint({ markdown: doc, suggestions: [{ id: 'sug', range: { start, end: start + 8 }, after: 'one row' }] });
    const complete = vi.fn();
    const renderBody = (painted: boolean) => <ArtifactPassageSelection artifactId="runbook" markdown={doc}
      revision={{ headerVersion: 1, bodyVersion: 1 }} margin={{
        passages: [], focusedId: null, onFocus: vi.fn(), onOpen: vi.fn(), renderCard: () => null,
        attach: { discussionId: 'discussion', complete }, paint: painted ? paint : null,
      }} />;
    const prose = document.createElement('div');
    body.replaceChildren(prose);
    vi.spyOn(prose, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 50, 600, 30));
    const screen = await renderScreen(renderBody(false), { createNodeMock: element =>
      element.props.testID === 'artifact:passage-body' ? body : prose });
    for (const painted of [false, true]) {
      if (painted) await screen.update(renderBody(true));
      const proseRun = screen.findAllByType('EnrichedMarkdownText').find(node => node.props.markdown.includes('Read the'));
      const parsed = await parseMarkdown(proseRun!.props.markdown);
      const link = parsed.children?.find(node => node.type === 'Paragraph')?.children?.find(node => node.type === 'Link');
      expect(link?.attributes?.url, painted ? 'painted document link' : 'unpainted document link').toBe(destination);
      prose.textContent = painted ? 'Read the guide first.' : 'Read the guide first.A replay shows two rows.';
      const selection = document.createRange();
      selection.setStart(prose.firstChild!, 9);
      selection.setEnd(prose.firstChild!, 14);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(selection);
      await act(async () => { document.dispatchEvent(new Event('selectionchange')); });
      await screen.pressByTestIdAsync('artifact:passage-comment');
      expect(complete).toHaveBeenLastCalledWith(expect.objectContaining({
        range: { start: doc.indexOf('guide'), end: doc.indexOf('guide') + 5 }, quote: 'guide',
      }));
    }
  });

  it('paints a current suggestion in the body, struck and inserted, and shows its thread when pressed', async () => {
    const doc = 'Keep the key.\n\nA replay shows two rows.\n\nClose it.';
    const start = doc.indexOf('two rows');
    const { planDocSuggestionPaint } = await import('./docSuggestionPaint');
    const paint = planDocSuggestionPaint({ markdown: doc, suggestions: [{ id: 'sug', range: { start, end: start + 8 }, after: 'one row' }] });
    const onFocus = vi.fn();
    const onOpen = vi.fn();
    const screen = await renderScreen(<ArtifactPassageSelection artifactId="runbook" markdown={doc}
      revision={{ headerVersion: 1, bodyVersion: 1 }} margin={{
        passages: [{ id: 'sug', location: { state: 'exact', range: { start, end: start + 8 } } }],
        focusedId: 'sug', onFocus, onOpen, renderCard: id => <View testID={`card:${id}`} />, paint,
      }} />, { createNodeMock: () => body });
    const painted = screen.findAllHostsByTestId('artifact:passage-suggestion:sug');
    expect(painted).toHaveLength(1);
    // Focusing the thread must not tint the entire paragraph over the word-level diff.
    const { StyleSheet } = await import('react-native');
    expect(StyleSheet.flatten(painted[0]!.props.style)?.backgroundColor).toBeUndefined();
    expect(screen.findAllHostsByTestId('artifact:passage-suggestion:sug.diff.removed').map(textOf).join('')).toContain('two');
    expect(screen.findAllHostsByTestId('artifact:passage-suggestion:sug.diff.added').map(textOf).join('')).toContain('one');
    // The rest of the Doc is still read as written, before and after the painted paragraph.
    expect(screen.getTextContent()).toContain('Keep the key.');
    expect(screen.getTextContent()).toContain('Close it.');
    await act(async () => { painted[0]!.props.onPress(); });
    // Narrow (no margin width measured): the thread opens.
    expect(onOpen).toHaveBeenCalledWith('sug');
    expect(onFocus).not.toHaveBeenCalled();
  });
});

describe('reference-link passage comments', () => {
  const doc = 'Before [a [b]][name] after [words][name].\n\n[name]: https://example.test/guide';

  function select(node: Node, start: number, quote: string) {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + quote.length);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  }

  it.each([
    {
      name: 'a nested reference', source: doc, displayed: 'Before a [b] after words.', quotes: ['Before', 'b', 'after'],
    },
    {
      name: 'a reference after an unmatched bracket',
      source: 'Range [0, 10) is in [the spec][n].\n\n[n]: https://example.test/spec',
      displayed: 'Range [0, 10) is in the spec.',
      quotes: ['[0, 10)', 'the spec'],
    },
    {
      name: 'workspace, App and footnote references',
      source: 'Before [the guide][g] and [the session][s]. A claim[^1] after.\n\n'
        + '[g]: docs/guide.md\n[s]: happier://session/1\n[^1]: https://example.test/note',
      displayed: 'Before the guide and the session. A claim^1 after.',
      quotes: ['Before', 'the guide', 'the session', '^1', 'after'],
    },
  ])('comments around $name in the App and maps the saved ranges after reopening', async ({ source, displayed, quotes }) => {
    const complete = vi.fn();
    const renderBody = () => <MarkdownWorkspaceFileLinksContext.Provider value={true}>
      <ArtifactPassageSelection artifactId="runbook" markdown={source}
      revision={{ headerVersion: 1, bodyVersion: 1 }} margin={{
        passages: [], focusedId: null, onFocus: vi.fn(), onOpen: vi.fn(), renderCard: () => null,
        attach: { discussionId: 'discussion', complete },
      }} />
    </MarkdownWorkspaceFileLinksContext.Provider>;
    const prose = document.createElement('div');
    body.replaceChildren(prose);
    vi.spyOn(prose, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 50, 600, 30));
    const mount = () => renderScreen(renderBody(), { createNodeMock: element =>
      element.props.testID === 'artifact:passage-body' ? body : prose });
    const screen = await mount();
    const readRenderedText = async (mounted: typeof screen) => {
      const rendered = mounted.findAllByType('EnrichedMarkdownText')[0]!.props.markdown;
      const parsed = await parseMarkdown(rendered);
      const paragraph = parsed.children?.find(node => node.type === 'Paragraph');
      return paragraph?.children?.map(function text(node): string {
        return node.content ?? node.children?.map(text).join('') ?? '';
      }).join('');
    };
    prose.textContent = await readRenderedText(screen) ?? '';
    expect(prose.textContent).toBe(displayed);
    for (const quote of quotes) {
      const offset = prose.textContent.indexOf(quote);
      await act(async () => select(prose.firstChild!, offset, quote));
      await screen.pressByTestIdAsync('artifact:passage-comment');
      expect(complete).toHaveBeenLastCalledWith(expect.objectContaining({
        range: { start: source.indexOf(quote), end: source.indexOf(quote) + quote.length }, quote,
      }));
    }
    await screen.unmount();
    const reopened = await mount();
    const display = await readRenderedText(reopened);
    expect(display).toBe(prose.textContent);
    for (const [{ range, quote }] of complete.mock.calls) {
      expect(mapMarkdownSourceToRenderedRange({ markdown: source, rendered: display!, ...range })).toEqual({
        start: display!.indexOf(quote), end: display!.indexOf(quote) + quote.length,
      });
    }
  });

  it('comments through the public viewer and reopens the same passages in the viewer and App', () => {
    const html = renderPublicTextHtml(doc);
    body.innerHTML = html;
    const onPick = vi.fn();
    const viewer = createMarkdownReviewAnchorsV1(body, { onPick });
    try {
      const links = [...body.querySelectorAll('a')];
      expect(links.map(link => [link.textContent, link.getAttribute('href')])).toEqual([
        ['a [b]', 'https://example.test/guide'], ['words', 'https://example.test/guide'],
      ]);
      const nested = links[0]!;
      const pick = document.querySelector<HTMLButtonElement>('[data-markdown-review-pick]')!;
      for (const [node, offset, quote] of [
        [nested.previousSibling!, 0, 'Before'], [nested.firstChild!, 3, 'b'], [nested.nextSibling!, 1, 'after'],
      ] as const) {
        select(node, offset, quote);
        expect(pick.hidden).toBe(false);
        pick.click();
        expect(onPick).toHaveBeenLastCalledWith(expect.anything(), expect.any(String), expect.objectContaining({ exact: quote }));
      }
    } finally {
      viewer.dispose();
    }
    body.innerHTML = html;
    const reopened = createMarkdownReviewAnchorsV1(body);
    try {
      for (const [anchor, , { exact }] of onPick.mock.calls) {
        reopened.reveal(anchor);
        expect(body.querySelector('[data-markdown-review-highlight]')?.textContent).toBe(exact);
        expect(locatePublicReviewPinInMarkdown(doc, anchor)).toEqual({ start: doc.indexOf(exact), end: doc.indexOf(exact) + exact.length });
      }
    } finally {
      reopened.dispose();
    }
  });
});

it('finds the second mixed Markdown selection after a guest posts and the owner reopens the Doc', async () => {
  const section = '- now\n- here\n\nWalk to nowhere.';
  const source = `${section}\n\nInterlude.\n\n${section}`;
  const review = { commentMode: 'open', commentVisibility: 'everyone', sealedDiscussionKey: null, email: { mode: 'hidden' } } as const;
  const guest = document.body.appendChild(document.createElement('main'));
  const posted: DocPassageMarginMessage[] = [];
  let saved: { id: string; mine: boolean; createdAt: number; content: unknown } | undefined;
  const commentId = 'mixed-passage';
  const discussionId = 'link-review';
  const text = 'Could we name the destination?';
  try {
    renderPublicShareViewer(guest, { status: 'ready', title: 'Runbook', text: source, nextBeforeSeq: null,
      messagesAccessToken: null, review: { open: review, lookupId: 'link', fragmentSecret: '',
        guestSecret: 'guest-secret', consent: false },
    }, undefined, { renderText: renderPublicTextHtml, review: {
      origin: 'https://viewer.example.test', storage: null, randomBytes: length => new Uint8Array(length),
      fetch: async (_url, init) => {
        if (init?.method !== 'POST') return Response.json({ ...review, nextBeforeSeq: null,
          comments: saved ? [{ ...saved, author: 'guest' }] : [] });
        const { content } = PublicShareReviewCommentInputV1Schema.parse(JSON.parse(String(init.body)));
        if (content.t !== 'plain') throw new Error('Expected a plain review');
        posted.push({ id: commentId, discussionId, seq: 1, createdAt: 1, authorAccountId: null,
          producerV1: { v: 1, kind: 'public_share_guest', shareId: 'link' }, replyTarget: undefined,
          docEditProposalDispositionV1: undefined, content: content.v });
        saved = { id: commentId, mine: true, createdAt: 1, content };
        return Response.json({ comment: saved });
      },
    } });
    await vi.waitFor(() => expect(guest.querySelector('[data-comments-empty]')).not.toBeNull());
    const prose = guest.querySelector('[data-public-share-prose]')!;
    const items = prose.querySelectorAll('li');
    const paragraph = prose.querySelectorAll('p')[2]!.firstChild!;
    const range = document.createRange();
    range.setStart(items[2]!.firstChild!, 0);
    range.setEnd(paragraph, paragraph.textContent!.length);
    document.getSelection()!.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));

    guest.querySelector<HTMLButtonElement>('[data-markdown-review-pick]:not([hidden])')!.click();
    const composer = guest.querySelector<HTMLFormElement>('[data-comments-composer]')!;
    composer.querySelector<HTMLInputElement>('input[autocomplete="name"]')!.value = 'Guest';
    const comment = composer.querySelector<HTMLTextAreaElement>('textarea')!;
    comment.value = text;
    comment.dispatchEvent(new Event('input'));
    const post = composer.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(post.disabled).toBe(false);
    post.click();
    await vi.waitFor(() => expect(guest.querySelector(`[data-comment-thread="${commentId}"]`)?.textContent).toContain(text));
  } finally {
    disposePublicShareViewerContent(guest);
    guest.remove();
    document.getSelection()?.removeAllRanges();
  }

  const passages = buildDocGuestThreads({ source, reviews: [{ summary: { id: discussionId }, messages: posted }] });
  expect(passages).toHaveLength(1);
  expect(passages[0]?.quote).toBe('nowhere Walk to nowhere.');
  const sourceStart = source.lastIndexOf(section) + 2;
  expect(passages[0]?.location).toEqual({ state: 'exact', range: { start: sourceStart, end: source.length } });

  body.innerHTML = renderPublicTextHtml(source);
  const onOpen = vi.fn();
  const screen = await renderScreen(<ArtifactPassageSelection artifactId="runbook" markdown={source}
    revision={{ headerVersion: 1, bodyVersion: 1 }} margin={{
      passages, focusedId: null, onFocus: vi.fn(), onOpen, renderCard: () => null,
    }} />, { createNodeMock: () => body });
  await act(async () => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(callback => callback(0));
  });
  expect(screen.findAllHostsByTestId(`artifact:passage-mark:${commentId}`)).toHaveLength(1);
  await act(async () => {
    body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 108, clientY: 60 }));
  });
  expect(onOpen).toHaveBeenCalledWith(commentId);
});

it('renders public caller HTML without the App-only page client', () => {
  const guest = document.createElement('main');
  renderPublicShareViewer(guest, { status: 'ready', title: 'Public widget', text: '',
    html: artifactHtmlBundleFromBodyV1('<p>Published widget</p>'),
    nextBeforeSeq: null, messagesAccessToken: null,
  });
  const html = guest.querySelector('iframe')?.srcdoc;
  expect(html).toContain('Published widget');
  expect(html).not.toContain('happier.pluginUi.hostApiCorrelationSequence.v1');
  disposePublicShareViewerContent(guest);
});
