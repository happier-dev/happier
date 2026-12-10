// Canonical SemVer 2.0.0 without leading "v"/whitespace or build metadata (matches semver.valid(v) === v).
const CANONICAL_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?$/;
const NUMERIC_IDENT_RE = /^(?:0|[1-9]\d*)$/;

function parseCanonicalSemver(value) {
  if (typeof value !== 'string' || value.length > 256) return null;
  const match = CANONICAL_SEMVER_RE.exec(value);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return null;
  const prerelease = match[4]
    ? match[4].split('.').map((ident) => (NUMERIC_IDENT_RE.test(ident) ? Number(ident) : ident))
    : [];
  for (const ident of prerelease) {
    if (typeof ident === 'number' && !Number.isSafeInteger(ident)) return null;
  }
  return { major, minor, patch, prerelease };
}

function compareCanonicalSemver(leftRaw, rightRaw) {
  const left = parseCanonicalSemver(leftRaw);
  const right = parseCanonicalSemver(rightRaw);
  if (!left || !right) throw new TypeError(`Invalid canonical semver comparison: ${leftRaw} vs ${rightRaw}`);
  if (left.major !== right.major) return left.major < right.major ? -1 : 1;
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1;
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1;
  const lp = left.prerelease;
  const rp = right.prerelease;
  if (lp.length === 0 && rp.length === 0) return 0;
  if (lp.length === 0) return 1;
  if (rp.length === 0) return -1;
  const limit = Math.min(lp.length, rp.length);
  for (let i = 0; i < limit; i += 1) {
    const a = lp[i];
    const b = rp[i];
    if (a === b) continue;
    const aNum = typeof a === 'number';
    const bNum = typeof b === 'number';
    if (aNum && !bNum) return -1;
    if (!aNum && bNum) return 1;
    return a < b ? -1 : 1;
  }
  return lp.length === rp.length ? 0 : lp.length < rp.length ? -1 : 1;
}

export function isExactCanonicalPublishedVersion(value) {
  return parseCanonicalSemver(value) !== null;
}

function fail(createError, diagnostic) {
  throw createError(diagnostic);
}

/**
 * Applies the publisher-owned first-publication facts to one already-validated
 * inventory. The profile owns its inventory shape; this owner supplies the
 * common provenance rule so package generators cannot diverge.
 */
export function projectPublishedInventoryProvenance({
  inventory,
  publishedVersion,
  previousPublishedInventory,
  validateInventory,
  symbols,
  symbolKey,
  createError,
}) {
  if (!isExactCanonicalPublishedVersion(publishedVersion)) {
    fail(createError, 'publishedVersion must be exact canonical semver');
  }

  const currentInventory = validateInventory(inventory);
  for (const symbol of symbols(currentInventory)) {
    if (Object.hasOwn(symbol, 'since')) {
      fail(createError, `current source inventory symbol ${symbolKey(symbol)} must not declare publisher-owned @since`);
    }
  }

  const previousSinceBySymbol = new Map();
  if (previousPublishedInventory !== undefined) {
    const priorInventory = validateInventory(previousPublishedInventory);
    for (const symbol of symbols(priorInventory)) {
      if (symbol.since === undefined) {
        fail(createError, `previous published inventory symbol ${symbolKey(symbol)} is missing @since`);
      }
      if (!isExactCanonicalPublishedVersion(symbol.since)) {
        fail(createError, `previous published inventory symbol ${symbolKey(symbol)} has invalid @since ${symbol.since}`);
      }
      if (compareCanonicalSemver(symbol.since, publishedVersion) > 0) {
        fail(
          createError,
          `previous published inventory symbol ${symbolKey(symbol)} has @since ${symbol.since} after publishedVersion ${publishedVersion}`,
        );
      }
      previousSinceBySymbol.set(symbolKey(symbol), symbol.since);
    }
  }

  return validateInventory({
    ...currentInventory,
    symbols: symbols(currentInventory).map((symbol) => ({
      ...symbol,
      since: previousSinceBySymbol.get(symbolKey(symbol)) ?? publishedVersion,
    })),
  });
}
