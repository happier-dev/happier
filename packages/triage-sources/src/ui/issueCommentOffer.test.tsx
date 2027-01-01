// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';

import {
  TriageEvidenceDisclosureProvider, useTriageIssueCommentOffer, type TriageEvidenceDisclosureV1, type TriageIssueCommentOfferV1,
} from './evidenceDisclosure.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => { act(() => { root?.unmount(); }); root = undefined; });

const posted: string[] = [];
/** A source makes its offer from the inputs of its current render, as GitHub and Linear do. */
function Source({ issue }: Readonly<{ issue: string }>): null {
  useTriageIssueCommentOffer({
    sourceName: 'GitHub',
    prepare: body => { posted.push(`${issue}: ${body}`); return null; },
  });
  return null;
}

it('keeps the page still when the page that stores the offer draws its source again', () => {
  let offered: TriageIssueCommentOfferV1 | null = null;
  let draws = 0;
  function Page({ issue }: Readonly<{ issue: string }>) {
    draws += 1;
    if (draws > 50) throw new Error('The page keeps drawing itself');
    const [stored, setStored] = React.useState<Readonly<{ offer: TriageIssueCommentOfferV1 | null }>>({ offer: null });
    const offerIssueComment = React.useCallback((offer: TriageIssueCommentOfferV1 | null) => { setStored({ offer }); }, []);
    offered = stored.offer;
    const disclosure = React.useMemo((): TriageEvidenceDisclosureV1 => ({
      available: false, disclose: async () => { throw new Error('not used'); }, offerIssueComment,
    }), [offerIssueComment]);
    return <TriageEvidenceDisclosureProvider disclosure={disclosure}>
      <Source issue={issue} />
      <span>{stored.offer?.sourceName ?? 'none'}</span>
    </TriageEvidenceDisclosureProvider>;
  }

  const element = document.createElement('div');
  root = createRoot(element);
  act(() => { root!.render(<Page issue="#47" />); });
  expect(element.textContent).toBe('GitHub');
  const settled = draws;
  expect(settled).toBeLessThan(6);

  const first = offered;
  act(() => { root!.render(<Page issue="#48" />); });
  expect(draws).toBe(settled + 1);
  expect(offered).toBe(first);
  (offered as TriageIssueCommentOfferV1 | null)?.prepare('Fixed.');
  expect(posted).toEqual(['#48: Fixed.']);
});
