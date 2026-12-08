use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use crypto_secretbox::{
    XSalsa20Poly1305,
    aead::{AeadInPlace, KeyInit},
};
use zeroize::Zeroizing;

const TAG_BYTES: usize = 16;

pub fn seal_aes(key: &[u8; 32], nonce: &[u8; 12], aad: &[u8], plaintext: &[u8]) -> Option<Vec<u8>> {
    let cipher = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key).ok()?);
    let mut buffer = Zeroizing::new(Vec::with_capacity(plaintext.len().checked_add(TAG_BYTES)?));
    buffer.extend_from_slice(plaintext);
    let tag = cipher
        .seal_in_place_separate_tag(
            Nonce::assume_unique_for_key(*nonce),
            Aad::from(aad),
            &mut buffer,
        )
        .ok()?;
    buffer.extend_from_slice(tag.as_ref());
    Some(std::mem::take(&mut *buffer))
}

pub fn open_aes(
    key: &[u8; 32],
    nonce: &[u8; 12],
    aad: &[u8],
    ciphertext: &[u8],
) -> Option<Zeroizing<Vec<u8>>> {
    if ciphertext.len() < TAG_BYTES {
        return None;
    }
    let cipher = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key).ok()?);
    let mut buffer = Zeroizing::new(ciphertext.to_vec());
    let length = cipher
        .open_in_place(
            Nonce::assume_unique_for_key(*nonce),
            Aad::from(aad),
            &mut buffer,
        )
        .ok()?
        .len();
    buffer.truncate(length);
    Some(buffer)
}

pub(crate) fn seal_secretbox(
    key: &[u8; 32],
    nonce: &[u8; 24],
    plaintext: &[u8],
) -> Option<Vec<u8>> {
    let cipher = XSalsa20Poly1305::new(key.into());
    let mut buffer = Zeroizing::new(Vec::with_capacity(TAG_BYTES.checked_add(plaintext.len())?));
    buffer.extend_from_slice(&[0; TAG_BYTES]);
    buffer.extend_from_slice(plaintext);
    let tag = cipher
        .encrypt_in_place_detached(nonce.into(), b"", &mut buffer[TAG_BYTES..])
        .ok()?;
    buffer[..TAG_BYTES].copy_from_slice(&tag);
    Some(std::mem::take(&mut *buffer))
}

pub(crate) fn open_secretbox(
    key: &[u8; 32],
    nonce: &[u8; 24],
    boxed: &[u8],
) -> Option<Zeroizing<Vec<u8>>> {
    let (tag, encrypted) = boxed.split_at_checked(TAG_BYTES)?;
    let cipher = XSalsa20Poly1305::new(key.into());
    let mut buffer = Zeroizing::new(encrypted.to_vec());
    cipher
        .decrypt_in_place_detached(nonce.into(), b"", &mut buffer, tag.into())
        .ok()?;
    Some(buffer)
}
