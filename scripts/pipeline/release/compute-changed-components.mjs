// @ts-check

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { classifyChangedPaths, deriveVersionedComponentChanges, publishablePlugins } from './component-registry.mjs';
import { classifyReleaseValidationRisks, parseReleaseVerificationRisks } from '../release-validation/release-risk.mjs';

function fail(msg) {
  process.stderr.write(`[compute-changed-components] ${msg}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const out = new Map();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const v = argv[i + 1];
    if (v && !v.startsWith('--')) {
      out.set(a, v);
      i++;
    } else {
      out.set(a, 'true');
    }
  }
  return out;
}

function runGit(args) {
  // A diff against an old channel base can list more paths than spawnSync's 1 MiB default.
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: Infinity });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    const err = String(r.stderr || r.stdout || '').trim();
    throw new Error(`git ${args.join(' ')} failed: ${err}`);
  }
  return String(r.stdout ?? '');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const base = String(args.get('--base') ?? '').trim();
  const bases = String(args.get('--bases') ?? '').trim();
  const head = String(args.get('--head') ?? '').trim();
  const outPath = String(args.get('--out') ?? '').trim();

  if (base && bases) fail('use either --base or --bases, not both');
  if (!base && !bases) fail('--base or --bases is required');
  if (!head) fail('--head is required');

  // Channel bases may resolve to the same commit (preview == main after a promotion); one base then.
  const baseRefs = [...new Set((bases || base).split(',').map((value) => value.trim()).filter(Boolean))];
  if (baseRefs.length === 0) fail('--base/--bases must contain at least one non-empty git revision');

  const changedPaths = new Set();
  let commitCount;
  if (baseRefs.length === 1) {
    const commitCountRaw = runGit(['rev-list', '--count', `${baseRefs[0]}..${head}`]).trim();
    commitCount = Number(commitCountRaw);
    if (!Number.isFinite(commitCount) || commitCount < 0) fail(`Invalid commit count: ${commitCountRaw}`);
  } else {
    const commits = new Set();
    for (const baseRef of baseRefs) {
      for (const commit of runGit(['rev-list', `${baseRef}..${head}`]).split('\n').map((value) => value.trim()).filter(Boolean)) commits.add(commit);
    }
    commitCount = commits.size;
  }
  for (const baseRef of baseRefs) {
    for (const changedPath of runGit(['diff', '--name-only', `${baseRef}..${head}`]).split('\n').map((value) => value.trim()).filter(Boolean)) changedPaths.add(changedPath);
  }
  const paths = [...changedPaths].sort();

  const classified = classifyChangedPaths(paths);
  const versioned = deriveVersionedComponentChanges(classified);
  const risks = classifyReleaseValidationRisks(paths);

  // Preserve the workflow's existing outputs naming.
  const outputs = {
    changed_ui: String(Boolean(versioned.app)),
    changed_cli: String(Boolean(classified.cli)),
    changed_server: String(Boolean(classified.server)),
    changed_iroh_relay: String(Boolean(classified.iroh_relay)),
    changed_sqlite_helper: String(Boolean(classified.sqlite_helper)),
    // The transport sources are versioned through the app, CLI and server
    // components; this decision exists so the release plan can prove the pinned
    // Iroh version parity when they move, without implying a relay publication.
    changed_iroh_transport: String(Boolean(classified.iroh_transport)),
    changed_website: String(Boolean(classified.website)),
    changed_docs: String(Boolean(classified.docs)),
    changed_cli_stack_shared: String(Boolean(classified.cli_stack_shared)),
    changed_shared: String(Boolean(classified.shared)),
    changed_stack: String(Boolean(classified.stack)),
    changed_plugin_sdk: String(Boolean(versioned.plugin_sdk)),
    changed_plugins: JSON.stringify(publishablePlugins.filter(({ id }) => versioned[`plugin:${id}`]).map(({ id }) => id)),
    changed_sdk: String(Boolean(versioned.sdk)),
    changed_runner: String(Boolean(versioned.runner)),
    compatibility_analysis_required: String(risks.compatibilityAnalysisRequired),
    verification_risks_json: JSON.stringify(parseReleaseVerificationRisks(risks)),
    risk_cli_upgrade: String(risks.cliUpgrade),
    risk_session_continuity: String(risks.sessionContinuity),
    risk_relay_upgrade: String(risks.relayUpgrade),
    risk_mysql_contract: String(risks.mysqlContract),
    risk_platform_services: String(risks.platformServices),
    risk_trust_roots: String(risks.trustRoots),
    risk_plugin_sdk_package_changed: String(risks.pluginSdkPackageChanged),
    risk_plugin_runtime_compatibility: String(risks.pluginRuntimeCompatibilityRisk),
    commit_count: String(commitCount),
  };

  if (outPath) {
    // GitHub Actions: append KEY=VALUE lines.
    const lines = Object.entries(outputs).map(([k, v]) => `${k}=${v}`);
    fs.appendFileSync(outPath, `${lines.join('\n')}\n`, 'utf8');
  } else {
    process.stdout.write(`${JSON.stringify(outputs)}\n`);
  }
}

// Support both sync and async main() implementations.
Promise.resolve()
  .then(() => main())
  .catch((err) => fail(err?.stack || String(err)));
