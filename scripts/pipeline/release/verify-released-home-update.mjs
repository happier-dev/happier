#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { signHomeKeyChallenge } from '../../release/release-assets-e2e/bin/homeKeySignIn.cjs';

const exec = promisify(execFile);

// The immutable Server release contains both Darwin architectures.
const RELEASE = 'https://github.com/happier-dev/happier/releases/download/server-v0.2.30';
const RELEASE_SHA256 = Object.freeze({
  'darwin-arm64': 'c93b1a148f60e2d21af9a4c418511f33f183b2be201559ba6f318c3a26805976',
  'darwin-x64': '3c7c102cddaf41aaf2c7b9e7812348c4ec17e38ef2f02f319a79209b76d9ecf0',
  'linux-arm64': '43dd6db07245a5de0264d8ac5987c0a7b060087ab4bc1f46fb6bdb271b68e5da',
  'linux-x64': '21d7c5ffbaecc956cdec54fd9b1a2ac2285d2fd74b27218ef59ab7a15e58295a',
});

// Same installation/startup budget as verify-artifacts.mjs.
const SMOKE_TIMEOUT_MS = Number.parseInt(process.env.HAPPIER_RELEASE_SERVER_SMOKE_TIMEOUT_MS, 10) > 0
  ? Number.parseInt(process.env.HAPPIER_RELEASE_SERVER_SMOKE_TIMEOUT_MS, 10)
  : 120_000;

async function downloadReleasedServer(target, expectedDigest, scratch) {
  const name = `happier-server-v0.2.30-${target}.tar.gz`;
  const path = join(scratch, name);
  const response = await fetch(`${RELEASE}/${name}`, { signal: AbortSignal.timeout(SMOKE_TIMEOUT_MS) });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Downloading ${name} returned HTTP ${response.status}`);
  }
  await pipeline(response.body, createWriteStream(path));
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  assert(digest.digest('hex') === expectedDigest, `SHA-256 mismatch for ${name}`);
  return path;
}

async function resolveServerProgram(inputPath, extractDir) {
  const input = resolve(inputPath);
  if (!input.endsWith('.tar.gz')) {
    return (await stat(input)).isDirectory() ? join(input, 'happier-server') : input;
  }
  await mkdir(extractDir);
  // Both inputs are finished Server release archives. The predecessor is pinned
  // before extraction, and the caller supplies the finished candidate.
  await exec('tar', ['-xzf', input, '-C', extractDir], { timeout: SMOKE_TIMEOUT_MS });
  const roots = await readdir(extractDir, { withFileTypes: true });
  assert(roots.length === 1 && roots[0].isDirectory(), 'Expected one Server payload directory');
  return join(extractDir, roots[0].name, 'happier-server');
}

function startHome(program, { env, label, receiptPath }) {
  const nonce = randomUUID();
  const child = spawn(program, [], {
    cwd: dirname(program),
    env: {
      ...env,
      ...(receiptPath ? {
        HAPPIER_SERVER_STARTUP_RECEIPT_PATH: receiptPath,
        HAPPIER_SERVER_STARTUP_RECEIPT_NONCE: nonce,
      } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stopped = new AbortController();
  const closed = new Promise((resolveClose) => child.once('close', (code, signal) => {
    stopped.abort(new Error(`${label} exited (code ${code}, signal ${signal})`));
    resolveClose({ code, signal });
  }));
  child.once('error', () => stopped.abort(new Error(`Could not start ${label}`)));

  let tail = '';
  let releasedPort;
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      const recent = tail + chunk;
      // The 0.2.30 receipt lacks the bound port. Fastify logs its ephemeral port.
      releasedPort ??= /Server listening at http:\/\/127\.0\.0\.1:(\d+)/u.exec(recent)?.[1];
      tail = recent.slice(-24_000);
    });
  }

  return {
    printLogs(redactions) {
      let safe = tail;
      for (const value of redactions) safe = safe.replaceAll(value, '[redacted]');
      console.error(`[release] ${label} last log lines:\n${safe.trimEnd().split('\n').slice(-30).join('\n')}`);
    },
    async ready() {
      const signal = AbortSignal.any([stopped.signal, AbortSignal.timeout(SMOKE_TIMEOUT_MS)]);
      try {
        for (;;) {
          signal.throwIfAborted();
          let port = releasedPort;
          if (receiptPath) {
            const receipt = await readFile(receiptPath, 'utf8').then(JSON.parse, (error) => {
              if (error.code !== 'ENOENT') throw error;
              return null;
            });
            port = receipt?.nonce === nonce ? receipt.port : undefined;
          }
          if (port) {
            const origin = `http://127.0.0.1:${port}`;
            const response = await fetch(`${origin}/ready`, { signal, headers: { connection: 'close' } });
            await response.body?.cancel();
            if (response.ok) return origin;
          }
          await delay(100, undefined, { signal });
        }
      } catch (error) {
        throw new Error(`${label} did not become ready`, { cause: stopped.signal.reason ?? error });
      }
    },
    async stop({ afterFailure }) {
      const requested = !stopped.signal.aborted && child.kill('SIGTERM');
      const deadline = requested ? setTimeout(() => child.kill('SIGKILL'), SMOKE_TIMEOUT_MS) : undefined;
      try {
        const { code, signal } = await closed;
        assert((afterFailure && !requested) || (requested && code === 0), `${label} did not stop cleanly (code ${code}, signal ${signal})`);
      } finally {
        clearTimeout(deadline);
      }
    },
  };
}

async function withHome(program, options, redactions, use) {
  const home = startHome(program, options);
  let failed = false;
  try {
    return await use(await home.ready());
  } catch (error) {
    failed = true;
    home.printLogs(redactions);
    throw error;
  } finally {
    try {
      await home.stop({ afterFailure: failed });
    } catch (error) {
      if (!failed) {
        home.printLogs(redactions);
        throw error;
      }
      console.error('[release] Server cleanup failed:', error.message);
    }
  }
}

async function request(origin, path, { token, body } = {}) {
  const method = body === undefined ? 'GET' : 'POST';
  const response = await fetch(origin + path, {
    method,
    headers: {
      connection: 'close',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(SMOKE_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${method} ${path} returned HTTP ${response.status}`);
  }
  return response.json();
}

function createSignIn(redactions) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const seed = Buffer.from(privateKey.export({ format: 'jwk' }).d, 'base64url');
  const publicKeyBase64 = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
  const contentKey = generateKeyPairSync('x25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const binding = {
    contentPublicKey: contentKey.toString('base64'),
    contentPublicKeySig: sign(null, Buffer.concat([Buffer.from('Happy content key v1\0'), contentKey]), privateKey).toString('base64'),
  };
  redactions.push(publicKeyBase64, binding.contentPublicKey, binding.contentPublicKeySig);
  return async (origin, expectedAccountId) => {
    let proof;
    if (expectedAccountId) {
      const challenge = await request(origin, '/v1/auth/challenge', { body: { expectedAccountId } });
      // The response omits the Account binding. The fixture and redeem request
      // must both carry it for an explicit sign-in to the migrated Account.
      proof = { ...signHomeKeyChallenge({ ...challenge, expectedAccountId }, seed), expectedAccountId };
      redactions.push(challenge.challengeId, challenge.nonce);
    } else {
      const challenge = randomBytes(32);
      proof = {
        publicKey: publicKeyBase64,
        challenge: challenge.toString('base64'),
        signature: sign(null, challenge, privateKey).toString('base64'),
      };
      redactions.push(proof.challenge);
    }
    redactions.push(proof.signature);
    const { token } = await request(origin, '/v1/auth', { body: { ...proof, ...binding } });
    assert(typeof token === 'string' && token.length > 0, 'Sign-in did not return a bearer token');
    redactions.push(token);
    const { id } = await request(origin, '/v1/account/profile', { token });
    assert(typeof id === 'string' && id.length > 0, 'Sign-in did not return an Account');
    return { id, token };
  };
}

async function printSqliteVersion(program, target, env) {
  const macOS = process.platform === 'darwin'
    ? (await exec('/usr/bin/sw_vers', ['-productVersion'])).stdout.trim()
    : 'n/a';
  // This executes the packaged Bun runtime itself with the same default
  // bun:sqlite binding used by the Server. On macOS that is Apple's library.
  const { stdout } = await exec(program, ['--eval', `
    import { Database } from 'bun:sqlite';
    const db = new Database(':memory:');
    console.log(db.query('SELECT sqlite_version() AS version').get().version);
    db.close();
  `], { cwd: dirname(program), env: { ...env, BUN_BE_BUN: '1' }, timeout: SMOKE_TIMEOUT_MS });
  const sqlite = stdout.trim();
  assert(/^\d+\.\d+\.\d+$/u.test(sqlite), 'Packaged Server did not report a SQLite version');
  console.log(`[release] target=${target} host=${process.platform}-${process.arch} macOS=${macOS} SQLite=${sqlite} (packaged Bun)`);
}

async function verifyPluginSummary(origin, token) {
  const pluginId = 'dev.happier.release-update-smoke';
  const path = '/v1/plugins/availability';
  await request(origin, `${path}/collection-writers/claim`, { token, body: { manifest: {
    schemaVersion: 2,
    id: pluginId,
    version: '1.0.0',
    displayName: 'Release update smoke',
    contributes: {},
  } } });
  // The list includes the body-free identity summary by default. omitDeclarations
  // would skip the SQL this smoke is intended to exercise.
  const list = await request(origin, `${path}/intents/list`, { token, body: { pluginIds: [pluginId] } });
  const result = list.intentReads?.find((entry) => entry.pluginId === pluginId)?.response;
  assert(list.failedPluginIds?.length === 0 && result?.intent?.enabled === true
    && typeof result.currentDeclaration?.declarationDigestSha256 === 'string',
  'Plugin list did not return the stored declaration summary');
}

/** Prove a packaged Server can open a Home produced by the released Server. */
export async function verifyReleasedHomeUpdate(candidatePath, target) {
  assert(Object.hasOwn(RELEASE_SHA256, target), `No pinned 0.2.30 Home update archive for ${target}`);
  const scratch = await mkdtemp(join(tmpdir(), 'happier-released-home-update-'));
  const redactions = [];
  let failed = false;
  try {
    const releasedArchive = await downloadReleasedServer(target, RELEASE_SHA256[target], scratch);
    const released = await resolveServerProgram(releasedArchive, join(scratch, 'released'));
    const candidate = await resolveServerProgram(candidatePath, join(scratch, 'candidate'));
    const env = {
      PATH: process.env.PATH,
      HOME: scratch,
      TMPDIR: scratch,
      NODE_ENV: 'production',
      PORT: '0',
      METRICS_ENABLED: 'false',
      HAPPIER_INSTANCE_PING: '0',
      HAPPIER_SERVER_HOST: '127.0.0.1',
      HAPPIER_SERVER_LOG_FORMAT: 'json',
      HAPPIER_SERVER_LIGHT_DATA_DIR: join(scratch, 'home'),
      HAPPIER_DB_PROVIDER: 'sqlite',
      HAPPIER_SQLITE_AUTO_MIGRATE: '1',
    };
    await printSqliteVersion(candidate, target, env);
    const signIn = createSignIn(redactions);
    const previous = await withHome(released, { env, label: 'Server 0.2.30' }, redactions, async (origin) => {
      const account = await signIn(origin);
      const tag = randomUUID();
      const metadata = Buffer.from(JSON.stringify({ tag })).toString('base64');
      const created = await request(origin, '/v1/sessions', {
        token: account.token, body: { tag, metadata, agentState: null },
      });
      const sessionId = created.session?.id;
      assert(typeof sessionId === 'string' && sessionId.length > 0, 'Server 0.2.30 did not create a Session');
      return { accountId: account.id, sessionId, metadata };
    });

    await withHome(candidate, {
      env: {
        ...env,
        // Exercise the Server side of the updater handoff on the disposable
        // Home. This is the packaged runtime contract in serverRuntimeContract.ts.
        HAPPIER_UPDATER_FORWARD_RECOVERY_CAPABILITY: 'personal-home-update-record-v1',
      },
      label: 'candidate Server',
      receiptPath: join(scratch, 'ready.json'),
    }, redactions, async (origin) => {
      const account = await signIn(origin, previous.accountId);
      assert(account.id === previous.accountId, 'Updated Home returned a different Account');
      const { session } = await request(origin, `/v2/sessions/${encodeURIComponent(previous.sessionId)}`, { token: account.token });
      assert(session?.id === previous.sessionId && session.metadata === previous.metadata, 'Updated Home lost the Session or its metadata');
      await verifyPluginSummary(origin, account.token);
    });
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      await rm(scratch, { recursive: true, force: true });
    } catch (error) {
      if (!failed) throw error;
      console.error('[release] Temporary Home cleanup failed:', error.message);
    }
  }
  console.log('[release] 0.2.30 Home update retained the Account and Session and read the plugin declaration summary');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [candidate, target] = process.argv.slice(2);
  if (!candidate || !target || process.argv.length !== 4) {
    console.error('Usage: node verify-released-home-update.mjs <Server archive or unpacked program> <target>');
    process.exitCode = 2;
  } else {
    try {
      await verifyReleasedHomeUpdate(candidate, target);
    } catch (error) {
      console.error(`[release] ${error.message}${error.cause?.message ? `: ${error.cause.message}` : ''}`);
      process.exitCode = 1;
    }
  }
}
