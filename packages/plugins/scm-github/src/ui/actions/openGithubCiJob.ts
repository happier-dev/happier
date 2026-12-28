import { forgeCiRunKeyV1, readForgeCiSelectionRunV1 } from '@happier-dev/forge-ci/runtime';
import type { ForgeCiMountedViewV1 } from '@happier-dev/forge-ci/ui';
import type { ForgeCiJobRefV1, ForgeCiSelectionV1 } from '@happier-dev/triage-protocol/ci/v1';

export async function openGithubCiJob(
  view: ForgeCiMountedViewV1 | null,
  job: ForgeCiJobRefV1,
  selection: ForgeCiSelectionV1 | null | undefined = view?.getSnapshot()?.selection,
): Promise<void> {
  if (!view || !selection) return;
  if (forgeCiRunKeyV1(readForgeCiSelectionRunV1(selection)) !== forgeCiRunKeyV1(readForgeCiSelectionRunV1(job.selection))) return;

  const selected = await view.invoke({ mountId: view.mountId, operation: { kind: 'selectAttempt', selection: job.selection } });
  if (selected.status === 'applied') {
    await view.invoke({ mountId: view.mountId, operation: { kind: 'selectJob', job } });
  }
}
