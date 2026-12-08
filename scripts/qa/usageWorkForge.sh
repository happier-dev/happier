#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077
unset GH_DEBUG
# Usage: bash scripts/qa/usageWorkForge.sh MODE STATE_DIR EXPECTED_GITHUB_LOGIN REPOSITORY_PREFIX
# Run only under an active grant for a disposable hapier-qa repository.
mode=${1:-}
fixture_dir=${2:-}
fixture_owner=${3:-}
fixture_prefix=${4:-}
[[ -d $fixture_dir && -O $fixture_dir && ! -L $fixture_dir ]]
[[ $fixture_prefix =~ ^usage-muse-[a-z0-9]+(-[a-z0-9]+)*$ ]]
[[ -n $fixture_owner ]]
name_file=$fixture_dir/forge-name.private
id_file=$fixture_dir/forge-id.private
case "$mode" in
  prepare)
    test ! -e "$name_file"
    test ! -e "$id_file"
    ;;
  retire)
    test -s "$name_file"
    ;;
  verify-owner)
    ;;
  *)
    exit 2
    ;;
esac
fixture_token=$(
  unset GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN
  gh auth token --hostname github.com --user "$fixture_owner" 2>/dev/null
)
fixture_gh() {
  GH_HOST=github.com GH_TOKEN="$fixture_token" GH_PROMPT_DISABLED=1 gh "$@"
}
test "$(fixture_gh api user --jq .login)" = "$fixture_owner"

if [[ $mode == verify-owner ]]; then
  jq -nc --arg owner "$fixture_owner" '{signedOwner:$owner}'
  exit
fi

fixture_status() {
  fixture_gh api -i "repos/$1" 2>/dev/null | sed -n '1s/[^ ]* \([0-9][0-9][0-9]\).*/\1/p' || true
}
fixture_description() {
  printf 'Disposable Usage Work QA %s %s\n' "${fixture_prefix#usage-muse-}" "${1##*-}"
}
verify_fixture() {
  local name=$1 id=$2 repo=$3
  jq -e --arg name "$name" --arg id "$id" --arg description "$(fixture_description "$name")" \
    '.full_name == $name and .description == $description and .private and .permissions.admin
     and ($id == "" or (.id | tostring) == $id)' <<<"$repo" >/dev/null
}
retire_fixture() {
  local name id repo
  name=$(cat "$name_file") || return
  [[ $name =~ ^hapier-qa/${fixture_prefix}-[a-f0-9]{12}$ ]] || return
  id=
  if [[ -s $id_file ]]; then
    id=$(cat "$id_file") || return
    [[ $id =~ ^[0-9]+$ ]] || return
  fi
  if repo=$(fixture_gh api "repos/$name" 2>/dev/null); then
    verify_fixture "$name" "$id" "$repo" || return
    fixture_gh api -X DELETE "repos/$name" --silent 2>/dev/null || true
  fi
  test "$(fixture_status "$name")" = 404 || return
  rm -f -- "$name_file" "$id_file" || return
  printf '%s\n' '{"repoDeleted":true,"signedReadBack":404}'
}
if [[ $mode == retire ]]; then
  retire_fixture
  exit
fi
name="hapier-qa/${fixture_prefix}-$(openssl rand -hex 6)"
[[ $name =~ ^hapier-qa/${fixture_prefix}-[a-f0-9]{12}$ ]]
test "$(fixture_status "$name")" = 404
printf '%s\n' "$name" > "$name_file"
retire_failed_prepare() {
  local status=$?
  if (( status != 0 )); then
    retire_fixture || printf '%s\n' '{"repoDeleted":false,"signedReadBackVerified":false}' >&2
  fi
  exit "$status"
}
trap retire_failed_prepare EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
id=$(fixture_gh api -X POST orgs/hapier-qa/repos -f name="${name#*/}" -F private=true -F auto_init=true \
  -f description="$(fixture_description "$name")" --jq .id)
[[ $id =~ ^[0-9]+$ ]]
printf '%s\n' "$id" > "$id_file"
repo=$(fixture_gh api "repos/$name")
verify_fixture "$name" "$id" "$repo"
branch=$(jq -er .default_branch <<<"$repo")
base=$(fixture_gh api "repos/$name/git/ref/heads/$branch" --jq '.object.sha')
[[ $base =~ ^[a-f0-9]{40}$ ]]
fixture_gh api -X POST "repos/$name/git/refs" -f ref=refs/heads/usage-fixture -f sha="$base" --silent
head=$(fixture_gh api -X PUT "repos/$name/contents/usage-fixture.txt" -f branch=usage-fixture \
  -f message='test: create disposable Usage fixture' -f content=dXNhZ2UtbXVzZS1maXh0dXJlCg== --jq .commit.sha)
[[ $head =~ ^[a-f0-9]{40}$ ]]
test "$(fixture_gh api "repos/$name/git/ref/heads/usage-fixture" --jq .object.sha)" = "$head"
opened=$(fixture_gh api -X POST "repos/$name/pulls" -f title='Disposable Usage Outcomes fixture' \
  -f head=usage-fixture -f base="$branch")
number=$(jq -er .number <<<"$opened")
[[ $number =~ ^[0-9]+$ ]]
jq -e --arg head "$head" --arg base "$base" '.head.sha == $head and .base.sha == $base' <<<"$opened" >/dev/null
test "$(fixture_gh api -X PUT "repos/$name/pulls/$number/merge" -f merge_method=merge -f sha="$head" --jq .merged)" = true
merged=$(fixture_gh api "repos/$name/pulls/$number")
jq -e --arg head "$head" --arg repo "$name" --arg branch "$branch" \
  '.merged and .merged_at and .head.ref == "usage-fixture" and .head.sha == $head and .base.ref == $branch
   and .head.repo.full_name == $repo and .base.repo.full_name == $repo and (.merge_commit_sha | test("^[a-f0-9]{40}$"))' \
  <<<"$merged" >/dev/null
jq -c --arg base "$base" '{number, merged, mergedAt:.merged_at, head:.head.sha, $base, merge:.merge_commit_sha}' \
  <<<"$merged" > "$fixture_dir/forge-evidence.private.json"
printf '%s\n' '{"privateRepo":true,"signedMergedPr":true}'
