import { act, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ReviewFinding } from '@happier-dev/plugin-sdk/reviews';

import { HappierUiEnvironmentProvider } from '../environment/context.js';
import { projectHappierUiEnvironment } from '../environment/projectEnvironment.js';
import * as publicUi from '../index.public.js';
import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { PluginUiPresentationHostProviderInternal } from '../presentationHost/context.js';
import type { HappierMarkdownRenderInput } from '../presentation/content/Markdown.js';
import type { HappierDisclosureMotionDriver } from '../presentation/collection/Disclosure.js';
import { HappierDisclosure } from '../presentation/collection/Disclosure.js';
import type { HappierCountedDisclosureFrameProps } from '../presentation/collection/CountedDisclosure.js';
import { HAPPIER_INSTANT_DISCLOSURE_MOTION } from '../presentation/collection/collectionMotion.js';
import { resolveHappierWorkTheme, type HappierWorkHost } from '../presentation/work/workTheme.js';

const finding: ReviewFinding = {
  id: 'finding', title: 'Retain the draft', severity: 'high', category: 'correctness',
  summary: 'The original explanation', whyItMatters: 'An edit is lost',
  filePath: 'src/editor.ts', startLine: 12, evidence: 'Reopen the editor',
  patch: '--- a/src/editor.ts\n+++ b/src/editor.ts\n@@ -1 +1 @@\n-old\n+new',
};
function inSurface(children: ReactNode) {
  return <HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContext())}>{children}</HappierUiEnvironmentProvider>;
}
function byId(root: Element, id: string) {
  return root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

describe('public Review finding presentation', () => {
  it('draws the code words of a finding title as code, and an unpaired backtick as written', () => {
    const title = '`may_edit` lets everyone in, unlike `may_view(user)`, on a ` key';
    const drawn = 'may_edit lets everyone in, unlike may_view(user), on a ` key';
    const mounted = mountThroughReactNativeWeb(inSurface(<>
      <publicUi.HappierReviewFinding rowId="row" finding={{ ...finding, title }} severityLabel="High"
        decision={null} expanded={false} onToggleExpanded={() => {}}>{null}</publicUi.HappierReviewFinding>
      <publicUi.HappierReviewSummary heading="Review" subject={null} glance={{ sentence: '1 finding', tone: 'quiet', facts: [] }}
        rows={[{ rowId: 'card', severity: 'high', severityLabel: 'High', title, reviewer: 'Claude' }]}
        reviewers="Claude" actions={null} />
    </>));
    try {
      for (const id of ['review-finding:row', 'review-summary:row:card']) {
        expect(byId(mounted.container, id)!.textContent).toContain(drawn);
      }
    } finally { mounted.unmount(); }
  });

  it('shows the severity count beside the heading of a findings section sheet', () => {
    const mounted = mountThroughReactNativeWeb(inSurface(<publicUi.List
      sections={[{ key: 'blockers', title: 'Blockers', count: 2, data: ['a', 'b'] }]}
      keyForItem={id => id} pageLayout={{ sectionSheets: { gap: 'large' } }}
      renderItem={id => <publicUi.HappierReviewFinding rowId={id} finding={{ ...finding, title: id }}
        severityLabel="Blocker" decision={null} expanded={false} onToggleExpanded={() => {}} />} />));
    try {
      const heading = mounted.container.querySelector('[role="heading"]');
      expect(heading?.textContent).toBe('Blockers');
      expect(heading?.parentElement?.textContent).toMatch(/Blockers\s*2/u);
    } finally {
      mounted.unmount();
    }
  });

  it('binds a custom finding to the List range, focus and select-all owner across severity sections', async () => {
    const store = publicUi.createListMultiSelectionStore({ scopeKey: 'review', visibleOrderedKeys: [] });
    const mounted = mountThroughReactNativeWeb(inSurface(<publicUi.List accessibilityLabel="Review findings"
      sections={[{ key: 'high', title: 'High', data: ['a'] }, { key: 'medium', title: 'Medium', data: ['b'] }]}
      keyForItem={id => id} pageLayout={{ sectionSheets: { gap: 'large' } }}
      accessibilityPattern="grid" selection={{ multiple: { store } }}
      renderItem={id => <publicUi.HappierReviewFinding rowId={id} finding={{ ...finding, title: id }} severityLabel="High"
        decision={null} expanded decisionControl={<button>Decide {id}</button>} onToggleExpanded={() => {}}>
        <input aria-label={`Comment ${id}`} />
      </publicUi.HappierReviewFinding>} />));
    try {
      const row = byId(mounted.container, 'review-finding:a')!;
      expect(row.getAttribute('role')).toBe('row');
      expect(row.getAttribute('aria-rowindex')).toBe('2');
      expect(row.querySelector('[role="option"]')).toBeNull();
      expect(byId(row, 'review-finding-toggle:a')!.closest('[role="gridcell"]')).not.toBeNull();
      expect(row.querySelector('button')!.closest('[role="gridcell"]')).not.toBeNull();
      expect(row.querySelector('input')!.closest('[role="gridcell"]')).not.toBeNull();
      await act(async () => byId(mounted.container, 'review-finding-toggle:a')!.dispatchEvent(
        new MouseEvent('click', { bubbles: true, shiftKey: true })));
      expect([...store.getSnapshot().selectedKeys]).toEqual(['a']);
      await act(async () => {
        const first = byId(mounted.container, 'review-finding-toggle:a')!;
        first.focus();
        first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }));
      });
      expect([...store.getSnapshot().selectedKeys]).toEqual(['a', 'b']);
      expect(document.activeElement).toBe(byId(mounted.container, 'review-finding-toggle:b'));
      await act(async () => byId(mounted.container, 'review-finding-toggle:b')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      expect(store.getSnapshot().count).toBe(0);
      await act(async () => byId(mounted.container, 'review-finding-toggle:b')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true })));
      expect([...store.getSnapshot().selectedKeys]).toEqual(['a', 'b']);
    } finally { mounted.unmount(); }
  });
  it('renders a core finding with its explicit theme, text host and disclosure without a plugin environment', async () => {
    const environment = projectHappierUiEnvironment(createSurfaceContext());
    const theme = resolveHappierWorkTheme(environment.theme);
    const host: HappierWorkHost = { Text: ({ children, testID }) => <span data-testid={testID}>{children}</span> };
    const Disclosure = (props: HappierCountedDisclosureFrameProps) => (
      <HappierDisclosure {...props} motion={HAPPIER_INSTANT_DISCLOSURE_MOTION} reducedMotion />
    );
    const draw = (expanded: boolean) => (
      <publicUi.HappierReviewFinding rowId="core" finding={finding} severityLabel="High"
        theme={theme} host={host} Disclosure={Disclosure} decisionGlyph={<span>Finding</span>}
        decision={{ value: 'accept', label: 'Accepted' }} expanded={expanded} onToggleExpanded={() => {}}>
        <span data-testid="core-discussion">The retained discussion</span>
      </publicUi.HappierReviewFinding>
    );
    const mounted = mountThroughReactNativeWeb(draw(false));
    try {
      expect(mounted.container.textContent).toContain(finding.title);
      expect(byId(mounted.container, 'review-finding-decision:core')?.textContent).toBe('Accepted');
      expect(byId(mounted.container, 'core-discussion')).toBeNull();
      await mounted.render(draw(true));
      expect(byId(mounted.container, 'review-finding-toggle:core')?.getAttribute('aria-expanded')).toBe('true');
      expect(byId(mounted.container, 'core-discussion')?.textContent).toBe('The retained discussion');
      await mounted.render(draw(false));
      expect(byId(mounted.container, 'core-discussion')).toBeNull();
    } finally { mounted.unmount(); }
  });

  it.each([false, true])('settles finding disclosure through host motion without delaying reduced motion (%s)', async reducedMotion => {
    let finishCollapse: (() => void) | undefined;
    // The platform animation driver is the boundary; the real disclosure owns mounting and accessibility.
    const motion = {
      setHeight: vi.fn(), setOpacity: vi.fn(), animateOpacity: vi.fn(), cancel: vi.fn(),
      animateHeight: vi.fn((_height: number, _durationMs: number, onFinished: () => void) => { finishCollapse = onFinished; }),
    };
    const driver: HappierDisclosureMotionDriver = {
      useMotion: () => motion,
      Body: ({ children, testID }) => <div data-testid={testID}>{children}</div>,
    };
    const draw = (expanded: boolean) => (
      <HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContext({ reducedMotion }))}>
        <PluginUiPresentationHostProviderInternal host={{ disclosureMotion: driver,
          renderMarkdown: () => null, renderCodeBlock: () => null, renderIcon: () => null, renderPopover: () => null }}>
          <publicUi.HappierReviewFinding rowId="motion" finding={finding} severityLabel="High"
            decision={{ value: 'accept', label: 'Accepted' }} decisionControl={<button>Decide</button>}
            expanded={expanded} onToggleExpanded={() => {}}>
            <div data-testid="retained-finding-discussion"><input defaultValue="Unsent question" /></div>
          </publicUi.HappierReviewFinding>
        </PluginUiPresentationHostProviderInternal>
      </HappierUiEnvironmentProvider>
    );
    const mounted = mountThroughReactNativeWeb(draw(false));
    try {
      expect(byId(mounted.container, 'retained-finding-discussion')).toBeNull();
      await mounted.render(draw(true));
      const discussion = byId(mounted.container, 'retained-finding-discussion')!;
      expect(discussion).not.toBeNull();
      expect(byId(mounted.container, 'review-finding-toggle:motion')?.getAttribute('aria-expanded')).toBe('true');
      const question = discussion.querySelector('input')!;
      question.value = 'Keep this question while the finding closes';
      await mounted.render(draw(false));
      expect(byId(mounted.container, 'review-finding-toggle:motion')?.getAttribute('aria-expanded')).toBe('false');
      if (reducedMotion) {
        expect(byId(mounted.container, 'retained-finding-discussion')).toBeNull();
        expect(motion.animateHeight).not.toHaveBeenCalled();
        expect(motion.animateOpacity).not.toHaveBeenCalled();
      } else {
        expect(byId(mounted.container, 'retained-finding-discussion')).toBe(discussion);
        expect(discussion.closest('[aria-hidden="true"]')).not.toBeNull();
        expect(question.value).toBe('Keep this question while the finding closes');
        expect(finishCollapse).toBeTypeOf('function');
        act(() => finishCollapse!());
        expect(byId(mounted.container, 'retained-finding-discussion')).toBeNull();
      }
      expect(byId(mounted.container, 'review-finding-decision:motion')?.textContent).toBe('Accepted');
    } finally { mounted.unmount(); }
  });

  it('keeps a persisted read-only decision visible while disclosure controls the shared body', async () => {
    const toggle = vi.fn();
    const draw = (expanded: boolean) => inSurface(
      <publicUi.HappierReviewFinding rowId="f1" finding={finding} severityLabel="High"
        decision={{ value: 'reject', label: 'Ignored' }} decisionEditable={false}
        decisionControl={<button data-testid="edit-decision">Decide</button>}
        expanded={expanded} onToggleExpanded={toggle}>
        <publicUi.HappierReviewFindingBody rowId="f1" finding={finding}
          currentBodyMarkdown="The updated explanation"
          labels={{ where: 'Where', verification: 'How it was verified', conversation: 'Conversation' }}
          reviewers={<span>Claude found it</span>} seenBefore={<span>Earlier review</span>}
          conversation={<span>The retained discussion</span>} />
      </publicUi.HappierReviewFinding>,
    );
    const mounted = mountThroughReactNativeWeb(draw(false));
    try {
      expect(byId(mounted.container, 'review-finding-decision:f1')?.textContent).toBe('Ignored');
      expect(byId(mounted.container, 'review-finding-body:f1')).toBeNull();
      byId(mounted.container, 'review-finding-toggle:f1')!.click();
      expect(toggle).toHaveBeenCalledWith('f1');
      await mounted.render(draw(true));
      expect(byId(mounted.container, 'review-finding-toggle:f1')?.getAttribute('aria-expanded')).toBe('true');
      expect(byId(mounted.container, 'review-finding-decision:f1')?.textContent).toBe('Ignored');
      expect(byId(mounted.container, 'edit-decision')).toBeNull();
      const body = byId(mounted.container, 'review-finding-body:f1')!;
      expect(body.textContent).toContain('An edit is lost');
      expect(body.textContent).toContain('The updated explanation');
      expect(body.textContent).not.toContain('The original explanation');
      expect(body.textContent).toContain('Reopen the editor');
      expect(body.textContent).toContain('Earlier review');
      expect(body.textContent).toContain('The retained discussion');
      expect(body.textContent).toContain('+new');
    } finally { mounted.unmount(); }
  });

  it('uses the host content renderers without losing history or exposing an editor in the body', () => {
    const mounted = mountThroughReactNativeWeb(inSurface(
      <publicUi.HappierReviewFindingBody rowId="f2" finding={finding}
        labels={{ where: 'Where', verification: 'Verified', conversation: 'Discussion' }}
        renderMarkdown={(markdown, role, emphasis) => <span data-testid={`host-markdown:${role}`} data-emphasis={emphasis ?? 'prose'}>{markdown}</span>}
        renderWhere={(value) => <span data-testid="host-diff">{value.patch}</span>}
        extensions={<span>Provider evidence</span>} seenBefore={<span>Existing history</span>}
        conversation={<span>Read-only replies</span>} />,
    ));
    try {
      expect(byId(mounted.container, 'host-diff')?.textContent).toContain('+new');
      expect(byId(mounted.container, 'host-markdown:verification')?.textContent).toBe('Reopen the editor');
      // The impact and its cause are Markdown too, so `code` in them renders as code (DESIGN-ACCEPT-1215 D3).
      expect(byId(mounted.container, 'host-markdown:impact')?.textContent).toBe('An edit is lost');
      expect(byId(mounted.container, 'host-markdown:cause')?.textContent).toBe('The original explanation');
      // A native host draws each line's weight from the same emphasis the default renderer uses.
      expect(byId(mounted.container, 'host-markdown:impact')?.getAttribute('data-emphasis')).toBe('lead');
      expect(byId(mounted.container, 'host-markdown:cause')?.getAttribute('data-emphasis')).toBe('secondary');
      expect(byId(mounted.container, 'host-markdown:verification')?.getAttribute('data-emphasis')).toBe('prose');
      expect(mounted.container.textContent).toContain('Provider evidence');
      expect(mounted.container.textContent).toContain('Existing history');
      expect(mounted.container.querySelector('textarea,input')).toBeNull();
    } finally { mounted.unmount(); }
  });
  // DESIGN-ACCEPT-1215 D3: the PR card passes no renderer, so the impact keeps its lead weight through the Markdown owner.
  it('keeps the impact as the lead line and its cause as the secondary one through the default Markdown renderer', () => {
    const host = { renderCodeBlock: () => null, renderIcon: () => null, renderPopover: () => null,
      renderMarkdown: (input: HappierMarkdownRenderInput) => <span data-testid={`markdown:${input.emphasis ?? 'prose'}`}>{input.value}</span> };
    const { patch: _patch, ...unpatched } = finding;
    const draw = (shown: ReviewFinding) => mountThroughReactNativeWeb(inSurface(
      <PluginUiPresentationHostProviderInternal host={host}>
        <publicUi.HappierReviewFindingBody rowId="f3" finding={shown}
          labels={{ where: 'Where', verification: 'Verified', conversation: 'Discussion' }} reviewers={null} conversation={null} />
      </PluginUiPresentationHostProviderInternal>,
    ));
    const withImpact = draw(unpatched);
    try {
      expect(byId(withImpact.container, 'markdown:lead')?.textContent).toBe('An edit is lost');
      expect(byId(withImpact.container, 'markdown:secondary')?.textContent).toBe('The original explanation');
      expect(byId(withImpact.container, 'markdown:prose')?.textContent).toBe('Reopen the editor');
    } finally { withImpact.unmount(); }
    // With no impact stated, the cause is the line read first.
    const { whyItMatters: _impact, ...causeOnly } = unpatched;
    const alone = draw(causeOnly);
    try {
      expect(byId(alone.container, 'markdown:lead')?.textContent).toBe('The original explanation');
      expect(byId(alone.container, 'markdown:secondary')).toBeNull();
    } finally { alone.unmount(); }
  });
  it('leaves out a body that only says the title again', () => {
    const labels = { where: 'Where', verification: 'Verified', conversation: 'Discussion' };
    const { patch: _patch, whyItMatters: _impact, ...plain } = finding;
    const draw = (summary: string) => {
      const drawn = mountThroughReactNativeWeb(inSurface(<publicUi.HappierReviewFindingBody rowId="f4"
        finding={{ ...plain, title: 'Handle the empty record', summary }} labels={labels} reviewers={null} conversation={null} />));
      try { return drawn.container.textContent; } finally { drawn.unmount(); }
    };
    expect(draw('Handle the empty record.')).not.toContain('Handle the empty record');
    expect(draw('Handle the empty record, or the import stops.')).toContain('or the import stops');
  });
  it('says the place once: the suggested fix never repeats the facts line\'s file:line again (U8 R4 C1)', () => {
    const labels = { where: 'Where', suggestedFix: 'Suggested fix', verification: 'How it was verified', conversation: 'Conversation' };
    const { patch: _patch, ...unpatched } = finding;
    const draw = (shown: ReviewFinding) => inSurface(<publicUi.HappierReviewFindingBody rowId="f1" finding={shown} labels={labels}
      reviewers={null} conversation={null} />);
    const suggested = mountThroughReactNativeWeb(draw({ ...unpatched, suggestion: 'Keep the draft until save resolves' }));
    try {
      const where = byId(suggested.container, 'review-finding-where:f1')!;
      expect(where.textContent).toContain('Keep the draft until save resolves');
      expect(where.textContent).toContain('Suggested fix');
      expect(where.textContent).not.toContain('Where');
      expect(where.textContent).not.toContain('src/editor.ts');
    } finally { suggested.unmount(); }
    const placeOnly = mountThroughReactNativeWeb(draw(unpatched));
    try { expect(byId(placeOnly.container, 'review-finding-where:f1')).toBeNull(); } finally { placeOnly.unmount(); }
    // Code is the reviewer's proposal too, never the reviewed change.
    const patched = mountThroughReactNativeWeb(draw({ ...unpatched, patch: '@@ -1 +1 @@\n-a\n+b' }));
    try { expect(byId(patched.container, 'review-finding-where:f1')!.textContent).toContain('Suggested fix'); } finally { patched.unmount(); }
  });
});
