use std::ffi::OsString;
use std::fs::OpenOptions;
use std::io::Read;
use std::os::unix::ffi::OsStringExt;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use aws_lc_rs::digest::{self, Algorithm, SHA256, SHA384, SHA512};
use cryptoki::context::{CInitializeArgs, CInitializeFlags, Pkcs11};
use cryptoki::error::{Error, RvError};
use cryptoki::mechanism::rsa::{PkcsMgfType, PkcsPssParams};
use cryptoki::mechanism::{Mechanism, MechanismType};
use cryptoki::object::{Attribute, AttributeType, CertificateType, ObjectClass, ObjectHandle};
use cryptoki::session::{Session, UserType};
use cryptoki::slot::TokenInfo;
use cryptoki::types::RawAuthPin;
use der::asn1::{AnyRef, UintRef};
use der::{Encode, Tag};
use percent_encoding::{percent_decode_str, percent_encode, NON_ALPHANUMERIC};
use rustls::SignatureScheme;
use x509_parser::oid_registry::{OID_EC_P256, OID_NIST_EC_P384, OID_NIST_EC_P521};
use x509_parser::prelude::{parse_x509_certificate, ASN1Time, X509Certificate};
use x509_parser::public_key::PublicKey;
use zeroize::Zeroizing;

use super::{HomeIdentity, IdentityError, PlatformIdentity};

mod files;
pub use files::reference as files_reference;

#[cfg(test)]
#[path = "linux_tests.rs"]
mod tests;

struct Selector {
    token: String,
    serial: Option<String>,
    manufacturer: Option<String>,
    model: Option<String>,
    id: Vec<u8>,
    pin_source: Option<PathBuf>,
}

impl Selector {
    // Supported RFC 7512 selectors refer to objects in p11-kit's configured local modules.
    fn parse(reference: &str) -> Option<Self> {
        let reference = reference.strip_prefix("pkcs11:")?;
        if reference.contains(['#', '\r', '\n', '\0']) {
            return None;
        }
        let (attributes, query) = match reference.split_once('?') {
            Some((attributes, query)) => (attributes, Some(query)),
            None => (reference, None),
        };
        let (mut token, mut serial, mut manufacturer, mut model, mut id) =
            (None, None, None, None, None);
        for attribute in attributes.split(';') {
            let (name, value) = attribute.split_once('=')?;
            let value = decode(value)?;
            match name {
                "token" if token.is_none() => token = Some(String::from_utf8(value).ok()?),
                "serial" if serial.is_none() => serial = Some(String::from_utf8(value).ok()?),
                "manufacturer" if manufacturer.is_none() => {
                    manufacturer = Some(String::from_utf8(value).ok()?)
                }
                "model" if model.is_none() => model = Some(String::from_utf8(value).ok()?),
                "id" if id.is_none() => id = Some(value),
                _ => return None,
            }
        }
        let token = token.filter(|label| !label.is_empty())?;
        let id = id.filter(|id| !id.is_empty())?;
        let pin_source = match query {
            None => None,
            Some(query) => {
                let uri = query.strip_prefix("pin-source=file://")?;
                if uri.contains(['&', '?']) {
                    return None;
                }
                let path = PathBuf::from(OsString::from_vec(decode(uri)?));
                if !path.is_absolute() {
                    return None;
                }
                Some(path)
            }
        };
        Some(Self {
            token,
            serial,
            manufacturer,
            model,
            id,
            pin_source,
        })
    }

    fn matches(&self, info: &TokenInfo) -> bool {
        self.token == info.label()
            && self
                .serial
                .as_deref()
                .is_none_or(|value| value == info.serial_number())
            && self
                .manufacturer
                .as_deref()
                .is_none_or(|value| value == info.manufacturer_id())
            && self
                .model
                .as_deref()
                .is_none_or(|value| value == info.model())
    }
}

fn decode(value: &str) -> Option<Vec<u8>> {
    if value.match_indices('%').any(|(index, _)| {
        !value
            .as_bytes()
            .get(index + 1..index + 3)
            .is_some_and(|escape| escape.iter().all(u8::is_ascii_hexdigit))
    }) {
        return None;
    }
    Some(percent_decode_str(value).collect())
}

/// The identities on tokens this provider can use: without a PIN, or with one entered on the token itself.
pub(super) fn identities() -> Result<Vec<HomeIdentity>, IdentityError> {
    let provider = match provider() {
        Ok(provider) => provider,
        Err(IdentityError::Unsupported) => return Ok(Vec::new()), // No p11-kit on this computer.
        Err(error) => return Err(error),
    };
    let mut found = Vec::new();
    for slot in provider.get_slots_with_token().map_err(unavailable)? {
        // A token that cannot be read has nothing to offer. The others still do.
        let Ok(info) = provider.get_token_info(slot) else { continue };
        if info.login_required() && !info.protected_authentication_path() {
            continue;
        }
        let Ok(session) = provider.open_ro_session(slot) else { continue };
        found.extend(token_identities(&session, &info).unwrap_or_default());
    }
    Ok(found)
}

fn token_identities(session: &Session, info: &TokenInfo) -> Result<Vec<HomeIdentity>, IdentityError> {
    let certificates = session
        .find_objects(&[
            Attribute::Class(ObjectClass::CERTIFICATE),
            Attribute::CertificateType(CertificateType::X_509),
            Attribute::Token(true),
        ])
        .map_err(unavailable)?;
    let mut found = Vec::new();
    for certificate in certificates {
        let attributes = session.get_attributes(certificate, &[AttributeType::Id]).map_err(unavailable)?;
        let id = match attributes.into_iter().next() {
            Some(Attribute::Id(id)) if !id.is_empty() => id,
            _ => continue,
        };
        // Private objects stay hidden until login, so only an open token can show that the key is absent.
        if !info.login_required() && only_object(session, &signing_key(id.clone())).is_err() {
            continue;
        }
        let leaf = read_certificate(session, certificate)?;
        found.extend(HomeIdentity::offer(token_reference(info, &id), &leaf));
    }
    Ok(found)
}

fn signing_key(id: Vec<u8>) -> [Attribute; 4] {
    [
        Attribute::Class(ObjectClass::PRIVATE_KEY),
        Attribute::Token(true),
        Attribute::Sign(true),
        Attribute::Id(id),
    ]
}

fn token_reference(info: &TokenInfo, id: &[u8]) -> String {
    let encode = |value: &str| percent_encode(value.as_bytes(), NON_ALPHANUMERIC).to_string();
    format!(
        "pkcs11:token={};serial={};manufacturer={};model={};id={}",
        encode(info.label()),
        encode(info.serial_number()),
        encode(info.manufacturer_id()),
        encode(info.model()),
        percent_encode(id, NON_ALPHANUMERIC),
    )
}

pub(super) fn acquire(reference: &str) -> Result<PlatformIdentity, IdentityError> {
    if let Some(paths) = files::paths(reference) {
        return files::acquire(&paths);
    }
    let selector = Selector::parse(reference).ok_or(IdentityError::Unsupported)?;
    let provider = provider()?;
    let slots = provider.get_slots_with_token().map_err(unavailable)?;
    let mut matched = slots.into_iter().filter_map(|slot| {
        let info = provider.get_token_info(slot).ok()?;
        selector.matches(&info).then_some((slot, info))
    });
    let (slot, info) = matched.next().ok_or(IdentityError::Unavailable)?;
    if matched.next().is_some() {
        return Err(IdentityError::Unavailable);
    }
    let session = provider.open_ro_session(slot).map_err(unavailable)?;
    if info.login_required() {
        login(&session, &info, selector.pin_source.as_deref())?;
    }
    let leaf = read_certificate(
        &session,
        only_object(
            &session,
            &[
                Attribute::Class(ObjectClass::CERTIFICATE),
                Attribute::CertificateType(CertificateType::X_509),
                Attribute::Token(true),
                Attribute::Id(selector.id.clone()),
            ],
        )?,
    )?;
    let key = only_object(&session, &signing_key(selector.id))?;
    let mut allowed_mechanisms = Vec::new();
    for attribute in session
        .get_attributes(
            key,
            &[
                AttributeType::AlwaysAuthenticate,
                AttributeType::AllowedMechanisms,
            ],
        )
        .map_err(unavailable)?
    {
        match attribute {
            Attribute::AlwaysAuthenticate(true) => return Err(IdentityError::Unsupported),
            Attribute::AllowedMechanisms(values) => allowed_mechanisms = values,
            _ => {}
        }
    }
    let (chain, expires_at_ms) = certificate_chain(&session, leaf)?;
    let certificate = parse_certificate(&chain[0])?;
    let compatible = schemes_for(&certificate)?;
    let supported: Vec<_> = provider
        .get_mechanism_list(slot)
        .map_err(unavailable)?
        .into_iter()
        .filter(|kind| allowed_mechanisms.is_empty() || allowed_mechanisms.contains(kind))
        .collect();
    let schemes = compatible
        .iter()
        .filter_map(|scheme| {
            let parameters = SigningParameters::for_scheme(*scheme)?;
            supported
                .contains(&parameters.mechanism.mechanism_type())
                .then_some(u16::from(*scheme))
        })
        .collect::<Vec<_>>();
    if schemes.is_empty() {
        return Err(IdentityError::Unsupported);
    }
    // PKCS#11 handles are valid only in their session. Retain that read-only session for the
    // binding and serialize C_Sign operations, whose initialization is session-scoped.
    let session = Mutex::new(session);
    let sign = Arc::new(move |scheme, transcript: &[u8]| {
        let parameters = SigningParameters::for_scheme(scheme)?;
        let session = session.lock().ok()?;
        parameters.sign(&session, key, transcript)
    });
    Ok(PlatformIdentity {
        chain,
        schemes,
        expires_at_ms,
        sign,
    })
}

fn provider() -> Result<Pkcs11, IdentityError> {
    static PROVIDER: Mutex<Option<Pkcs11>> = Mutex::new(None);
    let mut initialized = PROVIDER.lock().map_err(|_| IdentityError::Unavailable)?;
    if let Some(provider) = initialized.as_ref() {
        return Ok(provider.clone());
    }
    // Keep the OS-managed module initialized for the process. Each acquisition still
    // enumerates live tokens and creates a separate session for its object handles.
    let provider = Pkcs11::new("p11-kit-proxy.so").map_err(|_| IdentityError::Unsupported)?;
    provider
        .initialize(CInitializeArgs::new(CInitializeFlags::OS_LOCKING_OK))
        .map_err(unavailable)?;
    *initialized = Some(provider.clone());
    Ok(provider)
}

fn unavailable(_: Error) -> IdentityError {
    IdentityError::Unavailable
}

fn login(
    session: &Session,
    info: &TokenInfo,
    pin_source: Option<&Path>,
) -> Result<(), IdentityError> {
    let result = if let Some(path) = pin_source {
        let pin = read_pin(path, info.min_pin_length(), info.max_pin_length())?;
        session.login_with_raw(UserType::User, &pin)
    } else if info.protected_authentication_path() {
        session.login(UserType::User, None)
    } else {
        return Err(IdentityError::Unavailable);
    };
    match result {
        Ok(()) | Err(Error::Pkcs11(RvError::UserAlreadyLoggedIn, _)) => Ok(()),
        Err(error) => Err(unavailable(error)),
    }
}

fn read_pin(
    path: &Path,
    min_length: usize,
    max_length: usize,
) -> Result<RawAuthPin, IdentityError> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| IdentityError::Unavailable)?;
    let metadata = file.metadata().map_err(|_| IdentityError::Unavailable)?;
    // SAFETY: geteuid has no arguments or preconditions.
    if !metadata.is_file()
        || metadata.mode() & 0o077 != 0
        || metadata.uid() != unsafe { libc::geteuid() }
    {
        return Err(IdentityError::Unavailable);
    }
    // Limit the read to the token's maximum credential length plus the file's line ending.
    let limit = max_length
        .checked_add(3)
        .ok_or(IdentityError::Unsupported)? as u64;
    let mut pin = Zeroizing::new(Vec::new());
    file.take(limit)
        .read_to_end(&mut pin)
        .map_err(|_| IdentityError::Unavailable)?;
    if pin.ends_with(b"\n") {
        pin.pop();
        if pin.ends_with(b"\r") {
            pin.pop();
        }
    }
    if pin.len() < min_length || pin.len() > max_length {
        return Err(IdentityError::Unavailable);
    }
    Ok(RawAuthPin::new(Box::new(std::mem::take(&mut *pin))))
}

fn only_object(session: &Session, selector: &[Attribute]) -> Result<ObjectHandle, IdentityError> {
    let objects = session.find_objects(selector).map_err(unavailable)?;
    match objects.as_slice() {
        [object] => Ok(*object),
        _ => Err(IdentityError::Unavailable),
    }
}

fn read_certificate(session: &Session, object: ObjectHandle) -> Result<Vec<u8>, IdentityError> {
    let attributes = session
        .get_attributes(object, &[AttributeType::Value])
        .map_err(unavailable)?;
    match attributes.into_iter().next() {
        Some(Attribute::Value(value)) => Ok(value),
        _ => Err(IdentityError::Unavailable),
    }
}

fn parse_certificate(der: &[u8]) -> Result<X509Certificate<'_>, IdentityError> {
    match parse_x509_certificate(der) {
        Ok(([], certificate)) => Ok(certificate),
        _ => Err(IdentityError::Unavailable),
    }
}

/// When a certificate that is valid now stops being valid.
fn validity(certificate: &X509Certificate<'_>) -> Result<u64, IdentityError> {
    let now = ASN1Time::now();
    if certificate.validity().not_after <= now {
        return Err(IdentityError::Expired);
    }
    if certificate.validity().not_before > now {
        return Err(IdentityError::Unavailable);
    }
    u64::try_from(certificate.validity().not_after.timestamp())
        .map(|seconds| seconds * 1000)
        .map_err(|_| IdentityError::Expired)
}

fn certificate_chain(
    session: &Session,
    leaf: Vec<u8>,
) -> Result<(Vec<Vec<u8>>, u64), IdentityError> {
    let mut chain = vec![leaf];
    let mut expires_after = u64::MAX;
    loop {
        let current = parse_certificate(chain.last().ok_or(IdentityError::Unavailable)?)?;
        expires_after = expires_after.min(validity(&current)?);
        if current.issuer() == current.subject() {
            break;
        }
        let issuer_name = current.issuer().as_raw();
        let issuers = session
            .find_objects(&[
                Attribute::Class(ObjectClass::CERTIFICATE),
                Attribute::CertificateType(CertificateType::X_509),
                Attribute::Token(true),
                Attribute::Subject(issuer_name.to_vec()),
            ])
            .map_err(unavailable)?;
        let issuer = match issuers.as_slice() {
            [] => break,
            [issuer] => read_certificate(session, *issuer)?,
            _ => return Err(IdentityError::Unavailable),
        };
        let parsed = parse_certificate(&issuer)?;
        if parsed.subject().as_raw() != issuer_name || chain.contains(&issuer) {
            return Err(IdentityError::Unavailable);
        }
        if parsed.subject() == parsed.issuer() {
            break;
        }
        chain.push(issuer);
    }
    Ok((chain, expires_after))
}

fn schemes_for(
    certificate: &X509Certificate<'_>,
) -> Result<&'static [SignatureScheme], IdentityError> {
    use SignatureScheme::*;
    let public = certificate.public_key();
    match public.parsed() {
        Ok(PublicKey::RSA(_)) => Ok(&[
            RSA_PSS_SHA256,
            RSA_PSS_SHA384,
            RSA_PSS_SHA512,
            RSA_PKCS1_SHA256,
            RSA_PKCS1_SHA384,
            RSA_PKCS1_SHA512,
        ]),
        Ok(PublicKey::EC(_)) => {
            let curve = public
                .algorithm
                .parameters
                .as_ref()
                .and_then(|params| params.as_oid().ok());
            match curve {
                Some(oid) if oid == OID_EC_P256 => Ok(&[ECDSA_NISTP256_SHA256]),
                Some(oid) if oid == OID_NIST_EC_P384 => Ok(&[ECDSA_NISTP384_SHA384]),
                Some(oid) if oid == OID_NIST_EC_P521 => Ok(&[ECDSA_NISTP521_SHA512]),
                _ => Err(IdentityError::Unsupported),
            }
        }
        _ => Err(IdentityError::Unsupported),
    }
}

struct SigningParameters {
    mechanism: Mechanism<'static>,
    prehash: Option<&'static Algorithm>,
    ecdsa_component_bytes: Option<usize>,
}

impl SigningParameters {
    fn for_scheme(scheme: SignatureScheme) -> Option<Self> {
        use SignatureScheme::*;
        let result = match scheme {
            RSA_PSS_SHA256 => {
                Self::rsa_pss(&SHA256, MechanismType::SHA256, PkcsMgfType::MGF1_SHA256)
            }
            RSA_PSS_SHA384 => {
                Self::rsa_pss(&SHA384, MechanismType::SHA384, PkcsMgfType::MGF1_SHA384)
            }
            RSA_PSS_SHA512 => {
                Self::rsa_pss(&SHA512, MechanismType::SHA512, PkcsMgfType::MGF1_SHA512)
            }
            RSA_PKCS1_SHA256 => Self::rsa_pkcs1(Mechanism::Sha256RsaPkcs),
            RSA_PKCS1_SHA384 => Self::rsa_pkcs1(Mechanism::Sha384RsaPkcs),
            RSA_PKCS1_SHA512 => Self::rsa_pkcs1(Mechanism::Sha512RsaPkcs),
            ECDSA_NISTP256_SHA256 => Self::ecdsa(&SHA256, 32),
            ECDSA_NISTP384_SHA384 => Self::ecdsa(&SHA384, 48),
            ECDSA_NISTP521_SHA512 => Self::ecdsa(&SHA512, 66),
            _ => return None,
        };
        Some(result)
    }

    fn rsa_pss(hash: &'static Algorithm, hash_alg: MechanismType, mgf: PkcsMgfType) -> Self {
        Self {
            mechanism: Mechanism::RsaPkcsPss(PkcsPssParams {
                hash_alg,
                mgf,
                s_len: (hash.output_len() as libc::c_ulong).into(),
            }),
            prehash: Some(hash),
            ecdsa_component_bytes: None,
        }
    }

    fn rsa_pkcs1(mechanism: Mechanism<'static>) -> Self {
        Self {
            mechanism,
            prehash: None,
            ecdsa_component_bytes: None,
        }
    }

    fn ecdsa(hash: &'static Algorithm, component_bytes: usize) -> Self {
        Self {
            mechanism: Mechanism::Ecdsa,
            prehash: Some(hash),
            ecdsa_component_bytes: Some(component_bytes),
        }
    }

    fn sign(&self, session: &Session, key: ObjectHandle, transcript: &[u8]) -> Option<Vec<u8>> {
        let digest = self
            .prehash
            .map(|algorithm| digest::digest(algorithm, transcript));
        let input = digest.as_ref().map_or(transcript, AsRef::as_ref);
        let signature = session.sign(&self.mechanism, key, input).ok()?;
        let Some(component_bytes) = self.ecdsa_component_bytes else {
            return Some(signature);
        };
        // PKCS#11 returns fixed-width r || s. TLS uses the X9.62 DER pair.
        if signature.len() != 2 * component_bytes {
            return None;
        }
        let (r, s) = signature.split_at(component_bytes);
        let mut integers = UintRef::new(r).ok()?.to_der().ok()?;
        UintRef::new(s).ok()?.encode_to_vec(&mut integers).ok()?;
        AnyRef::new(Tag::Sequence, &integers).ok()?.to_der().ok()
    }
}
