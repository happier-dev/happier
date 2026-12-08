use happier_crypto_core::digest::sha256;
use ml_kem::{
    Decapsulate, KeyExport,
    ml_kem_768::{Ciphertext, DecapsulationKey, EncapsulationKey},
};
use serde_json::Value;

fn hex_field(value: &Value, key: &str) -> Vec<u8> {
    let hex = value[key].as_str().unwrap();
    assert_eq!(hex.len() % 2, 0);
    hex.as_bytes()
        .chunks_exact(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

#[test]
#[allow(deprecated)] // NIST supplies the expanded key for the implicit-rejection case.
fn ml_kem_768_matches_nist_acvp() {
    let vectors: Value = serde_json::from_str(include_str!("mlKem768Acvp.json")).unwrap();
    let key_gen = &vectors["keyGen"];
    let seed = ml_kem::Seed::try_from(hex_field(key_gen, "seed").as_slice()).unwrap();
    let key = DecapsulationKey::from_seed(seed);
    assert_eq!(
        sha256(key.encapsulation_key().to_bytes().as_ref()).as_slice(),
        hex_field(key_gen, "encapsulationKeySha256"),
    );

    let encapsulation = &vectors["encapsulation"];
    let public = hex_field(encapsulation, "encapsulationKey")
        .as_slice()
        .try_into()
        .unwrap();
    let entropy = ml_kem::B32::try_from(hex_field(encapsulation, "randomness").as_slice()).unwrap();
    let (ciphertext, shared) = EncapsulationKey::new(&public)
        .unwrap()
        .encapsulate_deterministic(&entropy);
    assert_eq!(
        sha256(ciphertext.as_ref()).as_slice(),
        hex_field(encapsulation, "ciphertextSha256")
    );
    assert_eq!(shared.as_slice(), hex_field(encapsulation, "sharedSecret"));

    let rejection = &vectors["implicitRejection"];
    let key = hex_field(rejection, "decapsulationKey")
        .as_slice()
        .try_into()
        .unwrap();
    let key = DecapsulationKey::from_expanded(&key).unwrap();
    let ciphertext = Ciphertext::try_from(hex_field(rejection, "ciphertext").as_slice()).unwrap();
    assert_eq!(
        key.decapsulate(&ciphertext).as_slice(),
        hex_field(rejection, "sharedSecret")
    );
}
