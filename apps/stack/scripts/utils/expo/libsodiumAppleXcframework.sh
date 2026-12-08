#!/bin/bash

# Reuse the compile recipes from the verified release. The wrapper only needs
# iOS devices and simulators. The host archive is also used by the vector tests.
boundary='echo "Building for macOS..."'
upstream=dist-build/apple-xcframework.sh
if ! grep -Fxq "$boundary" "$upstream"; then
  echo 'Unexpected layout of the signed libsodium Apple build script' >&2
  exit 1
fi
sed '/^echo "Building for macOS\.\.\."$/,$d' "$upstream" > .happier-apple-recipes.sh || exit 1
source ./.happier-apple-recipes.sh || exit 1

# Upstream configure functions tolerate the initial make distclean failing.
echo 'Building libsodium for macOS...'
(build_macos) >"$LOG_FILE" 2>&1 || { tail -100 "$LOG_FILE" >&2; exit 1; }
echo 'Building libsodium for iOS devices...'
(build_ios) >"$LOG_FILE" 2>&1 || { tail -100 "$LOG_FILE" >&2; exit 1; }
echo 'Building libsodium for iOS simulators...'
(build_ios_simulator) >"$LOG_FILE" 2>&1 || { tail -100 "$LOG_FILE" >&2; exit 1; }

set -e
bundle() {
  local destination="$1" headers="$2"
  shift 2
  mkdir -p "$destination/lib"
  cp -R "$headers/include" "$destination/include"
  swift_module_map >"$destination/include/module.modulemap"
  xcrun lipo -create "$@" -output "$destination/lib/libsodium.a"
}

macos="$PREFIX/macos"
ios="$PREFIX/tmp/device"
simulator="$PREFIX/tmp/simulator"
bundle "$macos" "$MACOS_ARM64_PREFIX" \
  "$MACOS_ARM64_PREFIX/lib/libsodium.a" "$MACOS_ARM64E_PREFIX/lib/libsodium.a" "$MACOS_X86_64_PREFIX/lib/libsodium.a"
bundle "$ios" "$IOS64_PREFIX" "$IOS64_PREFIX/lib/libsodium.a" "$IOS64E_PREFIX/lib/libsodium.a"
bundle "$simulator" "$IOS_SIMULATOR_ARM64_PREFIX" \
  "$IOS_SIMULATOR_ARM64_PREFIX/lib/libsodium.a" "$IOS_SIMULATOR_ARM64E_PREFIX/lib/libsodium.a" "$IOS_SIMULATOR_X86_64_PREFIX/lib/libsodium.a"

xcodebuild -create-xcframework \
  -library "$ios/lib/libsodium.a" -headers "$ios/include" \
  -library "$simulator/lib/libsodium.a" -headers "$simulator/include" \
  -output "$PREFIX/Clibsodium.xcframework"
