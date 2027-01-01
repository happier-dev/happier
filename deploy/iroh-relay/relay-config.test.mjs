import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const directory = dirname(fileURLToPath(import.meta.url));
const read = (name) => readFileSync(resolve(directory, name), 'utf8');

test('runs stock forwarding and QAD with open EndpointId admission by default', () => {
  const config = read('relay.toml');
  const compose = read('compose.yaml');
  assert.match(config, /^enable_relay\s*=\s*true$/m);
  assert.match(config, /^enable_quic_addr_discovery\s*=\s*true$/m);
  assert.match(config, /^access\s*=\s*"everyone"$/m);
  assert.doesNotMatch(config, /^access\.http\.|access\.shared_token|bearer_token\s*=/m);
  assert.match(compose, /HAPPIER_IROH_RELAY_ADMISSION_URL:\s*["']?\$\{HAPPIER_IROH_RELAY_ADMISSION_URL:-\}/);
  assert.match(compose, /IROH_RELAY_HTTP_BEARER_TOKEN:\s*["']?\$\{HAPPIER_IROH_RELAY_ADMISSION_TOKEN:-\}/);
});

test('enables private HTTP admission only with a complete operator allowlist assertion and token', () => {
  const entrypoint = resolve(directory, 'configure-and-run.sh');
  const baseEnv = {
    HAPPIER_IROH_RELAY_RX_BYTES_PER_SECOND: '100',
    HAPPIER_IROH_RELAY_RX_MAX_BURST_BYTES: '200',
    HAPPIER_IROH_RELAY_ADMISSION_URL: 'https://private.example/relay-admission',
  };

  const incomplete = spawnSync('sh', [entrypoint], { env: baseEnv, encoding: 'utf8' });
  assert.equal(incomplete.status, 64);
  assert.match(incomplete.stderr, /complete operator allowlist/i);

  const missingToken = spawnSync('sh', [entrypoint], {
    env: { ...baseEnv, HAPPIER_IROH_RELAY_PRIVATE_ALLOWLIST_COMPLETE: 'true' },
    encoding: 'utf8',
  });
  assert.equal(missingToken.status, 64);
  assert.match(missingToken.stderr, /admission token/i);

  const tokenWithoutCallback = spawnSync('sh', [entrypoint], {
    env: {
      HAPPIER_IROH_RELAY_RX_BYTES_PER_SECOND: '100',
      HAPPIER_IROH_RELAY_RX_MAX_BURST_BYTES: '200',
      IROH_RELAY_HTTP_BEARER_TOKEN: 'private-secret',
    },
    encoding: 'utf8',
  });
  assert.equal(tokenWithoutCallback.status, 64);
  assert.match(tokenWithoutCallback.stderr, /configured together/i);
});

test('uses standard public ports, persistent operator TLS, private metrics, and upstream receive throttling', () => {
  const config = read('relay.toml');
  const compose = read('compose.yaml');
  assert.match(config, /^http_bind_addr\s*=\s*"\[::\]:80"$/m);
  assert.match(config, /^https_bind_addr\s*=\s*"\[::\]:443"$/m);
  assert.match(config, /^quic_bind_addr\s*=\s*"\[::\]:7842"$/m);
  assert.match(config, /^enable_metrics\s*=\s*true$/m);
  assert.match(config, /^metrics_bind_addr\s*=\s*"\[::\]:9090"$/m);
  assert.match(config, /\[limits\.client\.rx\][\s\S]*bytes_per_second\s*=/);
  assert.match(config, /\[limits\.client\.rx\][\s\S]*max_burst_bytes\s*=/);
  assert.match(compose, /"80:80\/tcp"/);
  assert.match(compose, /"443:443\/tcp"/);
  assert.match(compose, /"7842:7842\/udp"/);
  assert.doesNotMatch(compose, /"9090:9090/);
  assert.ok(compose.includes('./certs:/etc/iroh/certs:ro'));
  // The versioned image owns the matching configuration template. Mounting a
  // second host copy can override its verified mode/content and make the
  // non-root runtime depend on checkout filesystem permissions.
  assert.doesNotMatch(compose, /relay\.toml:\/etc\/iroh\/relay\.toml/);
});

test('requires a non-empty image reference and operator-derived capacity inputs', () => {
  const compose = read('compose.yaml');
  const entrypoint = read('configure-and-run.sh');
  // Compose variable interpolation enforces presence only. `:?` fails on an
  // unset or empty value and its message repeats the required immutable form;
  // it never parses what the operator actually supplied.
  assert.match(compose, /image:\s*["']?\$\{HAPPIER_IROH_RELAY_IMAGE:\?[^}]*@sha256:digest[^}]*\}/);
  assert.match(compose, /HAPPIER_IROH_RELAY_RX_BYTES_PER_SECOND:\s*["']?\$\{HAPPIER_IROH_RELAY_RX_BYTES_PER_SECOND:\?/);
  assert.match(compose, /HAPPIER_IROH_RELAY_RX_MAX_BURST_BYTES:\s*["']?\$\{HAPPIER_IROH_RELAY_RX_MAX_BURST_BYTES:\?/);
  assert.match(entrypoint, /HAPPIER_IROH_RELAY_RX_BYTES_PER_SECOND/);
  assert.match(entrypoint, /HAPPIER_IROH_RELAY_RX_MAX_BURST_BYTES/);
  // No component of this deployment sees the image reference, so nothing here
  // can reject a mutable tag or check a digest.
  assert.doesNotMatch(entrypoint, /HAPPIER_IROH_RELAY_IMAGE|image_digest|sha256/);
  assert.doesNotMatch(compose, /HAPPIER_IROH_RELAY_IMAGE_DIGEST|imagetools|preflight/i);
});

test('accepts only decimal NonZeroU32 receive limits', () => {
  const entrypoint = resolve(directory, 'configure-and-run.sh');
  const fakeBin = mkdtempSync(resolve(tmpdir(), 'happier-iroh-relay-test-'));
  const fakeSed = resolve(fakeBin, 'sed');
  writeFileSync(fakeSed, [
    '#!/bin/sh',
    'for argument do',
    '  case "$argument" in',
    '    *0004294967295*|*0000000001*) exit 74 ;;',
    '  esac',
    'done',
    'exit 73',
    '',
  ].join('\n'));
  chmodSync(fakeSed, 0o700);

  const run = ({ rate, burst = rate }) => spawnSync('/bin/sh', [entrypoint], {
    env: {
      PATH: fakeBin,
      HAPPIER_IROH_RELAY_RX_BYTES_PER_SECOND: rate,
      HAPPIER_IROH_RELAY_RX_MAX_BURST_BYTES: burst,
    },
    encoding: 'utf8',
  });

  try {
    const zero = run({ rate: '0', burst: '1' });
    assert.equal(zero.status, 64);
    assert.match(zero.stderr, /10\.\.4294967295/);

    const belowRefillInterval = run({ rate: '9', burst: '1' });
    assert.equal(belowRefillInterval.status, 64);
    assert.match(belowRefillInterval.stderr, /10\.\.4294967295/);

    // Reaching the fake sed proves the pinned relay's 100ms refill-compatible
    // minimum is accepted before TOML substitution.
    assert.equal(run({ rate: '10' }).status, 73);

    const zeroBurst = run({ rate: '10', burst: '0' });
    assert.equal(zeroBurst.status, 64);
    assert.match(zeroBurst.stderr, /1\.\.4294967295/);

    // Reaching the fake sed proves both values passed entrypoint validation;
    // status 73 also proves leading zeros were removed before TOML substitution.
    assert.equal(run({ rate: '4294967295' }).status, 73);
    assert.equal(run({ rate: '0004294967295', burst: '0000000001' }).status, 73);

    for (const [rate, burst, expectedRange] of [
      ['4294967296', '1', /10\.\.4294967295/],
      ['10', '4294967296', /1\.\.4294967295/],
      ['999999999999999999999999999999999999', '1', /10\.\.4294967295/],
      ['10', '999999999999999999999999999999999999', /1\.\.4294967295/],
    ]) {
      const result = run({ rate, burst });
      assert.equal(result.status, 64);
      assert.match(result.stderr, expectedRange);
    }
  } finally {
    rmSync(fakeBin, { recursive: true, force: true });
  }
});

test('documents the immutable image reference as an operator obligation the deployment cannot check', () => {
  const surfaces = [
    ['deploy/iroh-relay/README.md', read('README.md')],
    [
      'apps/docs/content/docs/self-hosting/iroh-relay.mdx',
      readFileSync(
        resolve(directory, '../../apps/docs/content/docs/self-hosting/iroh-relay.mdx'),
        'utf8',
      ),
    ],
  ];
  // The publisher now verifies its exact pushed digest. Compose still only
  // checks presence and must not be described as parsing or enforcing it.
  for (const [name, text] of surfaces) {
    const flattened = text.replace(/\s+/g, ' ');
    assert.match(flattened, /registry\/repository@sha256:digest/, `${name} must state the immutable reference form`);
    assert.match(flattened, /Compose[^.]*only (requires|checks)[^.]*non-empty|Compose only checks[^.]*set/i);
    assert.match(flattened, /mutable tag[^.]*start/i);
  }
});

test('rejects credential-bearing admission URLs before starting the relay', () => {
  const result = spawnSync('sh', [resolve(directory, 'configure-and-run.sh')], {
    env: {
      HAPPIER_IROH_RELAY_IMAGE: `registry.example/iroh@sha256:${'a'.repeat(64)}`,
      HAPPIER_IROH_RELAY_ADMISSION_URL: 'https://server.example/v1/iroh/relay/admission?token=secret',
      HAPPIER_IROH_RELAY_PRIVATE_ALLOWLIST_COMPLETE: 'true',
      HAPPIER_IROH_RELAY_RX_BYTES_PER_SECOND: '100',
      HAPPIER_IROH_RELAY_RX_MAX_BURST_BYTES: '200',
      IROH_RELAY_HTTP_BEARER_TOKEN: 'separate-secret',
    },
    encoding: 'utf8',
  });
  assert.equal(result.status, 64);
  assert.match(result.stderr, /unsupported URL characters/);
});

test('keeps the relay isolated from application data and secrets', () => {
  const compose = read('compose.yaml');
  assert.match(compose, /read_only:\s*true/);
  assert.match(compose, /cap_drop:\s*\n\s*-\s*ALL/);
  assert.match(compose, /no-new-privileges:true/);
  assert.match(compose, /tmpfs:/);
  assert.doesNotMatch(compose, /database|postgres|redis|server-secret/i);
});

test('builds the exact locked native Iroh release from digest-pinned bases', () => {
  const dockerfile = read('Dockerfile');
  assert.match(dockerfile, /IROH_RELAY_VERSION=1\.7\.0/);
  assert.match(dockerfile, /^FROM rust:\d+\.\d+\.\d+-trixie@sha256:[a-f0-9]{64} AS builder$/m);
  assert.match(dockerfile, /cargo info "iroh-relay@\$\{IROH_RELAY_VERSION\}" --registry crates-io/);
  assert.match(dockerfile, /cargo install --path \. --locked --features server,tls-aws-lc-rs /);
  // The published lockfile is used as it is.
  assert.doesNotMatch(dockerfile, /cargo update/);
  assert.match(dockerfile, /^FROM debian:13(?:\.\d+)?-slim@sha256:[a-f0-9]{64}$/m);
  assert.doesNotMatch(dockerfile, /ghcr\.io\/n0-computer\/iroh-relay/i);
  assert.match(dockerfile, /THIRD-PARTY-NOTICES/);
  assert.match(dockerfile, /^STOPSIGNAL\s+SIGINT$/m);
});

test('includes the selected upstream relay license and the additional BSD notice', () => {
  const dockerfile = read('Dockerfile');
  const license = read('LICENSE-MIT');
  // Locked iroh-relay 1.7.0 records upstream commit
  // 21eba9a79aacee3542db5ca2e820c8414e36f26f in .cargo_vcs_info.json.
  assert.equal(
    createHash('sha256').update(license).digest('hex'),
    'f169adb8124d3b005416d8485d00777c9a7bdd9099982c52a4493f9732e6d050',
  );
  assert.match(license, /Copyright 2025 N0, INC\./);
  assert.match(license, /Permission is hereby granted, free of charge/);
  assert.match(dockerfile, /COPY\s+LICENSE-MIT\s+\/usr\/share\/doc\/iroh-relay\/LICENSE-MIT/);
  assert.match(dockerfile, /COPY\s+--from=builder\s+\/licenses\/THIRD-PARTY-NOTICES\s+\/usr\/share\/doc\/iroh-relay\/THIRD-PARTY-NOTICES/);
});

test('makes the relay configuration readable by the non-root runtime user', () => {
  const dockerfile = read('Dockerfile');
  assert.match(dockerfile, /\binstall\s+-d\s+-m\s+0555\s+\/etc\/iroh/);
  assert.match(dockerfile, /COPY\s+--chmod=0444\s+relay\.toml\s+\/etc\/iroh\/relay\.toml/);
});

test('documents the pinned admission header an external private callback must read', () => {
  const readme = read('README.md');
  const publishedDocs = read('../../apps/docs/content/docs/self-hosting/iroh-relay.mdx');
  // Pinned iroh-relay 1.7.0 sends `X-Iroh-Endpoint-Id` and repeats the value in
  // the deprecated `X-Iroh-NodeId`. Happier ships no admission callback route,
  // so the operator's own service is the only reader and the README is its
  // contract.
  assert.match(readme, /`X-Iroh-Endpoint-Id`/);
  assert.match(readme, /deprecated `X-Iroh-NodeId`/);
  assert.match(readme, /Happier server ships no admission callback route/);
  assert.match(publishedDocs, /`X-Iroh-Endpoint-Id`/);
  assert.match(publishedDocs, /deprecated\s+`X-Iroh-NodeId`/);
  assert.match(publishedDocs, /Happier Server does not provide\s+a default callback route/);
});

test('documents current development browser Home and finite Machine source wiring without claiming release availability', () => {
  const readme = read('README.md');
  const publishedDocs = read('../../apps/docs/content/docs/self-hosting/iroh-relay.mdx');
  assert.match(readme, /browser carries Home HTTP and Socket\.IO over Iroh/i);
  assert.match(readme, /canonical finite import\/export owners/i);
  assert.match(readme, /complete A7\.4 path passed in[\s\S]*loaded Chromium/i);
  assert.match(readme, /does not claim stable or preview availability/i);
  assert.doesNotMatch(readme, /Lane 09 certification/i);
  assert.match(readme, /certification for released targets/i);
  assert.match(publishedDocs, /browser carries Home\s+HTTP and Socket\.IO over Iroh/i);
  assert.match(publishedDocs, /canonical finite file and attachment transfer owners/i);
  assert.match(publishedDocs, /does not claim stable or preview availability/i);
  assert.doesNotMatch(publishedDocs, /Lane 09 certification/i);
  assert.match(publishedDocs, /certification for released targets/i);
});

test('documents the pinned relay receive rate and burst bounds', () => {
  const surfaces = [read('README.md'), read('../../apps/docs/content/docs/self-hosting/iroh-relay.mdx')];
  for (const surface of surfaces) {
    assert.match(surface, /receive\s+rate[\s\S]{0,180}`10` through `4294967295`/i);
    assert.match(surface, /burst[\s\S]{0,180}`1` through `4294967295`/i);
  }
});

test('documents the exact upstream private admission allow response', () => {
  const surfaces = [
    ['deploy README', read('README.md')],
    ['published operator docs', read('../../apps/docs/content/docs/self-hosting/iroh-relay.mdx')],
  ];
  // The stock relay admits an endpoint only when its callback answers HTTP 200
  // with a body of exactly `true`; the operator's external service owns that
  // response, and this deployment only points the relay at it.
  for (const [name, text] of surfaces) {
    assert.match(text, /HTTP 200/, `${name} must state the allow status`);
    assert.match(text, /exactly `true`/, `${name} must state the allow body`);
  }
});

test('documents only effective pinned relay capacity controls and keeps QAD-only test scoped', () => {
  const surfaces = [
    ['deploy README', read('README.md')],
    ['published operator docs', read('../../apps/docs/content/docs/self-hosting/iroh-relay.mdx')],
  ];
  for (const [name, text] of surfaces) {
    assert.match(text, /accept_conn_limit/);
    assert.match(text, /accept_conn_burst/);
    assert.match(text, /unimplemented/);
    assert.match(text, /no-effect/);
    assert.match(text, /QAD-only[\s\S]{0,180}(planned|not been run)[\s\S]{0,180}(diagnostics|diagnostic)/i);
    assert.match(text, /not a\s+(supported )?production/i, `${name} must not present QAD-only as production`);
  }
});
