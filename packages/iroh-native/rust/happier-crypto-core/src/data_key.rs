use zeroize::Zeroizing;

use crate::{aead, box_bundle, xwing};

pub fn open_legacy(secret_or_seed: &[u8; 32], envelope: &[u8]) -> Option<Zeroizing<[u8; 32]>> {
    let [0, bundle @ ..] = envelope else {
        return None;
    };
    if envelope.len() != 105 {
        return None;
    }
    let plaintext = box_bundle::open(secret_or_seed, bundle)?;
    Some(Zeroizing::new(plaintext.as_slice().try_into().ok()?))
}

pub fn open_self(key: &[u8; 32], envelope: &[u8]) -> Option<Zeroizing<[u8; 32]>> {
    let [1, payload @ ..] = envelope else {
        return None;
    };
    if envelope.len() != 73 {
        return None;
    }
    let (nonce, boxed) = payload.split_at(24);
    let plaintext = aead::open_secretbox(key, nonce.try_into().ok()?, boxed)?;
    Some(Zeroizing::new(plaintext.as_slice().try_into().ok()?))
}

pub fn seal_self(key: &[u8; 32], nonce: &[u8; 24], data_key: &[u8; 32]) -> Option<Vec<u8>> {
    let mut envelope = Vec::with_capacity(73);
    envelope.push(1);
    envelope.extend_from_slice(nonce);
    envelope.extend(aead::seal_secretbox(key, nonce, data_key)?);
    Some(envelope)
}

pub fn open_other(
    seed: &[u8; 32],
    public: &[u8; xwing::PUBLIC_KEY_BYTES],
    purpose: &str,
    context: &[u8],
    envelope: &[u8],
) -> Option<Zeroizing<[u8; 32]>> {
    if envelope.len() != 1169 {
        return None;
    }
    let plaintext = xwing::open(seed, public, purpose, context, envelope)?;
    Some(Zeroizing::new(plaintext.as_slice().try_into().ok()?))
}
