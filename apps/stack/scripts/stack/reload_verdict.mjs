import { readSourceReloadRefusal } from '../runtime/shared/source_reload_refusal.mjs';

/** Project the existing lifecycle owners' evidence into one reload verdict.
 * A failed daemon-tree or sign-in check doesn't refuse READY; it is reported under `validity`. */
export function projectStackReloadVerification({ info, beforeManagedCli, start, auth, agent, render, reload, signIn, failure, requireSharedUi = false } = {}) {
  const runtime = info?.runtime;
  const hasBaseline = beforeManagedCli?.status === 'installed' && Boolean(beforeManagedCli.binaryPath);
  const baseline = hasBaseline ? {} : { baseline: 'unavailable' };
  const participants = runtime && Object.hasOwn(runtime, 'daemonParticipants') ? { participants: runtime.daemonParticipants } : {};
  const daemonRestart = failure?.error?.daemonRestart ?? start?.daemonRestart;
  const restart = daemonRestart ? { daemonRestart } : {};
  const notReady = (check, evidence) => ({ status: 'NOT_READY', check, evidence, ...baseline, ...participants, ...restart });
  if (failure) {
    const reason = failure.error?.reason ?? failure.error?.actions?.finalization?.reason;
    return notReady(failure.check, {
      code: failure.error?.code ?? null,
      ...(reason ? { reason } : {}),
      ...(failure.error?.pluginFailures ? { pluginFailures: readSourceReloadRefusal(failure.error).pluginFailures } : {}),
    });
  }
  // The start owner left its live runner starting after the readiness budget:
  // no loaded identity exists yet, so an identity comparison would mislabel it.
  if (start?.readiness === 'pending') {
    return notReady('readiness', { status: 'pending', runner: 'live', runnerPid: start.runnerPid ?? null });
  }
  if (!runtime?.running || runtime.valid !== true) {
    return notReady('readiness', { running: runtime?.running === true, valid: runtime?.valid === true });
  }
  if (runtime.mode === 'source-snapshot') {
    for (const component of new Set(['server', 'daemon', ...Object.keys(runtime.sourceRuntimeIdentities ?? {})])) {
      const identity = runtime.sourceRuntimeIdentities?.[component];
      if (!identity?.selected || identity.loaded !== identity.selected) {
        return notReady(`identity:${component}`, { selected: identity?.selected ?? null, loaded: identity?.loaded ?? null });
      }
    }
    const daemonEntry = runtime.daemonEntry;
    if (!daemonEntry?.selected || daemonEntry.loaded !== daemonEntry.selected) {
      return notReady('daemon_entry_mismatch', {
        selected: daemonEntry?.selected ?? null, loaded: daemonEntry?.loaded ?? null,
      });
    }
  } else if (!runtime.selectedSnapshotId || runtime.selectedSnapshotId !== runtime.loadedSnapshotId) {
    return notReady('identity:snapshot', { selected: runtime.selectedSnapshotId ?? null, loaded: runtime.loadedSnapshotId ?? null });
  }
  if (requireSharedUi && (runtime.sourceUi !== 'export' || !runtime.sourceUiLaunch?.uiDir || !info.urls?.uiUrl
    || reload?.status !== 'ready' || reload.fresh !== true || !reload.sourceCaptures?.ui?.revision)) {
    return notReady('source_ui', { reason: 'shared_production_ui_not_loaded' });
  }
  // The daemon runs this reload's tree (owner 2026-11-18): selected == loaded holds for a daemon the
  // reload never reselected, so this reload's own record must carry a daemon capture of the server's revision.
  const validity = {};
  if (runtime.mode === 'source-snapshot') {
    const captures = reload?.sourceCaptures ?? {};
    const revision = captures.daemon?.revision ?? null;
    if (reload?.status !== 'ready' || reload.fresh !== true || !revision
      || (captures.server && captures.server.revision !== revision)) {
      validity.daemon_tree = { status: 'failed', evidence: { fresh: reload?.fresh === true, daemon: revision, server: captures.server?.revision ?? null } };
    }
  }
  if (runtime.components?.daemon?.running !== true) {
    return notReady('control', { status: runtime.components?.daemon?.status ?? 'unavailable' });
  }
  if (runtime.daemonParticipants === null) return notReady('participants', { reason: 'participant_source_unknown' });
  for (const participant of runtime.daemonParticipants ?? []) {
    if (participant.reason) return notReady(`participant:${participant.identity}`, participant);
  }
  if (auth?.authenticated !== true) return notReady('auth', { authenticated: false });
  // A QA sign-in starts with the key challenge on the stack's canonical server (503 without a canonical URL).
  if (signIn?.status !== 200) validity.sign_in = { status: 'failed', evidence: { status: signIn?.status ?? null } };
  if (runtime.health?.status !== 'healthy') {
    return notReady('readiness', { status: runtime.health?.status ?? 'unavailable', issues: runtime.health?.issues ?? [] });
  }
  const afterManagedCli = runtime.managedCli;
  // Source stacks exercise their retained CLI below. Some never install a managed CLI.
  const sourceOnly = runtime.mode === 'source-snapshot'
    && beforeManagedCli?.status === 'absent' && afterManagedCli?.status === 'absent';
  if (!sourceOnly && (afterManagedCli?.status !== 'installed' || !afterManagedCli.binaryPath
    || (hasBaseline && beforeManagedCli.binaryPath !== afterManagedCli.binaryPath))) {
    return notReady('managed-cli', { before: beforeManagedCli ?? null, after: afterManagedCli ?? null });
  }
  // Health alone admitted stacks whose every Agent child exited before webhook.
  if (agent?.status !== 'ready') return notReady('agent', agent ?? { status: 'pending' });
  if (info.urls?.uiUrl && render?.status !== 'ready') {
    return notReady('render', { status: render?.status ?? 'pending' });
  }
  const sourceTimes = runtime.mode === 'source-snapshot' ? { sourceTimes: {
    server: runtime.sourceRuntimeIdentities?.server?.sourceTime ?? null,
    daemon: runtime.sourceRuntimeIdentities?.daemon?.sourceTime ?? null,
  } } : {};
  return { status: 'READY', ...baseline, ...participants, ...restart, ...sourceTimes, ...(Object.keys(validity).length ? { validity } : {}), identities: runtime.sourceRuntimeIdentities ?? {
    snapshot: { selected: runtime.selectedSnapshotId, loaded: runtime.loadedSnapshotId },
  }, managedCli: afterManagedCli, agent, render: info.urls?.uiUrl ? render : { status: 'disabled' } };
}
