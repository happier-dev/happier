import { mkdir, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// Model Metro's HTTP boundary and keep the installed Hermes compiler real.
export const nativeMetroServerSource = `
const port = Number(process.env.TEST_PORT ?? process.argv[process.argv.indexOf('--port') + 1]);
require('node:http').createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/status') return res.end('packager-status:running');
  if (url.pathname === '/') {
    return res.end(JSON.stringify({ launchAsset: { url: '/index.bundle?platform=' + url.searchParams.get('platform') } }));
  }
  if (url.pathname === '/index.bundle') return res.end('globalThis.fixture = true;');
  res.writeHead(404).end();
}).listen(port, '127.0.0.1', () => console.log('listening'));
`;

export async function linkNativeMetroCompiler(projectDir) {
  const modules = join(projectDir, 'node_modules');
  const require = createRequire(new URL('../../../../ui/package.json', import.meta.url));
  const reactNative = dirname(require.resolve('react-native/package.json'));
  await mkdir(modules, { recursive: true });
  await symlink(reactNative, join(modules, 'react-native'), 'junction');
}
