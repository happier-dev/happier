// @vitest-environment jsdom
import * as React from 'react';
import {
  createPluginUiTestkit,
  createSurfaceContextFixture,
} from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, describe, expect, it } from 'vitest';

import type { TriageDetailHeaderV1 } from './header.js';
import { TriageDetailHeaderFacts } from './headerFacts.js';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

async function mount(input: Pick<TriageDetailHeaderV1, 'pullRequestFacts' | 'attention' | 'sourceStatus' | 'statusOffered'> & { sourceLabel?: string }) {
  const header = { sourceLabel: null, ...input };
  const fixture = await createPluginUiTestkit({
    identity: {
      instanceId: 'fixture-instance-facts',
      mountNonce: 'fixture-mount-facts',
    },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(function Facts() {
      return <TriageDetailHeaderFacts header={header} narrow />;
    }),
    surfaceContext: createSurfaceContextFixture(),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
  });
  mounted.push(fixture);
  return fixture;
}

const UNKNOWN = { branch: null, checks: { kind: 'unknown' }, review: { kind: 'unknown' }, merge: { kind: 'unknown' } } as const;

const cell = (name: 'status' | 'checks' | 'reviewers') =>
  document.querySelector(`[data-testid="triage-detail-facts.${name}"]`);

describe('the detail header cells', () => {
  it('holds the three cells, quiet, before the status read lands', async () => {
    await mount({ pullRequestFacts: UNKNOWN, attention: null });
    for (const [name, label] of [['status', 'Status'], ['checks', 'Checks'], ['reviewers', 'Reviewers']] as const) {
      expect(cell(name)?.getAttribute('aria-label')).toContain(label);
      expect(cell(name)?.textContent).toContain(label);
    }
  });

  it('calls a fact unavailable only once the source has said what it reads', async () => {
    const cells = ['status', 'checks', 'reviewers'] as const;
    await mount({ pullRequestFacts: UNKNOWN, attention: null, statusOffered: false });
    for (const name of cells) expect(cell(name)?.textContent).not.toContain('Not available from this source');
    for (const fixture of mounted.splice(0)) await fixture.dispose();
    await mount({ pullRequestFacts: UNKNOWN, attention: null, statusOffered: true,
      sourceStatus: { kind: 'detail', merge: null, checks: null } });
    for (const name of cells) expect(cell(name)?.textContent).toContain('Not available from this source');
  });

  it('names the failing check under its count, and keeps whole reviewer names rather than cutting a verb', async () => {
    await mount({
      pullRequestFacts: { branch: { head: 'fix', base: 'main' }, merge: { kind: 'blocked', why: 'checks' },
        checks: { kind: 'failing', count: 1, first: 'typecheck', more: 0 },
        review: { kind: 'approved', people: ['coderabbitai', 'happier-bot', 'greptile-apps'] } },
      attention: null,
    });
    expect(cell('checks')?.getAttribute('aria-label')).toContain('1 failing');
    expect(cell('checks')?.getAttribute('aria-label')).toContain('typecheck');
    expect(cell('reviewers')?.getAttribute('aria-label')).toContain('coderabbitai +2');
  });

  it('says where nobody has reviewed yet, so a Review made here does not contradict it', async () => {
    await mount({ pullRequestFacts: { ...UNKNOWN, review: { kind: 'none' } }, attention: null, sourceLabel: 'GitHub' });
    expect(cell('reviewers')?.getAttribute('aria-label')).toContain('No review yet');
    expect(cell('reviewers')?.getAttribute('aria-label')).toContain('on GitHub');
  });

  it('uses the contributor’s settled merge fact when the list observation disagrees', async () => {
    await mount({
      pullRequestFacts: { ...UNKNOWN, merge: { kind: 'blocked', why: 'checks' } },
      sourceStatus: { kind: 'detail', merge: { value: 'Mergeable', tone: 'success' }, checks: null },
      attention: null,
    });
    expect(cell('status')?.textContent).toContain('Mergeable');
  });

  it('says the reader\'s own requested review as "you"', async () => {
    await mount({
      pullRequestFacts: { ...UNKNOWN, review: { kind: 'reviewRequired', people: ['leeroybrun'] } },
      attention: { level: 'required', reasonLabel: 'Review requested', icon: 'review', danger: false, reviewRequested: true, slot: 'none' },
    });
    expect(cell('reviewers')?.getAttribute('aria-label')).toContain('Waiting on you');
  });

  it('draws nothing for an entry with no change request (an issue, an error group)', async () => {
    await mount({ pullRequestFacts: null, attention: null });
    expect(cell('status')).toBeNull();
  });
});
