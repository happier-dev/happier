export type CliCommandPathClaim = Readonly<{
  source: 'static' | 'action' | 'agent' | 'plugin';
  ownerId: string;
  path: readonly string[];
  /** A namespace may contain terminal descendants, but still owns its exact path. */
  allowsDescendants?: boolean;
}>;

export type CliCommandPathConflict = Readonly<{
  left: CliCommandPathClaim;
  right: CliCommandPathClaim;
}>;

interface PathClaimTrieNode {
  readonly children: Map<string, PathClaimTrieNode>;
  claimIndices: number[] | null;
}

function createPathClaimTrieNode(): PathClaimTrieNode {
  return { children: new Map(), claimIndices: null };
}

/**
 * Structural path comparison shared by the composed registry and contributed
 * command projection. It contains no registry state or precedence policy.
 */
export function findCliCommandPathConflicts(
  claims: readonly CliCommandPathClaim[],
): readonly CliCommandPathConflict[] {
  if (claims.length < 2) return Object.freeze([]);

  const root = createPathClaimTrieNode();
  for (let index = 0; index < claims.length; index += 1) {
    const path = claims[index]!.path;
    let node = root;
    for (let depth = 0; depth < path.length; depth += 1) {
      const segment = path[depth]!;
      let child = node.children.get(segment);
      if (child === undefined) {
        child = createPathClaimTrieNode();
        node.children.set(segment, child);
      }
      node = child;
    }
    if (node.claimIndices === null) {
      node.claimIndices = [index];
    } else {
      node.claimIndices.push(index);
    }
  }

  const pairs: Array<readonly [number, number]> = [];
  for (let index = 0; index < claims.length; index += 1) {
    const path = claims[index]!.path;
    let node = root;
    if (path.length > 0 && node.claimIndices !== null) {
      for (let k = 0; k < node.claimIndices.length; k += 1) {
        const ancestorIndex = node.claimIndices[k]!;
        if (!claims[ancestorIndex]!.allowsDescendants) {
          pairs.push(ancestorIndex < index ? [ancestorIndex, index] : [index, ancestorIndex]);
        }
      }
    }
    for (let depth = 0; depth < path.length; depth += 1) {
      node = node.children.get(path[depth]!)!;
      if (depth < path.length - 1 && node.claimIndices !== null) {
        for (let k = 0; k < node.claimIndices.length; k += 1) {
          const ancestorIndex = node.claimIndices[k]!;
          if (!claims[ancestorIndex]!.allowsDescendants) {
            pairs.push(ancestorIndex < index ? [ancestorIndex, index] : [index, ancestorIndex]);
          }
        }
      }
    }
    if (node.claimIndices !== null && node.claimIndices.length > 1) {
      for (let k = 0; k < node.claimIndices.length; k += 1) {
        const peerIndex = node.claimIndices[k]!;
        if (peerIndex > index) {
          pairs.push([index, peerIndex]);
        }
      }
    }
  }

  if (pairs.length > 1) {
    pairs.sort((left, right) => (left[0] - right[0]) || (left[1] - right[1]));
  }
  const conflicts = new Array<CliCommandPathConflict>(pairs.length);
  for (let i = 0; i < pairs.length; i += 1) {
    const [leftIndex, rightIndex] = pairs[i]!;
    conflicts[i] = Object.freeze({ left: claims[leftIndex]!, right: claims[rightIndex]! });
  }
  return Object.freeze(conflicts);
}
