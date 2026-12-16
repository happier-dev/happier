import assert from 'node:assert/strict';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  finalizeDarwinReleaseArchive,
  listDarwinPayloadMachOCode,
  notarizeDarwinPayload,
  repairAdHocDarwinPayloadSignatures,
  resolveDarwinPayloadNotarizationCommands,
  runCodesignWithRetry,
  runGatekeeperAssessment,
  snapshotDarwinPayload,
  verifyDarwinPayloadNotarizationEvidence,
} from './notarize-standalone-binary.mjs';

const MACH_O_64_LE_MAGIC = Buffer.from([0xcf, 0xfa, 0xed, 0xfe]);

function writeMachOFixture(filePath, suffix, fileType = 2) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const header = Buffer.alloc(32);
  MACH_O_64_LE_MAGIC.copy(header);
  header.writeUInt32LE(fileType, 12);
  writeFileSync(filePath, Buffer.concat([header, Buffer.from(suffix)]));
  chmodSync(filePath, 0o755);
}

test('the Darwin codesign runner loads from control without archive dependencies', (t) => {
  const control = mkdtempSync(path.join(os.tmpdir(), 'happier-codesign-control-'));
  t.after(() => rmSync(control, { recursive: true, force: true }));
  for (const relativePath of [
    'scripts/pipeline/release/notarize-standalone-binary.mjs',
    'scripts/pipeline/release/node-archive.mjs',
    'packages/cli-common/cliDistBuildManifest.cjs',
  ]) {
    const localPath = path.join(control, relativePath);
    mkdirSync(path.dirname(localPath), { recursive: true });
    copyFileSync(new URL(`../../../${relativePath}`, import.meta.url), localPath);
  }
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { runCodesignWithRetry } from './scripts/pipeline/release/notarize-standalone-binary.mjs';
    if (typeof runCodesignWithRetry !== 'function') process.exit(1);
  `], { cwd: control });
});

test('Darwin payload Mach-O discovery is exhaustive, deterministic, inside-out, and ignores executable scripts', () => {
  const payloadDir = mkdtempSync(path.join(os.tmpdir(), 'happier-darwin-payload-discovery-'));
  try {
    writeMachOFixture(path.join(payloadDir, 'happier'), 'root');
    writeMachOFixture(path.join(payloadDir, 'tools', 'rg'), 'tool');
    writeMachOFixture(
      path.join(payloadDir, 'node_modules', 'esbuild', 'node_modules', '@esbuild', 'darwin-arm64', 'bin', 'esbuild'),
      'esbuild',
    );
    const dylibPath = path.join(payloadDir, 'node_modules', 'native', 'addon.node');
    writeMachOFixture(dylibPath, 'addon', 6);
    const scriptPath = path.join(payloadDir, 'scripts', 'run.sh');
    mkdirSync(path.dirname(scriptPath), { recursive: true });
    writeFileSync(scriptPath, '#!/bin/sh\nexit 0\n', 'utf8');
    chmodSync(scriptPath, 0o755);
    const javaClassPath = path.join(payloadDir, 'node_modules', 'example', 'Main.class');
    mkdirSync(path.dirname(javaClassPath), { recursive: true });
    writeFileSync(
      javaClassPath,
      Buffer.from('cafebabe0000003d00100a00020003070004', 'hex'),
    );
    chmodSync(javaClassPath, 0o755);

    assert.deepEqual(
      listDarwinPayloadMachOCode(payloadDir).map(({
        relativePath,
        executable,
        gatekeeperAssessable,
        requiresJitEntitlement,
      }) => ({
        relativePath,
        executable,
        gatekeeperAssessable,
        requiresJitEntitlement,
      })),
      [
        {
          relativePath: 'node_modules/esbuild/node_modules/@esbuild/darwin-arm64/bin/esbuild',
          executable: true,
          gatekeeperAssessable: true,
          requiresJitEntitlement: false,
        },
        {
          relativePath: 'node_modules/native/addon.node',
          executable: true,
          gatekeeperAssessable: false,
          requiresJitEntitlement: false,
        },
        {
          relativePath: 'tools/rg',
          executable: true,
          gatekeeperAssessable: true,
          requiresJitEntitlement: false,
        },
        {
          relativePath: 'happier',
          executable: true,
          gatekeeperAssessable: true,
          requiresJitEntitlement: true,
        },
      ],
    );
  } finally {
    rmSync(payloadDir, { recursive: true, force: true });
  }
});

test('Darwin payload notarization signs and strictly verifies every Mach-O leaf before archiving the complete payload', () => {
  const commands = resolveDarwinPayloadNotarizationCommands({
    payloadPath: '/tmp/happier-v1.2.3-darwin-arm64',
    identity: 'Developer ID Application: Happier Dev (TEAMID)',
    machOCode: [
      {
        path: '/tmp/happier-v1.2.3-darwin-arm64/node_modules/@esbuild/darwin-arm64/bin/esbuild',
        relativePath: 'node_modules/@esbuild/darwin-arm64/bin/esbuild',
        executable: true,
        gatekeeperAssessable: true,
        requiresJitEntitlement: false,
      },
      {
        path: '/tmp/happier-v1.2.3-darwin-arm64/node_modules/native/addon.node',
        relativePath: 'node_modules/native/addon.node',
        executable: true,
        gatekeeperAssessable: false,
        requiresJitEntitlement: false,
      },
      {
        path: '/tmp/happier-v1.2.3-darwin-arm64/happier',
        relativePath: 'happier',
        executable: true,
        gatekeeperAssessable: true,
        requiresJitEntitlement: true,
      },
    ],
    zipPath: '/tmp/notary/happier-payload.zip',
    keyPath: '/tmp/notary/AuthKey_KEY.p8',
    keyId: 'KEY',
    issuerId: 'ISSUER',
    submissionId: '00000000-0000-0000-0000-000000000000',
    logPath: '/tmp/notary/notary-log.json',
    entitlementsPath: '/tmp/notary/bun-standalone.entitlements.plist',
  });

  assert.deepEqual(
    commands.codesign.map(([, args]) => args.at(-1)),
    [
      '/tmp/happier-v1.2.3-darwin-arm64/node_modules/@esbuild/darwin-arm64/bin/esbuild',
      '/tmp/happier-v1.2.3-darwin-arm64/node_modules/native/addon.node',
      '/tmp/happier-v1.2.3-darwin-arm64/happier',
    ],
  );
  assert.equal(commands.codesign.every(([, args]) => (
    args.includes('--options')
    && args.includes('runtime')
    && args.includes('--timestamp')
  )), true);
  const rootExecutableSign = commands.codesign.find(([, args]) => args.at(-1).endsWith('/happier'));
  assert.deepEqual(rootExecutableSign?.[1].slice(-3), [
    '--entitlements',
    '/tmp/notary/bun-standalone.entitlements.plist',
    '/tmp/happier-v1.2.3-darwin-arm64/happier',
  ]);
  assert.equal(rootExecutableSign?.[1].some((arg) => (
    arg.includes('preserve-metadata') && arg.includes('entitlements')
  )), false);
  assert.equal(commands.codesign
    .filter(([, args]) => args.at(-1) !== rootExecutableSign?.[1].at(-1))
    .every(([, args]) => (
      args.includes('--preserve-metadata=identifier,entitlements,launch-constraints,library-constraints')
      && !args.includes('--entitlements')
    )), true);
  assert.deepEqual(
    commands.verify.map(([, args]) => args.at(-1)),
    commands.codesign.map(([, args]) => args.at(-1)),
  );
  assert.equal(commands.verify.every(([, args]) => args.includes('--strict=all')), true);
  const rootExecutableVerify = commands.verify.find(([, args]) => args.at(-1).endsWith('/happier'));
  assert.equal(rootExecutableVerify?.[1].includes('-R'), true);
  assert.equal(
    rootExecutableVerify?.[1].includes('=entitlement["com.apple.security.cs.allow-jit"] exists'),
    true,
    'codesign must parse the quoted entitlement key and require it to exist',
  );
  assert.equal(commands.verify
    .filter(([, args]) => args.at(-1) !== rootExecutableVerify?.[1].at(-1))
    .every(([, args]) => !args.includes('-R')), true);
  assert.deepEqual(commands.archive, [
    'ditto',
    [
      '-c',
      '-k',
      '--keepParent',
      '/tmp/happier-v1.2.3-darwin-arm64',
      '/tmp/notary/happier-payload.zip',
    ],
  ]);
  assert.deepEqual(
    commands.assess.map(([, args]) => args.at(-1)),
    [
      '/tmp/happier-v1.2.3-darwin-arm64/node_modules/@esbuild/darwin-arm64/bin/esbuild',
      '/tmp/happier-v1.2.3-darwin-arm64/happier',
    ],
  );
  assert.equal(commands.assess.every(([, args]) => (
    args.includes('--ignore-cache') && args.includes('--no-cache')
  )), true, 'Gatekeeper propagation retries must bypass and not repopulate stale assessment results');
  assert.deepEqual(commands.submit, [
    'xcrun',
    [
      'notarytool',
      'submit',
      '/tmp/notary/happier-payload.zip',
      '--key',
      '/tmp/notary/AuthKey_KEY.p8',
      '--key-id',
      'KEY',
      '--issuer',
      'ISSUER',
      '--wait',
      '--timeout',
      '15m',
      '--output-format',
      'json',
    ],
  ]);
  assert.deepEqual(commands.log, [
    'xcrun',
    [
      'notarytool',
      'log',
      '00000000-0000-0000-0000-000000000000',
      '/tmp/notary/notary-log.json',
      '--key',
      '/tmp/notary/AuthKey_KEY.p8',
      '--key-id',
      'KEY',
      '--issuer',
      'ISSUER',
    ],
  ]);
  assert.equal(commands.ticketDelivery, 'online');
  assert.equal(commands.stapled, false);
  assert.equal(Object.values(commands).flat(Infinity).includes('stapler'), false);
});

test('Gatekeeper assessment retries only transient online-ticket propagation failures', () => {
  const command = ['spctl', ['--assess', '--type', 'execute', '/tmp/happier']];
  const retryDelays = [];
  let attempts = 0;
  const ticketPropagationError = new Error('spctl rejected the payload');
  ticketPropagationError.stderr = 'source=Unnotarized Developer ID\n';

  assert.equal(
    runGatekeeperAssessment(command, {
      attempts: 4,
      retryDelayMs: 10,
      runCommand: () => {
        attempts += 1;
        if (attempts < 3) throw ticketPropagationError;
      },
      sleep: (delayMs) => retryDelays.push(delayMs),
      logger: { warn: () => {} },
    }),
    true,
  );
  assert.equal(attempts, 3);
  assert.deepEqual(retryDelays, [10, 20]);

  const policyError = new Error('spctl rejected the payload');
  policyError.stderr = 'source=Insufficient Context\n';
  let policyAttempts = 0;

  assert.throws(
    () => runGatekeeperAssessment(command, {
      attempts: 4,
      retryDelayMs: 10,
      runCommand: () => {
        policyAttempts += 1;
        throw policyError;
      },
      sleep: () => assert.fail('non-transient Gatekeeper errors must not sleep'),
      logger: { warn: () => {} },
    }),
    policyError,
  );
  assert.equal(policyAttempts, 1);
});

test('Gatekeeper assessment keeps a bounded thirty-minute window for accepted ticket propagation', () => {
  const command = ['spctl', ['--assess', '--type', 'execute', '/tmp/happier']];
  const retryDelays = [];
  let attempts = 0;
  const ticketPropagationError = new Error('spctl rejected the payload');
  ticketPropagationError.stderr = 'source=Unnotarized Developer ID\n';

  assert.throws(
    () => runGatekeeperAssessment(command, {
      runCommand: () => {
        attempts += 1;
        throw ticketPropagationError;
      },
      sleep: (delayMs) => retryDelays.push(delayMs),
      logger: { warn: () => {} },
    }),
    ticketPropagationError,
  );
  assert.equal(attempts, 18);
  assert.deepEqual(retryDelays.slice(0, 4), [15_000, 30_000, 60_000, 120_000]);
  assert.equal(retryDelays.length, 17);
  assert.equal(retryDelays.slice(3).every((delayMs) => delayMs === 120_000), true);
  assert.equal(retryDelays.reduce((total, delayMs) => total + delayMs, 0), 29 * 60_000 + 45_000);
});

test('codesign retries only Apple timestamp service availability failures', () => {
  const command = ['codesign', ['--timestamp', '/tmp/happier']];
  const retryDelays = [];
  let attempts = 0;
  const timestampError = new Error('codesign failed');
  timestampError.stderr = '/tmp/happier: The timestamp service is not available.\n';

  assert.equal(
    runCodesignWithRetry(command, {
      attempts: 4,
      retryDelayMs: 10,
      runCommand: () => {
        attempts += 1;
        if (attempts < 3) throw timestampError;
        return 'signed';
      },
      sleep: (delayMs) => retryDelays.push(delayMs),
      logger: { warn: () => {} },
    }),
    'signed',
  );
  assert.equal(attempts, 3);
  assert.deepEqual(retryDelays, [10, 20]);

  const identityError = new Error('codesign failed: no identity found');
  let fatalAttempts = 0;
  assert.throws(
    () => runCodesignWithRetry(command, {
      attempts: 4,
      retryDelayMs: 10,
      runCommand: () => {
        fatalAttempts += 1;
        throw identityError;
      },
      sleep: () => assert.fail('non-transient codesign errors must not sleep'),
      logger: { warn: () => {} },
    }),
    identityError,
  );
  assert.equal(fatalAttempts, 1);
});

test('Darwin payload evidence binds every staged byte, mode, symlink, and discovered Mach-O path', () => {
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'happier-darwin-payload-evidence-'));
  const payloadDir = path.join(workDir, 'happier-v1.2.3-darwin-arm64');
  const evidencePath = path.join(workDir, 'payload.notary.json');
  try {
    writeMachOFixture(path.join(payloadDir, 'happier'), 'root');
    writeMachOFixture(path.join(payloadDir, 'tools', 'nested'), 'nested');
    writeMachOFixture(path.join(payloadDir, 'node_modules', 'native', 'addon.node'), 'addon', 6);
    mkdirSync(path.join(payloadDir, 'scripts'), { recursive: true });
    writeFileSync(path.join(payloadDir, 'scripts', 'run.sh'), '#!/bin/sh\nexit 0\n', 'utf8');
    chmodSync(path.join(payloadDir, 'scripts', 'run.sh'), 0o755);
    const scriptLinkPath = path.join(payloadDir, 'scripts', 'run-link');
    symlinkSync('run.sh', scriptLinkPath);

    const snapshot = snapshotDarwinPayload(payloadDir);
    writeFileSync(evidencePath, `${JSON.stringify({
      schemaVersion: 2,
      payload: path.basename(payloadDir),
      payloadSha256: snapshot.payloadSha256,
      entryCount: snapshot.entryCount,
      machO: snapshot.machO,
      signingIdentity: '0123456789ABCDEF0123456789ABCDEF01234567',
      notarization: {
        submissionId: '00000000-0000-0000-0000-000000000000',
        status: 'Accepted',
        archiveSha256: 'a'.repeat(64),
        ticketDelivery: 'online',
        stapled: false,
      },
    }, null, 2)}\n`, 'utf8');

    const verifiedCode = [];
    const assessedPaths = [];
    assert.equal(
      verifyDarwinPayloadNotarizationEvidence({
        payloadPath: payloadDir,
        evidencePath,
        verifyCode: (entryPath, entry) => verifiedCode.push({
          path: path.relative(payloadDir, entryPath),
          requiresJitEntitlement: entry.requiresJitEntitlement,
        }),
        assessCode: (entryPath) => assessedPaths.push(path.relative(payloadDir, entryPath)),
      }).payloadSha256,
      snapshot.payloadSha256,
    );
    assert.deepEqual(assessedPaths, ['tools/nested', 'happier']);
    assert.deepEqual(verifiedCode, [
      { path: 'node_modules/native/addon.node', requiresJitEntitlement: false },
      { path: 'tools/nested', requiresJitEntitlement: false },
      { path: 'happier', requiresJitEntitlement: true },
    ]);

    writeFileSync(path.join(payloadDir, 'scripts', 'run.sh'), '#!/bin/sh\nexit 9\n', 'utf8');
    assert.throws(
      () => verifyDarwinPayloadNotarizationEvidence({
        payloadPath: payloadDir,
        evidencePath,
        verifyCode: () => {},
        assessCode: () => {},
      }),
      /payload evidence does not match the exact staged payload/i,
    );

    writeFileSync(path.join(payloadDir, 'scripts', 'run.sh'), '#!/bin/sh\nexit 0\n', 'utf8');
    rmSync(scriptLinkPath);
    symlinkSync('../happier', scriptLinkPath);
    assert.throws(
      () => verifyDarwinPayloadNotarizationEvidence({
        payloadPath: payloadDir,
        evidencePath,
        verifyCode: () => {},
        assessCode: () => {},
      }),
      /payload evidence does not match the exact staged payload/i,
    );

    rmSync(scriptLinkPath);
    symlinkSync('run.sh', scriptLinkPath);
    chmodSync(path.join(payloadDir, 'scripts', 'run.sh'), 0o644);
    assert.throws(
      () => verifyDarwinPayloadNotarizationEvidence({
        payloadPath: payloadDir,
        evidencePath,
        verifyCode: () => {},
        assessCode: () => {},
      }),
      /payload evidence does not match the exact staged payload/i,
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('Darwin payload execution completes every sign and strict verification before archive submission', () => {
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'happier-darwin-payload-execution-'));
  const payloadDir = path.join(workDir, 'happier-v1.2.3-darwin-arm64');
  const evidencePath = path.join(workDir, 'payload.notary.json');
  const invocations = [];
  const loggedEvidence = [];
  try {
    writeMachOFixture(path.join(payloadDir, 'happier'), 'root');
    writeMachOFixture(path.join(payloadDir, 'tools', 'nested'), 'nested');

    const evidence = notarizeDarwinPayload({
      payloadPath: payloadDir,
      identity: '0123456789ABCDEF0123456789ABCDEF01234567',
      outPath: evidencePath,
      githubOutput: '',
      environment: {
        APPLE_API_KEY_ID: 'KEY',
        APPLE_API_ISSUER_ID: 'ISSUER',
        APPLE_API_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\ntest-only\n-----END PRIVATE KEY-----',
      },
      logger: { log: (value) => loggedEvidence.push(String(value)) },
      finalizePayloadBeforeSnapshot: () => {
        invocations.push({ command: 'refresh-runtime-asset-manifest', args: [] });
        writeFileSync(
          path.join(payloadDir, 'runtime-asset-manifest'),
          'post-codesign-digest',
          'utf8',
        );
      },
      runCommand: ([command, args], options = {}) => {
        invocations.push({ command, args: [...args] });
        if (command === 'spctl') {
          const error = new Error('spctl could not assess a raw command-line tool');
          error.stderr = `${args.at(-1)}: rejected (the code is valid but does not seem to be an app)\n`;
          throw error;
        }
        if (command === 'ditto') {
          writeFileSync(args.at(-1), 'exact-submitted-archive', 'utf8');
        }
        if (command === 'xcrun' && args[1] === 'submit') {
          assert.equal(options.capture, true);
          return JSON.stringify({
            id: '00000000-0000-0000-0000-000000000000',
            status: 'Accepted',
          });
        }
        return '';
      },
    });

    const archiveIndex = invocations.findIndex(({ command }) => command === 'ditto');
    const refreshIndex = invocations.findIndex(({ command }) => (
      command === 'refresh-runtime-asset-manifest'
    ));
    const submitIndex = invocations.findIndex(({ command, args }) => (
      command === 'xcrun' && args[1] === 'submit'
    ));
    const signInvocations = invocations.filter(({ command, args }) => (
      command === 'codesign' && args.includes('--sign')
    ));
    const verifyInvocations = invocations.filter(({ command, args }) => (
      command === 'codesign' && args.includes('--verify')
    ));
    assert.deepEqual(signInvocations.map(({ args }) => args.at(-1)), [
      path.join(payloadDir, 'tools', 'nested'),
      path.join(payloadDir, 'happier'),
    ]);
    const rootSignArgs = signInvocations.find(({ args }) => (
      args.at(-1) === path.join(payloadDir, 'happier')
    ))?.args;
    const entitlementsFlagIndex = rootSignArgs?.indexOf('--entitlements') ?? -1;
    assert.notEqual(entitlementsFlagIndex, -1);
    const entitlementKeys = [...readFileSync(rootSignArgs[entitlementsFlagIndex + 1], 'utf8')
      .matchAll(/<key>([^<]+)<\/key>/gu)]
      .map((match) => match[1]);
    assert.deepEqual(entitlementKeys, ['com.apple.security.cs.allow-jit']);
    assert.equal(signInvocations.length, evidence.machO.length);
    assert.equal(verifyInvocations.length, evidence.machO.length);
    assert.equal(refreshIndex > invocations.lastIndexOf(verifyInvocations.at(-1)), true);
    assert.equal(refreshIndex < archiveIndex, true);
    assert.equal(submitIndex > archiveIndex, true);
    assert.equal(
      invocations.slice(submitIndex + 1).some(({ command }) => command === 'spctl'),
      true,
    );
    assert.equal(evidence.notarization.archiveSha256.length, 64);
    assert.equal(evidence.payloadSha256, snapshotDarwinPayload(payloadDir).payloadSha256);
    const persistedEvidence = JSON.parse(readFileSync(evidencePath, 'utf8'));
    assert.equal('logPath' in persistedEvidence.notarization, false);
    assert.equal(JSON.stringify(persistedEvidence).includes(workDir), false);
    assert.equal(loggedEvidence.some((value) => value.includes(workDir)), false);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('rejected Darwin notarization reports its log without exposing the absolute workspace path', () => {
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'happier-darwin-payload-rejected-'));
  const payloadDir = path.join(workDir, 'happier-v1.2.3-darwin-arm64');
  const evidencePath = path.join(workDir, 'payload.notary.json');
  try {
    writeMachOFixture(path.join(payloadDir, 'happier'), 'root');
    assert.throws(
      () => notarizeDarwinPayload({
        payloadPath: payloadDir,
        identity: 'Developer ID Application: Happier Dev (TEAMID)',
        outPath: evidencePath,
        githubOutput: '',
        environment: {
          APPLE_API_KEY_ID: 'KEY',
          APPLE_API_ISSUER_ID: 'ISSUER',
          APPLE_API_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\ntest-only\n-----END PRIVATE KEY-----',
        },
        logger: { log: () => {} },
        runCommand: ([command, args]) => {
          if (command === 'ditto') {
            writeFileSync(args.at(-1), 'exact-submitted-archive', 'utf8');
          }
          if (command === 'xcrun' && args[1] === 'submit') {
            return JSON.stringify({
              id: '00000000-0000-0000-0000-000000000000',
              status: 'Invalid',
            });
          }
          return '';
        },
      }),
      (error) => {
        assert.equal(error instanceof Error, true);
        assert.equal(error.message.includes(workDir), false);
        assert.match(error.message, /payload\.notary\.json\.notary-log\.json/u);
        return true;
      },
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('Darwin release archive replacement is atomic and verifies the exact repackaged payload evidence first', async () => {
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'happier-darwin-release-archive-'));
  const archivePath = path.join(workDir, 'hstack-v1.2.3-darwin-arm64.tar.gz');
  const evidencePath = path.join(workDir, 'darwin-arm64.hstack.json');
  const expectedPayloadName = 'hstack-v1.2.3-darwin-arm64';
  const events = [];
  try {
    writeFileSync(archivePath, 'unsigned-archive', 'utf8');
    const result = await finalizeDarwinReleaseArchive({
      archivePath,
      expectedPayloadName,
      identity: '0123456789ABCDEF0123456789ABCDEF01234567',
      evidencePath,
      platform: 'darwin',
      extractArchiveImpl: async ({ extractDir }) => {
        const payloadDir = path.join(extractDir, expectedPayloadName);
        mkdirSync(payloadDir, { recursive: true });
        writeMachOFixture(path.join(payloadDir, 'hstack'), 'signed-payload');
        events.push(`extract:${path.basename(extractDir)}`);
      },
      notarizePayloadImpl: (argv, { finalizePayloadBeforeSnapshot }) => {
        events.push('notarize');
        assert.deepEqual(argv, [
          '--payload',
          path.join(resultWorkDir(events), 'source', expectedPayloadName),
          '--identity',
          '0123456789ABCDEF0123456789ABCDEF01234567',
          '--out',
          evidencePath,
        ]);
        finalizePayloadBeforeSnapshot();
        writeFileSync(evidencePath, '{}\n', 'utf8');
      },
      finalizePayloadBeforeSnapshot: (payloadPath) => {
        events.push('refresh');
        assert.equal(path.basename(payloadPath), expectedPayloadName);
      },
      createArchiveImpl: async ({ artifactPath, sourceName }) => {
        events.push(`archive:${sourceName}`);
        assert.equal(readFileSync(archivePath, 'utf8'), 'unsigned-archive');
        writeFileSync(artifactPath, 'signed-archive', 'utf8');
      },
      verifyEvidenceImpl: ({ payloadPath, evidencePath: observedEvidencePath }) => {
        events.push('verify');
        assert.equal(path.basename(payloadPath), expectedPayloadName);
        assert.equal(observedEvidencePath, evidencePath);
        assert.equal(readFileSync(archivePath, 'utf8'), 'unsigned-archive');
        return { payload: expectedPayloadName };
      },
      makeWorkDirImpl: () => {
        const deterministicWorkDir = path.join(workDir, 'work');
        mkdirSync(deterministicWorkDir, { recursive: true });
        events.push(`work:${deterministicWorkDir}`);
        return deterministicWorkDir;
      },
    });

    assert.deepEqual(events.map((event) => event.split(':')[0]), [
      'work',
      'extract',
      'notarize',
      'refresh',
      'archive',
      'extract',
      'verify',
    ]);
    assert.equal(readFileSync(archivePath, 'utf8'), 'signed-archive');
    assert.equal(result.archivePath, archivePath);
    assert.equal(result.payload, expectedPayloadName);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

function resultWorkDir(events) {
  const event = events.find((entry) => entry.startsWith('work:'));
  assert.ok(event);
  return event.slice('work:'.length);
}

test('local payload repair signs every nested Mach-O while preserving executable scripts', {
  skip: process.platform !== 'darwin',
}, () => {
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'happier-payload-adhoc-signature-'));
  const payloadDir = path.join(workDir, 'happier-v0.0.0-darwin-local');
  const binaryPath = path.join(payloadDir, 'happier');
  const nestedBinaryPath = path.join(payloadDir, 'tools', 'nested-binary');
  const scriptPath = path.join(payloadDir, 'scripts', 'run.sh');
  const entitlementsPath = path.join(workDir, 'fixture.entitlements.plist');
  try {
    mkdirSync(path.dirname(nestedBinaryPath), { recursive: true });
    mkdirSync(path.dirname(scriptPath), { recursive: true });
    for (const outputPath of [binaryPath, nestedBinaryPath]) {
      execFileSync('xcrun', ['clang', '-x', 'c', '-', '-o', outputPath], {
        input: 'int main(void) { return 0; }\n',
        stdio: 'pipe',
      });
    }
    writeFileSync(entitlementsPath, [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0"><dict>',
      '<key>com.apple.security.cs.allow-jit</key><true/>',
      '</dict></plist>',
    ].join('\n'), 'utf8');
    execFileSync('codesign', [
      '--force',
      '--sign',
      '-',
      '--entitlements',
      entitlementsPath,
      binaryPath,
    ], { stdio: 'pipe' });
    writeFileSync(scriptPath, '#!/bin/sh\nexit 0\n', 'utf8');
    chmodSync(scriptPath, 0o755);
    const scriptBefore = Buffer.from('#!/bin/sh\nexit 0\n');

    const evidence = repairAdHocDarwinPayloadSignatures(payloadDir);

    assert.equal(evidence.signatureType, 'adhoc');
    assert.equal(evidence.payload, path.basename(payloadDir));
    assert.deepEqual(evidence.machO.map((entry) => entry.path), [
      'tools/nested-binary',
      'happier',
    ]);
    for (const outputPath of [binaryPath, nestedBinaryPath]) {
      assert.doesNotThrow(() => {
        execFileSync('codesign', ['--verify', '--strict=all', outputPath], { stdio: 'pipe' });
      });
    }
    assert.deepEqual(readFileSync(scriptPath), scriptBefore);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

function notarizeWithSubmit(t, submitBehavior) {
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'happier-darwin-payload-notary-wait-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));
  const payloadDir = path.join(workDir, 'happier-v1.2.3-darwin-x64');
  writeMachOFixture(path.join(payloadDir, 'happier'), 'root');
  const notarytool = [];
  const run = () => notarizeDarwinPayload({
    payloadPath: payloadDir,
    identity: 'Developer ID Application: Happier Dev (TEAMID)',
    outPath: path.join(workDir, 'payload.notary.json'),
    githubOutput: '',
    environment: {
      APPLE_API_KEY_ID: 'KEY',
      APPLE_API_ISSUER_ID: 'ISSUER',
      APPLE_API_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\ntest-only\n-----END PRIVATE KEY-----',
    },
    logger: { log: () => {}, warn: () => {} },
    sleep: () => {},
    runCommand: ([command, args], options = {}) => {
      if (command === 'ditto') writeFileSync(args.at(-1), 'exact-submitted-archive', 'utf8');
      if (command === 'spctl') {
        const error = new Error('spctl could not assess a raw command-line tool');
        error.stderr = `${args.at(-1)}: rejected (the code is valid but does not seem to be an app)\n`;
        throw error;
      }
      if (command === 'xcrun' && (args[1] === 'submit' || args[1] === 'wait')) {
        notarytool.push(args.slice(1, 3));
        assert.equal(options.capture, true);
        return submitBehavior(args);
      }
      return '';
    },
  });
  return { run, notarytool };
}

function notaryPollingTimeout(submissionId) {
  const error = new Error('Command failed: xcrun notarytool submit happier.zip --wait --timeout 15m --output-format json');
  error.stderr = `Error: HTTPError(statusCode: nil, error: Error Domain=NSURLErrorDomain Code=-1001 "The request timed out." UserInfo={NSErrorFailingURLStringKey=https://appstoreconnect.apple.com/notary/v2/submissions/${submissionId}?})\n`;
  return error;
}

test('a transient polling failure waits on the created submission instead of failing or resubmitting', (t) => {
  const submissionId = '636eae8e-cb89-4ed3-ab4c-f827d4e671a3';
  let waits = 0;
  const { run, notarytool } = notarizeWithSubmit(t, (args) => {
    if (args[1] === 'submit') throw notaryPollingTimeout(submissionId);
    waits += 1;
    if (waits === 1) throw notaryPollingTimeout(submissionId);
    return JSON.stringify({ id: submissionId, status: 'Accepted' });
  });

  const evidence = run();

  assert.equal(evidence.notarization.submissionId, submissionId);
  assert.equal(evidence.notarization.status, 'Accepted');
  assert.deepEqual(notarytool, [
    ['submit', notarytool[0][1]],
    ['wait', submissionId],
    ['wait', submissionId],
  ]);
});

test('a submit failure that names no submission is not retried', (t) => {
  const { run, notarytool } = notarizeWithSubmit(t, () => {
    const error = new Error('Command failed: xcrun notarytool submit happier.zip');
    error.stderr = 'Error: HTTPError(statusCode: nil, error: Error Domain=NSURLErrorDomain Code=-1001 "The request timed out.")\n';
    throw error;
  });

  assert.throws(run, /notarytool submit/u);
  assert.equal(notarytool.length, 1);
});

test('codesign retries a signature whose timestamp Apple did not return', () => {
  const command = ['codesign', ['--timestamp', '/tmp/difft']];
  let attempts = 0;
  const missingTimestamp = new Error('Command failed: codesign --force --sign IDENTITY --timestamp /tmp/difft');
  missingTimestamp.stderr = '/tmp/difft: A timestamp was expected but was not found.\n';

  assert.equal(
    runCodesignWithRetry(command, {
      attempts: 4,
      retryDelayMs: 10,
      runCommand: () => {
        attempts += 1;
        if (attempts === 1) throw missingTimestamp;
        return 'signed';
      },
      sleep: () => {},
      logger: { warn: () => {} },
    }),
    'signed',
  );
  assert.equal(attempts, 2);
});

test('codesign retry sees the timestamp failure codesign itself prints', (t) => {
  // Real process boundary: a codesign stand-in that writes Apple's message to stderr and exits 1
  // once, as the real tool does, then succeeds. The default runner must expose that output.
  const dir = mkdtempSync(path.join(os.tmpdir(), 'happier-codesign-retry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const marker = path.join(dir, 'failed-once');
  const fake = path.join(dir, 'codesign');
  writeFileSync(fake, `#!/bin/sh\nif [ ! -e "${marker}" ]; then : > "${marker}"; echo "$2: The timestamp service is not available." >&2; exit 1; fi\necho "$2: replacing existing signature" >&2\n`);
  chmodSync(fake, 0o755);
  const warnings = [];

  runCodesignWithRetry([fake, ['--timestamp', '/tmp/libonnxruntime.dylib']], {
    attempts: 4,
    retryDelayMs: 0,
    logger: { warn: (message) => warnings.push(message) },
  });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /retrying codesign \(2\/4\)/u);
});
