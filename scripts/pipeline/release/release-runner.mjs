import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canBuildBeforeSourceValidation, canRunReleaseNodeInPlace, npmCandidateNodes, npmProductsForNode, planGraph, releaseNodeVersion } from './release-graph.mjs';
import { RELEASE_VERIFICATION_RISK_IDS } from '../release-validation/release-risk.mjs';
import { SOURCE_CI_ADMISSION_SURFACE, summarizeReleaseStatus } from './summarize-release-status.mjs';

import { HostedRunFailedError } from '../deploy/dispatch-and-await-run.mjs';
import { allowlistReleaseBuildEnv } from '../secrets/load-secrets.mjs';

export async function runRelease({
  admit, prepare = (request) => request, execute, dispatch, inspectHostedRun, reattach, operationDir, mode, platform = process.platform,
  env = process.env, dryRun = false, resume, admittedNodeIds, requestedNodeIds, inspectCandidate,
}) {
  const request = await admit();
  const host = { mode, platform, env };
  const nodes = planGraph(request, { dryRun, resumeNodeIds: resume?.nodeIds ?? admittedNodeIds, requestedNodeIds, host });
  const pending = new Map(nodes.filter((node) => node.selectedForResume !== false).map((node) => [node.id, node]));
  const completed = new Map(Object.entries(resume?.completed ?? {}));
  const verifySource = request.verifySource;
  const localNodeIds = new Set([...pending.values()]
    .filter((node) => canRunReleaseNodeInPlace(node, host)).map(({ id }) => id));
  const hasHostedBuild = verifySource && [...pending.values()].some((node) =>
    canBuildBeforeSourceValidation(node) && !completed.has(node.id) && !localNodeIds.has(node.id));
  let admitted = nodes.length ? await prepare(request, nodes, { hasHostedBuild }) : request;
  const active = new Map();
  let sourceVerified = !verifySource;
  let sourceFailure;
  const dispatched = new Set();
  const observations = new Map();
  const failures = [];
  const failedNodes = new Set();
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const failedInput = (id) => failedNodes.has(id) || hasFailedInput(byId.get(id));
  const hasFailedInput = (node) => node.deps.some((id) => failedInput(id) && !acceptsFailedInput(node, id));
  const acceptsFailedInput = (node, id) => (id === 'issues:snapshot' && node.id !== 'terminal:issues')
    || (node.id === 'terminal:verify' && byId.get(id).bestEffort);
  const nonBlockingSurfaceIds = nodes.filter((node) => node.nonBlocking).map(({ id }) => id);

  if (resume || Object.values(admitted.resumeVersions ?? {}).some(Boolean)) {
    for (const node of pending.values()) {
      if (!node.id.endsWith(':publish') || !Object.hasOwn(npmCandidateNodes, node.id.split(':')[0]) && node.id !== 'ui-web:publish') continue;
      const product = node.id.split(':')[0];
      if (!inspectCandidate) throw new Error('[release] resume requires immutable candidate verification');
      const published = await inspectCandidate(admitted, product);
      if (!published) {
        if (completed.has(node.id) || admitted.resumeVersions?.[product]) {
          throw new Error(`[release] recorded immutable ${product} candidate is missing`);
        }
        continue;
      }
      const skipPublishedInputs = (id) => {
        const input = pending.get(id);
        if (!input || !id.startsWith(`${product}:`)) return;
        for (const dep of input.deps) skipPublishedInputs(dep);
        if (!completed.has(id)) completed.set(id, {});
      };
      skipPublishedInputs(node.id);
      completed.set(node.id, { ...completed.get(node.id), ...published });
    }
    for (const node of pending.values()) {
      if (node.id.startsWith('shared:') && ![...pending.values()].some((consumer) => !completed.has(consumer.id) && consumer.deps.includes(node.id))) {
        if (!completed.has(node.id)) completed.set(node.id, {});
      }
    }
  }

  // The checkpoint records the dispatch, but the run may have failed since then.
  const reattachableRuns = new Map();
  for (const { id } of pending.values()) {
    const run = resume?.hostedRuns?.[id];
    if (!run || completed.has(id) || reattachableRuns.has(run.id)) continue;
    const { status, conclusion } = await inspectHostedRun(run, admitted);
    reattachableRuns.set(run.id, status === 'completed' && conclusion !== 'success' ? undefined : run);
  }
  const hostedRunFor = (id) => reattachableRuns.get(resume?.hostedRuns?.[id]?.id);

  const recordStatus = Boolean(verifySource) || nodes.length > 0 || (mode === 'hosted' && admitted.run !== undefined);
  if (recordStatus) mkdirSync(operationDir, { recursive: true });
  const output = join(operationDir, 'release-status.json');
  const npm = nodes.find(({ id }) => id === 'npm:publish');
  const dockerProducts = byId.get('docker:publish')?.products;
  const risks = admitted.verificationRisks ?? admitted.risks;
  const verificationRisks = Object.fromEntries(RELEASE_VERIFICATION_RISK_IDS.map((id) => [id, Boolean(risks?.[id])]));
  const observe = (id, result, identity = {}) => {
    const version = releaseNodeVersion(admitted, id);
    observations.set(id, { id, result, identity: {
      ...(version && { version }), ...(id === npm?.id && { products: npmProductsForNode(npm) }),
      ...(id === 'docker:publish' && dockerProducts && { products: dockerProducts }),
      ...identity,
    } });
  };
  for (const node of nodes) {
    if (node.selectedForResume === false) {
      const { result, identity } = resume.observed[node.id];
      observe(node.id, result, identity);
    } else if (completed.has(node.id)) {
      observe(node.id, 'success', { verified: true, ...completed.get(node.id) });
      pending.delete(node.id);
    } else {
      const hostedRun = hostedRunFor(node.id);
      observe(node.id, 'pending', hostedRun ? { hostedRun } : {});
      // A detached optional follow-up stays independent when resuming the parent.
      if (hostedRun && node.detach && node.bestEffort && !requestedNodeIds) pending.delete(node.id);
    }
  }
  const checkpoint = () => {
    const status = summarizeReleaseStatus({
      operationId: admitted.operationId,
      run: admitted.run ?? {
        origin: 'local', name: admitted.operationId, controlSha: admitted.controlSha,
        ...(admitted.ciWaiver ? { ciWaiver: admitted.ciWaiver } : { ciRunId: String(admitted.ciRunId) }),
      },
      channel: admitted.environment,
      sourceSha: admitted.sourceSha,
      requestedSurfaces: [
        ...nodes.map((node) => ({ id: node.id, required: !node.nonBlocking, evidence: 'verified' })),
        ...(sourceFailure ? [{ id: SOURCE_CI_ADMISSION_SURFACE, required: true, evidence: 'verified' }] : []),
      ],
      surfaces: [...observations.values()],
    }, { nonBlockingSurfaceIds, verificationRisks });
    if (recordStatus) {
      writeFileSync(`${output}.tmp`, JSON.stringify(status, null, 2) + '\n');
      renameSync(`${output}.tmp`, output);
    }
    return status;
  };
  checkpoint();

  const schedule = (group, hostedRun) => {
    const key = group[0].id;
    const local = !hostedRun && localNodeIds.has(key);
    const context = {
      admitted, operationDir, out: (id) => completed.get(id),
      onRun(run) {
        for (const node of group) observe(node.id, 'pending', { hostedRun: run });
        checkpoint();
      },
      detach: group.every((node) => node.detach),
    };
    for (const node of group) pending.delete(node.id);
    const work = Promise.resolve().then(async () => {
      if (hostedRun) return reattach(hostedRun, group, { ...context, detach: false });
      if (local) {
        const node = group[0];
        return { [node.id]: await execute(node, { ...context, env: node.trusted ? env : allowlistReleaseBuildEnv(env) }) };
      }
      return dispatch(group, context);
    });
    const settled = work
      .then((results) => {
        if (results === null) {
          for (const node of group) {
            if (!node.requiredDispatch) continue;
            if (!observations.get(node.id).identity.hostedRun) throw new Error(`[release] ${node.id} returned no hosted run`);
            dispatched.add(node.id);
          }
          return;
        }
        for (const { id } of group) {
          if (!Object.hasOwn(results ?? {}, id)) throw new Error(`[release] node ${id} returned no result`);
          const result = results[id];
          if (result.verified === false) {
            if (!byId.get(id).bestEffort) failures.push(new Error(`[release] ${id} failed verification (${result.hostedRun?.url ?? 'no hosted run'})`));
            failedNodes.add(id);
            observe(id, 'failed', result);
          } else {
            completed.set(id, result);
            observe(id, 'success', { ...result, verified: true });
          }
        }
        checkpoint();
      })
      .catch((error) => {
        if (group.some((node) => !node.bestEffort)) failures.push(error);
        else console.warn(`[release] ${group.map(({ id }) => id).join(', ')}: ${error.message}`);
        for (const { id } of group) {
          failedNodes.add(id);
          const { identity } = observations.get(id);
          const outcome = identity.hostedRun && !(error instanceof HostedRunFailedError) ? 'pending' : 'failed';
          observe(id, outcome, identity);
        }
        checkpoint();
      })
      .finally(() => {
        active.delete(key);
      });
    active.set(key, settled);
  };

  if (verifySource) {
    const gate = Symbol('source validation');
    active.set(gate, Promise.resolve().then(verifySource)
      .then((evidence) => {
        admitted = { ...admitted, ...evidence };
        sourceVerified = true;
      }, (error) => { sourceFailure = { error }; })
      .finally(() => active.delete(gate)));
  }
  while (pending.size || active.size) {
    const groups = new Map();
    for (const node of pending.values()) {
      if (sourceFailure || (!sourceVerified && !canBuildBeforeSourceValidation(node)) || hasFailedInput(node)) continue;
      const run = hostedRunFor(node.id);
      const local = !run && localNodeIds.has(node.id);
      // A placement run fails as a unit. Batch phases for one product so a failed
      // sibling cannot discard independently ready products' artifacts.
      // Docker and protected deploys run as their own hosted runs. Keep mobile
      // dependency installs apart from runs that receive signing secrets.
      const independent = local || node.placement === 'docker' || node.independent;
      const key = run ? `run:${run.id}` : independent ? node.id : node.workflow ?? [
        node.placement, node.id.split(':')[0], Boolean(node.bestEffort), Boolean(node.detach),
        Boolean(node.withholdSharedSigningSecrets),
      ].join('/');
      if (!groups.has(key)) groups.set(key, { nodes: [], run });
      groups.get(key).nodes.push(node);
    }
    for (const group of groups.values()) {
      const ready = new Set([...completed.keys(), ...dispatched]);
      const waiting = new Set(group.nodes);
      for (;;) {
        const next = [...waiting].filter((node) => node.deps.every((id) => ready.has(id) || acceptsFailedInput(node, id) && failedInput(id)));
        if (!next.length) break;
        for (const node of next) {
          waiting.delete(node);
          ready.add(node.id);
        }
      }
      group.nodes = group.nodes.filter((node) => !waiting.has(node));
    }
    for (const { nodes: group, run } of groups.values()) {
      if (group.length) schedule(group, run);
    }
    if (!active.size) break;
    await Promise.race(active.values());
  }
  if (sourceFailure) {
    const { error } = sourceFailure;
    observe(SOURCE_CI_ADMISSION_SURFACE, 'failed', {
      sourceSha: admitted.sourceSha,
      ...(admitted.ciRunId && { ciRunId: String(admitted.ciRunId) }),
      ...(error?.run && { hostedRun: error.run }),
    });
    try {
      checkpoint();
    } catch (statusError) {
      console.error('[release] Failed to record source CI admission status:', statusError);
    }
    throw error;
  }
  if (failures.length) throw new AggregateError(failures, failures.map((error) => error.message).join('\n'));
  const unresolved = [...pending.values()].filter((node) => !node.bestEffort || !hasFailedInput(node));
  if (unresolved.length) throw new Error(`[release] nodes are missing inputs: ${unresolved.map(({ id }) => id).join(', ')}`);
  return checkpoint();
}
