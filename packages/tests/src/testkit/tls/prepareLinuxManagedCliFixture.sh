set -eu
umask 077
cd "$1"
scratch=$PWD
mkdir policy home config native tokens
apt download libsofthsm2 softhsm2-common opensc opensc-pkcs11 libeac3 p11-kit-modules libp11-kit0 > apt.log 2>&1 || { tail -n 8 apt.log; exit 1; }
for package in ./*.deb; do dpkg-deb -x "$package" prefix; done
export LD_LIBRARY_PATH="$scratch/prefix/usr/lib/x86_64-linux-gnu"
export SOFTHSM2_CONF="$scratch/softhsm2.conf"
printf 'directories.tokendir = %s/tokens\nobjectstore.backend = file\nslots.removable = false\n' "$scratch" > "$SOFTHSM2_CONF"
export MTLS_FIXTURE_SO_PIN="$(openssl rand -hex 8)"
export MTLS_FIXTURE_TEST_PIN="$(openssl rand -hex 8)"
printf '%s\n' "$MTLS_FIXTURE_TEST_PIN" > pin.txt
module="$scratch/prefix/usr/lib/x86_64-linux-gnu/softhsm/libsofthsm2.so"
tool="$scratch/prefix/usr/bin/pkcs11-tool"
"$tool" --module "$module" --slot-index 0 --init-token --label MTLS-MACHINE-U4 --so-pin env:MTLS_FIXTURE_SO_PIN > token.log 2>&1
"$tool" --module "$module" --token-label MTLS-MACHINE-U4 --login-type so --so-pin env:MTLS_FIXTURE_SO_PIN --init-pin --pin env:MTLS_FIXTURE_TEST_PIN > pin.log 2>&1
mkdir -p config/pkcs11/modules
printf 'module: %s\n' "$module" > config/pkcs11/modules/managed-cli.module
p11=( "$tool" --module "$module" --token-label MTLS-MACHINE-U4 --login --pin env:MTLS_FIXTURE_TEST_PIN )
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=managed CLI disposable CA' -keyout ca.key -out ca.pem > ca.log 2>&1
printf 'extendedKeyUsage=clientAuth\nkeyUsage=digitalSignature\n' > client.ext
for id in 01 02; do
  "${p11[@]}" --keypairgen --key-type rsa:2048 --id "$id" --label "$id" > "key-$id.log" 2>&1
  rg -q 'never extractable' "key-$id.log"
  "${p11[@]}" --read-object --type pubkey --id "$id" --output-file "public-$id.der" > "$id.log" 2>&1
  openssl pkey -pubin -inform der -in "public-$id.der" -out "public-$id.pem"
  openssl x509 -new -force_pubkey "public-$id.pem" -subj "/CN=managed CLI token $id" -CA ca.pem -CAkey ca.key -set_serial "$((10#$id))" -days 1 -extfile client.ext -out "cert-$id.pem"
  openssl x509 -in "cert-$id.pem" -outform DER -out "cert-$id.der"
  "${p11[@]}" --write-object "cert-$id.der" --type cert --id "$id" --label "$id" >> "$id.log" 2>&1
done
export XDG_CONFIG_HOME="$scratch/config"
for id in 01 02; do
  "$tool" --module "$LD_LIBRARY_PATH/p11-kit-proxy.so" --token-label MTLS-MACHINE-U4 \
    --login --pin env:MTLS_FIXTURE_TEST_PIN --list-objects --type privkey --id "$id" > "provider-$id.log" 2>&1
  rg -q 'Private Key Object' "provider-$id.log"
done
unset MTLS_FIXTURE_SO_PIN MTLS_FIXTURE_TEST_PIN
openssl req -new -newkey rsa:2048 -nodes -subj '/CN=localhost' -keyout server.key -out server.csr > server-key.log 2>&1
printf 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n' > server.ext
openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -set_serial 9 -days 1 -extfile server.ext -out server.pem > server-cert.log 2>&1
rm -- ca.key
printf 'SoftHSM2 generated two non-exportable RSA keys and imported their signed public certificates\n'
