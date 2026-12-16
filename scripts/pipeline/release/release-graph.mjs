const cliBuild = { id: 'cli:build', placement: 'native', deps: [] };
const cliSign = { id: 'cli:sign-darwin', placement: 'darwin', deps: [cliBuild.id] };
const cliPublish = { id: 'cli:publish', placement: 'release-shared', deps: [cliBuild.id, cliSign.id] };
const cliVerify = { id: 'cli:verify', placement: 'verify', deps: [cliPublish.id] };
const cliPromote = { id: 'cli:promote', placement: 'release-shared', deps: [cliVerify.id] };

export const RELEASE_NODES = Object.freeze([cliBuild, cliSign, cliPublish, cliVerify, cliPromote]);

export function getReleaseNode(id) {
  const match = RELEASE_NODES.find((node) => node.id === id);
  if (!match) throw new Error(`[release] unknown release node: ${id}`);
  return match;
}

export function planGraph(admitted) {
  if (!admitted.selected) return [];
  if (admitted.phase === 'promote') {
    if (!admitted.verifiedImmutable) throw new Error('[release] CLI promotion requires the verified immutable result');
    return admitted.rollingComplete ? [] : [cliPromote];
  }
  const completed = admitted.verifiedImmutable ? [cliBuild.id, cliSign.id, cliPublish.id, cliVerify.id]
    : admitted.existingImmutable ? [cliBuild.id, cliSign.id, cliPublish.id]
      : admitted.historicalCandidate ? [cliBuild.id, cliSign.id] : [];
  if (admitted.rollingComplete || admitted.phase === 'candidate') completed.push(cliPromote.id);
  return RELEASE_NODES.filter((node) => !completed.includes(node.id));
}
