// @ts-check

/**
 * The canonical CI summary carries facts from the command's actual invocation.
 * A green workflow without these facts remains ordinary CI, never suite proof.
 * @param {unknown} value
 * @param {{ runId: string; sourceSha: string; profile: string; policy: string; suite: string }} expected
 */
export function resolveSourceSuiteReuse(value, expected) {
  if (!value || typeof value !== 'object') return false;
  const summary = /** @type {Record<string, unknown>} */ (value);
  if (summary.schemaVersion !== 1 || String(summary.runId) !== expected.runId
    || summary.sourceSha !== expected.sourceSha || !Array.isArray(summary.failures)
    || summary.failures.length || !Array.isArray(summary.lanes)) return false;
  return summary.lanes.some((lane) => lane?.result === 'success'
    && lane.outputs?.source_suite === expected.suite
    && lane.outputs?.source_sha === expected.sourceSha
    && lane.outputs?.source_profile === expected.profile
    && lane.outputs?.source_policy === expected.policy);
}

/** @param {unknown} summary @param {{runId: string; sourceSha: string; profile: string; requiredGates?: string[]}} expected */
export function projectSourceSuiteReuse(summary, expected) {
  const hotfix = expected.profile === 'hotfix';
  const invocation = { ...expected, profile: hotfix ? 'stable' : expected.profile };
  const reuse = Object.fromEntries(['preview', 'production'].flatMap((policy) =>
    ['release-contracts', 'binary-smoke'].map((suite) => [
      `${suite === 'release-contracts' ? 'source_contracts' : 'binary_smoke'}_${policy}`,
      resolveSourceSuiteReuse(summary, { ...invocation, policy, suite }) ? 'success' : '',
    ])));
  // The source fixture always builds preview-channel binaries, in CI and release.
  // Its invocation is independent of the candidate's release profile or policy.
  reuse.self_host_schtasks = resolveSourceSuiteReuse(summary, {
    ...expected, profile: 'integrated', policy: 'preview', suite: 'self-host-schtasks',
  }) ? 'success' : '';
  if (!hotfix) return reuse;
  if (reuse.source_contracts_production !== 'success') {
    throw new Error('Hotfix requires exact-SHA release-contracts proof for stable production; source suites are never rerun');
  }
  // These are the actual platform jobs included in the canonical CI summary.
  const lanes = /** @type {{lanes: {id: string; result: string}[]}} */ (summary).lanes;
  reuse.platform_result = ['self-host-systemd-e2e', 'self-host-launchd-e2e', 'self-host-schtasks-e2e', 'self-host-daemon-e2e']
    .every((id) => lanes.some((lane) => lane.id === id && lane.result === 'success')) ? 'success' : '';
  // MySQL runs in extended-db-tests, outside this summary. Release contracts
  // include installer checks but do not execute the full trust-root recipe.
  reuse.mysql_result = '';
  reuse.trust_roots_result = '';
  for (const gate of expected.requiredGates ?? []) {
    if (reuse[`${gate}_result`] !== 'success') {
      throw new Error(`Hotfix requires exact-SHA ${gate} source proof, unavailable in admitted CI; source suites are never rerun`);
    }
  }
  return reuse;
}
