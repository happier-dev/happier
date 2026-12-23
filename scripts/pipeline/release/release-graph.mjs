// These products share release sequencing but keep their own native build placements.
export const RELEASE_PRODUCTS = Object.freeze({
  cli: { manifest: 'apps/cli/package.json', publisher: 'publish-cli-binaries', signedEngine: true },
  stack: { manifest: 'apps/stack/package.json', publisher: 'publish-hstack-binaries', signedEngine: true },
  server: { manifest: 'apps/server/package.json', publisher: 'publish-server-runtime', signedEngine: true },
  runner: { manifest: 'apps/cli/package.json', publisher: 'publish-runner-binaries', signedEngine: true },
  'ui-web': { manifest: 'apps/ui/package.json', publisher: 'publish-ui-web', signedEngine: false },
});

export function getReleaseProduct(product) {
  if (!Object.hasOwn(RELEASE_PRODUCTS, product)) throw new Error(`[release] unknown release product: ${product}`);
  return RELEASE_PRODUCTS[product];
}

function productNodes(product) {
  const build = { id: `${product}:build`, product, phase: 'build', placement: 'native', deps: [] };
  const sign = product === 'cli'
    ? [{ id: 'cli:sign-darwin', product, phase: 'sign-darwin', placement: 'darwin', deps: [build.id] }]
    : [];
  const publish = { id: `${product}:publish`, product, phase: 'publish', placement: 'release-shared', deps: [build.id, ...sign.map(({ id }) => id)] };
  const verify = { id: `${product}:verify`, product, phase: 'verify', placement: 'verify', deps: [publish.id, build.id] };
  const promote = { id: `${product}:promote`, product, phase: 'promote', placement: 'release-shared', deps: [verify.id] };
  return [build, ...sign, publish, verify, promote];
}

const npm = { id: 'npm:publish', product: 'npm', phase: 'publish', placement: 'npm-oidc', deps: [] };
const deliveryNodes = [
  { id: 'docker:build', product: 'docker', phase: 'build', placement: 'hosted', deps: [], delivery: true, rehearsalOnly: true },
  { id: 'docker:publish', product: 'docker', phase: 'publish', placement: 'release-shared', deps: [], delivery: true },
  { id: 'docs:deploy', product: 'docs', phase: 'deploy', placement: 'cloudflare-deploy', deps: [], delivery: true },
  { id: 'website:deploy', product: 'website', phase: 'deploy', placement: 'cloudflare-deploy', deps: [], delivery: true },
  { id: 'homebrew:publish', product: 'homebrew', phase: 'publish', placement: 'release-shared', deps: [], delivery: true },
  ...['hosted-server', 'hosted-ui'].flatMap((product) => [
    { id: `${product}:image`, product, phase: 'image', placement: 'release-shared', deps: [], delivery: true },
    { id: `${product}:deploy`, product, phase: 'deploy', placement: 'release-shared', deps: [`${product}:image`], delivery: true },
  ]),
];

const localRehearsalNodes = [
  { id: 'ios:build', product: 'ios', phase: 'build', placement: 'darwin', deps: [], localOnly: true },
  { id: 'desktop:build', product: 'desktop', phase: 'build', placement: 'darwin', deps: [], localOnly: true },
];

export const LOCAL_ALPHA_REHEARSAL_PRODUCTS = Object.freeze(localRehearsalNodes.map(({ product }) => product));
export const RELEASE_NODES = Object.freeze([...Object.keys(RELEASE_PRODUCTS).flatMap(productNodes), npm, ...deliveryNodes, ...localRehearsalNodes]);

export function getReleaseNode(id) {
  const match = RELEASE_NODES.find((node) => node.id === id);
  if (!match) throw new Error(`[release] unknown release node: ${id}`);
  return match;
}

export function planGraph(admitted) {
  if (!admitted.selected) return [];
  const product = admitted.product ?? 'cli';
  const nodes = RELEASE_NODES.filter((node) => node.product === product
    && (!node.localOnly || (admitted.run === 'local' && admitted.environment === 'alpha' && admitted.rehearsal)));
  if (admitted.rehearsal) return nodes.filter(({ phase }) => phase === 'build');
  if (admitted.phase === 'promote') {
    if (!admitted.verifiedImmutable) throw new Error('[release] promotion requires the verified immutable result');
    return admitted.rollingComplete ? [] : nodes.filter((node) => node.phase === 'promote');
  }
  return nodes.filter(({ phase, rehearsalOnly }) => {
    if (rehearsalOnly) return false;
    if (phase === 'promote' && (admitted.rollingComplete || admitted.phase === 'candidate')) return false;
    if (admitted.verifiedImmutable) return phase === 'promote';
    if (admitted.existingImmutable) return phase === 'verify' || phase === 'promote';
    if (admitted.historicalCandidate) return phase !== 'build' && phase !== 'sign-darwin';
    return true;
  });
}
