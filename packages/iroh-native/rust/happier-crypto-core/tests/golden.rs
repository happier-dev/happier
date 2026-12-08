use std::path::Path;
use std::process::Command;

use happier_crypto_core::{aead, base64, box_bundle, content, data_key, digest, signing, xwing};
use serde_json::Value;

const ROOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../..");

fn fixture(path: &str) -> Value {
    let output = Command::new("node")
        .current_dir(ROOT)
        .args([
            "--experimental-strip-types",
            "--input-type=module",
            "-e",
            "const m = await import(process.argv[1]); console.log(JSON.stringify(m[process.argv[2]]))",
        ])
        .args(path.split_once('#').map(|(path, name)| [path, name]).unwrap())
        .output()
        .expect("Node is required for the canonical TypeScript fixture");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

fn unhex(hex: &str) -> Vec<u8> {
    assert_eq!(hex.len() % 2, 0);
    hex.as_bytes()
        .chunks_exact(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

fn hex_field(value: &Value, key: &str) -> Vec<u8> {
    unhex(value[key].as_str().unwrap())
}

fn b64(value: &Value) -> Vec<u8> {
    use ::base64::{Engine as _, engine::general_purpose::STANDARD};
    STANDARD.decode(value.as_str().unwrap()).unwrap()
}

fn fixed<const N: usize>(bytes: Vec<u8>) -> [u8; N] {
    bytes.try_into().unwrap()
}

fn protocol_vectors() -> Value {
    fixture("./packages/protocol/src/crypto/cryptoGoldenVectors.ts#CRYPTO_GOLDEN_VECTORS")
}

#[test]
fn legacy_session_data_key_bundle() {
    let vectors = protocol_vectors();
    let vector = &vectors["sessionDataKeyBundleV0"];
    let key = fixed(hex_field(vector, "keyHex"));
    let payload = b64(&vector["ciphertextBase64"]);
    let json = content::open_aes(&key, &payload).unwrap();
    // The predecessor JSON includes a serialized value wrapper.
    let json: Value = serde_json::from_slice(&json).unwrap();
    assert_eq!(json["value"], vector["value"]);
}

#[test]
fn session_message_content() {
    let path =
        Path::new(ROOT).join("packages/protocol/src/crypto/fixtures/sessionMessageContentV1.json");
    let vectors: Value = serde_json::from_reader(std::fs::File::open(path).unwrap()).unwrap();
    let key = fixed(b64(&vectors["keyBase64"]));
    for vector in vectors["vectors"].as_array().unwrap() {
        let wire = b64(&vector["ciphertextBase64"]);
        let opened = match vector["variant"].as_str().unwrap() {
            "dataKey" => content::open_aes(&key, &wire),
            "legacy" => content::open_secretbox(&key, &wire),
            variant => panic!("unknown content variant {variant}"),
        };
        assert_eq!(
            &*opened.unwrap(),
            vector["serializedJson"].as_str().unwrap().as_bytes(),
            "{}",
            vector["name"]
        );
    }
}

#[test]
fn content_respects_shared_inflate_bounds() {
    let vectors: Value = serde_json::from_str(include_str!(
        "../../../../../packages/protocol/src/crypto/fixtures/contentInflateBoundsV1.json"
    ))
    .unwrap();
    assert_eq!(
        content::MAX_DECODED_BYTES as u64,
        vectors["maxDecodedBytes"].as_u64().unwrap()
    );
    for vector in vectors["vectors"].as_array().unwrap() {
        let decoded = content::decode_frame(&b64(&vector["frameBase64"]));
        match vector["expectedStatus"].as_str().unwrap() {
            "authenticated" => assert_eq!(
                decoded.unwrap().len() as u64,
                vector["decodedBytes"].as_u64().unwrap()
            ),
            "invalid_payload" => assert!(decoded.is_none()),
            status => panic!("unknown inflate outcome {status}"),
        }
    }
}

#[test]
fn legacy_box_and_fixed_data_key() {
    let vectors = protocol_vectors();
    for kind in ["directSecretKey", "compatibilitySeed"] {
        let box_vector = &vectors["boxBundle"][kind];
        let secret = fixed(hex_field(&box_vector["recipientSecretKeyOrSeed"], "hex"));
        let bundle = hex_field(&box_vector["bundle"], "hex");
        assert_eq!(
            *box_bundle::open(&secret, &bundle).unwrap(),
            hex_field(&box_vector["plaintext"], "hex")
        );
        let vector = &vectors["encryptedDataKeyEnvelopeV1"][kind];
        let envelope = hex_field(&vector["envelope"], "hex");
        assert_eq!(
            &data_key::open_legacy(&secret, &envelope).unwrap()[..],
            hex_field(&vector["dataKey"], "hex")
        );
    }
    let seed = fixed(hex_field(
        &vectors["boxBundle"]["directSecretKey"]["recipientSecretKeyOrSeed"],
        "hex",
    ));
    for kind in ["malformedEnvelope", "unsupportedVersionEnvelope"] {
        let wire = hex_field(&vectors["encryptedDataKeyEnvelopeV1"][kind], "hex");
        assert!(data_key::open_legacy(&seed, &wire).is_none());
    }
    for kind in ["undersizedDataKeyEnvelope", "oversizedDataKeyEnvelope"] {
        let wire = hex_field(
            &vectors["encryptedDataKeyEnvelopeV1"][kind]["envelope"],
            "hex",
        );
        assert!(data_key::open_legacy(&seed, &wire).is_none());
    }
    let key = [2; 32];
    let nonce = [3; 24];
    let payload = [4; 32];
    let envelope = data_key::seal_self(&key, &nonce, &payload).unwrap();
    assert_eq!(envelope.len(), 73);
    assert_eq!(*data_key::open_self(&key, &envelope).unwrap(), payload);
    assert!(data_key::open_self(&[9; 32], &envelope).is_none());
    for coordinate in [
        "0000000000000000000000000000000000000000000000000000000000000000",
        "0100000000000000000000000000000000000000000000000000000000000000",
        "e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800",
        "5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157",
        "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
        "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
        "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    ] {
        let coordinate: [u8; 32] = fixed(unhex(coordinate));
        for high_bit in [0, 0x80] {
            let mut coordinate = coordinate;
            coordinate[31] |= high_bit;
            assert!(box_bundle::seal(&coordinate, &[8; 32], &nonce, &payload).is_none());
            let mut bundle = [0; 104];
            bundle[..32].copy_from_slice(&coordinate);
            assert!(box_bundle::open(&seed, &bundle).is_none());
        }
    }
}

#[test]
fn xwing_draft11() {
    let vectors: Value = serde_json::from_str(include_str!(
        "../../../../../packages/protocol/src/crypto/fixtures/xWingDraft11Vectors.json"
    ))
    .unwrap();
    let kem = vectors["kem"].as_array().unwrap();
    for vector in kem {
        let seed = fixed(hex_field(vector, "seed"));
        let public = fixed(hex_field(vector, "pk"));
        let randomness = fixed(hex_field(vector, "eseed"));
        let ciphertext = fixed(hex_field(vector, "ct"));
        let expected = hex_field(vector, "ss");
        assert_eq!(xwing::public_key(&seed), public);
        let (sealed, secret) = xwing::encapsulate(&public, &randomness).unwrap();
        assert_eq!(sealed, ciphertext);
        assert_eq!(&secret[..], expected);
        assert_eq!(
            &xwing::decapsulate(&seed, &ciphertext).unwrap()[..],
            expected
        );
    }
    for (group, field) in [
        ("fixedEnvelopes", "dataKey"),
        ("contextualEnvelopes", "plaintext"),
    ] {
        for vector in vectors
            .get(group)
            .into_iter()
            .flat_map(|group| group.as_array().unwrap())
        {
            let source = &kem[vector["kemVector"].as_u64().unwrap() as usize];
            let public = fixed(hex_field(source, "pk"));
            let seed = fixed(hex_field(source, "seed"));
            let randomness = fixed(hex_field(source, "eseed"));
            let mut wire = vec![2];
            wire.extend(hex_field(source, "ct"));
            wire.extend(hex_field(vector, "secretbox"));
            let purpose = vector["purpose"].as_str().unwrap();
            let context = vector["contextUtf8"].as_str().unwrap_or("").as_bytes();
            let plaintext = hex_field(vector, field);
            assert_eq!(
                xwing::seal(&public, &randomness, purpose, context, &plaintext).unwrap(),
                wire
            );
            assert_eq!(
                *xwing::open(&seed, &public, purpose, context, &wire).unwrap(),
                plaintext
            );
            assert!(xwing::open(&seed, &public, "wrong-purpose", context, &wire).is_none());
            assert!(xwing::open(&seed, &public, purpose, b"wrong context", &wire).is_none());
        }
    }
}

#[test]
fn pqc_key_tree() {
    let secret = std::array::from_fn(|i| i as u8);
    let root = digest::derive_key(&secret, "Happier Content Root", &["v2"]);
    assert_eq!(
        &root[..],
        unhex("d73e3d7f874f0386583e2f9f8b2c7e447ebe5a07c54d233fac32e68381ffb7da")
    );
    let signing = digest::derive_key(&secret, "Happier Account Signing", &["v2"]);
    assert_eq!(
        &signing[..],
        unhex("2827cebf30b4205f65c27c0a75c5dd912ed02cbb97253d02a7c076f7889fd817")
    );
    for (label, expected) in [
        (
            "happier:dek-self:v1:machine",
            "7dab10082969795852c3cad789b16aa5909c9b37253425e506a74972c0b779e6",
        ),
        (
            "happier:dek-self:v1:session",
            "89aaa819be3e9c5e221c80d0cda47be42ef83fcb63b76a2f74362bebb6ed603b",
        ),
        (
            "happier:xwing:account:v1",
            "633ec1eb78b7cfa101c7ff12fda4502899054fdd73fed1e9def71494e5580aad",
        ),
        (
            "happier:account_scoped_v2:account_settings",
            "36ad9a03d0008e25066ef74bddcd2864a9c614698e9dcb1e0c4f0c758df81ca5",
        ),
        (
            "happier:account_scoped_v2:raw_kv",
            "882057c59df206ffa3f05aab20254d6c6c2d585cab555e63294cfc1425115741",
        ),
        (
            "happier:account_scoped_v2:settings_secret_string",
            "db283de13850eecfe0886d996b3a867b8e26919e489e911a3a13caf030819efd",
        ),
    ] {
        assert_eq!(
            &digest::derive_child(&root, label)[..],
            unhex(expected),
            "{label}"
        );
    }
}

#[test]
fn password_argon2id13() {
    use happier_crypto_core::password::derive_envelope_key;
    let salt = [0; 16];
    let password = "\u{feff}a password with spaces 🗝";
    let key = derive_envelope_key(password.as_bytes(), &salt, 3, 67_108_864, 32).unwrap();
    assert_eq!(
        &key[..],
        unhex("89d02fc03407c4f993f75f2bad814f6377fb822162fd0b0266e677e0c67da923")
    );
    assert!(derive_envelope_key(b"too short", &salt, 3, 67_108_864, 32).is_none());
    assert!(derive_envelope_key("🗝🗝🗝🗝".as_bytes(), &salt, 3, 67_108_864, 32).is_none());
    assert!(
        derive_envelope_key(b"a sufficiently long password", &salt, 4, 67_108_864, 32).is_none()
    );
}

#[test]
fn ml_dsa_and_ed25519() {
    let vectors: Value = serde_json::from_str(include_str!(
        "../../../../../packages/protocol/src/crypto/testFixtures/accountMlDsa65Acvp.json"
    ))
    .unwrap();
    let seed = fixed(unhex(
        "89fa68c4fb91ef4b99881feec9c101b9b58387d20ac49067fcd0948ee63abdf7",
    ));
    let public = signing::ml_dsa_public_key(&seed);
    assert_eq!(
        digest::sha256(&public).as_slice(),
        unhex("2e1ce7bf4fa9e8fe95222ee73e72656b3fda0c15b5f0fc0f5906f4a20254c9e7")
    );
    let signature = signing::ml_dsa_sign(&seed, b"message", &[7; 32]).unwrap();
    assert!(signing::ml_dsa_verify(&public, b"message", &signature));
    let invalid = &vectors["invalidSignature"];
    assert!(!signing::ml_dsa_verify(
        &b64(&invalid["publicKey"]),
        &b64(&invalid["message"]),
        &b64(&invalid["signature"])
    ));
    let public = signing::ed25519_public_key(&seed);
    let signature = signing::ed25519_sign(&seed, b"message");
    assert!(signing::ed25519_verify(&public, b"message", &signature));
    assert!(!signing::ed25519_verify(&[0; 32], b"message", &signature));
}

#[test]
fn digest_hkdf_base64_and_raw_aes() {
    let vectors: Value = serde_json::from_str(include_str!("primitiveGoldenVectors.json")).unwrap();
    let sha_vector = &vectors["sha256"];
    let mut sha = digest::Sha256::new();
    let chunks: Vec<_> = sha_vector["chunks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap())
        .collect();
    for chunk in &chunks {
        sha.update(chunk.as_bytes());
    }
    let sum = hex_field(sha_vector, "digest");
    assert_eq!(sha.finish().as_slice(), sum);
    assert_eq!(digest::sha256(chunks.concat().as_bytes()).as_slice(), sum);
    let hkdf = &vectors["hkdfSha512"];
    let expected = hex_field(hkdf, "output");
    let out = digest::hkdf_sha512(
        &hex_field(hkdf, "ikm"),
        &hex_field(hkdf, "salt"),
        &hex_field(hkdf, "info"),
        expected.len(),
    )
    .unwrap();
    assert_eq!(&out[..], expected);
    for vector in vectors["base64"].as_array().unwrap() {
        let expected = hex_field(vector, "bytes");
        assert_eq!(
            base64::decode_worker(vector["input"].as_str().unwrap().as_bytes()).unwrap(),
            expected
        );
        assert_eq!(
            base64::encode(&expected),
            vector["encoded"].as_str().unwrap()
        );
    }
    let sealed = aead::seal_aes(&[0; 32], &[0; 12], b"aad", b"message").unwrap();
    assert_eq!(
        &*aead::open_aes(&[0; 32], &[0; 12], b"aad", &sealed).unwrap(),
        b"message"
    );
    assert!(aead::open_aes(&[0; 32], &[0; 12], b"wrong aad", &sealed).is_none());
}
