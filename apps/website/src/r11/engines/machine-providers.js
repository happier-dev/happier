// The one list of places a Happier session can run, for every page that names or draws them (the machine picker figure,
// the Machines brand wall, counts in copy). PROVIDERS is the product's bundled machine provider plugins: one entry per
// plugin in apps/cli/assets/bundled-plugin-manifests (machine-*.json plus devcontainer.json), named by the plugin's
// machine provisioner title. Vercel's title is "Vercel" with kind "sandbox"; the site uses Vercel's product name.
// `ready`: ready in 0.3 (the rest ship as preview plugins). `browser`: the provisioner is browserReachable, so it can be
// started from a phone or browser with no machine online. `mark` is a key of engines/marks-r11.js MARKS.
// `home`: a Home can connect it to provide cloud computers (its plugin package declares hosted sizes).
// Add a provider here and every consumer picks it up; never copy these names into page data.

/** Running straight on a computer you own; not a plugin. */
export const OWN_COMPUTERS = [
  { id: 'mac', name: 'macOS', mark: 'apple' },
  { id: 'linux', name: 'Linux', mark: 'linux' },
  { id: 'windows', name: 'Windows', mark: 'windows' },
];

/** where: 'local' (on a computer you own), 'server' (a server you own or rent), 'cloud' (a cloud sandbox or VM). */
export const PROVIDERS = [
  {
    id: 'devcontainer',
    name: 'Docker container',
    mark: 'docker',
    where: 'local',
    ready: true,
  },
  { id: 'lima', name: 'Lima', mark: 'lima', where: 'local', ready: true },
  { id: 'lume', name: 'Lume', mark: 'lume', where: 'local' },
  {
    id: 'docker-sandboxes',
    name: 'Docker Sandboxes',
    mark: 'docker',
    where: 'local',
  },
  { id: 'cua', name: 'Cua', mark: 'cua', where: 'local' },
  { id: 'crabbox', name: 'Crabbox', mark: 'crabbox', where: 'local' },
  { id: 'ssh', name: 'SSH', mark: 'ssh', where: 'server' },
  { id: 'coder', name: 'Coder', mark: 'coder', where: 'server' },
  { id: 'hetzner', name: 'Hetzner', mark: 'hetzner', where: 'server' },
  {
    id: 'digitalocean',
    name: 'DigitalOcean',
    mark: 'digitalocean',
    where: 'server',
  },
  {
    id: 'vercel',
    name: 'Vercel Sandbox',
    mark: 'vercel',
    where: 'cloud',
    browser: true,
  },
  {
    id: 'e2b',
    name: 'E2B',
    mark: 'e2b',
    where: 'cloud',
    browser: true,
    home: true,
  },
  {
    id: 'daytona',
    name: 'Daytona',
    mark: 'daytona',
    where: 'cloud',
    browser: true,
  },
  {
    id: 'upstash-box',
    name: 'Upstash Box',
    mark: 'upstash',
    where: 'cloud',
    browser: true,
  },
  { id: 'modal', name: 'Modal', mark: 'modal', where: 'cloud' },
  { id: 'fly', name: 'Fly Machines', mark: 'fly', where: 'cloud' },
  { id: 'railway', name: 'Railway', mark: 'railway', where: 'cloud' },
  { id: 'freestyle', name: 'Freestyle', mark: 'freestyle', where: 'cloud' },
  { id: 'boat', name: 'Boat', mark: 'boat', where: 'cloud', home: true },
  { id: 'maritime', name: 'Maritime', mark: 'maritime', where: 'cloud' },
  { id: 'superserve', name: 'Superserve', mark: 'superserve', where: 'cloud' },
  { id: 'agent37', name: 'Agent37', mark: 'agent37', where: 'cloud' },
];

export const PROVIDER_COUNT = PROVIDERS.length;
// Plugins whose main provisioner bills in the cloud (manifest billing.location 'cloud'): the cloud sandboxes plus Coder,
// Hetzner and DigitalOcean. SSH reaches a host you already have, so it is not counted.
export const CLOUD_PROVIDER_COUNT = PROVIDERS.filter(
  (p) => p.where === 'cloud' || (p.where === 'server' && p.id !== 'ssh'),
).length;
export const providerNames = (pred = () => true) =>
  PROVIDERS.filter(pred).map((p) => p.name);
/** "A, B and C" */
export const listNames = (names) =>
  names.length < 2
    ? names.join('')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
