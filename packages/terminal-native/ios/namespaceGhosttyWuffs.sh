#!/bin/bash

set -euo pipefail

archive_path="${1:?usage: namespaceGhosttyWuffs.sh <libghostty.a>}"

if [[ ! -f "$archive_path" ]]; then
  echo "error: Ghostty archive not found: $archive_path" >&2
  exit 1
fi

if ! command -v lipo >/dev/null || ! command -v nmedit >/dev/null; then
  echo "error: Ghostty library isolation requires the Apple command-line tools" >&2
  exit 1
fi

work_root="$(mktemp -d "${TMPDIR:-/tmp}/happier-ghostty-isolate.XXXXXX")"
trap 'rm -rf "$work_root"' EXIT

platform_name="${PLATFORM_NAME:-iphonesimulator}"
effective_platform_name="${EFFECTIVE_PLATFORM_NAME:-}"
case "$platform_name:$effective_platform_name" in
  iphoneos:*)
    linker_platform="ios"
    deployment_target="${IPHONEOS_DEPLOYMENT_TARGET:-15.1}"
    ;;
  iphonesimulator:*)
    linker_platform="ios-simulator"
    deployment_target="${IPHONEOS_DEPLOYMENT_TARGET:-15.1}"
    ;;
  macosx:-maccatalyst)
    linker_platform="mac-catalyst"
    deployment_target="${IPHONEOS_DEPLOYMENT_TARGET:-15.1}"
    ;;
  macosx:*)
    linker_platform="macos"
    deployment_target="${MACOSX_DEPLOYMENT_TARGET:-13.0}"
    ;;
  *)
    echo "error: unsupported Ghostty archive platform: $platform_name$effective_platform_name" >&2
    exit 1
    ;;
esac

sdk_version="${SDK_VERSION:-26.0}"
read -r -a architectures <<< "$(lipo -archs "$archive_path")"
if [[ ${#architectures[@]} -eq 0 ]]; then
  echo "error: Ghostty archive has no architectures: $archive_path" >&2
  exit 1
fi

# Ghostty links its own copies of Wuffs and simdutf. The app links other copies (react-native-quick-base64
# ships simdutf), and a static link keeps one definition per public name, mixing versions. Each library is
# linked with its Ghostty callers into one private object whose library symbols are then made local.
# isolate_library <thin archive> <private object> <symbol pattern> <library object> <its Ghostty callers...>
isolate_library() {
  local thin_archive="$1" private_object="$2" pattern="$3"
  shift 3
  local members=("$@")
  if ! nm -g "$thin_archive" 2>/dev/null | grep -E " [TDSB] _$pattern" >/dev/null; then
    if ! ar -t "$thin_archive" | grep -x "$private_object" >/dev/null; then
      echo "error: Ghostty archive has neither public $pattern symbols nor $private_object" >&2
      exit 1
    fi
    return
  fi
  (
    cd "$(dirname "$thin_archive")"
    ar -x "$(basename "$thin_archive")" "${members[@]}"
    for member in "${members[@]}"; do
      if [[ ! -f "$member" ]]; then
        echo "error: pinned Ghostty archive layout changed ($member missing); refusing an unsafe link" >&2
        exit 1
      fi
    done
    chmod u+rw "${members[@]}"
    ld -r \
      -arch "$architecture" \
      -platform_version "$linker_platform" "$deployment_target" "$sdk_version" \
      "${members[@]}" \
      -o "$private_object"
    # Read the names after linking: the link already folds some duplicate type info.
    nm -g "$private_object" \
      | grep -E " [TDSB] _$pattern" \
      | sed -E 's/^.* [TDSB] //' \
      | sort -u > private-symbols.txt
    if [[ ! -s private-symbols.txt ]]; then
      echo "error: pinned Ghostty ${members[0]} exported no isolatable symbols" >&2
      exit 1
    fi
    nmedit -R private-symbols.txt "$private_object"
    ar -d "$(basename "$thin_archive")" "${members[@]}"
    ar -r "$(basename "$thin_archive")" "$private_object"
    ranlib "$(basename "$thin_archive")"
    rm -f "${members[@]}" "$private_object" private-symbols.txt
  )
  if nm -g "$thin_archive" 2>/dev/null | grep -E " [TDSB] _$pattern" >/dev/null; then
    echo "error: Ghostty $pattern symbols remain public after isolation" >&2
    exit 1
  fi
}

outputs=()
for architecture in "${architectures[@]}"; do
  arch_root="$work_root/$architecture"
  mkdir -p "$arch_root"
  thin_archive="$arch_root/libghostty.a"
  if [[ ${#architectures[@]} -eq 1 ]]; then
    cp "$archive_path" "$thin_archive"
  else
    lipo "$archive_path" -thin "$architecture" -output "$thin_archive"
  fi

  isolate_library "$thin_archive" libghostty_zcu_wuffs_private.o '((sizeof__)?wuffs_|WUFFS_)' wuffs-v0.4.o libghostty_zcu.o
  isolate_library "$thin_archive" libghostty_simdutf_private.o '[^ ]*7simdutf' simdutf.o base64.o vt.o

  if ! nm -g "$thin_archive" 2>/dev/null | grep -E ' [TDSB] _ghostty_surface_new$' >/dev/null; then
    echo "error: Ghostty public surface ABI disappeared during library isolation" >&2
    exit 1
  fi
  outputs+=("$thin_archive")
done

isolated_archive="$work_root/libghostty-isolated.a"
if [[ ${#outputs[@]} -eq 1 ]]; then
  cp "${outputs[0]}" "$isolated_archive"
else
  lipo -create "${outputs[@]}" -output "$isolated_archive"
fi
chmod --reference="$archive_path" "$isolated_archive" 2>/dev/null || true
mv "$isolated_archive" "$archive_path"

echo "Ghostty Wuffs and simdutf symbols isolated for: ${architectures[*]}"
