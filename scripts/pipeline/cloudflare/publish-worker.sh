#!/usr/bin/env bash
set -euo pipefail

deploy_environment=""
release_sha=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --environment) deploy_environment="${2:-}"; shift 2 ;;
    --release-sha) release_sha="${2:-}"; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

case "$deploy_environment" in
  preview|production|next|workers_dev|custom_domain) ;;
  *) echo "--environment must be preview, production, next, workers_dev or custom_domain" >&2; exit 2 ;;
esac
if [[ ! "$release_sha" =~ ^[0-9a-f]{40}$ ]]; then
  echo "--release-sha must be a lowercase full commit SHA" >&2
  exit 2
fi

if [[ "$deploy_environment" == production || "$deploy_environment" == workers_dev ]]; then
  publish_args=(deploy --message "promote $release_sha")
elif [ "$deploy_environment" = next ]; then
  publish_args=(deploy --env next --message "promote $release_sha")
elif [ "$deploy_environment" = custom_domain ]; then
  publish_args=(deploy --env custom --message "promote $release_sha")
else
  publish_args=(versions upload --preview-alias preview --message "promote $release_sha")
fi

failure_log="$(mktemp)"
trap 'rm -f "$failure_log"' EXIT
set +e
npx --yes wrangler@4 "${publish_args[@]}" 2>&1 | tee "$failure_log"
upload_status=${PIPESTATUS[0]}
set -e
# Release 46518801185: Wrangler's Worker lookup received this exact upstream failure.
# Retry the same publication once; authentication, writes and other failures stay terminal.
if [ "$upload_status" -ne 0 ] \
  && grep -Fq 'no healthy upstream' "$failure_log" \
  && grep -Eq 'GET /accounts/[^ /]+/workers/services/[^ /]+ -> 503 Service Unavailable' "$failure_log"; then
  echo "Cloudflare Worker service lookup returned 503 (no healthy upstream); retrying publication once."
  set +e
  npx --yes wrangler@4 "${publish_args[@]}" 2>&1 | tee "$failure_log"
  upload_status=${PIPESTATUS[0]}
  set -e
fi
exit "$upload_status"
