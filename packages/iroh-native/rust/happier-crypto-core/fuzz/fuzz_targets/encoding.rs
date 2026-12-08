#![no_main]

use happier_crypto_core::{base64, password, signing};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|bytes: &[u8]| {
    let _ = base64::decode_canonical(bytes);
    let _ = base64::decode_worker(bytes);

    // Use fixed-size views so the fuzzer reaches signature decoding and
    // verification instead of stopping at the public length checks.
    let ed_key = signing::ed25519_public_key(&[3; 32]);
    let _ = signing::ed25519_box_public_key(bytes);
    let _ = signing::ed25519_verify(&ed_key, b"fixture", bytes);

    if let Some((public, signature)) = bytes.split_at_checked(1952) {
        let _ = signing::ml_dsa_verify(public, b"fixture", signature);
    }

    // Exercise UTF-8 validation without giving the fuzzer a valid password
    // that would allocate Argon2's 64 MiB per iteration.
    let mut password = "🗝🗝🗝🗝".as_bytes().to_vec();
    password.extend_from_slice(&bytes[..bytes.len().min(10)]);
    let _ = password::derive_envelope_key(&password, &[0; 16], 3, 67_108_864, 32);
    let _ = password::derive_envelope_key(bytes, &[0; 16], 4, 67_108_864, 32);
});
