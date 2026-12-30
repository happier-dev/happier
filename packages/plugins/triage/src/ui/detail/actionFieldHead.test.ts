import { expect, it } from 'vitest';
import { testkitEntryRef } from '../../corpus/testkit/observations.test-support.js';
import { TRIAGE_DEFAULT_ACTIONS_V1 } from '../../settings/actions.js';
import { TRIAGE_DEFAULT_FIX_ACTION_ID_V1, TRIAGE_DEFAULT_INVESTIGATE_ACTION_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { readTriageActionFieldHeadV1 } from './actionFieldHead.js';

const text = (_key: string, fallback: string, params: Readonly<Record<string, unknown>> = {}) =>
  fallback.replace(/\{(\w+)\}/g, (_match, name: string) => String(params[name]));

it('says an issue becomes the person\'s work only for an action that takes it', () => {
  const entryRef = testkitEntryRef({ kindId: 'issue' });
  const head = (actionId: string, own?: Readonly<{ actionId: string; label: string }>) => {
    const action = TRIAGE_DEFAULT_ACTIONS_V1.find(candidate => candidate.actionId === actionId)!;
    return readTriageActionFieldHeadV1({ action: { ...action, ...own }, item: '#7',
      entryRef, workflowSubject: 'issue', presentation: { label: 'Postcode is refused' } }, text as never);
  };
  expect(head(TRIAGE_DEFAULT_FIX_ACTION_ID_V1)).toMatchObject({ title: 'Fix #7', detail: 'Becomes your work',
    brand: { pluginId: entryRef.source.pluginId } });
  const own = head(TRIAGE_DEFAULT_FIX_ACTION_ID_V1, { actionId: 'my-cleanup', label: 'Clean up' });
  expect(own.title).toBe('Clean up #7');
  expect(own).not.toHaveProperty('detail');
  expect(head('ask')).toMatchObject({ title: 'Ask about #7', detail: 'Only an answer, nothing changes' });
  expect(head(TRIAGE_DEFAULT_INVESTIGATE_ACTION_ID_V1)).toMatchObject({ title: 'Investigate #7', detail: 'Only finds out, nothing changes' });
});
