#!/bin/sh
set -eu
umask 077

suite=$(cd "$(dirname "$0")" && pwd)
scratch=$(mktemp -d /tmp/happier-ios-store-tests.XXXXXX)
simulator=
cleanup() {
  if [ -n "$simulator" ]; then
    xcrun simctl delete "$simulator" >/dev/null 2>&1 || printf 'Could not delete test simulator %s\n' "$simulator" >&2
  fi
  rm -r -- "$scratch"
}
trap cleanup EXIT
bundle=dev.happier.certificate-store-tests
app="$scratch/HomeCertificateStoreTests.app"
mkdir "$app"
cat > "$app/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>HomeCertificateStoreTests</string>
  <key>CFBundleIdentifier</key><string>$bundle</string>
  <key>CFBundleName</key><string>Certificate Store Tests</string>
  <key>CFBundleSupportedPlatforms</key><array><string>iPhoneSimulator</string></array>
  <key>MinimumOSVersion</key><string>16.4</string>
  <key>UIDeviceFamily</key><array><integer>1</integer></array>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSRequiresIPhoneOS</key><true/>
</dict></plist>
PLIST
cat > "$scratch/entitlements.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>com.apple.developer.team-identifier</key><string>TESTTEAM01</string>
  <key>application-identifier</key><string>TESTTEAM01.$bundle</string>
  <key>keychain-access-groups</key><array>
    <string>TESTTEAM01.$bundle</string>
    <string>TESTTEAM01.dev.happier.certificate-store-shared</string>
  </array>
</dict></plist>
PLIST

for name in saved external replacement unreadable; do
  openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:prime256v1 -out "$scratch/$name.key" 2>/dev/null
done
for name in saved orphan external replacement unreadable; do
  key=$name
  if [ "$name" = orphan ]; then key=saved; fi
  openssl req -new -x509 -key "$scratch/$key.key" -subj "/CN=$name test certificate" -days 2 -out "$scratch/$name.pem"
  openssl pkcs12 -export -inkey "$scratch/$key.key" -in "$scratch/$name.pem" -passout pass:fixture -out "$app/$name.p12"
done

# Simulator checks these embedded entitlements. The ad hoc signature needs none.
runtime=${1:?pass an installed iOS simulator runtime identifier}
set -- -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __entitlements -Xlinker "$scratch/entitlements.plist"
if command -v derq >/dev/null 2>&1; then
  derq query -f xml -i "$scratch/entitlements.plist" -o "$scratch/entitlements.der" --raw
  set -- "$@" -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __ents_der -Xlinker "$scratch/entitlements.der"
  printf '%s\n' 'Simulator entitlements: embedded XML and DER'
else
  printf '%s\n' 'Simulator entitlements: embedded XML; derq unavailable'
fi
sdk=$(xcrun --sdk iphonesimulator --show-sdk-path)
xcrun --sdk iphonesimulator swiftc -target "$(uname -m)-apple-ios16.4-simulator" -sdk "$sdk" \
  "$suite/../ios/HomeCertificateIdentity.swift" "$suite/../ios/HomeCertificateStore.swift" \
  "$suite/HomeCertificateStoreTests.swift" "$@" -o "$app/HomeCertificateStoreTests"
chmod 755 "$app" "$app/HomeCertificateStoreTests"
chmod 644 "$app/Info.plist" "$app/"*.p12
codesign --force --sign - --timestamp=none "$app"
simulator=$(xcrun simctl create "Happier certificate store test $(basename "$scratch")" \
  com.apple.CoreSimulator.SimDeviceType.iPhone-16 "$runtime")
xcrun simctl boot "$simulator"
xcrun simctl bootstatus "$simulator" >/dev/null
xcrun simctl install "$simulator" "$app"
xcrun simctl appinfo "$simulator" "$bundle" >/dev/null
if ! xcrun simctl launch --console "$simulator" "$bundle" >"$scratch/result.log" 2>&1; then
  cat "$scratch/result.log"
  xcrun simctl spawn "$simulator" log show --last 1m --info --style compact \
    --predicate 'process != "log" AND (eventMessage CONTAINS[c] "certificate-store-tests" OR eventMessage CONTAINS[c] "homecertificatestoretests")' \
    | grep -Ei 'error|denied|launchd|posix|unable' | tail -15
  exit 1
fi
grep -E '^(PASS|FAIL|HomeCertificateStoreTests:)' "$scratch/result.log"
grep -q '^HomeCertificateStoreTests: 3 tests, 0 failed' "$scratch/result.log"
