use happier_crypto_core::aead;
use serde_json::Value;

fn unhex(value: &Value) -> Vec<u8> {
    let hex = value.as_str().unwrap();
    assert_eq!(hex.len() % 2, 0);
    hex.as_bytes()
        .chunks_exact(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

#[test]
fn authenticates_aes_256_gcm_known_answer() {
    let fixture: Value = serde_json::from_str(include_str!("primitiveGoldenVectors.json")).unwrap();
    let vector = &fixture["aes256Gcm"];
    let key = unhex(&vector["key"]).try_into().unwrap();
    let nonce = unhex(&vector["nonce"]).try_into().unwrap();
    let aad = unhex(&vector["aad"]);
    let plaintext = unhex(&vector["plaintext"]);
    let ciphertext = unhex(&vector["ciphertextAndTag"]);
    assert_eq!(
        aead::seal_aes(&key, &nonce, &aad, &plaintext).unwrap(),
        ciphertext
    );
    let opened = aead::open_aes(&key, &nonce, &aad, &ciphertext).unwrap();
    assert_eq!(*opened, plaintext);
}
