import { recordStackRuntimeUpdate } from '../stack/runtime_state.mjs';
import { completeSourceRestart, publishSourceRestartFailure } from '../../runtime/shared/pending_source_start.mjs';

/** Publish the existing target supervisor result for this dev runtime. */
export async function publishDevTargetRuntimeState({ runtimeStatePath, stackBaseDir, state, ownerPid = process.pid }) {
  const { name, ...target } = state;
  await recordStackRuntimeUpdate(runtimeStatePath, { remoteTargets: { [name]: target } });
  if (!target.services?.expo) return;
  if (target.serviceStatus?.expo === 'running') {
    await completeSourceRestart({ stackBaseDir, runnerPid: ownerPid });
  } else if (target.status === 'failed') {
    await publishSourceRestartFailure({ stackBaseDir, runnerPid: ownerPid, failure: target.failure });
  } else if (target.serviceStatus?.expo === 'stopped' || target.status === 'stopped') {
    await publishSourceRestartFailure({ stackBaseDir, runnerPid: ownerPid,
      failure: { code: 'ESOURCERESTARTREMOTETARGETSTOPPED', reason: 'remote_target_stopped' } });
  }
}
