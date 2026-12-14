#!/usr/bin/env bash
set -euo pipefail
candidate_identity_count=0
[ -n "$CANDIDATE_RUN_ID" ] && candidate_identity_count=$((candidate_identity_count + 1))
[ -n "$CANDIDATE_VERSION" ] && candidate_identity_count=$((candidate_identity_count + 1))
[ -n "$CANDIDATE_SOURCE_SHA" ] && candidate_identity_count=$((candidate_identity_count + 1))
if [ -n "$RESUME_VERSION" ] && { [ -n "$RETRY_VERSION" ] || [ "$CANDIDATE_ONLY" = "true" ] || [ "$candidate_identity_count" -ne 0 ]; }; then
  echo "Resume mode cannot combine with retry, candidate-only, or candidate-run promotion." >&2
  exit 1
fi
if [ "$candidate_identity_count" -ne 0 ] && [ "$candidate_identity_count" -ne 3 ]; then
  echo "Candidate promotion requires run ID, version, and source SHA together." >&2
  exit 1
fi
if [ "$candidate_identity_count" -eq 3 ]; then
  if [ "$CANDIDATE_ONLY" = "true" ]; then
    echo "Candidate-only mode cannot also promote a prior candidate." >&2
    exit 1
  fi
  if [ -n "$RETRY_VERSION" ]; then
    echo "Candidate promotion cannot re-project an existing release." >&2
    exit 1
  fi
  if ! [[ "$CANDIDATE_RUN_ID" =~ ^[0-9]+$ ]]; then
    echo "Candidate run ID must contain only decimal digits." >&2
    exit 1
  fi
  if ! [[ "$CANDIDATE_SOURCE_SHA" =~ ^[0-9a-f]{40}$ ]]; then
    echo "Candidate source SHA must be exactly 40 lowercase hexadecimal characters." >&2
    exit 1
  fi
  if ! [[ "$CANDIDATE_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z]+)*$ ]]; then
    echo "Candidate version must be a canonical release version." >&2
    exit 1
  fi
fi
if [ "$CANDIDATE_ONLY" = "true" ] && [ -n "$RETRY_VERSION" ]; then
  echo "Candidate-only mode cannot promote an existing release." >&2
  exit 1
fi
if [ "$CANDIDATE_ONLY" = "true" ] && [ "$EVENT_NAME" != "workflow_dispatch" ]; then
  echo "Candidate-only mode requires a direct workflow dispatch." >&2
  exit 1
fi
if [ "$CANDIDATE_ONLY" = "true" ] && [ "$TOP_LEVEL_WORKFLOW_REF" != "$WORKFLOW_REF" ]; then
  echo "Candidate-only mode cannot run through a reusable workflow caller." >&2
  exit 1
fi
if [ "$CANDIDATE_ONLY" = "true" ]; then
  case "$CHANNEL:$WORKFLOW_REF" in
    "alpha:$WORKFLOW_REPOSITORY/.github/workflows/publish-cli-binaries.yml@refs/heads/v0.3"|\
    "dev:$WORKFLOW_REPOSITORY/.github/workflows/publish-cli-binaries.yml@refs/heads/dev"|\
    "preview:$WORKFLOW_REPOSITORY/.github/workflows/publish-cli-binaries.yml@refs/heads/preview"|\
    "stable:$WORKFLOW_REPOSITORY/.github/workflows/publish-cli-binaries.yml@refs/heads/main") ;;
    *) echo "Candidate-only channel must match the workflow branch." >&2; exit 1 ;;
  esac
fi
