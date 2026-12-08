#![no_main]

use happier_crypto_core::{box_bundle, data_key, xwing};
use libfuzzer_sys::fuzz_target;
use std::sync::LazyLock;

static SEED: [u8; 32] = [9; 32];
static PUBLIC: LazyLock<[u8; xwing::PUBLIC_KEY_BYTES]> = LazyLock::new(|| xwing::public_key(&SEED));

fuzz_target!(|bytes: &[u8]| {
    let _ = box_bundle::open(&SEED, bytes);
    let _ = data_key::open_legacy(&SEED, bytes);
    let _ = data_key::open_self(&SEED, bytes);
    let _ = data_key::open_other(&SEED, &PUBLIC, "machine", b"", bytes);
    let _ = xwing::open(&SEED, &PUBLIC, "qr-token", b"fixture", bytes);
    if let Some(public) = bytes
        .get(..xwing::PUBLIC_KEY_BYTES)
        .and_then(|public| public.try_into().ok())
    {
        let _ = xwing::encapsulate(public, &[10; 64]);
    }
    if let Some(ciphertext) = bytes
        .get(..xwing::CIPHERTEXT_BYTES)
        .and_then(|ciphertext| ciphertext.try_into().ok())
    {
        let _ = xwing::decapsulate(&SEED, ciphertext);
    }
});
