import { expect, it } from 'vitest';
import { getActionSpec, listActionSpecs } from '../actionSpecs.js';
import { describeApprovalActionFields } from '../actionApprovalPresentation.js';
import { buildApprovalPreviewSummary } from '../executor/approvalPreparation.js';

it('says the address host a Browser open or navigate decides, never its path, query or fragment', () => {
  const target = { kind: 'externalUrl', url: 'https://en.wikipedia.org:8443/wiki/Checkout?token=secret#frag' };
  const summaries = {
    workspace: buildApprovalPreviewSummary(getActionSpec('browser.workspace.open'),
      { scopeId: 'cmwrjty5101jq5fmcxz6x1xdc', commandId: 'command-1', target }),
    view: buildApprovalPreviewSummary(getActionSpec('browser.view.open'),
      { kind: 'openView', browserSessionId: 'browser-session-1', commandId: 'command-2', target, platform: 'web' }),
    navigate: buildApprovalPreviewSummary(getActionSpec('browser.navigate'),
      { kind: 'navigate', browserSessionId: 'browser-session-1', viewId: 'view-1', commandId: 'command-3',
        url: 'https://shop.example.com/cart?session=abc' }),
  };
  expect(summaries.workspace).toBe('Open en.wikipedia.org:8443 in the Browser.');
  expect(summaries.view).toBe('Open en.wikipedia.org:8443 in the Browser.');
  expect(summaries.navigate).toBe('Go to shop.example.com in the Browser.');
  for (const summary of Object.values(summaries)) expect(summary).not.toMatch(/\/wiki|Checkout|token|secret|frag|cart|session=/);
});

it('falls back to the title when a Browser open has no readable address', () => {
  const spec = getActionSpec('browser.workspace.open');
  expect(buildApprovalPreviewSummary(spec, { scopeId: 'scope', commandId: 'c', target: { kind: 'localServicePreview', serviceId: 's' } }))
    .toBe(`${spec.title}.`);
  expect(buildApprovalPreviewSummary(spec, { scopeId: 'scope', commandId: 'c', target: { kind: 'externalUrl', url: 'not a url' } }))
    .toBe(`${spec.title}.`);
});

it('keeps workspace routing ids in technical approval facts', () => {
  expect(getActionSpec('browser.workspace.open').approvalPresentation?.technicalInputPaths).toContain('scopeId');
});

it('keeps Browser command routing ids out of the deciding approval facts', () => {
  const exposedRoutingIds = listActionSpecs().filter((spec) => spec.id.startsWith('browser.')).flatMap((spec) =>
    (spec.inputHints?.fields ?? [])
      .filter((field) => ['commandId', 'browserSessionId', 'viewId'].includes(field.path))
      .filter((field) => !spec.approvalPresentation?.technicalInputPaths?.includes(field.path))
      .map((field) => `${spec.id}:${field.path}`));
  expect(exposedRoutingIds).toEqual([]);
});

it('shows a page step by what it enters and keeps the element address and the raw payload in Technical details', () => {
  const read = (kind: string, payload: Record<string, unknown>) => {
    const { rows } = describeApprovalActionFields({ actionId: `browser.automation.${kind}`, status: 'open',
      actionArgs: { browserSessionId: 'browser', viewId: 'view', payload } });
    const values = rows.flatMap(row => row.kind === 'value' && !['browserSessionId', 'viewId'].includes(row.path) ? [row] : []);
    return { shown: values.filter(row => !row.technical).map(row => [row.title, row.value]), kept: values.filter(row => row.technical).map(row => row.value) };
  };
  const locator = 'role=link[name="New request"]';
  expect(read('tap', { locator })).toEqual({ shown: [], kept: [JSON.stringify({ locator })] });
  expect(read('tap', { locator: { kind: 'css', value: 'a' } }).shown).toEqual([]);
  const filled = { locator: '#name', value: 'Nora' };
  expect(read('setValue', filled)).toEqual({ shown: [['Value', 'Nora']], kept: [JSON.stringify(filled)] });
  expect(read('upload', { locator: '#file', paths: ['/work/a.png', '/work/b.png'] }).shown).toEqual([['Paths', '/work/a.png, /work/b.png']]);
});
