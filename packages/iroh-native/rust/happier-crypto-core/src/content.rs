use std::io::{Read, Write};

use flate2::{Compression, bufread::GzDecoder, write::GzEncoder};
use zeroize::Zeroizing;

use crate::aead;

// Protocol CONTENT_VALUE_MAX_DECODED_BYTES, owned by HTTP ingress. The same
// at/over-limit vectors exercise the portable and native frame decoders.
pub const MAX_DECODED_BYTES: usize = 100 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OpenError {
    Unsupported,
    AuthenticationFailed,
    InvalidPayload,
}

pub fn encode_frame(json: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
    if json.len() > MAX_DECODED_BYTES || std::str::from_utf8(json).is_err() {
        return None;
    }
    let mut gzip = Zeroizing::new(Vec::new());
    let mut encoder = GzEncoder::new(&mut *gzip, Compression::default());
    encoder.write_all(json).ok()?;
    encoder.finish().ok()?;
    let (tag, payload) = if gzip.len() < json.len() {
        (1, gzip.as_slice())
    } else {
        (0, json)
    };
    let mut frame = Zeroizing::new(Vec::with_capacity(payload.len() + 1));
    frame.push(tag);
    frame.extend_from_slice(payload);
    Some(frame)
}

fn decode_gzip(payload: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
    let mut decoder = GzDecoder::new(payload);
    let mut current = Zeroizing::new(Vec::new());
    let mut chunk = Zeroizing::new([0; 16 * 1024]);
    loop {
        let read = decoder.read(&mut chunk[..]).ok()?;
        if read == 0 {
            return decoder.into_inner().is_empty().then_some(current);
        }
        let length = current.len() + read;
        if length > MAX_DECODED_BYTES {
            return None;
        }
        if length > current.capacity() {
            let capacity = length
                .max(current.capacity().saturating_mul(2))
                .min(MAX_DECODED_BYTES);
            let mut next = Zeroizing::new(Vec::with_capacity(capacity));
            next.extend_from_slice(&current);
            current = next;
        }
        current.extend_from_slice(&chunk[..read]);
    }
}

pub fn decode_frame(frame: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
    let (&tag, payload) = frame.split_first()?;
    let bytes = match tag {
        0 if payload.len() <= MAX_DECODED_BYTES => Zeroizing::new(payload.to_vec()),
        1 => decode_gzip(payload)?,
        _ => return None,
    };
    std::str::from_utf8(&bytes).ok()?;
    Some(bytes)
}

pub fn open_aes(key: &[u8; 32], wire: &[u8]) -> Result<Zeroizing<Vec<u8>>, OpenError> {
    let (&version, body) = wire.split_first().ok_or(OpenError::Unsupported)?;
    let (nonce, ciphertext) = body.split_at_checked(12).ok_or(OpenError::Unsupported)?;
    if !matches!(version, 0 | 1) || ciphertext.len() < 16 {
        return Err(OpenError::Unsupported);
    }
    let nonce = nonce.try_into().map_err(|_| OpenError::Unsupported)?;
    let plaintext =
        aead::open_aes(key, nonce, b"", ciphertext).ok_or(OpenError::AuthenticationFailed)?;
    if version == 1 {
        return decode_frame(&plaintext).ok_or(OpenError::InvalidPayload);
    }
    std::str::from_utf8(&plaintext).map_err(|_| OpenError::InvalidPayload)?;
    Ok(plaintext)
}

pub fn seal_aes(key: &[u8; 32], nonce: &[u8; 12], json: &[u8]) -> Option<Vec<u8>> {
    let frame = encode_frame(json)?;
    let ciphertext = aead::seal_aes(key, nonce, b"", &frame)?;
    let mut wire = Vec::with_capacity(1 + nonce.len() + ciphertext.len());
    wire.push(1);
    wire.extend_from_slice(nonce);
    wire.extend(ciphertext);
    Some(wire)
}

pub fn open_secretbox(key: &[u8; 32], wire: &[u8]) -> Result<Zeroizing<Vec<u8>>, OpenError> {
    let (nonce, ciphertext) = wire.split_at_checked(24).ok_or(OpenError::Unsupported)?;
    if ciphertext.len() < 16 {
        return Err(OpenError::Unsupported);
    }
    let nonce = nonce.try_into().map_err(|_| OpenError::Unsupported)?;
    let plaintext =
        aead::open_secretbox(key, nonce, ciphertext).ok_or(OpenError::AuthenticationFailed)?;
    if matches!(plaintext.first(), Some(0 | 1)) {
        return decode_frame(&plaintext).ok_or(OpenError::InvalidPayload);
    }
    std::str::from_utf8(&plaintext).map_err(|_| OpenError::InvalidPayload)?;
    Ok(plaintext)
}

pub fn seal_secretbox(key: &[u8; 32], nonce: &[u8; 24], json: &[u8]) -> Option<Vec<u8>> {
    let frame = encode_frame(json)?;
    let ciphertext = aead::seal_secretbox(key, nonce, &frame)?;
    let mut wire = Vec::with_capacity(nonce.len() + ciphertext.len());
    wire.extend_from_slice(nonce);
    wire.extend(ciphertext);
    Some(wire)
}
