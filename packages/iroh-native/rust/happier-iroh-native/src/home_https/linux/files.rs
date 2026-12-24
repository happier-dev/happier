//! A person's own certificate and key files, where the system has no certificate store to choose from.
//! The files stay where they are and are read again whenever the key is used.

use std::ffi::OsString;
use std::fs;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::PathBuf;
use std::sync::Arc;

use percent_encoding::{percent_encode, NON_ALPHANUMERIC};
use rustls::crypto::aws_lc_rs::sign::any_supported_type;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use rustls::sign::CertifiedKey;
use rustls::SignatureScheme;

use super::{decode, parse_certificate, schemes_for, validity};
use crate::home_https::{IdentityError, PlatformIdentity};

const SCHEME: &str = "pem-files:";

/// Names the files that together hold one certificate chain and its key.
pub fn reference(paths: &[PathBuf]) -> Option<String> {
    if paths.is_empty() || !paths.iter().all(|path| path.is_absolute()) {
        return None;
    }
    let encode = |path: &PathBuf| percent_encode(path.as_os_str().as_bytes(), NON_ALPHANUMERIC).to_string();
    Some(format!("{SCHEME}{}", paths.iter().map(encode).collect::<Vec<_>>().join(";")))
}

pub(super) fn paths(reference: &str) -> Option<Vec<PathBuf>> {
    let encoded = reference.strip_prefix(SCHEME)?;
    encoded.split(';').map(|path| Some(PathBuf::from(OsString::from_vec(decode(path)?)))).collect()
}

pub(super) fn acquire(paths: &[PathBuf]) -> Result<PlatformIdentity, IdentityError> {
    let mut chain = Vec::new();
    let mut key = None;
    for path in paths {
        let bytes = zeroize::Zeroizing::new(fs::read(path).map_err(|_| IdentityError::Unavailable)?);
        // A key with a password reads as neither, so the person hears that the key is what is missing.
        chain.extend(CertificateDer::pem_slice_iter(&bytes).map_while(Result::ok));
        key = key.or_else(|| PrivateKeyDer::from_pem_slice(&bytes).ok());
    }
    if chain.is_empty() {
        return Err(IdentityError::FileInvalid);
    }
    let key = any_supported_type(&key.ok_or(IdentityError::FileWithoutKey)?).map_err(|_| IdentityError::Unsupported)?;
    // Files can come in any order. The key says which certificate is the person's own.
    let own = chain
        .iter()
        .position(|leaf| CertifiedKey::new(vec![leaf.clone()], key.clone()).keys_match().is_ok())
        .ok_or(IdentityError::FileInvalid)?;
    let leaf = chain.remove(own);
    chain.insert(0, leaf);

    let certificate = parse_certificate(&chain[0])?;
    let expires_at_ms = validity(&certificate)?;
    let schemes = schemes_for(&certificate)?;
    let sign = Arc::new(move |scheme: SignatureScheme, transcript: &[u8]| {
        key.choose_scheme(&[scheme])?.sign(transcript).ok()
    });
    Ok(PlatformIdentity {
        schemes: schemes.iter().copied().map(u16::from).collect(),
        chain: chain.iter().map(|certificate| certificate.to_vec()).collect(),
        expires_at_ms,
        sign,
    })
}

#[cfg(test)]
#[path = "files_tests.rs"]
mod tests;
