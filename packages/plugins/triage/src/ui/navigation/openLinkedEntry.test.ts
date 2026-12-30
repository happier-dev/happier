import { expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { openTriageLinkedEntry } from './openLinkedEntry.js';
import { testkitEntryRef } from '../../corpus/testkit/observations.test-support.js';
import { internalTaskRef } from '../../internalTasks/source.js';
import { TRIAGE_ENTRY_DETAIL_DESTINATION_V1, TRIAGE_TASK_DETAIL_DESTINATION_V1 } from '../../composer/openEntryDetails.js';
import { parseTriageRouteSubPathV1 } from './location.js';

it('keeps linked pull requests under PRs & Issues', async () => {
  const entryRef = testkitEntryRef({ kindId: 'pull-request' });
  let openedPath: string | undefined;
  const outcome = await openTriageLinkedEntry({
    openSurface: async (destination, _input, options) => {
      expect(destination).toEqual(TRIAGE_ENTRY_DETAIL_DESTINATION_V1);
      openedPath = options?.subPath;
    },
  }, entryRef);
  expect(outcome).toEqual({ kind: 'opened' });
  const lens = parseTriageRouteSubPathV1(openedPath);
  expect(lens.selection).toEqual(entryRef);
  expect(lens.filters.tasks).toBeUndefined();
});

it.each([['my own', 'owner', 'mine'], ['a shared', 'recipient', 'everyone']])('keeps %s Happier Task under Tasks', async (_name, viewer, tasks) => {
  const entryRef = internalTaskRef('build', 'owner', viewer);
  const opened: Array<Readonly<{ destination: unknown; lens: ReturnType<typeof parseTriageRouteSubPathV1> }>> = [];
  await openTriageLinkedEntry({ openSurface: async (destination, _input, options) => {
    opened.push({ destination, lens: parseTriageRouteSubPathV1(options?.subPath) });
  } }, entryRef);
  expect(opened).toMatchObject([{ destination: TRIAGE_TASK_DETAIL_DESTINATION_V1, lens: { selection: entryRef, filters: { tasks } } }]);
});

it('retains the original typed navigation failure while settling cancellations quietly', async () => {
  const error = new PluginError({ code: 'destination_unavailable', details: { requestId: 'linked-17' } });
  const result = await openTriageLinkedEntry({ openSurface: async () => { throw error; } }, testkitEntryRef());
  expect(result).toEqual({ kind: 'refused', reason: 'unavailable', error });
  expect(await openTriageLinkedEntry({ openSurface: async () => { throw new PluginError({ code: 'cancelled' }); } }, testkitEntryRef()))
    .toEqual({ kind: 'cancelled' });
});
