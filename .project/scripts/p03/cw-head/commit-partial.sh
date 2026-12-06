#!/usr/bin/env bash
# usage: commit-partial.sh <msgfile> <wholefilelist|-> <patch>...   whole files + cached patches
set -euo pipefail
# A short-lived output reader must not interrupt publication or packet cleanup.
trap '' PIPE
SELF=$(readlink -f "$0")
msg=$1; list=$2; shift 2; patches=("$@")
# Keep the packet's first arrival across wrapper re-exec. A pre-upgrade Linux
# writer already carrying a frozen packet retains the original process start.
if [ -z "${P03_CP_ARRIVED_AT:-}" ]; then
  if [ -n "${P03_CP_FROZEN:-}" ] && started=$(stat -c '%Y' "/proc/$$" 2>/dev/null); then
    P03_CP_ARRIVED_AT=$((started * 1000))
  else
    P03_CP_ARRIVED_AT=$(node -p 'Date.now()')
  fi
fi
export P03_CP_ARRIVED_AT
# Context-free patches cannot safely be replayed onto moving HEAD.
case " ${APPLY_FLAGS:-} " in *--unidiff-zero*) echo "commit-partial: context patches (-U3) required; --unidiff-zero is forbidden"; exit 1;; esac
files=(); [ "$list" = "-" ] || mapfile -t files < "$list"
# R2 (process audit 1116: 9 whole-file sweeps of other lanes' hunks). A whole-file entry commits every
# working-tree hunk of the file, so it is allowed only for a file absent at HEAD (new) or a deletion.
# A tracked file comes as a patch holding only your hunks.
tracked=()
for f in "${files[@]}"; do [ -n "$f" ] && [ -e "$f" ] && git cat-file -e "HEAD:$f" 2>/dev/null && tracked+=("$f"); done
if [ ${#tracked[@]} -gt 0 ]; then
  for f in "${tracked[@]}"; do
    echo "commit-partial: refused whole-file entry for tracked file $f ($(git --no-optional-locks -c diff.autoRefreshIndex=false diff -U0 HEAD -- "$f" | grep -c '^@@') working-tree hunk(s), possibly other lanes' edits)."
  done
  echo "Commit tracked files by patch with only your hunks, e.g. git --no-optional-locks -c diff.autoRefreshIndex=false diff HEAD -- <file> > mine.patch, delete the hunks that are not yours, and pass mine.patch after the list. Whole-file entries are for new files and deletions."
  exit 1
fi
for p in "${patches[@]}"; do
  awk '/^diff --git a\//{f=$3; sub(/^a\//,"",f)} /^@@/{n[f]++} END{for (k in n) printf "patch %s: %s: %d hunk(s)\n", FILENAME, k, n[k]}' "$p" 2>/dev/null || true
done
ref=$(git symbolic-ref HEAD)
tooling=$(cd -- "$(dirname "$SELF")/../../../.." && pwd -P)
cacheRoot=$(realpath -m -- "${P03_GATE_CACHE:-$HOME/.happier-stack/cache/p03-commit-gate}")
mkdir -p "$cacheRoot"
# Adopt the same frozen file from an existing packet at switch-over, without recapturing checkout bytes.
if [[ ${P03_CP_FROZEN:-} == "$cacheRoot"/packet.??????/packet && -s "$P03_CP_FROZEN" ]]; then
  packetDir=${P03_CP_FROZEN%/packet}
else
  packetDir=$(mktemp -d "$cacheRoot/packet.XXXXXX")
fi
packet=$packetDir/packet
trap 'rm -rf -- "$packetDir"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
compose() { # head -> $commit, $expected
  local head=$1 idx tree p f a b
  idx=$(mktemp "$packetDir/index.XXXXXX"); unlink "$idx"
  GIT_INDEX_FILE="$idx" git read-tree "$head"
  [ ${#files[@]} -eq 0 ] || GIT_INDEX_FILE="$idx" git add -- "${files[@]}"
  for p in "${patches[@]}"; do GIT_INDEX_FILE="$idx" git apply --cached --check --recount ${APPLY_FLAGS:-} "$p" && GIT_INDEX_FILE="$idx" git apply --cached --recount ${APPLY_FLAGS:-} "$p" || { echo "patch fails $p"; unlink "$idx"; exit 1; }; done
  GIT_INDEX_FILE="$idx" git diff --cached --check "$head" -- . ':(exclude)patches/*.patch' || { echo "check failed"; unlink "$idx"; exit 1; }
  for f in "${files[@]}"; do [ -e "$f" ] || continue; a=$(GIT_INDEX_FILE="$idx" git ls-files -s -- "$f" | awk '{print $2}'); b=$(git hash-object -- "$f"); [ "$a" = "$b" ] || { echo "blob mismatch $f"; unlink "$idx"; exit 1; }; done
  expected=$( { printf '%s\n' "${files[@]}"; for p in "${patches[@]}"; do grep '^diff --git a/' "$p" | sed 's#^diff --git a/\(.*\) b/.*#\1#'; done; } | grep -v '^$' | sort -u)
  tree=$(GIT_INDEX_FILE="$idx" git write-tree); unlink "$idx"
  commit=$(git commit-tree "$tree" -p "$head" -F "$msg")
  diff <(git diff --no-renames --name-only "$head" "$commit" | sort) <(echo "$expected") || { echo "unexpected paths"; exit 1; }
}
head=$(git rev-parse --verify "$ref")
# A detached packet carries the commit it was authored against. Freeze it
# there; the locked gate composes it over the current ref.
if [ -n "${P03_CP_PACKET_BASE:-}" ]; then
  base=$(git rev-parse --verify --end-of-options "${P03_CP_PACKET_BASE}^{commit}")
  git merge-base --is-ancestor "$base" "$head" || { echo "packet base must be an ancestor of $ref"; exit 1; }
  head=$base
fi
if [ -n "${P03_CP_FROZEN:-}" ] && [ -s "$P03_CP_FROZEN" ]; then
  [ "$P03_CP_FROZEN" = "$packet" ] || cp -- "$P03_CP_FROZEN" "$packet"
  # A frozen patch supplies its own exact paths, including rename pairs as add/delete.
  patches=("$packet")
  files=()
  unset APPLY_FLAGS
  compose "$head"
else
  compose "$head"
  git diff --binary --full-index --no-renames -U3 "$head" "$commit" > "$packet"
fi
cp -- "$msg" "$packetDir/message"
dry=()
[ -z "${DRY:-}" ] || dry+=(--dry)
export HAPPIER_COMMIT_GATE_ARRIVED_AT=$P03_CP_ARRIVED_AT
rc=0
node "$tooling/scripts/workspaces/commitGate.mjs" --candidate="$commit" --ref="$ref"   --packet="$packet" --message="$packetDir/message" "${dry[@]}" > "$packetDir/verdict" || rc=$?
cat "$packetDir/verdict" 2>/dev/null || true
case $rc in
  0) ;;
  10) echo "candidate refused by the gate"; exit 1;;
  *) echo "candidate gate incomplete or unavailable"; exit "$rc";;
esac
[ -z "${DRY:-}" ] || exit 0
read -r verdict commit _ head < "$packetDir/verdict"
[ "$verdict" = COMMITTED ]
{ git show --stat --format="%h %s" "$commit" | head -40; } 2>/dev/null || true
# The gate may have replayed or regenerated the packet. Sync the actual landed delta.
landedPatch=$packetDir/landed.patch
if ! git diff --binary --full-index --no-renames --no-ext-diff --no-textconv --no-color \
     --src-prefix=a/ --dst-prefix=b/ -U3 "$head" "$commit" > "$landedPatch" ||
   ! git -c apply.ignoreWhitespace=false apply --whitespace=nowarn --check "$landedPatch" ||
   ! git -c apply.ignoreWhitespace=false apply --whitespace=nowarn "$landedPatch"; then
  printf 'WARNING HSTACK_COMMITTED_CHECKOUT_DRIFT after %s: landed patch could not be applied to the checkout; affected files:\n' "$commit" >&2
  git diff --no-renames --name-only "$head" "$commit" >&2
fi
if [ -n "${P03_COMMIT_KICK:-}" ]; then
  $P03_COMMIT_KICK || true
else
  node "$tooling/scripts/workspaces/commitPackageTypecheck.mjs" --kick --commit="$commit" || echo "rolling HEAD typecheck kick failed; report to P03"
fi
