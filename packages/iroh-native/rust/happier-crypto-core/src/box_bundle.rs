use aws_lc_rs::digest::{SHA512, digest};
use curve25519_dalek::montgomery::MontgomeryPoint;
use salsa20::{cipher::consts::U10, hsalsa};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

use crate::aead;

const PUBLIC_KEY_BYTES: usize = 32;
const NONCE_BYTES: usize = 24;
const PREFIX_BYTES: usize = PUBLIC_KEY_BYTES + NONCE_BYTES;

pub fn public_key(secret: &[u8; 32]) -> [u8; 32] {
    MontgomeryPoint::mul_base_clamped(*secret).to_bytes()
}

pub(super) fn shared_secret(secret: &[u8; 32], public: &[u8; 32]) -> Option<Zeroizing<[u8; 32]>> {
    let shared = Zeroizing::new(MontgomeryPoint(*public).mul_clamped(*secret).to_bytes());
    // X25519's decoding masks bit 255 and its clamped scalar annihilates all
    // low-order inputs, including non-canonical encodings of those points.
    if bool::from(shared.ct_eq(&[0; 32])) {
        return None;
    }
    Some(shared)
}

fn box_key(secret: &[u8; 32], public: &[u8; 32]) -> Option<Zeroizing<[u8; 32]>> {
    let shared = shared_secret(secret, public)?;
    let mut key = hsalsa::<U10>((&*shared).into(), (&[0; 16]).into());
    let result = Zeroizing::new(<[u8; 32]>::from(key));
    use zeroize::Zeroize as _;
    key.as_mut_slice().zeroize();
    Some(result)
}

pub fn seal(
    recipient_public: &[u8; 32],
    ephemeral_secret: &[u8; 32],
    nonce: &[u8; 24],
    plaintext: &[u8],
) -> Option<Vec<u8>> {
    let key = box_key(ephemeral_secret, recipient_public)?;
    let boxed = aead::seal_secretbox(&key, nonce, plaintext)?;
    let mut bundle = Vec::with_capacity(PREFIX_BYTES + boxed.len());
    bundle.extend_from_slice(&public_key(ephemeral_secret));
    bundle.extend_from_slice(nonce);
    bundle.extend(boxed);
    Some(bundle)
}

pub fn open(secret_or_seed: &[u8; 32], bundle: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
    let (prefix, boxed) = bundle.split_at_checked(PREFIX_BYTES)?;
    if boxed.len() < 16 {
        return None;
    }
    let public = prefix[..PUBLIC_KEY_BYTES].try_into().ok()?;
    let nonce = prefix[PUBLIC_KEY_BYTES..].try_into().ok()?;
    let key = box_key(secret_or_seed, public)?;
    if let Some(plaintext) = aead::open_secretbox(&key, nonce, boxed) {
        return Some(plaintext);
    }
    // Released CLI writers interpreted the same 32 bytes as a libsodium seed.
    let seed_hash =
        Zeroizing::new(<[u8; 64]>::try_from(digest(&SHA512, secret_or_seed).as_ref()).unwrap());
    let derived_key = box_key(seed_hash[..32].try_into().ok()?, public)?;
    aead::open_secretbox(&derived_key, nonce, boxed)
}
