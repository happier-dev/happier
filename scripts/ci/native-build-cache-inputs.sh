#!/usr/bin/env bash
set -euo pipefail

source_sha="$1"
platform="$2"
common='apps/ui/(eas[.]json$|app[.]config[.]js$|plugins/|scripts/patch|modules/[^/]+/package[.]json$)|packages/[^/]+-native/package[.]json$|patches/(react-native|expo).*[.]patch$'
case "$platform" in
  android) native='apps/ui/modules/.*/android/|packages/[^/]+/android/' ;;
  ios) native='apps/ui/modules/.*[.]podspec$|packages/[^/]+/[^/]+[.]podspec$' ;;
  *) echo "Unsupported native cache platform: $platform" >&2; exit 1 ;;
esac
digest="$(git ls-tree -r "$source_sha" -- apps/ui packages patches | awk -F '\t' -v paths="^($common|$native)" '$2 ~ paths' | git hash-object --stdin)"
echo "digest=$digest" >> "$GITHUB_OUTPUT"
