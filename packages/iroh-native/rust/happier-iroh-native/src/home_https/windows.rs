use std::{ffi::c_void, mem::size_of, ptr, slice, sync::Arc};

use rustls::SignatureScheme;
use windows_sys::{
    core::{w, PCWSTR},
    Win32::Security::Cryptography::{
        szOID_PKIX_KP_CLIENT_AUTH, BCryptHash, CertCloseStore, CertDuplicateCertificateContext,
        CertFindCertificateInStore,
        CertFreeCertificateChain, CertFreeCertificateContext, CertGetCertificateChain,
        CertGetCertificateContextProperty, CertOpenStore, CertVerifyTimeValidity, CryptAcquireCertificatePrivateKey,
        CryptEncodeObject, NCryptFreeObject, NCryptGetProperty, NCryptSignHash,
        BCRYPT_PKCS1_PADDING_INFO, BCRYPT_PSS_PADDING_INFO, BCRYPT_SHA256_ALGORITHM,
        BCRYPT_SHA256_ALG_HANDLE, BCRYPT_SHA384_ALGORITHM, BCRYPT_SHA384_ALG_HANDLE,
        BCRYPT_SHA512_ALGORITHM, BCRYPT_SHA512_ALG_HANDLE, CERT_CHAIN_CACHE_ONLY_URL_RETRIEVAL,
        CERT_CHAIN_CONTEXT, CERT_CHAIN_DISABLE_AIA, CERT_CHAIN_DISABLE_AUTH_ROOT_AUTO_UPDATE,
        CERT_CHAIN_PARA, CERT_CONTEXT, CERT_ECC_SIGNATURE, CERT_FIND_HAS_PRIVATE_KEY,
        CERT_FIND_SHA1_HASH, CERT_NCRYPT_KEY_SPEC, CERT_SHA1_HASH_PROP_ID, CERT_STORE_OPEN_EXISTING_FLAG, CERT_STORE_PROV_SYSTEM_W,
        CERT_STORE_READONLY_FLAG, CERT_SYSTEM_STORE_CURRENT_USER,
        CERT_TRUST_IS_NOT_VALID_FOR_USAGE, CERT_TRUST_IS_SELF_SIGNED,
        CRYPT_ACQUIRE_COMPARE_KEY_FLAG, CRYPT_ACQUIRE_NO_HEALING,
        CRYPT_ACQUIRE_ONLY_NCRYPT_KEY_FLAG, CRYPT_INTEGER_BLOB, HCERTSTORE,
        NCRYPT_ALGORITHM_PROPERTY, NCRYPT_ECC_CURVE_NAME_PROPERTY, NCRYPT_IMPL_HARDWARE_FLAG,
        NCRYPT_IMPL_SOFTWARE_FLAG, NCRYPT_IMPL_TYPE_PROPERTY, NCRYPT_KEY_HANDLE,
        NCRYPT_PAD_PKCS1_FLAG, NCRYPT_PAD_PSS_FLAG, NCRYPT_PROVIDER_HANDLE_PROPERTY,
        NCRYPT_PROV_HANDLE, PKCS_7_ASN_ENCODING, USAGE_MATCH_TYPE_AND, X509_ASN_ENCODING,
        X509_ECC_SIGNATURE,
    },
};

use super::{HomeIdentity, IdentityError, PlatformIdentity};

pub(super) fn acquire(reference: &str) -> Result<PlatformIdentity, IdentityError> {
    let mut thumbprint = decode_thumbprint(reference).ok_or(IdentityError::Unavailable)?;
    let store = open_user_store()?;
    let certificate = find_certificate(&store, &mut thumbprint)?;
    let expires_at_ms = certificate.expiry()?;
    let chain = certificate.client_chain(&store)?;
    let key = CngKey::acquire(certificate)?;
    let schemes = key.schemes()?;

    Ok(PlatformIdentity {
        chain,
        schemes: schemes.iter().copied().map(u16::from).collect(),
        expires_at_ms,
        sign: Arc::new(move |scheme, message| {
            if !schemes.contains(&scheme) {
                return None;
            }
            key.sign(scheme, message)
        }),
    })
}

/// The certificates in the signed-in user's own store that have a key and may identify a client.
pub(super) fn identities() -> Result<Vec<HomeIdentity>, IdentityError> {
    let store = open_user_store()?;
    let mut found = Vec::new();
    let mut current = ptr::null_mut();
    loop {
        // Each call releases the context it continues from, also at the end of the store.
        current = unsafe {
            CertFindCertificateInStore(
                store.0,
                X509_ASN_ENCODING | PKCS_7_ASN_ENCODING,
                0,
                CERT_FIND_HAS_PRIVATE_KEY,
                ptr::null(),
                current,
            )
        };
        if current.is_null() {
            return Ok(found);
        }
        let certificate = Certificate(unsafe { CertDuplicateCertificateContext(current) });
        if certificate.client_chain(&store).is_err() {
            continue;
        }
        let Some(thumbprint) = certificate.thumbprint() else {
            continue;
        };
        found.extend(HomeIdentity::offer(thumbprint, certificate.der()));
    }
}

fn decode_thumbprint(reference: &str) -> Option<[u8; 20]> {
    if reference.len() != 40 || !reference.as_bytes().iter().all(u8::is_ascii_hexdigit) {
        return None;
    }

    let mut thumbprint = [0; 20];
    for (index, byte) in thumbprint.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&reference[index * 2..index * 2 + 2], 16).ok()?;
    }
    Some(thumbprint)
}

struct Store(HCERTSTORE);

impl Drop for Store {
    fn drop(&mut self) {
        unsafe { CertCloseStore(self.0, 0) };
    }
}

fn open_user_store() -> Result<Store, IdentityError> {
    let store = unsafe {
        CertOpenStore(
            CERT_STORE_PROV_SYSTEM_W,
            0,
            0,
            CERT_SYSTEM_STORE_CURRENT_USER
                | CERT_STORE_OPEN_EXISTING_FLAG
                | CERT_STORE_READONLY_FLAG,
            w!("MY").cast(),
        )
    };
    if store.is_null() {
        return Err(IdentityError::Unavailable);
    }
    Ok(Store(store))
}

fn find_certificate(
    store: &Store,
    thumbprint: &mut [u8; 20],
) -> Result<Certificate, IdentityError> {
    let hash = CRYPT_INTEGER_BLOB {
        cbData: thumbprint.len() as u32,
        pbData: thumbprint.as_mut_ptr(),
    };
    let context = unsafe {
        CertFindCertificateInStore(
            store.0,
            X509_ASN_ENCODING | PKCS_7_ASN_ENCODING,
            0,
            CERT_FIND_SHA1_HASH,
            ptr::from_ref(&hash).cast(),
            ptr::null(),
        )
    };
    if context.is_null() {
        return Err(IdentityError::Unavailable);
    }
    Ok(Certificate(context))
}

struct Certificate(*const CERT_CONTEXT);

// Windows owns the immutable, reference-counted context. Our reference remains
// alive for any borrowed CNG handle, including during calls on other threads.
unsafe impl Send for Certificate {}
unsafe impl Sync for Certificate {}

impl Drop for Certificate {
    fn drop(&mut self) {
        unsafe { CertFreeCertificateContext(self.0) };
    }
}

struct Chain(*const CERT_CHAIN_CONTEXT);

impl Drop for Chain {
    fn drop(&mut self) {
        unsafe { CertFreeCertificateChain(self.0) };
    }
}

impl Certificate {
    fn der(&self) -> &[u8] {
        let context = unsafe { &*self.0 };
        unsafe { slice::from_raw_parts(context.pbCertEncoded, context.cbCertEncoded as usize) }
    }

    fn thumbprint(&self) -> Option<String> {
        let mut hash = [0u8; 20];
        let mut size = hash.len() as u32;
        let read = unsafe {
            CertGetCertificateContextProperty(
                self.0,
                CERT_SHA1_HASH_PROP_ID,
                hash.as_mut_ptr().cast(),
                &mut size,
            )
        };
        (read != 0).then(|| hash.iter().map(|byte| format!("{byte:02x}")).collect())
    }

    fn expiry(&self) -> Result<u64, IdentityError> {
        const UNIX_EPOCH_FILETIME: u64 = 116_444_736_000_000_000;
        let info = unsafe { &*(*self.0).pCertInfo };
        match unsafe { CertVerifyTimeValidity(ptr::null(), info) } {
            0 => {}
            1 => return Err(IdentityError::Expired),
            _ => return Err(IdentityError::Unavailable),
        }

        let filetime = (u64::from(info.NotAfter.dwHighDateTime) << 32)
            | u64::from(info.NotAfter.dwLowDateTime);
        Ok((filetime - UNIX_EPOCH_FILETIME) / 10_000)
    }

    fn client_chain(&self, store: &Store) -> Result<Vec<Vec<u8>>, IdentityError> {
        let mut client_auth = szOID_PKIX_KP_CLIENT_AUTH.cast_mut();
        let mut parameters = CERT_CHAIN_PARA {
            cbSize: size_of::<CERT_CHAIN_PARA>() as u32,
            ..Default::default()
        };
        parameters.RequestedUsage.dwType = USAGE_MATCH_TYPE_AND;
        parameters.RequestedUsage.Usage.cUsageIdentifier = 1;
        parameters.RequestedUsage.Usage.rgpszUsageIdentifier = &mut client_auth;

        let mut chain = ptr::null_mut();
        if unsafe {
            CertGetCertificateChain(
                ptr::null_mut(),
                self.0,
                ptr::null(),
                store.0,
                &parameters,
                CERT_CHAIN_CACHE_ONLY_URL_RETRIEVAL
                    | CERT_CHAIN_DISABLE_AIA
                    | CERT_CHAIN_DISABLE_AUTH_ROOT_AUTO_UPDATE,
                ptr::null(),
                &mut chain,
            )
        } == 0
        {
            return Err(IdentityError::Unavailable);
        }
        let chain = Chain(chain);

        // The Home decides whether to trust the client issuer. Windows supplies
        // the cached chain and checks that it is usable for client authentication.
        let context = unsafe { &*chain.0 };
        if context.cChain == 0
            || context.TrustStatus.dwErrorStatus & CERT_TRUST_IS_NOT_VALID_FOR_USAGE != 0
        {
            return Err(IdentityError::Unavailable);
        }

        let primary = unsafe { &**context.rgpChain };
        if primary.cElement == 0 {
            return Err(IdentityError::Unavailable);
        }

        let elements =
            unsafe { slice::from_raw_parts(primary.rgpElement, primary.cElement as usize) };
        let mut certificates = Vec::with_capacity(elements.len());
        for (index, element) in elements.iter().enumerate() {
            let element = unsafe { &**element };
            if index != 0 && element.TrustStatus.dwInfoStatus & CERT_TRUST_IS_SELF_SIGNED != 0 {
                break;
            }
            let cert = unsafe { &*element.pCertContext };
            let der =
                unsafe { slice::from_raw_parts(cert.pbCertEncoded, cert.cbCertEncoded as usize) };
            certificates.push(der.to_vec());
        }
        Ok(certificates)
    }
}

struct CngKey {
    handle: NCRYPT_KEY_HANDLE,
    caller_owns_handle: bool,
    _certificate: Certificate,
}

impl Drop for CngKey {
    fn drop(&mut self) {
        if self.caller_owns_handle {
            unsafe { NCryptFreeObject(self.handle) };
        }
    }
}

impl CngKey {
    fn acquire(certificate: Certificate) -> Result<Self, IdentityError> {
        let mut handle = 0;
        let mut spec = 0;
        let mut caller_owns_handle = 0;
        if unsafe {
            CryptAcquireCertificatePrivateKey(
                certificate.0,
                CRYPT_ACQUIRE_ONLY_NCRYPT_KEY_FLAG
                    | CRYPT_ACQUIRE_COMPARE_KEY_FLAG
                    | CRYPT_ACQUIRE_NO_HEALING,
                ptr::null(),
                &mut handle,
                &mut spec,
                &mut caller_owns_handle,
            )
        } == 0
        {
            return Err(IdentityError::Unavailable);
        }

        // ONLY_NCRYPT_KEY guarantees this API cannot return a legacy CSP handle.
        debug_assert_eq!(spec, CERT_NCRYPT_KEY_SPEC);
        Ok(Self {
            handle,
            caller_owns_handle: caller_owns_handle != 0,
            _certificate: certificate,
        })
    }

    fn schemes(&self) -> Result<&'static [SignatureScheme], IdentityError> {
        use SignatureScheme::*;

        let algorithm = self.string_property(NCRYPT_ALGORITHM_PROPERTY)?;
        let curve = if algorithm == "ECDSA" {
            Some(self.string_property(NCRYPT_ECC_CURVE_NAME_PROPERTY)?)
        } else {
            None
        };
        match (algorithm.as_str(), curve.as_deref()) {
            ("RSA", _) if self.is_software_provider() => Ok(&[
                RSA_PSS_SHA512,
                RSA_PSS_SHA384,
                RSA_PSS_SHA256,
                RSA_PKCS1_SHA512,
                RSA_PKCS1_SHA384,
                RSA_PKCS1_SHA256,
            ]),
            // Hardware providers can reject a larger digest for RSA-PSS even
            // with an RSA-2048 key. Only offer the SHA-256 schemes there.
            ("RSA", _) => Ok(&[RSA_PSS_SHA256, RSA_PKCS1_SHA256]),
            ("ECDSA_P256", _) | ("ECDSA", Some("nistP256")) => Ok(&[ECDSA_NISTP256_SHA256]),
            ("ECDSA_P384", _) | ("ECDSA", Some("nistP384")) => Ok(&[ECDSA_NISTP384_SHA384]),
            ("ECDSA_P521", _) | ("ECDSA", Some("nistP521")) => Ok(&[ECDSA_NISTP521_SHA512]),
            _ => Err(IdentityError::Unsupported),
        }
    }

    fn is_software_provider(&self) -> bool {
        let mut provider: NCRYPT_PROV_HANDLE = 0;
        let mut output_size = 0;
        if unsafe {
            NCryptGetProperty(
                self.handle,
                NCRYPT_PROVIDER_HANDLE_PROPERTY,
                ptr::from_mut(&mut provider).cast(),
                size_of::<NCRYPT_PROV_HANDLE>() as u32,
                &mut output_size,
                0,
            )
        } != 0
        {
            return false;
        }

        let mut implementation = 0u32;
        let status = unsafe {
            let status = NCryptGetProperty(
                provider,
                NCRYPT_IMPL_TYPE_PROPERTY,
                ptr::from_mut(&mut implementation).cast(),
                size_of::<u32>() as u32,
                &mut output_size,
                0,
            );
            NCryptFreeObject(provider);
            status
        };
        status == 0
            && implementation & (NCRYPT_IMPL_SOFTWARE_FLAG | NCRYPT_IMPL_HARDWARE_FLAG)
                == NCRYPT_IMPL_SOFTWARE_FLAG
    }

    fn string_property(&self, property: PCWSTR) -> Result<String, IdentityError> {
        let mut size = 0;
        if unsafe { NCryptGetProperty(self.handle, property, ptr::null_mut(), 0, &mut size, 0) }
            != 0
            || size == 0
            || size % 2 != 0
        {
            return Err(IdentityError::Unsupported);
        }
        let mut buffer = vec![0u16; size as usize / 2];
        if unsafe {
            NCryptGetProperty(
                self.handle,
                property,
                buffer.as_mut_ptr().cast(),
                size,
                &mut size,
                0,
            )
        } != 0
        {
            return Err(IdentityError::Unsupported);
        }

        let string = buffer.split(|unit| *unit == 0).next().unwrap_or_default();
        String::from_utf16(string).map_err(|_| IdentityError::Unsupported)
    }

    fn sign(&self, scheme: SignatureScheme, message: &[u8]) -> Option<Vec<u8>> {
        use SignatureScheme::*;

        let (hash_algorithm, algorithm_name, hash_size) = match scheme {
            RSA_PSS_SHA256 | RSA_PKCS1_SHA256 | ECDSA_NISTP256_SHA256 => {
                (BCRYPT_SHA256_ALG_HANDLE, BCRYPT_SHA256_ALGORITHM, 32)
            }
            RSA_PSS_SHA384 | RSA_PKCS1_SHA384 | ECDSA_NISTP384_SHA384 => {
                (BCRYPT_SHA384_ALG_HANDLE, BCRYPT_SHA384_ALGORITHM, 48)
            }
            RSA_PSS_SHA512 | RSA_PKCS1_SHA512 | ECDSA_NISTP521_SHA512 => {
                (BCRYPT_SHA512_ALG_HANDLE, BCRYPT_SHA512_ALGORITHM, 64)
            }
            _ => return None,
        };
        let mut hash = [0u8; 64];
        if unsafe {
            BCryptHash(
                hash_algorithm,
                ptr::null(),
                0,
                message.as_ptr(),
                message.len().try_into().ok()?,
                hash.as_mut_ptr(),
                hash_size,
            )
        } != 0
        {
            return None;
        }

        let pss = BCRYPT_PSS_PADDING_INFO {
            pszAlgId: algorithm_name,
            cbSalt: hash_size,
        };
        let pkcs1 = BCRYPT_PKCS1_PADDING_INFO {
            pszAlgId: algorithm_name,
        };
        let (padding, flags) = match scheme {
            RSA_PSS_SHA256 | RSA_PSS_SHA384 | RSA_PSS_SHA512 => {
                (ptr::from_ref(&pss).cast(), NCRYPT_PAD_PSS_FLAG)
            }
            RSA_PKCS1_SHA256 | RSA_PKCS1_SHA384 | RSA_PKCS1_SHA512 => {
                (ptr::from_ref(&pkcs1).cast(), NCRYPT_PAD_PKCS1_FLAG)
            }
            _ => (ptr::null::<c_void>(), 0),
        };

        let mut length = 0;
        if unsafe {
            NCryptSignHash(
                self.handle,
                padding,
                hash.as_ptr(),
                hash_size,
                ptr::null_mut(),
                0,
                &mut length,
                flags,
            )
        } != 0
        {
            return None;
        }
        let mut signature = vec![0; length as usize];
        if unsafe {
            NCryptSignHash(
                self.handle,
                padding,
                hash.as_ptr(),
                hash_size,
                signature.as_mut_ptr(),
                length,
                &mut length,
                flags,
            )
        } != 0
        {
            return None;
        }
        signature.truncate(length as usize);
        if flags == 0 {
            return encode_ecdsa_signature(&mut signature);
        }
        Some(signature)
    }
}

fn encode_ecdsa_signature(raw: &mut [u8]) -> Option<Vec<u8>> {
    // CNG returns fixed-width big-endian r || s. Crypt32 expects unsigned
    // little-endian integers and writes the TLS DER encoding.
    let (r, s) = raw.split_at_mut(raw.len() / 2);
    r.reverse();
    s.reverse();
    let signature = CERT_ECC_SIGNATURE {
        r: CRYPT_INTEGER_BLOB {
            cbData: r.len() as u32,
            pbData: r.as_mut_ptr(),
        },
        s: CRYPT_INTEGER_BLOB {
            cbData: s.len() as u32,
            pbData: s.as_mut_ptr(),
        },
    };

    let mut size = 0;
    let input = ptr::from_ref(&signature).cast();
    if unsafe {
        CryptEncodeObject(
            X509_ASN_ENCODING,
            X509_ECC_SIGNATURE,
            input,
            ptr::null_mut(),
            &mut size,
        )
    } == 0
    {
        return None;
    }
    let mut der = vec![0; size as usize];
    if unsafe {
        CryptEncodeObject(
            X509_ASN_ENCODING,
            X509_ECC_SIGNATURE,
            input,
            der.as_mut_ptr(),
            &mut size,
        )
    } == 0
    {
        return None;
    }
    der.truncate(size as usize);
    Some(der)
}

#[cfg(test)]
#[path = "windows_tests.rs"]
mod tests;
