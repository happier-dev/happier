use std::io::{self, Read};

use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use ml_dsa::{
    ExpandedSigningKey, Keypair, MlDsa65, Verifier,
    signature::rand_core::{TryCryptoRng, TryRng},
};

pub fn ed25519_public_key(seed: &[u8; 32]) -> [u8; 32] {
    SigningKey::from_bytes(seed).verifying_key().to_bytes()
}

pub fn ed25519_sign(seed: &[u8; 32], message: &[u8]) -> [u8; 64] {
    SigningKey::from_bytes(seed).sign(message).to_bytes()
}

fn parse_ed25519(public: &[u8]) -> Option<VerifyingKey> {
    let bytes = public.try_into().ok()?;
    let key = VerifyingKey::from_bytes(bytes).ok()?;
    if key.is_weak() || key.to_edwards().compress().as_bytes() != bytes {
        return None;
    }
    Some(key)
}

pub fn ed25519_verify(public: &[u8], message: &[u8], signature: &[u8]) -> bool {
    let Some(key) = parse_ed25519(public) else {
        return false;
    };
    let Ok(signature) = Signature::from_slice(signature) else {
        return false;
    };
    key.verify_strict(message, &signature).is_ok()
}

pub fn ed25519_box_public_key(public: &[u8]) -> Option<[u8; 32]> {
    Some(parse_ed25519(public)?.to_montgomery().to_bytes())
}

pub fn ml_dsa_public_key(seed: &[u8; 32]) -> [u8; 1952] {
    let key = ml_dsa::SigningKey::<MlDsa65>::from_seed(seed.into());
    key.verifying_key().encode().into()
}

// A borrowing adapter for the caller's single-use platform entropy.
struct SigningEntropy<'a>(&'a [u8]);

impl TryRng for SigningEntropy<'_> {
    type Error = io::Error;

    fn try_next_u32(&mut self) -> io::Result<u32> {
        let mut bytes = [0; 4];
        self.try_fill_bytes(&mut bytes)?;
        Ok(u32::from_le_bytes(bytes))
    }

    fn try_next_u64(&mut self) -> io::Result<u64> {
        let mut bytes = [0; 8];
        self.try_fill_bytes(&mut bytes)?;
        Ok(u64::from_le_bytes(bytes))
    }

    fn try_fill_bytes(&mut self, out: &mut [u8]) -> io::Result<()> {
        self.0.read_exact(out)
    }
}

impl TryCryptoRng for SigningEntropy<'_> {}

fn sign_expanded(
    key: &ExpandedSigningKey<MlDsa65>,
    message: &[u8],
    entropy: &[u8; 32],
) -> Option<[u8; 3309]> {
    Some(
        key.sign_randomized(message, &[], &mut SigningEntropy(entropy))
            .ok()?
            .encode()
            .into(),
    )
}

/// Pure ML-DSA-65 with an empty FIPS 204 context and fresh platform entropy.
pub fn ml_dsa_sign(seed: &[u8; 32], message: &[u8], entropy: &[u8; 32]) -> Option<[u8; 3309]> {
    let key = ml_dsa::SigningKey::<MlDsa65>::from_seed(seed.into());
    sign_expanded(key.expanded_key(), message, entropy)
}

pub fn ml_dsa_verify(public: &[u8], message: &[u8], signature: &[u8]) -> bool {
    let (Ok(public), Ok(signature)) = (public.try_into(), signature.try_into()) else {
        return false;
    };
    let key = ml_dsa::VerifyingKey::<MlDsa65>::decode(&public);
    let Some(signature) = ml_dsa::Signature::<MlDsa65>::decode(&signature) else {
        return false;
    };
    key.verify(message, &signature).is_ok()
}

#[cfg(test)]
mod tests {
    use ::base64::{Engine as _, engine::general_purpose::STANDARD};
    use serde_json::Value;

    use super::*;
    use crate::digest;

    #[test]
    #[allow(deprecated)] // NIST provides the expanded key for this trusted sigGen fixture.
    fn ml_dsa_65_hedged_signature_matches_acvp() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../../../packages/protocol/src/crypto/testFixtures/accountMlDsa65Acvp.json"
        ))
        .unwrap();
        let vector = &vectors["hedgedSignature"];
        let read = |key: &str| {
            STANDARD
                .decode(vector.get(key).and_then(Value::as_str).unwrap())
                .unwrap()
        };
        let key = ExpandedSigningKey::<MlDsa65>::from_expanded(
            &read("secretKey").as_slice().try_into().unwrap(),
        );
        let signature = sign_expanded(
            &key,
            &read("message"),
            &read("randomness").try_into().unwrap(),
        )
        .unwrap();
        let sum: String = digest::sha256(&signature)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        assert_eq!(sum, vector["signatureSha256"].as_str().unwrap());
    }
}
