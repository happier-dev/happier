import { describe, expect, it, vi } from 'vitest';
import type { ReturnedItemReferenceV1 } from '@happier-dev/protocol/artifacts/returnedItemArtifactV1';
import type { WorkerDeliverableReferenceV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import { keepReportFiles } from './keepReportFiles';

const items = [
  { kind: 'pull_request', url: 'https://code.example.test/pull/42' },
  { kind: 'source_item', title: 'Checklist', address: { kind: 'url', url: 'https://work.example.test/checklist' } },
] satisfies ReturnedItemReferenceV1[];

function keepItem(item: WorkerDeliverableReferenceV1, publishItem: Parameters<typeof keepReportFiles>[0]['publishItem'],
  signals: Pick<Parameters<typeof keepReportFiles>[0], 'signal' | 'publicationSignal'> = {}) {
  return keepReportFiles({
    report: { summary: 'Ready', deliverables: [item] },
    by: { kind: 'session', id: 'worker' },
    publish: async () => { throw new Error('Expected to publish a link'); },
    recordReturn: async () => { throw new Error('Expected to publish a link'); },
    publishItem,
    ...signals,
  });
}

describe.each(items)('keeping a $kind', (item) => {
  it('reports the code of a typed refusal', async () => {
    const { report } = await keepItem(item, async () => ({ ok: false, errorCode: 'permission_denied', error: 'Denied' }));
    expect(report.deliverables).toEqual([{ ...item, notKept: { code: 'permission_denied' } }]);
  });

  it('reports the code of a publication error', async () => {
    const { report } = await keepItem(item, async () => { throw Object.assign(new Error('Unavailable'), { code: 'create_failed' }); });
    expect(report.deliverables).toEqual([{ ...item, notKept: { code: 'create_failed' } }]);
  });

  it('publishes and reports the item without an earlier failure after success', async () => {
    const marked = { ...item, notKept: { code: 'old_failure' } };
    const publish = vi.fn(async () => ({ artifactId: 'kept-item' }));
    const { report } = await keepItem(marked, publish);
    expect(publish.mock.calls).toEqual([[item, expect.anything(), undefined]]);
    expect(report.deliverables).toEqual([item]);
  });

  it('ends a pending publication on Stop and keeps the link in the completed report', async () => {
    const stop = new AbortController();
    const started = Promise.withResolvers<AbortSignal | undefined>();
    const pending = keepItem(item, async (_item, _publication, signal) => {
      started.resolve(signal);
      return new Promise(() => {});
    }, { publicationSignal: stop.signal });
    const publicationSignal = await started.promise;
    stop.abort(Object.assign(new Error('Stopped'), { code: 'aborted' }));
    expect(publicationSignal?.aborted).toBe(true);
    const { report } = await pending;
    expect(report.deliverables).toEqual([{ ...item, notKept: { code: 'aborted' } }]);
  });
});
