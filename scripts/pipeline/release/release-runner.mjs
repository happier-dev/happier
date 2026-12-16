import { planGraph } from './release-graph.mjs';

export function assertReleaseNodeIdentity(input, result) {
  if (result?.sourceSha !== input.sourceSha || result.version !== input.version) {
    throw new Error('[release] node result does not match the admitted source and version');
  }
  return result;
}

export async function runRelease(admitted, { execute, previous = {}, reattach, save = async () => {} }) {
  const plan = planGraph(admitted);
  if (admitted.dryRun) return { plan: plan.map(({ id }) => id) };

  const work = new Map();
  const verifyId = `${admitted.product ?? 'cli'}:verify`;
  const results = admitted.verifiedImmutable ? { [verifyId]: assertReleaseNodeIdentity(admitted, admitted.verifiedImmutable) } : {};
  for (const node of plan) {
    const runNode = async () => {
      await Promise.all(node.deps.map((id) => work.get(id)));
      const checkpoint = previous[node.id];
      let run = checkpoint?.run;
      const recordRun = async (launched) => {
        run = launched;
        await save(node.id, { run });
      };
      const prior = checkpoint?.result;
      const result = assertReleaseNodeIdentity(admitted, prior ?? (run
        ? await reattach(node, run, admitted, results)
        : await execute(node, { ...admitted, verifiedImmutable: results[verifyId], dependencies: Object.fromEntries(node.deps.filter((id) => results[id]).map((id) => [id, results[id]])) }, recordRun)));
      results[node.id] = { ...result, ...(run && { run }) };
      await save(node.id, { run, result });
    };
    work.set(node.id, runNode());
  }
  await Promise.all(work.values());
  return results;
}
