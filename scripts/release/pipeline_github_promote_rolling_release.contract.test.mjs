import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { createMinisignKeyPair, signMinisignMessage } from '../../packages/release-runtime/tests/minisignFixture.mjs';
import { runHostedNodes } from '../pipeline/release/run-release-operation.mjs';

const repoRoot = resolve(new URL('../..', import.meta.url).pathname);
const scriptPath = resolve(repoRoot, 'scripts/pipeline/github/promote-rolling-release.mjs');
const nodeArchiveScript = resolve(repoRoot, 'scripts/pipeline/release/node-archive.mjs');
const targetSha = '0123456789abcdef0123456789abcdef01234567';
const oldSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const signingKey = createMinisignKeyPair();
const signingDir = mkdtempSync(join(tmpdir(), 'promote-rolling-signing-'));
const publicKeyPath = join(signingDir, 'happier-release.pub');
writeFileSync(publicKeyPath, signingKey.pubkeyFile);
after(() => rmSync(signingDir, { recursive: true, force: true }));

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function writeExecutable(filePath, source) {
  writeFileSync(filePath, source, { encoding: 'utf8', mode: 0o755 });
  chmodSync(filePath, 0o755);
}

function fixture({ missingRolling = false, product = 'server', version = '1.2.3-preview.4',
  rollingTag = 'server-preview', opaquePayload } = {}) {
  const sourceTag = `${product}-v${version}`;
  const checksumProduct = `happier-${product}`;
  const root = mkdtempSync(join(tmpdir(), 'promote-rolling-release-'));
  const bin = join(root, 'bin');
  const source = join(root, 'source');
  const rolling = join(root, 'rolling');
  const staging = join(root, 'staging');
  mkdirSync(bin);
  mkdirSync(source);
  mkdirSync(rolling);
  mkdirSync(staging);
  const archivePlatform = process.platform === 'darwin' ? 'darwin' : 'linux';
  const archiveArch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const archiveName = opaquePayload ?? `happier-server-v${version}-${archivePlatform}-${archiveArch}.tar.gz`;
  const aliasName = archiveName.replace(`-v${version}`, '');
  if (opaquePayload) {
    writeFileSync(join(source, archiveName), 'opaque release payload');
  } else {
    const archiveStem = archiveName.slice(0, -'.tar.gz'.length);
    const archiveStage = join(root, 'archive-stage');
    const archiveRoot = join(archiveStage, archiveStem);
    mkdirSync(archiveRoot, { recursive: true });
    writeExecutable(join(archiveRoot, 'happier-server'), "#!/bin/sh\nprintf '%s\\n' '1.2.3-preview.4'\n");
    execFileSync(process.execPath, [
      nodeArchiveScript, '--artifact-path', join(source, archiveName),
      '--source-path', archiveStage, '--source-name', archiveStem,
    ], { cwd: repoRoot, stdio: 'pipe' });
  }
  const checksumsName = `checksums-${checksumProduct}-v${version}.txt`;
  const payloads = [archiveName];
  const upstream = join(root, 'release-node-mobile-build-apk');
  if (product === 'ui-mobile') {
    mkdirSync(upstream);
    const build = { mode: 'local', platform: 'android', profile: 'production-apk',
      fingerprintHash: 'b'.repeat(40), runtimeVersion: version };
    writeFileSync(join(upstream, 'build.json'), JSON.stringify(build));
    writeFileSync(join(upstream, 'node-result.json'), JSON.stringify({ version, sourceSha: targetSha, artifact: archiveName }));
    writeFileSync(join(upstream, archiveName), readFileSync(join(source, archiveName)));
    const { mode, ...nativeFingerprint } = build;
    const fingerprintName = 'native-fingerprint-android-production-apk.json';
    writeFileSync(join(source, fingerprintName), JSON.stringify({ version: 1, ...nativeFingerprint }, null, 2) + '\n');
    payloads.push(fingerprintName);
  }
  const checksums = payloads.sort().map((name) => `${sha256(readFileSync(join(source, name)))}  ${name}\n`).join('');
  writeFileSync(join(source, checksumsName), checksums);
  writeFileSync(join(source, `${checksumsName}.minisig`), signMinisignMessage({
    message: Buffer.from(checksums, 'utf8'),
    keyId: signingKey.keyId,
    privateKey: signingKey.privateKey,
  }));
  writeFileSync(join(rolling, 'old-asset'), 'old\n');

  const log = join(root, 'gh.log');
  const uploadCounter = join(root, 'upload-counter');
  const draftState = join(root, 'draft-state');
  const staleOtherDraftState = join(root, 'stale-other-draft-state');
  const publishedState = join(root, 'published-state');
  const channelRef = join(root, 'channel-ref');
  const stagingRef = join(root, 'staging-ref');
  const staleStagingRef = join(root, 'stale-staging-ref');
  const staleDeleteCounter = join(root, 'stale-delete-counter');
  const backupRef = join(root, 'backup-ref');
  const release1Tag = join(root, 'release-1-tag');
  const release1Name = join(root, 'release-1-name');
  const release77Tag = join(root, 'release-77-tag');
  const rollingReadFailureMarker = join(root, 'rolling-read-failure-marker');
  const publishPatchMarker = join(root, 'publish-patch-marker');
  const sourceAssetReadCounter = join(root, 'source-asset-read-counter');
  const downloadFailureCounter = join(root, 'download-failure-counter');
  const deleteConfirmFailureMarker = join(root, 'delete-confirm-failure-marker');
  writeFileSync(log, '');
  writeFileSync(uploadCounter, '0');
  writeFileSync(sourceAssetReadCounter, '0');
  writeFileSync(downloadFailureCounter, '0');
  if (missingRolling) {
    rmSync(join(rolling, 'old-asset'));
  } else {
    writeFileSync(channelRef, oldSha);
    writeFileSync(publishedState, '1');
    writeFileSync(release1Tag, rollingTag);
    writeFileSync(release1Name, 'Previous Server Preview');
  }

  writeExecutable(
    join(bin, 'gh'),
    `#!/bin/sh
set -eu
echo "gh $*" >> ${JSON.stringify(log)}

not_found() {
  echo "gh: Not Found (HTTP 404)" >&2
  exit 1
}

if [ "$1" = "release" ] && [ "$2" = "list" ]; then
  printf '%s\\n' '${sourceTag}'
  exit 0
fi

if [ "$1" = "run" ] && [ "$2" = "download" ]; then
  for destination; do :; done
  cp -R ${JSON.stringify(upstream)} "$destination/"
  exit 0
fi

if [ "$1" = "release" ] && [ "$2" = "view" ]; then
  if [ "$3" = "${sourceTag}" ] && [ "\${7:-}" = databaseId ]; then printf '55\\n'; exit 0; fi
  if [ "$3" = "${rollingTag}" ] && [ ! -f ${JSON.stringify(publishedState)} ]; then exit 1; fi
  printf '%s\\n' "$3"
  exit 0
fi

if [ "$1" = "release" ] && [ "$2" = "download" ]; then
  tag="$3"
  destination=""
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--dir" ]; then destination="$2"; break; fi
    shift
  done
  mkdir -p "$destination"
  if [ "$tag" = "${sourceTag}" ]; then
    cp ${JSON.stringify(source)}/* "$destination"/
  elif [ -f ${JSON.stringify(release77Tag)} ] && [ "$(cat ${JSON.stringify(release77Tag)})" = "$tag" ] && [ ! -f ${JSON.stringify(draftState)} ]; then
    cp ${JSON.stringify(staging)}/* "$destination"/
  else
    cp ${JSON.stringify(rolling)}/* "$destination"/
  fi
  exit 0
fi

if [ "$1" = "release" ] && [ "$2" = "upload" ]; then
  count="$(cat ${JSON.stringify(uploadCounter)})"
  count=$((count + 1))
  printf '%s' "$count" > ${JSON.stringify(uploadCounter)}
  if [ "\${HAPPIER_TEST_FAIL_UPLOAD_NUMBER:-0}" = "$count" ]; then
    echo "injected upload failure" >&2
    exit 1
  fi
  cp "$4" ${JSON.stringify(rolling)}/"$(basename "$4")"
  exit 0
fi

if [ "$1" = "release" ] && [ "$2" = "edit" ]; then
  exit 0
fi

if [ "$1" = "release" ] && [ "$2" = "create" ]; then
  exit 0
fi

if [ "$1" = "api" ]; then
  if [ "\${HAPPIER_TEST_FAIL_ROLLING_RELEASE_READ:-0}" = "1" ] \
    && echo "$*" | grep -q "releases/tags/${rollingTag}" \
    && [ ! -f ${JSON.stringify(rollingReadFailureMarker)} ]; then
    : > ${JSON.stringify(rollingReadFailureMarker)}
    echo "gh: injected authorization failure (HTTP 401)" >&2
    exit 1
  fi
  case "$*" in
    *uploads.github.com*releases/77/assets*)
      if [ "\${HAPPIER_TEST_FAIL_ALL_UPLOADS_TRANSIENTLY:-0}" = "1" ]; then
        echo "error connecting to api.uploads.github.com" >&2
        echo "check your internet connection or https://githubstatus.com" >&2
        exit 1
      fi
      count=0
      if [ -n "\${HAPPIER_TEST_FAIL_UPLOAD_NUMBER:-}\${HAPPIER_TEST_TRANSIENT_UPLOAD_NUMBER:-}\${HAPPIER_TEST_TRANSIENT_UPLOADS:-}" ]; then
        while ! mkdir ${JSON.stringify(uploadCounter + '.lock')} 2>/dev/null; do sleep 0.01; done
        count="$(cat ${JSON.stringify(uploadCounter)})"
        count=$((count + 1))
        printf '%s' "$count" > ${JSON.stringify(uploadCounter)}
        rmdir ${JSON.stringify(uploadCounter + '.lock')}
      fi
      if [ "\${HAPPIER_TEST_FAIL_UPLOAD_NUMBER:-}" = "$count" ]; then
        echo "injected upload failure" >&2
        exit 1
      fi
      if [ "\${HAPPIER_TEST_TRANSIENT_UPLOAD_NUMBER:-}" = "$count" ]; then
        echo "\${HAPPIER_TEST_TRANSIENT_UPLOAD_ERROR:-error connecting to api.uploads.github.com}" >&2
        echo "check your internet connection or https://githubstatus.com" >&2
        exit 1
      fi
      if [ "$count" -gt 0 ] && [ "$count" -le "\${HAPPIER_TEST_TRANSIENT_UPLOADS:-0}" ]; then
        echo "error connecting to api.uploads.github.com" >&2
        echo "check your internet connection or https://githubstatus.com" >&2
        exit 1
      fi
      endpoint=""
      input=""
      while [ "$#" -gt 0 ]; do
        case "$1" in
          *releases/77/assets*) endpoint="$1" ;;
          --input) input="$2"; shift ;;
        esac
        shift
      done
      name="\${endpoint##*name=}"
      cp "$input" ${JSON.stringify(staging)}/"$name"
      if [ "\${HAPPIER_TEST_CORRUPT_ALIAS:-0}" = "1" ] && [ "$name" = ${JSON.stringify(aliasName)} ]; then
        printf 'corrupt\n' >> ${JSON.stringify(staging)}/"$name"
      fi
      if [ "\${HAPPIER_TEST_CORRUPT_SIGNATURE:-0}" = "1" ] && [ "$name" = ${JSON.stringify(`${checksumsName}.minisig`)} ]; then
        printf 'corrupt\n' > ${JSON.stringify(staging)}/"$name"
      fi
      exit 0
      ;;
  esac
  case "$*" in
    *git/ref/tags/${sourceTag}*) printf '%s\\n' ${JSON.stringify(targetSha)} ;;
    *git/ref/tags/happier-rolling-staging-*)
      if [ -f ${JSON.stringify(stagingRef)} ]; then
        cat ${JSON.stringify(stagingRef)}
      elif [ -f ${JSON.stringify(staleStagingRef)} ]; then
        count="$(cat ${JSON.stringify(staleDeleteCounter)})"
        count=$((count + 1))
        printf '%s' "$count" > ${JSON.stringify(staleDeleteCounter)}
        if [ "$count" -le "\${HAPPIER_TEST_STALE_DELETE_CONFIRM_READS:-0}" ]; then
          cat ${JSON.stringify(staleStagingRef)}
        else
          rm -f ${JSON.stringify(staleStagingRef)} ${JSON.stringify(staleDeleteCounter)}
          not_found
        fi
      else
        not_found
      fi
      ;;
    *git/ref/tags/happier-rolling-backup-*) if [ -f ${JSON.stringify(backupRef)} ]; then cat ${JSON.stringify(backupRef)}; else not_found; fi ;;
    *git/ref/tags/${rollingTag}*) if [ -f ${JSON.stringify(channelRef)} ]; then cat ${JSON.stringify(channelRef)}; else not_found; fi ;;
    *releases/tags/happier-rolling-backup-${rollingTag}*)
      if [ -f ${JSON.stringify(release1Tag)} ] && [ "$(cat ${JSON.stringify(release1Tag)})" = "happier-rolling-backup-${rollingTag}" ]; then
        printf '{"id":1,"tag_name":"happier-rolling-backup-${rollingTag}","name":"%s","body":"previous notes","prerelease":true,"draft":false}\\n' "$(cat ${JSON.stringify(release1Name)})"
      else
        not_found
      fi
      ;;
    *releases/tags/${sourceTag}*)
      printf '{"id":55,"tag_name":"${sourceTag}","name":"Immutable Server","body":"","prerelease":true,"draft":false}\n'
      ;;
    *releases/tags/${rollingTag}*)
      if [ -f ${JSON.stringify(release1Tag)} ] && [ "$(cat ${JSON.stringify(release1Tag)})" = "${rollingTag}" ]; then
        printf '{"id":1,"tag_name":"${rollingTag}","name":"%s","body":"previous notes","prerelease":true,"draft":false}\\n' "$(cat ${JSON.stringify(release1Name)})"
      elif [ -f ${JSON.stringify(release77Tag)} ] && [ "$(cat ${JSON.stringify(release77Tag)})" = "${rollingTag}" ] && [ ! -f ${JSON.stringify(draftState)} ]; then
        printf '{"id":%s,"tag_name":"${rollingTag}","name":"Happier Server Preview","body":"Current version: 1.2.3-preview.4","prerelease":true,"draft":false}\\n' "\${HAPPIER_TEST_PUBLISHED_RELEASE_ID:-77}"
      else
        not_found
      fi
      ;;
    *"releases?per_page=100"*)
      if echo "$*" | grep -q 'startswith'; then
        if [ -f ${JSON.stringify(staleOtherDraftState)} ]; then
          printf '88\\thappier-rolling-staging-${rollingTag}-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\\n'
        fi
      elif [ "\${HAPPIER_TEST_DELAY_DRAFT_VISIBILITY:-0}" != "1" ] \
        && [ -f ${JSON.stringify(draftState)} ] \
        && echo "$*" | grep -q "${rollingTag}"; then
        printf '%s\\n' "77"
      fi
      ;;
    *"-X POST repos/test/test/releases "*)
      tag_name=""
      target_commitish=""
      while [ "$#" -gt 0 ]; do
        case "$1" in
          tag_name=*) tag_name="\${1#tag_name=}" ;;
          target_commitish=*) target_commitish="\${1#target_commitish=}" ;;
        esac
        shift
      done
      : > ${JSON.stringify(draftState)}
      printf '%s' "$tag_name" > ${JSON.stringify(release77Tag)}
      printf '{"id":77,"tag_name":"%s","name":"staging","body":"","prerelease":true,"draft":true}\\n' "$tag_name"
      ;;
    *"-X DELETE repos/test/test/releases/assets/"*)
      asset="\${4##*/}"
      case "$asset" in
        77-*) rm -f ${JSON.stringify(staging)}/"\${asset#77-}" ;;
        1-*) rm -f ${JSON.stringify(rolling)}/"\${asset#1-}" ;;
      esac
      ;;
    *"repos/test/test/releases/assets/"*)
      asset="\${2##*/}"
      phase=""
      if [ "$asset" = ${JSON.stringify(`55-${archiveName}`)} ]; then phase=immutable; fi
      if [ "$asset" = ${JSON.stringify(`77-${aliasName}`)} ]; then
        if [ -f ${JSON.stringify(draftState)} ]; then phase=staged; else phase=published; fi
      fi
      if [ -n "$phase" ] && [ "$phase" = "\${HAPPIER_TEST_DOWNLOAD_FAILURE_PHASE:-}" ]; then
        count="$(cat ${JSON.stringify(downloadFailureCounter)})"
        count=$((count + 1))
        printf '%s' "$count" > ${JSON.stringify(downloadFailureCounter)}
        if [ "$count" -le "\${HAPPIER_TEST_DOWNLOAD_FAILURES:-1}" ]; then
          printf 'partial bytes that must be replaced'
          echo "\${HAPPIER_TEST_DOWNLOAD_ERROR:-unexpected end of JSON input}" >&2
          exit 1
        fi
      fi
      case "$asset" in
        55-*) cat ${JSON.stringify(source)}/"\${asset#55-}" ;;
        77-*) cat ${JSON.stringify(staging)}/"\${asset#77-}" ;;
        1-*) cat ${JSON.stringify(rolling)}/"\${asset#1-}" ;;
      esac
      ;;
    *releases/77*)
      if echo "$*" | grep -q -- "-X PATCH"; then
        if [ "\${HAPPIER_TEST_FAIL_DRAFT_PUBLISH:-0}" = "1" ]; then
          echo "injected draft publish failure" >&2
          exit 1
        fi
        tag_name=""
        draft_value=""
        while [ "$#" -gt 0 ]; do
          case "$1" in
            tag_name=*) tag_name="\${1#tag_name=}" ;;
            draft=*) draft_value="\${1#draft=}" ;;
          esac
          shift
        done
        response="\${HAPPIER_TEST_PUBLISH_PATCH_RESPONSE:-}"
        if [ "$draft_value" = "false" ]; then
          case "$response" in
            missing-once)
              if [ ! -f ${JSON.stringify(publishPatchMarker)} ]; then
                : > ${JSON.stringify(publishPatchMarker)}
                echo "unexpected end of JSON input" >&2
                exit 1
              fi
              ;;
            missing)
              echo "unexpected end of JSON input" >&2
              exit 1
              ;;
            rejected)
              printf '%s\\n' '{"message":"Validation Failed"}'
              echo "gh: Validation Failed (HTTP 422)" >&2
              echo "unexpected end of JSON input" >&2
              exit 1
              ;;
          esac
        fi
        [ -n "$tag_name" ] && printf '%s' "$tag_name" > ${JSON.stringify(release77Tag)}
        if [ "$draft_value" = "false" ]; then : > ${JSON.stringify(publishedState)}; rm -f ${JSON.stringify(draftState)}; fi
        if [ "$draft_value" = "true" ]; then : > ${JSON.stringify(draftState)}; fi
        if [ "$draft_value" = "false" ] && [ "$response" = "applied" ]; then
          echo "unexpected end of JSON input" >&2
          exit 1
        fi
      else
        printf '{"id":77,"tag_name":"%s","name":"staging","body":"","prerelease":true,"draft":%s,"assets":[' "$(cat ${JSON.stringify(release77Tag)})" "$([ -f ${JSON.stringify(draftState)} ] && echo true || echo false)"
        separator=""
        for file in ${JSON.stringify(staging)}/*; do
          [ -e "$file" ] || continue
          name="$(basename "$file")"
          printf '%s{"id":"77-%s","name":"%s"' "$separator" "$name" "$name"
          if [ "\${HAPPIER_TEST_ASSET_DIGESTS:-0}" = "1" ]; then
            digest="$(openssl dgst -sha256 -r "$file")"
            printf ',"digest":"sha256:%s"' "\${digest%% *}"
          fi
          printf '}'
          separator=","
        done
        printf ']}\n'
      fi
      ;;
    *releases/55*)
      count="$(cat ${JSON.stringify(sourceAssetReadCounter)})"; count=$((count + 1)); printf '%s' "$count" > ${JSON.stringify(sourceAssetReadCounter)}
      printf '{"id":55,"tag_name":"${sourceTag}","name":"Immutable Server","body":"","prerelease":true,"draft":false,"assets":['
      separator=""
      for file in ${JSON.stringify(source)}/*; do
        [ -e "$file" ] || continue
        name="$(basename "$file")"
        prefix=55
        if [ "\${HAPPIER_TEST_SWAP_SOURCE_ASSET_ID:-0}" = "1" ] && [ "$count" -gt 1 ] && [ -z "$separator" ]; then prefix=56; fi
        printf '%s{"id":"%s-%s","name":"%s"}' "$separator" "$prefix" "$name" "$name"
        separator=","
      done
      printf ']}\n'
      ;;
    *releases/88*)
      if echo "$*" | grep -q -- "-X DELETE"; then
        rm -f ${JSON.stringify(staleOtherDraftState)}
      elif [ -f ${JSON.stringify(staleOtherDraftState)} ]; then
        printf '{"id":88,"tag_name":"happier-rolling-staging-${rollingTag}-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","name":"old staging","body":"","prerelease":true,"draft":true}\n'
      else
        not_found
      fi
      ;;
    *releases/1*)
      if echo "$*" | grep -q -- "-X PATCH"; then
        tag_name=""; name=""
        while [ "$#" -gt 0 ]; do
          case "$1" in tag_name=*) tag_name="\${1#tag_name=}" ;; name=*) name="\${1#name=}" ;; esac
          shift
        done
        [ -n "$tag_name" ] && printf '%s' "$tag_name" > ${JSON.stringify(release1Tag)}
        [ -n "$name" ] && printf '%s' "$name" > ${JSON.stringify(release1Name)}
      elif echo "$*" | grep -q -- "-X DELETE"; then
        rm -f ${JSON.stringify(release1Tag)} ${JSON.stringify(release1Name)} ${JSON.stringify(rolling)}/*
      else
        if [ ! -f ${JSON.stringify(release1Tag)} ] \
          && [ "\${HAPPIER_TEST_FAIL_DELETE_CONFIRM_READ:-0}" = "1" ] \
          && [ ! -f ${JSON.stringify(deleteConfirmFailureMarker)} ]; then
          : > ${JSON.stringify(deleteConfirmFailureMarker)}
          echo "gh: injected service failure (HTTP 503)" >&2
          exit 1
        fi
        [ -f ${JSON.stringify(release1Tag)} ] || not_found
        printf '{"id":1,"tag_name":"%s","name":"%s","body":"previous notes","prerelease":true,"draft":false,"assets":[' "$(cat ${JSON.stringify(release1Tag)})" "$(cat ${JSON.stringify(release1Name)})"
        separator=""
        for file in ${JSON.stringify(rolling)}/*; do
          [ -e "$file" ] || continue
          name="$(basename "$file")"
          printf '%s{"id":"1-%s","name":"%s"}' "$separator" "$name" "$name"
          separator=","
        done
        printf ']}\n'
      fi
      ;;
    *"-X POST repos/test/test/git/refs "*)
      ref=""; sha=""
      while [ "$#" -gt 0 ]; do
        case "$1" in ref=*) ref="\${1#ref=refs/tags/}" ;; sha=*) sha="\${1#sha=}" ;; esac
        shift
      done
      case "$ref" in
        ${rollingTag}) printf '%s' "$sha" > ${JSON.stringify(channelRef)} ;;
        happier-rolling-staging-*) printf '%s' "$sha" > ${JSON.stringify(stagingRef)} ;;
        happier-rolling-backup-*) printf '%s' "$sha" > ${JSON.stringify(backupRef)} ;;
      esac
      ;;
    *"-X PATCH repos/test/test/git/refs/tags/"*)
      tag="\${4##*/}"; sha=""
      while [ "$#" -gt 0 ]; do case "$1" in sha=*) sha="\${1#sha=}" ;; esac; shift; done
      case "$tag" in
        ${rollingTag}) printf '%s' "$sha" > ${JSON.stringify(channelRef)} ;;
        happier-rolling-staging-*) printf '%s' "$sha" > ${JSON.stringify(stagingRef)} ;;
        happier-rolling-backup-*) printf '%s' "$sha" > ${JSON.stringify(backupRef)} ;;
      esac
      ;;
    *"-X DELETE repos/test/test/git/refs/tags/"*)
      tag="\${4##*/}"
      case "$tag" in
        ${rollingTag}) rm -f ${JSON.stringify(channelRef)} ;;
        happier-rolling-staging-*)
          if [ "\${HAPPIER_TEST_STALE_DELETE_CONFIRM_READS:-0}" -gt 0 ] && [ -f ${JSON.stringify(stagingRef)} ]; then
            cp ${JSON.stringify(stagingRef)} ${JSON.stringify(staleStagingRef)}
            printf '0' > ${JSON.stringify(staleDeleteCounter)}
          fi
          rm -f ${JSON.stringify(stagingRef)}
          ;;
        happier-rolling-backup-*) rm -f ${JSON.stringify(backupRef)} ;;
      esac
      ;;
  esac
  exit 0
fi

echo "unexpected gh call: $*" >&2
exit 2
`,
  );

  return {
    root,
    bin,
    source,
    checksumsName,
    archiveName,
    aliasName,
    log,
    rolling,
    staging,
    uploadCounter,
    downloadFailureCounter,
    draftState,
    staleOtherDraftState,
    publishedState,
    channelRef,
    stagingRef,
    backupRef,
    release1Tag,
    release77Tag,
  };
}

function args() {
  return [
    scriptPath,
    '--source-tag', 'server-v1.2.3-preview.4',
    '--rolling-tag', 'server-preview',
    '--title', 'Happier Server Preview',
    '--target-sha', targetSha,
    '--notes', 'Current version: 1.2.3-preview.4',
    '--prerelease', 'true',
    '--repo', 'test/test',
    '--public-key', publicKeyPath,
  ];
}

test('rolling promotion dry-run shows private staging and whole-release backup cleanup', () => {
  const result = spawnSync(process.execPath, [...args(), '--dry-run'], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(result.status, 0);
  const output = `${String(result.stdout ?? '')}\n${String(result.stderr ?? '')}`;
  assert.match(output, /happier-rolling-staging-server-preview-/);
  assert.match(output, /happier-rolling-backup-server-preview/);
  assert.doesNotMatch(output, /releases\/assets\//);
});

for (const { id, environment, product, version, rollingTag, opaquePayload } of [
  { id: 'server:promote', environment: 'preview', product: 'server', version: '1.2.3-preview.4', rollingTag: 'server-preview' },
  { id: 'desktop:promote', environment: 'production', product: 'ui-desktop', version: '1.2.3',
    rollingTag: 'ui-desktop-stable', opaquePayload: 'happier-ui-desktop-v1.2.3-linux-x86_64.AppImage' },
  { id: 'mobile:publish-apk', environment: 'production', product: 'ui-mobile', version: '1.2.3',
    rollingTag: 'ui-mobile-stable', opaquePayload: 'happier-production-android-v1.2.3.apk' },
]) test(`the hosted ${id} verifies its candidate from a fresh trusted tree`, async (t) => {
  const state = fixture({ product, version, rollingTag, opaquePayload });
  const nodeProduct = id.split(':')[0];
  t.after(() => rmSync(state.root, { recursive: true, force: true }));
  const control = join(state.root, 'control');
  const archive = join(state.root, 'control.tar');
  mkdirSync(control);
  execFileSync('git', ['archive', '--output', archive, 'HEAD', 'package.json', 'yarn.lock', 'scripts',
    '.github/actions/bootstrap-minisign', 'apps/stack/scripts', 'apps/ui/package.json',
    'apps/ui/eas.json', 'apps/ui/appVariantConfig.cjs', 'apps/cli/package.json', 'apps/server/package.json',
    // The installer selects its dependency closure from these manifests.
    'packages'], { cwd: repoRoot });
  execFileSync('tar', ['-xf', archive, '-C', control]);
  writeFileSync(join(control, 'scripts/release/installers/happier-release.pub'), signingKey.pubkeyFile);
  // Only the signing command is substituted. The verifier still checks the exact checksum bytes and signature.
  writeExecutable(join(state.bin, 'minisign'), product === 'ui-mobile' ? `#!/bin/sh
set -eu
[ "$1" = -S ] && [ "$4" = -m ] && [ "$6" = -x ]
cmp "$5" ${JSON.stringify(join(state.source, state.checksumsName))}
cp ${JSON.stringify(join(state.source, state.checksumsName + '.minisig'))} "$7"
` : '#!/bin/sh\nexit 1\n');
  const keyFile = join(state.root, 'signing-key');
  writeFileSync(keyFile, 'fixture signing key');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', ...args], { cwd: control, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init');
  git('add', '.');
  git('commit', '-m', 'trusted control fixture');
  const requestFile = join(state.root, 'admitted-node.json');
  writeFileSync(requestFile, JSON.stringify({
    controlSha: git('rev-parse', 'HEAD'), sourceSha: targetSha, repository: 'test/test',
    environment, entry: 'node', versions: { [nodeProduct]: version }, baseVersions: { [nodeProduct]: '1.2.3' },
    nodes: [id], upstream: product === 'ui-mobile' ? { 'mobile:build-apk': 21 } : {},
  }));
  const operationDir = join(state.root, 'operation');
  const originalEnv = process.env;
  t.after(() => { process.env = originalEnv; });
  process.env = { ...originalEnv, GH_TOKEN: 'fixture', MINISIGN_SECRET_KEY: keyFile,
    PATH: `${state.bin}:${originalEnv.PATH}`, TMPDIR: state.root };
  await runHostedNodes({ repoRoot: control, requestFile, operationDir });
  const result = JSON.parse(readFileSync(join(operationDir, 'results', `release-node-${id.replace(':', '-')}`, 'node-result.json'), 'utf8'));
  assert.equal(result.sourceSha, targetSha);
  assert.equal(result.version, version);
  assert.equal(readFileSync(state.channelRef, 'utf8'), targetSha);
});

test('rolling promotion checks staging digests and keeps the predecessor when an alias digest differs', async (t) => {
  for (const corrupt of [false, true]) {
    await t.test(corrupt ? 'different alias digest' : 'matching digests', () => {
      const fixtureState = fixture();
      try {
        const result = spawnSync(process.execPath, args(), {
          cwd: repoRoot, encoding: 'utf8',
          env: {
            ...process.env, PATH: `${fixtureState.bin}:${process.env.PATH ?? ''}`,
            HAPPIER_TEST_ASSET_DIGESTS: '1', HAPPIER_TEST_CORRUPT_ALIAS: String(Number(corrupt)),
          },
        });
        assert.equal(result.status, Number(corrupt), result.stderr);
        assert.equal(readFileSync(fixtureState.channelRef, 'utf8'), corrupt ? oldSha : targetSha);
        assert.doesNotMatch(readFileSync(fixtureState.log, 'utf8'), /releases\/assets\/77-/);
        if (corrupt) assert.match(result.stderr, /differs from the authorized bytes/);
      } finally {
        rmSync(fixtureState.root, { recursive: true, force: true });
      }
    });
  }
});

test('rolling promotion removes an abandoned staging draft from an older target SHA', () => {
  const testFixture = fixture();
  try {
    writeFileSync(testFixture.staleOtherDraftState, '1');
    execFileSync(process.execPath, args(), {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
      },
      encoding: 'utf8',
    });
    assert.match(readFileSync(testFixture.log, 'utf8'), /make_latest=false/, 'rolling publication cannot claim Latest before channel promotion');
    assert.equal(existsSync(testFixture.staleOtherDraftState), false);
    assert.match(readFileSync(testFixture.log, 'utf8'), /-X DELETE repos\/test\/test\/releases\/88/);
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

test('rolling promotion rejects a mismatched expected product/version before GitHub access', () => {
  const result = spawnSync(process.execPath, [
    ...args(),
    '--expected-product', 'ui-desktop',
    '--expected-version', '1.2.3-preview.4',
    '--dry-run',
  ], { cwd: repoRoot, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(String(result.stderr), /does not identify expected/i);
  assert.doesNotMatch(String(result.stdout), /gh api/);
});

test('rolling promotion sends release assets to the exact GitHub upload API host', () => {
  const testFixture = fixture();
  try {
    const result = spawnSync(process.execPath, args(), {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
      },
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, String(result.stderr));
    const uploadCalls = readFileSync(testFixture.log, 'utf8')
      .split('\n')
      .filter((line) => line.includes('releases/77/assets'));
    assert.equal(uploadCalls.length, 4);
    for (const call of uploadCalls) {
      assert.match(call, /gh api -X POST https:\/\/uploads\.github\.com\/repos\/test\/test\/releases\/77\/assets\?name=/);
      assert.doesNotMatch(call, /--hostname uploads\.github\.com/);
    }
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

test('rolling promotion audits release assets without buffering their bytes in the child process', () => {
  const testFixture = fixture();
  try {
    const largeMetadata = Buffer.alloc(2 * 1024 * 1024, 'x');
    writeFileSync(join(testFixture.root, 'source', 'large-release-metadata.json'), largeMetadata);
    const checksumsPath = join(testFixture.root, 'source', 'checksums-happier-server-v1.2.3-preview.4.txt');
    writeFileSync(
      checksumsPath,
      `${readFileSync(checksumsPath, 'utf8')}${sha256(largeMetadata)}  large-release-metadata.json\n`,
    );
    writeFileSync(`${checksumsPath}.minisig`, signMinisignMessage({
      message: readFileSync(checksumsPath),
      keyId: signingKey.keyId,
      privateKey: signingKey.privateKey,
    }));

    const result = spawnSync(process.execPath, args(), {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
      },
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, String(result.stderr));
    assert.deepEqual(
      readFileSync(join(testFixture.staging, 'large-release-metadata.json')),
      largeMetadata,
    );
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

for (const [tamper, failure] of [
  ['ALIAS', /differs from immutable source bytes:/],
  ['SIGNATURE', /differs from immutable source bytes: checksums-happier-server-v1\.2\.3-preview\.4\.txt\.minisig/],
]) {
  test(`rolling promotion rejects staged ${tamper.toLowerCase()} tampering before changing the predecessor`, () => {
    const testFixture = fixture();
    try {
      const result = spawnSync(process.execPath, args(), {
        cwd: repoRoot,
        env: {
          ...process.env,
          PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
          [`HAPPIER_TEST_CORRUPT_${tamper}`]: '1',
          HAPPIER_TEST_DOWNLOAD_FAILURE_PHASE: 'staged',
          HAPPIER_PIPELINE_GH_RELEASE_UPLOAD_RETRY_DELAY_MS: '10',
        },
        encoding: 'utf8',
      });

      assert.notEqual(result.status, 0);
      assert.match(String(result.stderr), failure);
      assert.equal(readFileSync(testFixture.release1Tag, 'utf8'), 'server-preview');
      assert.equal(readFileSync(testFixture.channelRef, 'utf8'), oldSha);
      assert.deepEqual(readdirSync(testFixture.rolling), ['old-asset']);
    } finally {
      rmSync(testFixture.root, { recursive: true, force: true });
    }
  });
}

test('rolling promotion verifies the immutable envelope once when the draft lacks digests', (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const probe = join(f.root, 'verification-count.mjs');
  const log = join(f.root, 'verification-count');
  // Count process launches while running the real verifier against the signed fixture.
  writeFileSync(probe, `
import childProcess from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const run = childProcess.execFileSync;
childProcess.execFileSync = (command, args, options) => {
  if (args?.[0] === 'scripts/pipeline/release/verify-artifacts.mjs') {
    appendFileSync(${JSON.stringify(log)}, 'verify\\n');
  }
  return run(command, args, options);
};
syncBuiltinESMExports();
`);
  const result = spawnSync(process.execPath, ['--import', probe, ...args()], {
    cwd: repoRoot,
    env: { ...process.env, PATH: `${f.bin}:${process.env.PATH ?? ''}`, HAPPIER_TEST_ASSET_DIGESTS: '0' },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(f.channelRef, 'utf8'), targetSha);
  assert.match(readFileSync(f.log, 'utf8'), /releases\/assets\/77-/);
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['verify']);
});

test('rolling promotion settles the audited draft identity without downloading published assets again', () => {
  const testFixture = fixture();
  try {
    const result = spawnSync(process.execPath, args(), {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
        HAPPIER_TEST_DOWNLOAD_FAILURE_PHASE: 'published',
        HAPPIER_TEST_DOWNLOAD_ERROR: 'gh: permanent download failure',
      },
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(Number(readFileSync(testFixture.downloadFailureCounter, 'utf8')), 0);
    assert.equal(readFileSync(testFixture.release77Tag, 'utf8'), 'server-preview');
    assert.equal(existsSync(testFixture.draftState), false);
    assert.equal(readFileSync(testFixture.channelRef, 'utf8'), targetSha);
    const log = readFileSync(testFixture.log, 'utf8');
    const publish = log.lastIndexOf('PATCH repos/test/test/releases/77');
    const afterPublish = log.slice(publish);
    assert.match(afterPublish, /gh api repos\/test\/test\/releases\/77\n/);
    assert.match(afterPublish, /gh api repos\/test\/test\/releases\/tags\/server-preview\n/);
    assert.doesNotMatch(afterPublish, /repos\/test\/test\/releases\/assets\//);
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

for (const [response, calls, status] of [
  ['missing-once', 2, 0],
  ['applied', 1, 0],
  ['missing', 2, 1],
  ['rejected', 1, 1],
]) {
  test('rolling promotion reconciles publication PATCH with ' + response + ' response', () => {
    const f = fixture();
    try {
      const result = spawnSync(process.execPath, args(), {
        cwd: repoRoot,
        env: {
          ...process.env,
          PATH: f.bin + ':' + (process.env.PATH ?? ''),
          HAPPIER_TEST_PUBLISH_PATCH_RESPONSE: response,
          HAPPIER_PIPELINE_GH_MUTATION_CONFIRM_ATTEMPTS: '2',
          HAPPIER_PIPELINE_GH_MUTATION_CONFIRM_RETRY_DELAY_MS: '0',
        },
        encoding: 'utf8',
      });
      assert.equal(result.status, status, result.stderr);
      const log = readFileSync(f.log, 'utf8').split('\n');
      const publication = log.filter((line) => /-X PATCH .*releases\/77 .*draft=false/.test(line));
      assert.equal(publication.length, calls);
      assert.ok(publication.every((line) => line === publication[0]));
      assert.equal(readFileSync(f.channelRef, 'utf8'), status === 0 ? targetSha : oldSha);
      assert.equal(existsSync(f.draftState), status !== 0);
      if (calls === 2) {
        const between = log.slice(log.indexOf(publication[0]) + 1, log.lastIndexOf(publication[0]));
        assert.ok(between.includes('gh api repos/test/test/releases/77'));
      }
      if (response === 'rejected') {
        assert.match(result.stderr, /HTTP 422/);
        const afterRefusal = log.slice(log.indexOf(publication[0]) + 1);
        assert.equal(afterRefusal[0], 'gh api repos/test/test/releases/77');
        assert.equal(afterRefusal[1], 'gh api repos/test/test/git/ref/tags/server-preview --jq .object.sha');
      }
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
}

test('rolling promotion refuses a changed publication identity and restores the predecessor', () => {
  const testFixture = fixture();
  try {
    const result = spawnSync(process.execPath, args(), {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
        HAPPIER_TEST_PUBLISHED_RELEASE_ID: '78',
        HAPPIER_PIPELINE_GH_MUTATION_CONFIRM_ATTEMPTS: '1',
      },
      encoding: 'utf8',
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /did not publish audited replacement release 77/);
    assert.equal(readFileSync(testFixture.release1Tag, 'utf8'), 'server-preview');
    assert.equal(readFileSync(testFixture.channelRef, 'utf8'), oldSha);
    assert.equal(existsSync(testFixture.draftState), true);
    assert.deepEqual(readdirSync(testFixture.rolling), ['old-asset']);
    assert.doesNotMatch(readFileSync(testFixture.log, 'utf8'), /-X DELETE repos\/test\/test\/releases\/1/);
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

for (const phase of ['immutable', 'staged']) {
  test(`rolling promotion retries a truncated ${phase} asset read with a complete fresh download`, () => {
    const testFixture = fixture();
    try {
      const result = spawnSync(process.execPath, args(), {
        cwd: repoRoot,
        env: {
          ...process.env,
          PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
          HAPPIER_TEST_DOWNLOAD_FAILURE_PHASE: phase,
          HAPPIER_PIPELINE_GH_RELEASE_UPLOAD_RETRY_DELAY_MS: '10',
        },
        encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stderr, /retrying.*download|download.*retrying/i);
      assert.equal(readFileSync(testFixture.channelRef, 'utf8'), targetSha);
      assert.deepEqual(
        readFileSync(join(testFixture.staging, testFixture.aliasName)),
        readFileSync(join(testFixture.root, 'source', testFixture.archiveName)),
      );
    } finally {
      rmSync(testFixture.root, { recursive: true, force: true });
    }
  });
}

for (const [error, attempts] of [
  ['unexpected end of JSON input', 3],
  ['gh: Bad credentials (HTTP 401)', 1],
  ['gh: Resource not accessible by integration (HTTP 403)', 1],
  ['gh: permanent download failure', 1],
]) {
  test(`rolling promotion leaves predecessor unchanged when asset reads fail: ${error}`, () => {
    const testFixture = fixture();
    try {
      const result = spawnSync(process.execPath, args(), {
        cwd: repoRoot,
        env: {
          ...process.env,
          PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
          HAPPIER_TEST_DOWNLOAD_FAILURE_PHASE: 'staged',
          HAPPIER_TEST_DOWNLOAD_FAILURES: '99',
          HAPPIER_TEST_DOWNLOAD_ERROR: error,
          HAPPIER_PIPELINE_GH_RELEASE_UPLOAD_RETRIES: '3',
          HAPPIER_PIPELINE_GH_RELEASE_UPLOAD_RETRY_DELAY_MS: '10',
        },
        encoding: 'utf8',
      });
      assert.equal(result.status, 1);
      assert.ok(result.stderr.includes(error), result.stderr);
      assert.equal(Number(readFileSync(testFixture.downloadFailureCounter, 'utf8')), attempts);
      assert.equal(readFileSync(testFixture.release1Tag, 'utf8'), 'server-preview');
      assert.equal(readFileSync(testFixture.channelRef, 'utf8'), oldSha);
      assert.deepEqual(readdirSync(testFixture.rolling), ['old-asset']);
      assert.doesNotMatch(readFileSync(testFixture.log, 'utf8'), /-X PATCH repos\/test\/test\/git\/refs\/tags\/server-preview/);
    } finally {
      rmSync(testFixture.root, { recursive: true, force: true });
    }
  });
}

test('existing rolling replacement stages privately, restores after publish failure, and exposes only audited bytes', () => {
  const testFixture = fixture();
  try {
    const env = {
      ...process.env,
      PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
      HAPPIER_TEST_FAIL_UPLOAD_NUMBER: '2',
    };
    const failed = spawnSync(process.execPath, args(), {
      cwd: repoRoot,
      env,
      encoding: 'utf8',
    });
    assert.notEqual(failed.status, 0);
    const failedLog = readFileSync(testFixture.log, 'utf8');
    assert.doesNotMatch(failedLog, /git\/refs\/tags\/server-preview/);
    assert.doesNotMatch(failedLog, /release edit server-preview/);
    assert.deepEqual(
      readdirSync(testFixture.rolling),
      ['old-asset'],
      'a failed replacement must leave the published predecessor asset set untouched',
    );

    writeFileSync(testFixture.uploadCounter, '0');
    writeFileSync(testFixture.log, '');
    const failedSwitch = spawnSync(process.execPath, args(), {
      cwd: repoRoot,
      env: {
        ...env,
        HAPPIER_TEST_FAIL_UPLOAD_NUMBER: '0',
        HAPPIER_TEST_FAIL_DRAFT_PUBLISH: '1',
      },
      encoding: 'utf8',
    });
    assert.notEqual(failedSwitch.status, 0);
    assert.equal(readFileSync(testFixture.release1Tag, 'utf8'), 'server-preview');
    assert.equal(readFileSync(testFixture.channelRef, 'utf8'), oldSha);
    assert.deepEqual(readdirSync(testFixture.rolling), ['old-asset']);
    const failedSwitchLog = readFileSync(testFixture.log, 'utf8');
    assert.match(failedSwitchLog, /tag_name=happier-rolling-backup-server-preview/);
    assert.match(failedSwitchLog, /releases\/1 .*tag_name=server-preview/);
    assert.doesNotMatch(failedSwitchLog, /DELETE repos\/test\/test\/releases\/assets\/1-/);

    writeFileSync(testFixture.uploadCounter, '0');
    writeFileSync(testFixture.log, '');
    execFileSync(process.execPath, args(), {
      cwd: repoRoot,
      env: { ...env, HAPPIER_TEST_FAIL_UPLOAD_NUMBER: '0' },
      encoding: 'utf8',
    });

    const successLog = readFileSync(testFixture.log, 'utf8');
    const stagedAudit = successLog.indexOf('repos/test/test/releases/assets/77-');
    const moveTag = successLog.lastIndexOf('gh api -X PATCH repos/test/test/git/refs/tags/server-preview');
    const publishReplacement = successLog.lastIndexOf('PATCH repos/test/test/releases/77');
    const lastStagedAssetDownload = successLog.lastIndexOf('repos/test/test/releases/assets/77-');
    const deleteBackup = successLog.lastIndexOf('DELETE repos/test/test/releases/1');
    assert.ok(stagedAudit >= 0);
    assert.ok(moveTag > stagedAudit, 'moving tag must follow the private draft byte/signature audit');
    assert.ok(publishReplacement > moveTag);
    assert.ok(lastStagedAssetDownload < publishReplacement, 'all replacement bytes must be audited before publication');
    assert.ok(deleteBackup > publishReplacement, 'predecessor deletion must follow acknowledged replacement publication');
    assert.doesNotMatch(successLog, /DELETE repos\/test\/test\/releases\/assets\/1-/);
    assert.deepEqual(
      readdirSync(testFixture.staging).sort(),
      [
        'checksums-happier-server-v1.2.3-preview.4.txt',
        'checksums-happier-server-v1.2.3-preview.4.txt.minisig',
        `happier-server-${process.platform === 'darwin' ? 'darwin' : 'linux'}-${process.arch === 'arm64' ? 'arm64' : 'x64'}.tar.gz`,
        testFixture.archiveName,
      ],
    );
    for (const name of readdirSync(testFixture.staging)) {
      const sourceName = name === `happier-server-${process.platform === 'darwin' ? 'darwin' : 'linux'}-${process.arch === 'arm64' ? 'arm64' : 'x64'}.tar.gz`
        ? testFixture.archiveName
        : name;
      assert.deepEqual(
        readFileSync(join(testFixture.staging, name)),
        readFileSync(join(testFixture.root, 'source', basename(sourceName))),
      );
    }

    writeFileSync(testFixture.log, '');
    execFileSync(process.execPath, args(), {
      cwd: repoRoot,
      env: { ...env, HAPPIER_TEST_FAIL_UPLOAD_NUMBER: '0' },
      encoding: 'utf8',
    });
    const idempotentLog = readFileSync(testFixture.log, 'utf8');
    assert.match(idempotentLog, /repos\/test\/test\/releases\/assets\/77-/);
    assert.doesNotMatch(idempotentLog, /-X PATCH repos\/test\/test\/releases/);
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

test('rolling promotion retries a transient GitHub asset upload connectivity failure', () => {
  const testFixture = fixture();
  try {
    const result = spawnSync(process.execPath, args(), {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
        HAPPIER_TEST_TRANSIENT_UPLOAD_NUMBER: '1',
      },
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, String(result.stderr));
    assert.equal(Number(readFileSync(testFixture.uploadCounter, 'utf8')) > 3, true);
    const uploadCalls = readFileSync(testFixture.log, 'utf8')
      .split('\n')
      .filter((line) => line.includes('uploads.github.com'));
    assert.equal(uploadCalls.length, 5, 'one asset upload should retry exactly once');
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

// Observed in release run 48819895460: one stream refusal failed the whole rolling CLI projection.
test('rolling promotion retries an upload whose HTTP/2 stream GitHub refused', () => {
  const testFixture = fixture();
  try {
    const result = spawnSync(process.execPath, args(), {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
        HAPPIER_TEST_TRANSIENT_UPLOAD_NUMBER: '1',
        HAPPIER_PIPELINE_GH_ROLLING_UPLOAD_RETRY_DELAY_MS: '0',
        HAPPIER_TEST_TRANSIENT_UPLOAD_ERROR: 'http2: Transport: cannot retry err [stream error: stream ID 1; REFUSED_STREAM; received from peer] after Request.Body was written',
      },
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, String(result.stderr));
    assert.equal(Number(readFileSync(testFixture.uploadCounter, 'utf8')) > 3, true);
    const uploadCalls = readFileSync(testFixture.log, 'utf8')
      .split('\n')
      .filter((line) => line.includes('uploads.github.com'));
    assert.equal(uploadCalls.length, 5, 'one asset upload should retry exactly once');
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

test('rolling promotion outlasts four consecutive GitHub asset upload connection failures', () => {
  const testFixture = fixture();
  try {
    const result = spawnSync(process.execPath, args(), {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
        HAPPIER_TEST_TRANSIENT_UPLOADS: '4',
        HAPPIER_PIPELINE_GH_ROLLING_UPLOAD_RETRY_DELAY_MS: '0',
      },
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, String(result.stderr));
    const uploadCalls = readFileSync(testFixture.log, 'utf8')
      .split('\n')
      .filter((line) => line.includes('uploads.github.com'));
    assert.equal(uploadCalls.length, 8, 'four transient failures should be retried before publication');
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

test('rolling promotion keeps repeated GitHub upload connection retries bounded', () => {
  const testFixture = fixture();
  try {
    const result = spawnSync(process.execPath, args(), {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
        HAPPIER_TEST_FAIL_ALL_UPLOADS_TRANSIENTLY: '1',
        HAPPIER_PIPELINE_GH_ROLLING_UPLOAD_RETRY_DELAY_MS: '0',
      },
      encoding: 'utf8',
    });

    assert.equal(
      result.status,
      75,
      String(result.stderr),
    );
    const uploadCalls = readFileSync(testFixture.log, 'utf8')
      .split('\n')
      .filter((line) => line.includes('uploads.github.com'));
    const uploadsByAsset = Map.groupBy(uploadCalls, (line) => /[?&]name=([^ ]+)/u.exec(line)?.[1]);
    assert.equal(uploadsByAsset.size, 4);
    for (const attempts of uploadsByAsset.values()) assert.equal(attempts.length, 8);
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

test('rolling promotion rejects an immutable tag whose SHA differs from the authorized SHA', () => {
  const testFixture = fixture();
  try {
    const mismatchedSha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const result = spawnSync(
      process.execPath,
      args().map((arg, index, all) => (all[index - 1] === '--target-sha' ? mismatchedSha : arg)),
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
        },
        encoding: 'utf8',
      },
    );

    assert.notEqual(result.status, 0);
    assert.match(String(result.stderr), /does not resolve to authorized SHA/i);
    assert.doesNotMatch(
      readFileSync(testFixture.log, 'utf8'),
      /releases\/assets\/55-/,
      'mismatched immutable identity must fail before release assets are consumed',
    );
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

test('rolling promotion rejects an immutable release whose asset identity changes during audit', () => {
  const testFixture = fixture();
  try {
    const result = spawnSync(process.execPath, args(), {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
        HAPPIER_TEST_SWAP_SOURCE_ASSET_ID: '1',
      },
      encoding: 'utf8',
    });
    assert.notEqual(result.status, 0);
    assert.match(String(result.stderr), /changed while its assets were being audited/i);
    assert.doesNotMatch(readFileSync(testFixture.log, 'utf8'), /gh api -X (?:POST|PATCH|DELETE)/);
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

test('a non-404 predecessor read failure aborts before any release or tag mutation', () => {
  const testFixture = fixture();
  try {
    const result = spawnSync(process.execPath, args(), {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
        HAPPIER_TEST_FAIL_ROLLING_RELEASE_READ: '1',
      },
      encoding: 'utf8',
    });

    assert.notEqual(result.status, 0);
    assert.match(String(result.stderr), /HTTP 401/);
    assert.doesNotMatch(readFileSync(testFixture.log, 'utf8'), /gh api -X (?:POST|PATCH|DELETE)/);
    assert.equal(readFileSync(testFixture.release1Tag, 'utf8'), 'server-preview');
    assert.equal(readFileSync(testFixture.channelRef, 'utf8'), oldSha);
    assert.deepEqual(readdirSync(testFixture.rolling), ['old-asset']);
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

test('a transport failure while confirming deletion is not accepted as successful absence', () => {
  const testFixture = fixture();
  try {
    const env = {
      ...process.env,
      PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
      HAPPIER_TEST_FAIL_DELETE_CONFIRM_READ: '1',
    };
    const result = spawnSync(process.execPath, args(), {
      cwd: repoRoot,
      env,
      encoding: 'utf8',
    });

    assert.notEqual(result.status, 0);
    assert.match(String(result.stderr), /HTTP 503/);
    assert.match(readFileSync(testFixture.log, 'utf8'), /-X DELETE repos\/test\/test\/releases\/1/);

    writeFileSync(testFixture.log, '');
    execFileSync(process.execPath, args(), { cwd: repoRoot, env, encoding: 'utf8' });
    assert.equal(existsSync(testFixture.backupRef), false);
    assert.equal(existsSync(testFixture.stagingRef), false);
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

test('rolling promotion tolerates delayed visibility after a successful temporary ref deletion', () => {
  const testFixture = fixture();
  try {
    const result = spawnSync(process.execPath, args(), {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
        HAPPIER_TEST_STALE_DELETE_CONFIRM_READS: '2',
        HAPPIER_PIPELINE_GH_MUTATION_CONFIRM_RETRY_DELAY_MS: '0',
      },
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, String(result.stderr));
    const stagingDeleteCalls = readFileSync(testFixture.log, 'utf8')
      .split('\n')
      .filter((line) => /-X DELETE repos\/test\/test\/git\/refs\/tags\/happier-rolling-staging-/.test(line));
    assert.equal(stagingDeleteCalls.length, 1, 'stale confirmation reads must not repeat the mutation');
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

test('retry restores a predecessor stranded under the deterministic backup tag before staging again', () => {
  const testFixture = fixture();
  try {
    writeFileSync(testFixture.release1Tag, 'happier-rolling-backup-server-preview');
    writeFileSync(
      join(testFixture.root, 'release-1-name'),
      '[backup:happier-rolling-backup-server-preview] Previous Server Preview',
    );
    writeFileSync(testFixture.backupRef, oldSha);
    writeFileSync(testFixture.channelRef, targetSha);
    const result = spawnSync(process.execPath, args(), {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
        HAPPIER_TEST_FAIL_UPLOAD_NUMBER: '1',
      },
      encoding: 'utf8',
    });
    assert.notEqual(result.status, 0);
    assert.equal(readFileSync(testFixture.release1Tag, 'utf8'), 'server-preview');
    assert.equal(readFileSync(testFixture.channelRef, 'utf8'), oldSha);
    assert.equal(existsSync(testFixture.backupRef), false);
    assert.deepEqual(readdirSync(testFixture.rolling), ['old-asset']);
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

test('an initially missing rolling release retries one private draft before publishing the complete replacement', () => {
  const testFixture = fixture({ missingRolling: true });
  try {
    const failed = spawnSync(process.execPath, args(), {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
        HAPPIER_TEST_FAIL_UPLOAD_NUMBER: '2',
      },
      encoding: 'utf8',
    });
    assert.notEqual(failed.status, 0);
    const failedLog = readFileSync(testFixture.log, 'utf8');
    assert.match(failedLog, /POST repos\/test\/test\/releases .*tag_name=happier-rolling-staging-server-preview-/);
    assert.doesNotMatch(failedLog, /PATCH repos\/test\/test\/releases\/77/);
    assert.match(failedLog, /happier-rolling-staging/);
    assert.equal(existsSync(testFixture.channelRef), false);
    assert.equal(existsSync(testFixture.stagingRef), true);
    assert.equal(existsSync(testFixture.draftState), true);
    assert.equal(existsSync(testFixture.publishedState), false);

    writeFileSync(testFixture.uploadCounter, '0');
    writeFileSync(testFixture.log, '');
    execFileSync(process.execPath, args(), {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
        HAPPIER_TEST_FAIL_UPLOAD_NUMBER: '0',
      },
      encoding: 'utf8',
    });
    const successLog = readFileSync(testFixture.log, 'utf8');
    const findExistingDraft = successLog.indexOf('releases?per_page=100');
    const stagedAssetDownload = successLog.indexOf('repos/test/test/releases/assets/77-');
    const publishDraft = successLog.lastIndexOf('PATCH repos/test/test/releases/77');
    assert.ok(findExistingDraft >= 0, 'same-version retry must find the private draft by staging tag');
    assert.ok(stagedAssetDownload > findExistingDraft);
    assert.ok(publishDraft > stagedAssetDownload, 'native draft publication must follow exact asset audit');
    assert.match(successLog, /happier-rolling-staging/);
    assert.equal(existsSync(testFixture.channelRef), true);
    assert.equal(existsSync(testFixture.draftState), false);
    assert.equal(existsSync(testFixture.publishedState), true);
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

test('draft creation uses the mutation response while GitHub release listings are stale', () => {
  const testFixture = fixture({ missingRolling: true });
  try {
    execFileSync(process.execPath, args(), {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
        HAPPIER_TEST_DELAY_DRAFT_VISIBILITY: '1',
      },
      encoding: 'utf8',
    });

    assert.equal(existsSync(testFixture.channelRef), true);
    assert.equal(existsSync(testFixture.draftState), false);
    assert.equal(existsSync(testFixture.publishedState), true);
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});
