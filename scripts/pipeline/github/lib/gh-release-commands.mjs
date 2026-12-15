// @ts-check

/**
 * `gh release edit --target <commitish>` is forwarded to the GitHub Releases API as
 * `target_commitish`, which rejects raw commit SHAs. We keep release targeting
 * driven by the tag ref itself and only edit title/notes here.
 *
 * @param {{ tag: string; title: string; notes: string }} input
 * @returns {string[]}
 */
export function buildRollingReleaseEditArgs(input) {
  const tag = String(input.tag ?? '').trim();
  const title = String(input.title ?? '').trim();
  const notes = String(input.notes ?? '');

  if (!tag) throw new Error('tag is required');
  if (!title) throw new Error('title is required');

  return ['release', 'edit', tag, '--latest=false', '--title', title, '--notes', notes];
}

export function parseRelease(raw, label) {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  try {
    const release = JSON.parse(value);
    return {
      id: String(release.id ?? '').trim(),
      tagName: String(release.tag_name ?? '').trim(),
      name: String(release.name ?? ''),
      body: String(release.body ?? ''),
      prerelease: release.prerelease === true,
      draft: release.draft === true,
      assets: release.assets,
    };
  } catch {
    throw new Error(`GitHub returned invalid release metadata for ${label}.`);
  }
}

function assetRowsEqual(left, right) {
  return left.length === right.length
    && left.every((entry, index) => entry.id === right[index]?.id && entry.name === right[index]?.name && entry.digest === right[index]?.digest);
}

export function readReleaseSnapshotById(run, { repo, releaseId, env, dryRun }) {
  const label = `release ${releaseId}`;
  const parsed = parseRelease(run('gh', ['api', `repos/${repo}/releases/${releaseId}`], {
    env, dryRun, allowNotFound: true,
  }), label);
  if (!parsed) return null;
  const { assets: rawAssets, ...release } = parsed;
  if (release.id !== releaseId || !Array.isArray(rawAssets)) {
    throw new Error(`GitHub returned invalid snapshot metadata for ${label}.`);
  }
  const assets = rawAssets.map(({ id: rawId, name, digest }) => {
    const id = String(rawId ?? '');
    if (!/^[A-Za-z0-9._-]+$/u.test(id) || typeof name !== 'string'
      || !name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
      throw new Error(`Invalid release asset row in ${label}.`);
    }
    return { id, name, digest: digest ?? undefined };
  });
  assets.sort((left, right) => left.id.localeCompare(right.id));
  return { release, assets };
}

export function assertReleaseSnapshotCurrent(run, { repo, snapshot, expectedTag, expectedDraft, env }) {
  const current = readReleaseSnapshotById(run, { repo, releaseId: snapshot.release.id, env, dryRun: false });
  if (!current
    || current.release.tagName !== expectedTag
    || current.release.draft !== expectedDraft
    || !assetRowsEqual(current.assets, snapshot.assets)) {
    throw new Error(`GitHub release ${snapshot.release.id} changed while its assets were being audited.`);
  }
  return current;
}
