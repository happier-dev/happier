// The upstream CLI (0.13.3) forwards --script to mcporter in another argv.
// Use mcporter's in-process CLI API (0.7.3) with the same keep-alive config.
import { createRequire, findPackageJSON } from 'node:module';
import { readFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { format } from 'node:util';

export function buildStdinToolArguments(args) {
  const toolArgs = {};
  const fields = { '--script': 'script', '--app-identifier': 'appIdentifier', '--window-id': 'windowId' };
  for (let index = 1; index < args.length; index += 1) {
    if (args[index] === '--json') continue;
    const field = fields[args[index]];
    if (!field || index + 1 >= args.length) throw new Error('Unsupported stdin webview option');
    toolArgs[field] = args[++index];
  }
  return toolArgs;
}

async function main() {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const toolArgs = JSON.parse(input);
  // npm exec exposes the requested package through its node_modules/.bin PATH.
  let cliEntry;
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    try {
      const require = createRequire(join(directory, '__happier_qa__.cjs'));
      cliEntry = require.resolve('@hypothesi/tauri-mcp-cli');
      break;
    } catch { /* Continue to the package's npm exec PATH entry. */ }
  }
  if (!cliEntry) throw new Error('Tauri MCP CLI package is unavailable');
  process.env.MCPORTER_DISABLE_AUTORUN = '1';
  const packagePath = findPackageJSON('mcporter', pathToFileURL(cliEntry));
  const manifest = JSON.parse(await readFile(packagePath, 'utf8'));
  const { runCli } = await import(pathToFileURL(join(dirname(packagePath), manifest.exports['./cli'].import)).href);
  const output = [];
  const log = console.log;
  try {
    console.log = (...values) => output.push(format(...values));
    await runCli([
      '--config', join(homedir(), '.mcporter', 'tauri-mcp-cli.json'),
      'call', 'tauri-mcp-server.webview_execute_js',
      '--args', JSON.stringify(toolArgs), '--output', 'text',
    ]);
  } finally {
    console.log = log;
  }
  // Keep the CLI's JSON text envelope, including for non-JSON string results.
  console.log(JSON.stringify({ text: output.join('\n') }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    // Transport errors may contain the script. Never print the supplied input.
    console.error('Tauri MCP stdin execution failed');
    process.exitCode = 1;
  });
}
