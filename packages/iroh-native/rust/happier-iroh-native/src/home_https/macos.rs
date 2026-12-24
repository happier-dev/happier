#[cfg(test)]
mod tests;

use std::path::Path;
use std::ptr;
use std::sync::Arc;

use aws_lc_rs::digest::{digest, SHA256};
use core_foundation::array::CFArray;
use core_foundation::base::{CFType, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::data::CFData;
use core_foundation::dictionary::CFDictionary;
use core_foundation::string::{CFString, CFStringRef};
use rustls::SignatureScheme;
use security_framework::certificate::SecCertificate;
use security_framework::identity::SecIdentity;
use security_framework::item::{ItemClass, ItemSearchOptions, Limit, Reference, SearchResult};
use security_framework::key::{Algorithm, SecKey};
use security_framework::os::macos::identity::SecIdentityExt;
use security_framework::os::macos::keychain::SecKeychain;
use security_framework_sys::base::errSecItemNotFound as ERR_SEC_ITEM_NOT_FOUND;
use security_framework_sys::item::{
    kSecClass, kSecClassCertificate, kSecMatchLimit, kSecMatchLimitAll, kSecMatchSearchList,
    kSecReturnRef,
};
use security_framework_sys::key::{kSecKeyOperationTypeSign, SecKeyIsAlgorithmSupported};
use security_framework_sys::keychain_item::SecItemCopyMatching;
use x509_parser::oid_registry::{
    OID_EC_P256, OID_KEY_TYPE_EC_PUBLIC_KEY, OID_NIST_EC_P384, OID_NIST_EC_P521,
    OID_PKCS1_RSAENCRYPTION,
};
use x509_parser::time::ASN1Time;
use x509_parser::x509::AlgorithmIdentifier;

use super::{HomeIdentity, IdentityError, PlatformIdentity};

extern "C" {
    static kSecAttrSubject: CFStringRef;
}

/// A person's own choice names one exact certificate, because labels repeat when it is renewed.
const OWN_CERTIFICATE: &str = "login-keychain-sha256:";

/// The identities in the signed-in person's login keychain.
pub(super) fn identities() -> Result<Vec<HomeIdentity>, IdentityError> {
    let certificates = identity_certificates(&login_keychain()?)?;
    Ok(certificates
        .iter()
        .map(SecCertificate::to_der)
        .filter_map(|leaf| HomeIdentity::offer(own_reference(&leaf), &leaf))
        .collect())
}

fn login_keychain() -> Result<SecKeychain, IdentityError> {
    SecKeychain::default().map_err(|_| IdentityError::Unavailable)
}

fn own_reference(leaf: &[u8]) -> String {
    let fingerprint = digest(&SHA256, leaf);
    let hex: String = fingerprint.as_ref().iter().map(|byte| format!("{byte:02x}")).collect();
    format!("{OWN_CERTIFICATE}{hex}")
}

fn identity_certificates(keychain: &SecKeychain) -> Result<Vec<SecCertificate>, IdentityError> {
    let found = match ItemSearchOptions::new()
        .keychains(std::slice::from_ref(keychain))
        .class(ItemClass::identity())
        .load_refs(true)
        .limit(Limit::All)
        .search()
    {
        Ok(found) => found,
        Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND => Vec::new(),
        Err(_) => return Err(IdentityError::Unavailable),
    };
    found
        .into_iter()
        .filter_map(|item| match item {
            SearchResult::Ref(Reference::Identity(identity)) => Some(identity.certificate()),
            _ => None,
        })
        .collect::<Result<_, _>>()
        .map_err(|_| IdentityError::Unavailable)
}

fn find_certificate(reference: &str) -> Result<(SecKeychain, SecCertificate), IdentityError> {
    if reference.starts_with(OWN_CERTIFICATE) {
        let keychain = login_keychain()?;
        let certificate = identity_certificates(&keychain)?
            .into_iter()
            .find(|certificate| own_reference(&certificate.to_der()) == reference)
            .ok_or(IdentityError::Unavailable)?;
        return Ok((keychain, certificate));
    }
    let (path, label) = reference
        .strip_prefix("keychain:")
        .and_then(|value| value.rsplit_once('#'))
        .ok_or(IdentityError::Unavailable)?;
    if !Path::new(path).is_absolute() || label.is_empty() || reference.contains('\0') {
        return Err(IdentityError::Unavailable);
    }

    let keychain = SecKeychain::open(path).map_err(|_| IdentityError::Unavailable)?;
    let matches = ItemSearchOptions::new()
        .keychains(std::slice::from_ref(&keychain))
        .class(ItemClass::certificate())
        .label(label)
        .load_refs(true)
        .limit(2)
        .search()
        .map_err(|_| IdentityError::Unavailable)?;
    let [SearchResult::Ref(Reference::Certificate(certificate))] = matches.as_slice() else {
        return Err(IdentityError::Unavailable);
    };
    let certificate = certificate.clone();
    Ok((keychain, certificate))
}

pub(super) fn acquire(reference: &str) -> Result<PlatformIdentity, IdentityError> {
    let (keychain, certificate) = find_certificate(reference)?;
    let keychains = std::slice::from_ref(&keychain);
    let leaf = certificate.to_der();
    let (_, parsed) =
        x509_parser::parse_x509_certificate(&leaf).map_err(|_| IdentityError::Unavailable)?;
    let validity = parsed.validity();
    let now = ASN1Time::now();
    if validity.not_after <= now {
        return Err(IdentityError::Expired);
    }
    if validity.not_before > now {
        return Err(IdentityError::Unavailable);
    }
    let expires_at_ms = u64::try_from(validity.not_after.timestamp())
        .ok()
        .and_then(|seconds| seconds.checked_mul(1_000))
        .ok_or(IdentityError::Unavailable)?;

    let identity = SecIdentity::with_certificate(keychains, &certificate)
        .map_err(|_| IdentityError::Unavailable)?;
    let key = identity
        .private_key()
        .map_err(|_| IdentityError::Unavailable)?;
    let algorithms = signing_algorithms(&parsed.public_key().algorithm, &key);
    if algorithms.is_empty() {
        return Err(IdentityError::Unsupported);
    }
    let schemes = algorithms
        .iter()
        .map(|(scheme, _)| u16::from(*scheme))
        .collect();
    let chain = certificate_chain(keychains, leaf)?;
    let sign = Arc::new(move |scheme, transcript: &[u8]| {
        let (_, algorithm) = algorithms
            .iter()
            .find(|(candidate, _)| *candidate == scheme)?;
        key.create_signature(*algorithm, transcript).ok()
    });
    Ok(PlatformIdentity {
        chain,
        schemes,
        expires_at_ms,
        sign,
    })
}

fn certificate_chain(
    keychains: &[SecKeychain],
    leaf: Vec<u8>,
) -> Result<Vec<Vec<u8>>, IdentityError> {
    let keychains = CFArray::from_CFTypes(keychains).into_CFType();
    let mut chain = vec![leaf];
    loop {
        let (_, certificate) = x509_parser::parse_x509_certificate(chain.last().unwrap())
            .map_err(|_| IdentityError::Unavailable)?;
        let issuer_name = certificate.issuer().as_raw();
        if issuer_name == certificate.subject().as_raw() {
            break;
        }
        let Some(issuer) = find_issuer(&keychains, issuer_name)? else {
            break;
        };
        let issuer = issuer.to_der();
        if chain.contains(&issuer) {
            return Err(IdentityError::Unavailable);
        }
        chain.push(issuer);
    }
    Ok(chain)
}

fn find_issuer(
    keychains: &CFType,
    issuer_name: &[u8],
) -> Result<Option<SecCertificate>, IdentityError> {
    // The explicit keychain also scopes intermediates. Security's trust evaluator
    // uses its own issuer search, including certificates outside this grant.
    let query = unsafe {
        CFDictionary::from_CFType_pairs(&[
            (
                CFString::wrap_under_get_rule(kSecMatchSearchList),
                keychains.clone(),
            ),
            (
                CFString::wrap_under_get_rule(kSecClass),
                CFString::wrap_under_get_rule(kSecClassCertificate).into_CFType(),
            ),
            (
                CFString::wrap_under_get_rule(kSecAttrSubject),
                CFData::from_buffer(issuer_name).into_CFType(),
            ),
            (
                CFString::wrap_under_get_rule(kSecReturnRef),
                CFBoolean::true_value().into_CFType(),
            ),
            (
                CFString::wrap_under_get_rule(kSecMatchLimit),
                CFString::wrap_under_get_rule(kSecMatchLimitAll).into_CFType(),
            ),
        ])
    };
    let mut result = ptr::null();
    match unsafe { SecItemCopyMatching(query.as_concrete_TypeRef(), &mut result) } {
        ERR_SEC_ITEM_NOT_FOUND => Ok(None),
        0 if !result.is_null() => {
            let candidates = unsafe { CFType::wrap_under_create_rule(result) }
                .downcast_into::<CFArray>()
                .ok_or(IdentityError::Unavailable)?;
            if candidates.len() != 1 {
                return Err(IdentityError::Unavailable);
            }
            candidates
                .get(0)
                .and_then(|candidate| {
                    // SecItemCopyMatching returns an array of CFType objects.
                    unsafe { CFType::wrap_under_get_rule(*candidate) }
                        .downcast_into::<SecCertificate>()
                })
                .map(Some)
                .ok_or(IdentityError::Unavailable)
        }
        _ => Err(IdentityError::Unavailable),
    }
}

fn signing_algorithms(
    identifier: &AlgorithmIdentifier<'_>,
    key: &SecKey,
) -> Vec<(SignatureScheme, Algorithm)> {
    use Algorithm::*;
    use SignatureScheme::*;

    let candidates: &[_] = if identifier.algorithm == OID_PKCS1_RSAENCRYPTION {
        &[
            (RSA_PSS_SHA256, RSASignatureMessagePSSSHA256),
            (RSA_PSS_SHA384, RSASignatureMessagePSSSHA384),
            (RSA_PSS_SHA512, RSASignatureMessagePSSSHA512),
            (RSA_PKCS1_SHA256, RSASignatureMessagePKCS1v15SHA256),
            (RSA_PKCS1_SHA384, RSASignatureMessagePKCS1v15SHA384),
            (RSA_PKCS1_SHA512, RSASignatureMessagePKCS1v15SHA512),
        ]
    } else if identifier.algorithm == OID_KEY_TYPE_EC_PUBLIC_KEY {
        match identifier
            .parameters
            .as_ref()
            .and_then(|parameters| parameters.as_oid().ok())
        {
            Some(curve) if curve == OID_EC_P256 => {
                &[(ECDSA_NISTP256_SHA256, ECDSASignatureMessageX962SHA256)]
            }
            Some(curve) if curve == OID_NIST_EC_P384 => {
                &[(ECDSA_NISTP384_SHA384, ECDSASignatureMessageX962SHA384)]
            }
            Some(curve) if curve == OID_NIST_EC_P521 => {
                &[(ECDSA_NISTP521_SHA512, ECDSASignatureMessageX962SHA512)]
            }
            _ => &[],
        }
    } else {
        &[]
    };
    candidates
        .iter()
        .copied()
        .filter(|(_, algorithm)| unsafe {
            SecKeyIsAlgorithmSupported(
                key.as_concrete_TypeRef(),
                kSecKeyOperationTypeSign,
                (*algorithm).into(),
            ) != 0
        })
        .collect()
}
