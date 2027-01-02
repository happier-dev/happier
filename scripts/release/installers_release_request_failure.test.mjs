import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const installers = resolve(dirname(fileURLToPath(import.meta.url)), 'installers');
const powerShell = process.env.HAPPIER_TEST_POWERSHELL || 'pwsh';
const powerShellRuns = process.platform !== 'win32' && spawnSync(powerShell, ['-NoProfile', '-Command', 'exit 0']).status === 0;
const quote = (value) => `'${value.replaceAll("'", "''")}'`;

/** How each script is started; its own request goes to `address` in place of api.github.com. */
const scripts = {
  'install.sh': ({ root, address }) => {
    const curl = spawnSync('bash', ['-c', 'command -v curl'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(join(root, 'tools', 'curl'), `#!/usr/bin/env bash
exec ${curl} "\${@/#https:\\/\\/api.github.com/${address.replaceAll('/', '\\/')}}"
`);
    chmodSync(join(root, 'tools', 'curl'), 0o755);
    return ['bash', [join(installers, 'install.sh'), '--without-daemon']];
  },
  'install.sh --version': (options) => {
    const [command, [script]] = scripts['install.sh'](options);
    return [command, [script, '--version']];
  },
  'install.ps1': ({ root, address }) => {
    const source = readFileSync(join(installers, 'install.ps1'), 'utf8').replace(/^\uFEFF/, '');
    // Registry writes and Windows inventory are OS boundaries.
    writeFileSync(join(root, 'install.ps1'), source.replaceAll('[Environment]::SetEnvironmentVariable', '[InstallerTest.Environment]::SetEnvironmentVariable'));
    writeFileSync(join(root, 'run.ps1'), [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -TypeDefinition 'namespace InstallerTest { public static class Environment { public static void SetEnvironmentVariable(string name, string value, System.EnvironmentVariableTarget target) {} } }'",
      'function Get-CimInstance { param($ClassName, $Filter, $ErrorAction) }',
      'function Get-ScheduledTask { param($TaskPath, $ErrorAction) }',
      `function Invoke-RestMethod { param($Uri, $Headers) Microsoft.PowerShell.Utility\\Invoke-RestMethod -Uri $Uri.Replace('https://api.github.com', ${quote(address)}) -Headers $Headers }`,
      `& ${quote(join(root, 'install.ps1'))} -Yes -WithoutDaemon`,
    ].join('\n'));
    return [powerShell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'run.ps1')]];
  },
};

/** Runs one real script while GitHub answers every request with `answer`, or is not there. */
async function run(script, answer) {
  const root = mkdtempSync(join(tmpdir(), 'happier-installer-request-'));
  let requests = 0;
  const server = createServer((_request, response) => {
    requests += 1;
    response.writeHead(answer, { 'Content-Type': 'application/json' });
    response.end('{"message":"from GitHub"}');
  });
  try {
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const address = `http://127.0.0.1:${server.address().port}`;
    if (!answer) await new Promise((done) => server.close(done));
    mkdirSync(join(root, 'tools'));
    mkdirSync(join(root, 'home'));
    const [command, args] = scripts[script]({ root, address });
    const env = {
      ...process.env, PATH: `${join(root, 'tools')}:${process.env.PATH}`,
      HOME: join(root, 'home'), USERPROFILE: join(root, 'home'), HAPPIER_HOME_DIR: join(root, 'state'),
      HAPPIER_INSTALL_DIR: join(root, 'install'), HAPPIER_BIN_DIR: join(root, 'install', 'bin'),
      HAPPIER_INSTALLER_DOWNLOAD_RETRY_DELAY_SECONDS: '0', HAPPIER_NO_PATH_UPDATE: '1', HAPPIER_NONINTERACTIVE: '1', NO_COLOR: '1',
      GITHUB_TOKEN: '', HAPPIER_GITHUB_TOKEN: '',
    };
    for (const name of ['HAPPIER_CHANNEL', 'HAPPIER_PRODUCT', 'HAPPIER_INSTALL_VERSION', 'HAPPIER_RELEASE_ASSETS_DIR', 'HAPPIER_INSTALLER_RUN_ACTION', 'HAPPIER_INSTALLER_ACTION']) delete env[name];
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { output += data; });
    const status = await new Promise((done, fail) => { child.on('error', fail); child.on('close', done); });
    return {
      status, requests, output, installed: existsSync(join(root, 'install')),
      // PowerShell draws an error as a block with a bar at each line start.
      text: output.replace(/\u001b\[[0-9;]*m/g, '').replace(/\s*\n[\s|]*/g, ' '),
    };
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
}

const notFound = 'No stable releases found for Happier CLI.';
// A limit stays for a while, so asking again at once doesn't help.
const answers = [
  ['there is no such release', 404, notFound, 3],
  ['GitHub limits requests', 403, 'GitHub limits requests from this network for now (HTTP 403), so nothing was installed. Try again later.', 1],
  ['GitHub limits requests with the other code', 429, 'GitHub limits requests from this network for now (HTTP 429), so nothing was installed. Try again later.', 1],
  ['GitHub has an error', 503, 'GitHub answered with an error (HTTP 503), so nothing was installed. Try again later.', 3],
  ['GitHub is not there', undefined, 'GitHub could not be reached, so nothing was installed. Check the internet connection and try again later.', 0],
];

for (const script of Object.keys(scripts)) {
  for (const [name, answer, sentence, requests] of answers) {
    test(`${script} says what is true when ${name}`, {
      skip: script === 'install.ps1' && !powerShellRuns && 'Requires PowerShell with POSIX executable fixtures',
    }, async () => {
      const result = await run(script, answer);
      assert.equal(result.status, 1, result.output);
      assert.equal(result.installed, false, result.output);
      assert.ok(result.text.includes(sentence), result.output);
      assert.equal(result.text.includes('releases found'), sentence === notFound, result.output);
      assert.equal(result.requests, requests, result.output);
    });
  }
}
