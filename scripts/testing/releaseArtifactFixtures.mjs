// Release artifact test fixtures shared by release contract tests.
//
// - Minisign envelopes are real minisign 2 signatures the canonical verifier
//   (@happier-dev/release-runtime/minisign) accepts, so tests exercise actual signature
//   verification instead of stubbing a `minisign` binary. The `.minisig` 0.2 reads is
//   made and checked by minisign's own program.
// - Base CLI payload files satisfy verify-artifacts' always-on CLI runtime attestation.
//   When HAPPIER_TEST_RUNTIME_SMOKE_MARKER is set, each smoke step appends its marker
//   there so a test can prove which runtime boundaries were exercised.

import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MINISIGN2_ALGORITHM = Buffer.from('SL');
const MINISIGN2_CONTEXT = Buffer.from('minisign');

/**
 * @param {{ keyIdByte?: number; trustedComment?: string }} [options]
 * @returns {{ publicKeyFile: string; sign: (message: string | Uint8Array) => string }}
 */
export function createMinisignTestSigner({ keyIdByte = 1, trustedComment = 'happier release test' } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('slh-dsa-sha2-128s');
  const keyId = Buffer.alloc(8, keyIdByte);
  const rawPublicKey = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const publicKeyFile = `untrusted comment: minisign test public key\n${
    Buffer.concat([MINISIGN2_ALGORITHM, keyId, rawPublicKey]).toString('base64')
  }\n`;
  return {
    publicKeyFile,
    sign(message) {
      const signed = Buffer.concat([createHash('sha256').update(message).digest(), Buffer.from(trustedComment)]);
      const signature = sign(null, signed, { key: privateKey, context: MINISIGN2_CONTEXT });
      return [
        'untrusted comment: signature from minisign test key',
        Buffer.concat([MINISIGN2_ALGORITHM, keyId, signature]).toString('base64'),
        `trusted comment: ${trustedComment}`,
        '',
      ].join('\n');
    },
  };
}

/** @type {string[]} */
const testDirectories = [];
process.once('exit', () => { for (const directory of testDirectories) rmSync(directory, { recursive: true, force: true }); });

/** @param {string} prefix A directory that goes when this process ends. */
function createTestDirectory(prefix) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  testDirectories.push(directory);
  return directory;
}

/** Puts the pinned minisign program on this process's PATH, unless version 2 is there. */
export function useMinisignProgram() {
  const downloads = createTestDirectory('happier-test-minisign-');
  const bootstrap = fileURLToPath(new URL('../../.github/actions/bootstrap-minisign/bootstrap-minisign.sh', import.meta.url));
  const bin = execFileSync('bash', [bootstrap], {
    env: { ...process.env, RUNNER_TEMP: downloads, GITHUB_PATH: '' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  if (bin) process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ''}`;
}

/**
 * A throwaway key without a passphrase, made by minisign's own program: the kind 0.2 reads, or the new kind.
 * @param {{ kind?: '0.2' | '0.3' }} [options]
 */
export function createMinisignProgramKey({ kind = '0.2' } = {}) {
  const directory = createTestDirectory('happier-test-minisign-key-');
  const [publicKeyPath, secretKeyPath] = [join(directory, 'test.pub'), join(directory, 'test.key')];
  execFileSync('minisign', ['-G', '-W', ...(kind === '0.2' ? ['-E'] : []), '-p', publicKeyPath, '-s', secretKeyPath], { stdio: 'pipe' });
  return {
    publicKeyFile: readFileSync(publicKeyPath, 'utf8'),
    /** @param {string} path */
    signFile(path) {
      execFileSync('minisign', ['-S', '-s', secretKeyPath, '-m', path, '-x', `${path}.minisig`], { stdio: 'pipe' });
    },
  };
}

/**
 * Node options under which the release tooling trusts these test keys in place of the two release keys.
 * @param {{ publicKeyFile: string; publicKeyFile02: string }} keys
 */
export function releaseTestKeyNodeArgs({ publicKeyFile, publicKeyFile02 }) {
  const keyLine = publicKeyFile.trim().split('\n').at(-1);
  const source = `
    import fs from 'node:fs';
    import { registerHooks, syncBuiltinESMExports } from 'node:module';
    const readFileSync = fs.readFileSync;
    fs.readFileSync = (path, ...rest) => String(path).endsWith('/scripts/release/installers/happier-release.pub')
      ? ${JSON.stringify(publicKeyFile02)} : readFileSync(path, ...rest);
    syncBuiltinESMExports();
    registerHooks({ load(url, context, next) {
      const loaded = next(url, context);
      return /release-runtime\\/(?:src|dist)\\/minisign\\.(?:ts|js)$/.test(url)
        ? { ...loaded, source: Buffer.from(loaded.source).toString().replace(/U0[w-z][A-Za-z0-9+\\/]{53}/, ${JSON.stringify(keyLine)}) }
        : loaded;
    } });`;
  return ['--import', `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`];
}

export function createBaseCliRuntimeSmokeFixtureFiles(version) {
  const markerWrite = "appendFileSync(process.env.HAPPIER_TEST_RUNTIME_SMOKE_MARKER || devNull, ";
  const cjsMarkerPath = "(process.env.HAPPIER_TEST_RUNTIME_SMOKE_MARKER || require('node:os').devNull)";
  return {
    happier: `#!/usr/bin/env bash
if [[ "\${1:-}" == /*.mjs ]]; then
  HAPPIER_TEST_NATIVE_SCRIPT=1 exec node "$@"
fi
printf '%s\\n' '${version}'
`,
    'package-dist/chunks/chunk-FIXTURE.js': `
      import { appendFileSync } from 'node:fs';
      import { devNull } from 'node:os';
      export const AgentRuntimeDaemonServiceResponseV1Schema = {
        safeParse({ result }) {
          if (process.env.HAPPIER_TEST_NATIVE_SCRIPT !== '1') throw new Error('archive executable did not launch the probe');
          ${markerWrite}result.kind + '\\n');
          return { success: true };
        },
      };
    `,
    'tools/unpacked/rg': `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" == '--version' ]]; then
  printf 'rg-version\\n' >> "\${HAPPIER_TEST_RUNTIME_SMOKE_MARKER:-/dev/null}"
  printf 'ripgrep 14.1.0\\n'
  exit 0
fi
printf 'rg-search\\n' >> "\${HAPPIER_TEST_RUNTIME_SMOKE_MARKER:-/dev/null}"
pattern="\${@: -2:1}"
file="\${@: -1}"
grep -F -- "$pattern" "$file"
`,
    'tools/unpacked/zellij': `#!/usr/bin/env bash
set -euo pipefail
[[ "\${1:-}" == '--version' ]]
printf 'zellij-version\\n' >> "\${HAPPIER_TEST_RUNTIME_SMOKE_MARKER:-/dev/null}"
printf 'zellij 0.44.3\\n'
`,
    'package-dist/index.mjs': `
      import { appendFileSync } from 'node:fs';
      import { devNull } from 'node:os';
      if (!process.argv.includes('--version')) throw new Error('package-dist version flag missing');
      if (process.env.NODE_PATH) throw new Error('package-dist inherited NODE_PATH');
      ${markerWrite}'package-dist-version\\n');
      console.log(${JSON.stringify(version)});
    `,
    'package-dist/runtime/archiveExtraction.mjs': `
      import { mkdir, writeFile } from 'node:fs/promises';
      import { join } from 'node:path';
      export async function extractArchivePayloadToDirectory({ extractDir }) {
        await mkdir(extractDir, { recursive: true });
        await writeFile(join(extractDir, 'tool.txt'), 'archive payload\\n');
      }
    `,
    'package-dist/runtime/workflowDocumentV1.mjs': `
      export const parseWorkflowDocumentYamlIngressV1 = async (yaml) => ({ ok: true, document: yaml });
      export const serializeWorkflowDocumentYamlV1 = async (document) => document;
    `,
    'package-dist/runtime/pushNotifications.mjs': `
      import { request } from 'node:https';
      import { once } from 'node:events';
      export class PushNotificationClient {
        async sendPushNotifications(messages) {
          const sent = request({ method: 'POST', path: '/--/api/v2/push/send' });
          const response = once(sent, 'response');
          sent.end(JSON.stringify(messages));
          await response;
          return { acceptedCount: messages.length };
        }
      }
    `,
    'node_modules/@modelcontextprotocol/client/package.json': JSON.stringify({
      name: '@modelcontextprotocol/client', type: 'module', exports: { '.': { require: './dist/index.cjs' } },
    }),
    'node_modules/@modelcontextprotocol/server/package.json': JSON.stringify({
      name: '@modelcontextprotocol/server', type: 'module', exports: { '.': { require: './dist/index.cjs' } },
    }),
    'node_modules/@modelcontextprotocol/client/dist/index.cjs': `
      const { appendFileSync } = require('node:fs');
      appendFileSync(${cjsMarkerPath}, 'mcp-cjs\\n');
      const mark = (value) => appendFileSync(${cjsMarkerPath}, value + '\\n');
      exports.Client = class Client {
        async connect(transport) { this.transport = transport; }
        async ping() { if (!this.transport.other.server) throw new Error('MCP server missing'); mark('mcp-ping'); return {}; }
        async listTools() { mark('mcp-list'); return { tools: this.transport.other.server.tools }; }
        async callTool({ name, arguments: args }) {
          mark('mcp-call');
          return await this.transport.other.server.tools.find((entry) => entry.name === name).handler(args);
        }
        async close() {}
      };
      exports.InMemoryTransport = class InMemoryTransport {
        static createLinkedPair() {
          const client = {};
          const server = {};
          client.other = server;
          server.other = client;
          return [client, server];
        }
      };
    `,
    'node_modules/@modelcontextprotocol/server/dist/index.cjs': `
      const { appendFileSync } = require('node:fs');
      exports.McpServer = class McpServer {
        constructor() {
          this.tools = [];
          appendFileSync(${cjsMarkerPath}, 'mcp-server\\n');
        }
        registerTool(name, _metadata, handler) { this.tools.push({ name, handler }); }
        async connect(transport) { transport.server = { tools: this.tools }; }
        async close() {}
      };
    `,
    'node_modules/zod/package.json': JSON.stringify({
      name: 'zod', type: 'module', exports: { '.': { import: './index.js', require: './index.cjs' } },
    }),
    'node_modules/zod/index.js': "export const z = { string: () => ({ type: 'string' }), object: (shape) => shape };\n",
    'node_modules/zod/index.cjs': "exports.z = { string: () => ({ type: 'string' }), object: (shape) => shape };\n",
    'node_modules/sharp/package.json': JSON.stringify({ name: 'sharp', main: './index.cjs' }),
    'node_modules/sharp/index.cjs': `
      const { appendFileSync } = require('node:fs');
      module.exports = function sharp({ create }) {
        if (create.width !== 1 || create.height !== 1) throw new Error('sharp smoke must encode 1x1');
        return { png: () => ({ toBuffer: async () => {
          appendFileSync(${cjsMarkerPath}, 'sharp\\n');
          return Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
        } }) };
      };
    `,
    'node_modules/@homebridge/node-pty-prebuilt-multiarch/package.json': JSON.stringify({
      name: '@homebridge/node-pty-prebuilt-multiarch', main: './index.cjs',
    }),
    'node_modules/@homebridge/node-pty-prebuilt-multiarch/index.cjs': `
      require('node:fs').appendFileSync(${cjsMarkerPath}, 'homebridge\\n');
      exports.spawn = () => {};
    `,
    'node_modules/node-pty/package.json': JSON.stringify({ name: 'node-pty', main: './index.cjs' }),
    'node_modules/node-pty/index.cjs': `
      const childProcess = require('node:child_process');
      const { appendFileSync } = require('node:fs');
      exports.spawn = (command, args, options) => {
        if (process.platform !== 'win32' && (command !== '/bin/sh' || args.join(' ') !== '-c printf pty-ok')) {
          throw new Error('node-pty smoke did not use the real POSIX shell recipe');
        }
        appendFileSync(${cjsMarkerPath}, 'node-pty\\n');
        const child = childProcess.spawn(command, args, { cwd: options.cwd, env: options.env });
        return {
          onData(handler) { child.stdout.on('data', (chunk) => handler(chunk.toString())); },
          onExit(handler) { child.on('exit', (exitCode, signal) => handler({ exitCode, signal })); },
        };
      };
    `,
  };
}

export function createWindowsBaseCliRuntimeSmokeFixtureFiles(version) {
  const files = createBaseCliRuntimeSmokeFixtureFiles(version);
  files['happier.exe'] = files.happier;
  files['tools/unpacked/rg.exe'] = files['tools/unpacked/rg'];
  delete files.happier;
  delete files['tools/unpacked/rg'];
  delete files['tools/unpacked/zellij'];
  return files;
}
