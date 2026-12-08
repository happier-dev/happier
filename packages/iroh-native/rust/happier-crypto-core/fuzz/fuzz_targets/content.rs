#![no_main]

use happier_crypto_core::{aead, content};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|bytes: &[u8]| {
    let key = [7; 32];
    let nonce = [8; 12];
    let _ = content::open_aes(&key, bytes);
    let _ = content::open_secretbox(&key, bytes);
    let _ = aead::open_aes(&key, &nonce, b"", bytes);

    // Probe framing after authentication independently of the ciphertext fuzz.
    let _ = content::decode_frame(bytes);
});
