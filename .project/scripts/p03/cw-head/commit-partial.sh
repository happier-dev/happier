#!/usr/bin/env bash
# usage: commit-partial.sh <msgfile> <wholefilelist|-> <patch>...   whole files + cached patches
set -euo pipefail
# A short-lived output reader must not interrupt publication or packet cleanup.
trap '' PIPE
SELF=$(readlink -f "$0")
msg=$1; list=$2; shift 2; patches=("$@")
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
ref=$(git symbolic-ref HEAD)
tooling=$(cd -- "$(dirname "$SELF")/../../../.." && pwd -P)
packetDir=$(mktemp -d "${TMPDIR:-/tmp}/happier-commit-partial.XXXXXX")
trap 'rm -rf -- "$packetDir"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
compose() { # head -> $commit, $expected
  local head=$1 idx tree p f a b
  for p in "${patches[@]}"; do
    if ! grep -q '^diff --git ' -- "$p"; then
      printf 'commit-partial: %s: patch has no `diff --git` header; generate it with `git diff`\n' "$p" >&2
      return 1
    fi
  done
  idx=$(mktemp "$packetDir/index.XXXXXX"); unlink "$idx"
  GIT_INDEX_FILE="$idx" git read-tree "$head"
  [ ${#files[@]} -eq 0 ] || GIT_INDEX_FILE="$idx" git add -- "${files[@]}"
  for p in "${patches[@]}"; do GIT_INDEX_FILE="$idx" git apply --cached --check --recount ${APPLY_FLAGS:-} "$p" && GIT_INDEX_FILE="$idx" git apply --cached --recount ${APPLY_FLAGS:-} "$p" || { echo "patch fails $p"; unlink "$idx"; exit 1; }; done
  if ! GIT_INDEX_FILE="$idx" git diff --cached --quiet --no-renames "$head" -- .project; then
    echo 'commit-partial: Never stage .project paths' >&2
    return 1
  fi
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
# A pre-cutover wrapper can still provide its original patch.
if [ -n "${P03_CP_FROZEN:-}" ] && [ -s "$P03_CP_FROZEN" ]; then
  patches=("$P03_CP_FROZEN")
  files=()
  unset APPLY_FLAGS
fi
compose "$head"
dry=()
[ -z "${DRY:-}" ] || dry+=(--dry)
rc=0
tooling_tip=$(git -C "$tooling" rev-parse --verify HEAD)
if bootstrap=$(git -C "$tooling" show "$tooling_tip:scripts/workspaces/commitGateBootstrap.mjs" 2>/dev/null); then
  node --input-type=module -e "$bootstrap" -- --committed-gate "$tooling" "$tooling_tip" \
    --candidate="$commit" --ref="$ref" "${dry[@]}" > "$packetDir/verdict" || rc=$?
else
  # The old launcher remains usable while a checkout is still on the pre-cutover tip.
  node "$tooling/scripts/workspaces/commitGate.mjs" --candidate="$commit" --ref="$ref" "${dry[@]}" > "$packetDir/verdict" || rc=$?
fi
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
# Reconcile the actual landed parent delta through the private-index owner.
node "$tooling/scripts/git/commitFromPrivateIndex.mjs" --reconcile-commit "$commit" "$packetDir" ||
  printf 'ERROR HSTACK_COMMITTED_CHECKOUT_REPORT_FAILED %s: reconciliation could not run\n' "$commit" >&2
if [ -n "${P03_COMMIT_KICK:-}" ]; then
  $P03_COMMIT_KICK || true
else
  node "$tooling/scripts/workspaces/commitPackageTypecheck.mjs" --kick || echo "rolling HEAD typecheck kick failed; report to P03"
fi
